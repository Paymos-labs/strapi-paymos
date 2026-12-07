import { randomBytes } from "node:crypto";
import {
  PaymosApiError,
  PaymosConfigurationError,
  PaymosWebhookError,
} from "../client";
import type { PaymosService } from "../services/paymos";
import type {
  CreateInvoiceInput,
  StrapiInstance,
  StrapiRequestContext,
} from "../types";

export const UNPARSED_BODY_SYMBOL = Symbol.for("unparsedBody");

export interface PaymosController {
  createInvoice(ctx: StrapiRequestContext): Promise<unknown>;
  getInvoice(ctx: StrapiRequestContext): Promise<unknown>;
  webhook(ctx: StrapiRequestContext): Promise<unknown>;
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

function respondJson(ctx: StrapiRequestContext, status: number, payload: unknown): unknown {
  ctx.status = status;
  ctx.body = payload;
  if (typeof ctx.send === "function") {
    return ctx.send(payload, status);
  }
  return payload;
}

function respondError(
  ctx: StrapiRequestContext,
  status: number,
  message: string,
  details?: unknown,
): unknown {
  if (status === 400 && typeof ctx.badRequest === "function") {
    return ctx.badRequest(message, details);
  }
  if (status === 401 && typeof ctx.unauthorized === "function") {
    return ctx.unauthorized(message, details);
  }
  if (status === 403 && typeof ctx.forbidden === "function") {
    return ctx.forbidden(message, details);
  }
  if (status === 404 && typeof ctx.notFound === "function") {
    return ctx.notFound(message, details);
  }
  if (status === 409 && typeof ctx.conflict === "function") {
    return ctx.conflict(message, details);
  }
  if (status === 429 && typeof ctx.tooManyRequests === "function") {
    return ctx.tooManyRequests(message, details);
  }
  if (status === 500 && typeof ctx.internalServerError === "function") {
    return ctx.internalServerError(message, details);
  }
  if (status === 502 && typeof ctx.badGateway === "function") {
    return ctx.badGateway(message, details);
  }

  return respondJson(ctx, status, {
    error: {
      status,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  });
}

function mapPaymosError(ctx: StrapiRequestContext, strapi: StrapiInstance, error: unknown): unknown {
  if (error instanceof PaymosConfigurationError) {
    return respondError(ctx, 400, error.message);
  }
  if (error instanceof PaymosApiError) {
    const status = error.status >= 500 ? 502 : error.status;
    return respondError(ctx, status, error.message, {
      code: error.code,
      field: error.field,
      errors: error.errors,
    });
  }
  strapi.log?.error?.("Paymos controller error", error);
  return respondError(ctx, 500, "Unexpected Paymos plugin error.");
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
        return respondError(ctx, 400, "Request body must be a JSON object.");
      }

      const body = raw as Record<string, unknown>;
      const amount = typeof body.amount === "string" ? body.amount.trim() : "";
      if (!amount) {
        return respondError(ctx, 400, "amount is required and must be a decimal string.");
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
        typeof rawCustomerFeePercent === "number" ? rawCustomerFeePercent : undefined;

      if (
        body.products !== undefined &&
        body.products !== null &&
        !Array.isArray(body.products)
      ) {
        return respondError(ctx, 400, "products must be an array or null.");
      }

      const input: CreateInvoiceInput = {
        projectId,
        amount,
        currency,
        externalOrderId,
        network,
        clientId,
        customerFeePercent,
        products:
          body.products === null
            ? null
            : Array.isArray(body.products)
              ? (body.products as CreateInvoiceInput["products"])
              : undefined,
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
        return respondError(ctx, 400, "Invoice id parameter is required.");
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
        return respondError(
          ctx,
          400,
          'Raw unparsed request body is required for Paymos webhook verification. Configure strapi::body with { includeUnparsed: true }.',
        );
      }

      const signatureHeader = readWebhookSignatureHeader(ctx);
      if (!signatureHeader) {
        return respondError(ctx, 401, "Missing X-Webhook-Signature header.");
      }

      const service = getService();
      try {
        const event = service.verifyWebhook(signatureHeader, rawBody);
        const cfg = service.getConfig();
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
          if (error.reason === "missing_secret") {
            return respondError(ctx, 500, error.message);
          }
          if (error.reason === "invalid_payload") {
            return respondError(ctx, 400, error.message);
          }
          return respondError(ctx, 401, error.message);
        }
        return mapPaymosError(ctx, strapi, error);
      }
    },
  };
}

export default createPaymosController;
