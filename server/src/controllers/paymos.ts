import { randomBytes } from "node:crypto";
import {
  PaymosApiError,
  PaymosConfigurationError,
  PaymosError,
  PaymosWebhookError,
  classifyApiKeyEnvironment,
} from "../client";
import type { PaymosService } from "../services/paymos";
import type {
  CreateInvoiceInput,
  PaymosProblemResponse,
  StrapiInstance,
  StrapiRequestContext,
} from "../types";

export const UNPARSED_BODY_SYMBOL = Symbol.for("unparsedBody");
export const PROBLEM_CONTENT_TYPE = "application/problem+json; charset=utf-8";
export const PROBLEM_TYPE_BASE = "https://paymos.io/docs/errors/codes";

export interface PaymosController {
  createInvoice(ctx: StrapiRequestContext): Promise<unknown>;
  getInvoice(ctx: StrapiRequestContext): Promise<unknown>;
  webhook(ctx: StrapiRequestContext): Promise<unknown>;
}

function redactSecrets(input: string): string {
  return input
    .replace(/\b(?:pk|sk)_(?:live|test)_[A-Za-z0-9_-]+/g, "[REDACTED_KEY]")
    .replace(/\bwhsec_[A-Za-z0-9_-]+/g, "[REDACTED_SECRET]")
    .replace(/\bHMAC-SHA256\s+\S+/gi, "HMAC-SHA256 [REDACTED]")
    .replace(
      /\b(api[_-]?secret|webhook[_-]?secret|x-webhook-signature|secret|token|password)\s*([:=])\s*([^\s,;}"']+)/gi,
      "$1$2[REDACTED]",
    );
}

function logControllerError(strapi: StrapiInstance, event: string, error: unknown): void {
  const safeMessage = redactSecrets(error instanceof Error ? error.message : String(error));

  if (error instanceof PaymosApiError) {
    strapi.log?.error?.(
      `${event}: upstream HTTP ${error.status} (${error.code ?? "unknown"}): ${safeMessage}`,
    );
    return;
  }

  if (error instanceof PaymosWebhookError) {
    if (error.reason === "missing_secret") {
      strapi.log?.error?.(`${event}: webhook configuration error (${error.reason}): ${safeMessage}`);
    } else {
      strapi.log?.warn?.(`${event}: webhook rejected (${error.reason}): ${safeMessage}`);
    }
    return;
  }

  if (error instanceof PaymosConfigurationError) {
    strapi.log?.error?.(`${event}: configuration error: ${safeMessage}`);
    return;
  }

  strapi.log?.error?.(`${event}: ${safeMessage}`);
}

function getHeaderCaseInsensitive(
  headers: Record<string, string | string[] | undefined> | undefined,
  targetName: string,
): string {
  if (!headers) {
    return "";
  }
  const lower = targetName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      if (Array.isArray(value)) {
        return (value[0] ?? "").trim();
      }
      return typeof value === "string" ? value.trim() : "";
    }
  }
  return "";
}

function readWebhookSignatureHeader(ctx: StrapiRequestContext): string {
  const fromRequestHeaders = getHeaderCaseInsensitive(
    ctx.request?.headers,
    "x-webhook-signature",
  );
  if (fromRequestHeaders) {
    return fromRequestHeaders;
  }

  const fromRequestHeader = getHeaderCaseInsensitive(
    ctx.request?.header,
    "x-webhook-signature",
  );
  if (fromRequestHeader) {
    return fromRequestHeader;
  }

  const fromCtxHeaders = getHeaderCaseInsensitive(ctx.headers, "x-webhook-signature");
  if (fromCtxHeaders) {
    return fromCtxHeaders;
  }

  if (typeof ctx.get === "function") {
    const viaGetter = ctx.get("X-Webhook-Signature");
    if (typeof viaGetter === "string" && viaGetter.trim() !== "") {
      return viaGetter.trim();
    }
  }

  return "";
}

function extractRawWebhookBody(ctx: StrapiRequestContext): string | Buffer | null {
  const body = ctx.request?.body;

  if (body !== null && typeof body === "object" && !Buffer.isBuffer(body)) {
    const unparsed = (body as Record<PropertyKey, unknown>)[UNPARSED_BODY_SYMBOL];
    if (typeof unparsed === "string" || Buffer.isBuffer(unparsed)) {
      return unparsed;
    }
  }

  if (typeof ctx.request?.rawBody === "string" || Buffer.isBuffer(ctx.request?.rawBody)) {
    return ctx.request.rawBody;
  }

  if (typeof body === "string" || Buffer.isBuffer(body)) {
    return body;
  }

  return null;
}

function problemTitleForStatus(status: number): string {
  switch (status) {
    case 400:
      return "Bad Request";
    case 401:
      return "Unauthorized";
    case 403:
      return "Forbidden";
    case 404:
      return "Not Found";
    case 405:
      return "Method Not Allowed";
    case 409:
      return "Conflict";
    case 422:
      return "Unprocessable Entity";
    case 429:
      return "Too Many Requests";
    case 500:
      return "Internal Server Error";
    case 502:
      return "Bad Gateway";
    case 503:
      return "Service Unavailable";
    case 504:
      return "Gateway Timeout";
    default:
      return "Error";
  }
}

function respondJson(ctx: StrapiRequestContext, status: number, payload: unknown): unknown {
  ctx.status = status;
  ctx.body = payload;
  if (typeof ctx.send === "function") {
    return ctx.send(payload, status);
  }
  return payload;
}

function respondProblem(
  ctx: StrapiRequestContext,
  status: number,
  code: string,
  detail: string,
): PaymosProblemResponse {
  const problem: PaymosProblemResponse = {
    type: `${PROBLEM_TYPE_BASE}#${code}`,
    title: problemTitleForStatus(status),
    status,
    detail,
    code,
  };

  ctx.status = status;
  ctx.body = problem;
  if (typeof ctx.send === "function") {
    ctx.send(problem, status);
  }
  ctx.type = PROBLEM_CONTENT_TYPE;
  ctx.set?.("Content-Type", PROBLEM_CONTENT_TYPE);
  ctx.set?.("X-Content-Type-Options", "nosniff");
  ctx.set?.("Cache-Control", "no-store");
  return problem;
}

const WEBHOOK_INVALID_SIGNATURE_CODE = "invalid_signature";
const WEBHOOK_INVALID_SIGNATURE_DETAIL = "Invalid Paymos webhook signature.";
const WEBHOOK_INVALID_PAYLOAD_CODE = "invalid_payload";

function mapWebhookError(
  ctx: StrapiRequestContext,
  strapi: StrapiInstance,
  error: PaymosWebhookError,
): PaymosProblemResponse {
  logControllerError(strapi, "Paymos webhook error", error);

  if (error.reason === "invalid_payload") {
    return respondProblem(
      ctx,
      400,
      WEBHOOK_INVALID_PAYLOAD_CODE,
      "Invalid Paymos webhook payload.",
    );
  }

  if (error.reason === "environment_mismatch") {
    return respondProblem(
      ctx,
      403,
      "environment_mismatch",
      "Webhook environment does not match configured Paymos environment.",
    );
  }

  return respondProblem(
    ctx,
    401,
    WEBHOOK_INVALID_SIGNATURE_CODE,
    WEBHOOK_INVALID_SIGNATURE_DETAIL,
  );
}

function mapPaymosApiError(error: PaymosApiError): {
  status: number;
  code: string;
  detail: string;
} {
  switch (error.status) {
    case 400:
      return {
        status: 400,
        code: "upstream_bad_request",
        detail: "Paymos rejected the request as invalid.",
      };
    case 401:
      return {
        status: 401,
        code: "upstream_unauthorized",
        detail: "Paymos rejected the API request credentials.",
      };
    case 403:
      return {
        status: 403,
        code: "upstream_forbidden",
        detail: "Paymos denied access to the requested resource.",
      };
    case 404:
      return {
        status: 404,
        code: "upstream_not_found",
        detail: "Requested Paymos resource was not found.",
      };
    case 409:
      return {
        status: 409,
        code: "upstream_conflict",
        detail: "Paymos reported a conflict with the current resource state.",
      };
    case 422:
      return {
        status: 422,
        code: "upstream_unprocessable_entity",
        detail: "Paymos could not process the request payload.",
      };
    case 429:
      return {
        status: 429,
        code: "upstream_rate_limited",
        detail: "Paymos API rate limit exceeded. Please retry later.",
      };
    default:
      if (error.status >= 400 && error.status < 500) {
        return {
          status: error.status,
          code: "upstream_error",
          detail: "Paymos API rejected the request.",
        };
      }
      return {
        status: 502,
        code: "upstream_error",
        detail: "Paymos upstream service is currently unavailable.",
      };
  }
}

function mapPaymosError(
  ctx: StrapiRequestContext,
  strapi: StrapiInstance,
  error: unknown,
): PaymosProblemResponse {
  if (error instanceof PaymosWebhookError) {
    return mapWebhookError(ctx, strapi, error);
  }

  if (error instanceof PaymosConfigurationError) {
    logControllerError(strapi, "Paymos configuration error", error);
    return respondProblem(
      ctx,
      500,
      "configuration_error",
      "Paymos plugin is not properly configured.",
    );
  }

  if (error instanceof PaymosApiError) {
    logControllerError(strapi, "Paymos API request failed", error);
    const mapped = mapPaymosApiError(error);
    return respondProblem(ctx, mapped.status, mapped.code, mapped.detail);
  }

  if (error instanceof PaymosError) {
    logControllerError(strapi, "Paymos upstream error", error);
    return respondProblem(
      ctx,
      502,
      "upstream_error",
      "Paymos upstream service is currently unavailable.",
    );
  }

  logControllerError(strapi, "Paymos controller error", error);
  return respondProblem(ctx, 500, "internal_error", "Unexpected Paymos plugin error.");
}

function validateProductsInput(
  rawProducts: unknown,
): { ok: true; products: CreateInvoiceInput["products"] } | { ok: false; detail: string } {
  if (rawProducts === undefined) {
    return { ok: true, products: undefined };
  }
  if (rawProducts === null) {
    return { ok: true, products: null };
  }
  if (!Array.isArray(rawProducts)) {
    return { ok: false, detail: "products must be an array or null." };
  }

  for (const item of rawProducts) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, detail: "Each product item must be a JSON object." };
    }
    const record = item as Record<string, unknown>;
    const title = typeof record.title === "string" ? record.title.trim() : "";
    if (!title) {
      return { ok: false, detail: "Each product item requires a non-empty string title." };
    }
    if (
      typeof record.quantity !== "number" ||
      !Number.isSafeInteger(record.quantity) ||
      record.quantity < 1
    ) {
      return { ok: false, detail: "Each product item requires an integer quantity >= 1." };
    }
    const rawUnitAmount = record.unit_amount ?? record.unitAmount;
    if (typeof rawUnitAmount !== "string" || rawUnitAmount.trim() === "") {
      return {
        ok: false,
        detail: "Each product item requires a non-empty decimal string unit_amount.",
      };
    }
    if (
      record.description !== undefined &&
      record.description !== null &&
      typeof record.description !== "string"
    ) {
      return { ok: false, detail: "Product description must be a string or null." };
    }
  }

  return { ok: true, products: rawProducts as CreateInvoiceInput["products"] };
}

function generateExternalOrderId(): string {
  return `strapi_${Date.now()}_${randomBytes(6).toString("hex")}`;
}

export function createPaymosController({ strapi }: { strapi: StrapiInstance }): PaymosController {
  const getService = (): PaymosService => strapi.plugin("paymos").service<PaymosService>("paymos");

  return {
    async createInvoice(ctx: StrapiRequestContext): Promise<unknown> {
      const raw = ctx.request?.body;
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        return respondProblem(
          ctx,
          400,
          "invalid_request",
          "Request body must be a JSON object.",
        );
      }

      const body = raw as Record<string, unknown>;
      const amount = typeof body.amount === "string" ? body.amount.trim() : "";
      if (!amount) {
        return respondProblem(
          ctx,
          400,
          "invalid_amount",
          "amount is required and must be a decimal string.",
        );
      }

      if (body.currency !== undefined && body.currency !== null && typeof body.currency !== "string") {
        return respondProblem(
          ctx,
          400,
          "invalid_currency",
          "currency must be a non-empty string.",
        );
      }

      const currency =
        typeof body.currency === "string" && body.currency.trim() !== ""
          ? body.currency.trim().toUpperCase()
          : "USD";

      const rawExternalOrderId = body.externalOrderId ?? body.external_order_id;
      const externalOrderId =
        typeof rawExternalOrderId === "string" && rawExternalOrderId.trim() !== ""
          ? rawExternalOrderId.trim()
          : generateExternalOrderId();

      const rawProjectId = body.projectId ?? body.project_id;
      const projectId =
        typeof rawProjectId === "string" && rawProjectId.trim() !== ""
          ? rawProjectId.trim()
          : undefined;

      const rawNetwork = body.network;
      const network =
        typeof rawNetwork === "string" && rawNetwork.trim() !== ""
          ? rawNetwork.trim()
          : undefined;

      const rawClientId = body.clientId ?? body.client_id;
      const clientId =
        typeof rawClientId === "string" && rawClientId.trim() !== ""
          ? rawClientId.trim()
          : undefined;

      const rawCustomerFeePercent = body.customerFeePercent ?? body.customer_fee_percent;
      const customerFeePercent =
        typeof rawCustomerFeePercent === "number" && Number.isFinite(rawCustomerFeePercent)
          ? rawCustomerFeePercent
          : undefined;

      const validatedProducts = validateProductsInput(body.products);
      if (!validatedProducts.ok) {
        return respondProblem(ctx, 400, "invalid_products", validatedProducts.detail);
      }

      const input: CreateInvoiceInput = {
        projectId,
        amount,
        currency,
        externalOrderId,
        network,
        clientId,
        customerFeePercent,
        products: validatedProducts.products,
      };

      try {
        const invoice = await getService().createInvoice(input);
        return respondJson(ctx, 201, invoice);
      } catch (error) {
        return mapPaymosError(ctx, strapi, error);
      }
    },

    async getInvoice(ctx: StrapiRequestContext): Promise<unknown> {
      const invoiceId = typeof ctx.params?.id === "string" ? ctx.params.id.trim() : "";
      if (!invoiceId) {
        return respondProblem(
          ctx,
          400,
          "invalid_invoice_id",
          "Invoice id parameter is required.",
        );
      }
      if (invoiceId === "." || invoiceId === "..") {
        return respondProblem(
          ctx,
          400,
          "invalid_invoice_id",
          "Invoice id parameter must not be a dot-segment.",
        );
      }

      try {
        const invoice = await getService().getInvoice(invoiceId);
        return respondJson(ctx, 200, invoice);
      } catch (error) {
        return mapPaymosError(ctx, strapi, error);
      }
    },

    async webhook(ctx: StrapiRequestContext): Promise<unknown> {
      const rawBody = extractRawWebhookBody(ctx);
      if (rawBody === null) {
        strapi.log?.error?.(
          "Paymos webhook rejected: raw unparsed request body is missing. Configure strapi::body with { includeUnparsed: true }.",
        );
        return respondProblem(
          ctx,
          400,
          WEBHOOK_INVALID_PAYLOAD_CODE,
          "Raw request body is required.",
        );
      }

      const signatureHeader = readWebhookSignatureHeader(ctx);
      if (!signatureHeader) {
        strapi.log?.warn?.("Paymos webhook rejected: missing X-Webhook-Signature header.");
        return respondProblem(
          ctx,
          401,
          WEBHOOK_INVALID_SIGNATURE_CODE,
          WEBHOOK_INVALID_SIGNATURE_DETAIL,
        );
      }

      try {
        const service = getService();
        const cfg = service.getConfig();
        const trimmedApiKey = (cfg.apiKey ?? "").trim();
        const apiKeyEnv = trimmedApiKey ? classifyApiKeyEnvironment(trimmedApiKey) : null;
        const event = service.verifyWebhook(signatureHeader, rawBody, {
          expectedEnvironment: apiKeyEnv ?? undefined,
          requireIsTest: true,
        });
        if (trimmedApiKey !== "" && apiKeyEnv === null) {
          throw new PaymosWebhookError(
            "environment_mismatch",
            "Configured Paymos API key does not identify a valid environment.",
          );
        }
        if (typeof cfg.onWebhookEvent === "function") {
          await cfg.onWebhookEvent(event, { strapi });
        }
        strapi.log?.info?.(
          `Paymos webhook verified: ${event.event_type} (${event.event_id})`,
        );
        return respondJson(ctx, 200, {
          received: true,
          verified: true,
          event_id: event.event_id,
          event_type: event.event_type,
        });
      } catch (error) {
        if (error instanceof PaymosWebhookError) {
          return mapWebhookError(ctx, strapi, error);
        }
        if (error instanceof PaymosConfigurationError) {
          logControllerError(strapi, "Paymos webhook configuration error", error);
          return respondProblem(
            ctx,
            401,
            WEBHOOK_INVALID_SIGNATURE_CODE,
            WEBHOOK_INVALID_SIGNATURE_DETAIL,
          );
        }
        return mapPaymosError(ctx, strapi, error);
      }
    },
  };
}

export default createPaymosController;
