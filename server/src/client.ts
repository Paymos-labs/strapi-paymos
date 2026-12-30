import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type {
  CreateInvoiceInput,
  CreateRefundInput,
  ListInvoicesFilters,
  PaymosAsset,
  PaymosDepositNetwork,
  PaymosInvoice,
  PaymosInvoiceListPage,
  PaymosProblemDetails,
  PaymosProblemErrorItem,
  PaymosRefund,
  PaymosWebhookEvent,
  PaymosWithdrawalNetwork,
} from "./types";

export const DEFAULT_PAYMOS_BASE_URL = "https://api.paymos.io";
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const PLUGIN_VERSION = "1.0.1";
export const PLUGIN_USER_AGENT = `paymos-strapi/${PLUGIN_VERSION}`;

export const SUPPORTED_ASSETS: readonly PaymosAsset[] = [
  "USDT",
  "USDC",
  "USD1",
  "DAI",
  "XAUT",
] as const;

export const DEPOSIT_NETWORKS: readonly PaymosDepositNetwork[] = [
  "TRC20",
  "ERC20",
  "BEP20",
  "POLYGON",
  "ARBITRUM",
  "OPTIMISM",
  "BASE",
  "TON",
  "AVAX",
  "SOL",
  "NEAR",
  "PLASMA",
  "SUI",
] as const;

export const WITHDRAWAL_NETWORKS: readonly PaymosWithdrawalNetwork[] = [
  "TRC20",
  "ERC20",
  "BEP20",
  "POLYGON",
  "ARBITRUM",
  "OPTIMISM",
  "BASE",
  "TON",
  "AVAX",
  "SOL",
  "PLASMA",
] as const;

export type PaymosEnvironment = "live" | "sandbox";

export type PaymosWebhookErrorReason =
  | "missing_secret"
  | "missing_header"
  | "malformed_header"
  | "timestamp_out_of_range"
  | "signature_mismatch"
  | "invalid_payload"
  | "environment_mismatch";

export function classifyApiKeyEnvironment(apiKey: string): PaymosEnvironment | null {
  if (typeof apiKey !== "string") {
    return null;
  }
  const trimmed = apiKey.trim();
  if (trimmed.startsWith("pk_live_") || trimmed.startsWith("rk_live_")) {
    return "live";
  }
  if (trimmed.startsWith("pk_test_") || trimmed.startsWith("rk_test_")) {
    return "sandbox";
  }
  return null;
}

export function classifyWebhookSecretEnvironment(secret: string): PaymosEnvironment | null {
  if (typeof secret !== "string") {
    return null;
  }
  const lower = secret.trim().toLowerCase();
  if (lower.startsWith("whsec_live_")) {
    return "live";
  }
  if (lower.startsWith("whsec_test_")) {
    return "sandbox";
  }
  return null;
}

export class PaymosError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PaymosError";
  }
}

export class PaymosConfigurationError extends PaymosError {
  constructor(message: string) {
    super(message);
    this.name = "PaymosConfigurationError";
  }
}

export class PaymosApiError extends PaymosError {
  readonly status: number;
  readonly code?: string;
  readonly detail?: string;
  readonly field?: string;
  readonly errors?: PaymosProblemErrorItem[];
  readonly rawBody: string;

  constructor(status: number, message: string, rawBody: string, problem?: PaymosProblemDetails) {
    super(message);
    this.name = "PaymosApiError";
    this.status = status;
    this.code = problem?.code;
    this.detail = problem?.detail;
    this.field = problem?.field;
    this.errors = problem?.errors;
    this.rawBody = rawBody;
  }
}

export class PaymosWebhookError extends PaymosError {
  readonly reason: PaymosWebhookErrorReason;

  constructor(reason: PaymosWebhookErrorReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PaymosWebhookError";
    this.reason = reason;
  }
}

export interface PaymosClientOptions {
  apiKey?: string;
  apiSecret?: string;
  projectId?: string;
  webhookSecret?: string;
  baseUrl?: string;
  timeoutMs?: number;
  webhookToleranceSeconds?: number;
  fetchImpl?: typeof globalThis.fetch;
  clock?: () => number;
}

export interface VerifyWebhookOptions {
  secret?: string;
  toleranceSeconds?: number;
  now?: number;
  expectedEnvironment?: PaymosEnvironment;
  requireIsTest?: boolean;
}

export interface SignWebhookOptions {
  secret?: string;
  timestamp?: number;
}

export function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function encodePathSegment(value: string): string {
  return rfc3986Encode(value);
}

function requireResourceId(value: unknown, fieldName: string): string {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id) {
    throw new PaymosConfigurationError(`${fieldName} must be a non-empty string.`);
  }
  if (id === "." || id === "..") {
    throw new PaymosConfigurationError(
      `${fieldName} must not be a "." or ".." dot-segment.`,
    );
  }
  return id;
}

export function buildCanonicalQuery(
  params: Record<string, string | number | readonly (string | number)[] | null | undefined>,
): string {
  const parts: string[] = [];
  for (const key of Object.keys(params).sort()) {
    const raw = params[key];
    if (raw === undefined || raw === null) {
      continue;
    }
    const values = Array.isArray(raw) ? [...raw].map(String).sort() : [String(raw)];
    for (const value of values) {
      if (value === "") {
        throw new TypeError(`Paymos query parameter "${key}" cannot be empty.`);
      }
      parts.push(`${rfc3986Encode(key)}=${rfc3986Encode(value)}`);
    }
  }
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

export function sha256Hex(body: string | Buffer): string {
  if (typeof body === "string") {
    if (body.length === 0) {
      return "";
    }
    return createHash("sha256").update(body, "utf8").digest("hex");
  }
  if (body.length === 0) {
    return "";
  }
  return createHash("sha256").update(body).digest("hex");
}

export function buildStringToSign(
  timestamp: string | number,
  method: string,
  path: string,
  query = "",
  body: string | Buffer = "",
): string {
  const normalizedQuery = query === "" ? "" : query.startsWith("?") ? query : `?${query}`;
  const bodyHash = sha256Hex(body);
  return `${String(timestamp)}\n${method.toUpperCase()}\n${path}\n${normalizedQuery}\n${bodyHash}`;
}

export function computeRequestSignature(
  apiSecret: string,
  timestamp: string | number,
  method: string,
  path: string,
  query = "",
  body: string | Buffer = "",
): string {
  const canonical = buildStringToSign(timestamp, method, path, query, body);
  return createHmac("sha256", apiSecret).update(canonical, "utf8").digest("base64");
}

export function buildAuthorizationHeader(
  apiKey: string,
  apiSecret: string,
  timestamp: string | number,
  method: string,
  path: string,
  query = "",
  body: string | Buffer = "",
): string {
  const signature = computeRequestSignature(apiSecret, timestamp, method, path, query, body);
  return `HMAC-SHA256 ${apiKey}:${signature}`;
}

export function signRequestHeaders(params: {
  apiKey: string;
  apiSecret: string;
  method: string;
  path: string;
  query?: string;
  body?: string | Buffer;
  timestamp?: string | number;
}): { "X-Request-Timestamp": string; Authorization: string } {
  const ts =
    params.timestamp !== undefined
      ? String(params.timestamp)
      : String(Math.floor(Date.now() / 1000));
  const authorization = buildAuthorizationHeader(
    params.apiKey,
    params.apiSecret,
    ts,
    params.method,
    params.path,
    params.query ?? "",
    params.body ?? "",
  );
  return {
    "X-Request-Timestamp": ts,
    Authorization: authorization,
  };
}

export function parseWebhookSignatureHeader(
  header: string,
): { timestamp: number; signatures: string[] } | null {
  if (typeof header !== "string" || header.trim() === "") {
    return null;
  }
  let timestamp: number | undefined;
  let timestampCount = 0;
  const signatures: string[] = [];

  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator < 1) {
      continue;
    }
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "t") {
      if (!/^\d+$/.test(value)) {
        return null;
      }
      timestamp = Number(value);
      timestampCount += 1;
    } else if (key === "v1" && value !== "") {
      signatures.push(value);
    }
  }

  if (
    timestamp === undefined ||
    timestampCount !== 1 ||
    !Number.isSafeInteger(timestamp) ||
    signatures.length === 0
  ) {
    return null;
  }

  return { timestamp, signatures };
}

export function signWebhook(
  secret: string,
  rawBody: string | Buffer,
  timestamp = Math.floor(Date.now() / 1000),
): string {
  if (typeof secret !== "string" || secret.trim() === "") {
    throw new PaymosWebhookError("missing_secret", "Webhook secret must be a non-empty string.");
  }
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new TypeError("Webhook timestamp must be a non-negative integer.");
  }
  const digest = createHmac("sha256", secret)
    .update(`${timestamp}.`, "utf8")
    .update(rawBody)
    .digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

export function verifyWebhook<T = Record<string, unknown>>(params: {
  signatureHeader: string;
  rawBody: string | Buffer;
  secret: string;
  toleranceSeconds?: number;
  now?: number;
  expectedEnvironment?: PaymosEnvironment;
  requireIsTest?: boolean;
}): PaymosWebhookEvent<T> {
  const {
    signatureHeader,
    rawBody,
    secret,
    toleranceSeconds = DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
    now = Math.floor(Date.now() / 1000),
    expectedEnvironment,
    requireIsTest = false,
  } = params;

  if (typeof secret !== "string" || secret.trim() === "") {
    throw new PaymosWebhookError("missing_secret", "Paymos webhook secret is not configured.");
  }
  if (!Number.isSafeInteger(toleranceSeconds) || toleranceSeconds < 0) {
    throw new PaymosConfigurationError("webhookToleranceSeconds must be a non-negative integer.");
  }
  if (typeof signatureHeader !== "string" || signatureHeader.trim() === "") {
    throw new PaymosWebhookError("missing_header", "Missing X-Webhook-Signature header.");
  }

  const parsed = parseWebhookSignatureHeader(signatureHeader);
  if (!parsed) {
    throw new PaymosWebhookError("malformed_header", "Malformed X-Webhook-Signature header.");
  }

  if (Math.abs(now - parsed.timestamp) > toleranceSeconds) {
    throw new PaymosWebhookError(
      "timestamp_out_of_range",
      "Webhook timestamp is outside the allowed replay window.",
    );
  }

  const expected = createHmac("sha256", secret)
    .update(`${parsed.timestamp}.`, "utf8")
    .update(rawBody)
    .digest();

  const matched = parsed.signatures.some((candidateHex) => {
    if (!/^[0-9a-fA-F]{64}$/.test(candidateHex)) {
      return false;
    }
    const candidate = Buffer.from(candidateHex, "hex");
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });

  if (!matched) {
    throw new PaymosWebhookError(
      "signature_mismatch",
      "X-Webhook-Signature verification failed.",
    );
  }

  let payload: unknown;
  try {
    const text = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
    payload = JSON.parse(text);
  } catch (error) {
    throw new PaymosWebhookError("invalid_payload", "Webhook body is not valid JSON.", {
      cause: error,
    });
  }

  assertWebhookEnvelope(payload);

  const secretEnv = classifyWebhookSecretEnvironment(secret);
  if (expectedEnvironment !== undefined && secretEnv !== null && secretEnv !== expectedEnvironment) {
    throw new PaymosWebhookError(
      "environment_mismatch",
      "Webhook signing secret environment does not match configured Paymos environment.",
    );
  }

  const targetEnv = expectedEnvironment ?? secretEnv;
  const data = payload.data as Record<string, unknown>;
  const hasOwnIsTest = Object.prototype.hasOwnProperty.call(data, "is_test");
  const mustCheckIsTest = expectedEnvironment !== undefined || requireIsTest;

  if (mustCheckIsTest) {
    if (!hasOwnIsTest || typeof data.is_test !== "boolean") {
      throw new PaymosWebhookError(
        "environment_mismatch",
        'Webhook payload field "data.is_test" must be an explicit boolean.',
      );
    }
    if (targetEnv !== null && data.is_test !== (targetEnv === "sandbox")) {
      throw new PaymosWebhookError(
        "environment_mismatch",
        "Webhook event environment does not match configured Paymos environment.",
      );
    }
  } else if (hasOwnIsTest) {
    if (typeof data.is_test !== "boolean") {
      throw new PaymosWebhookError(
        "environment_mismatch",
        'Webhook payload field "data.is_test" must be an explicit boolean.',
      );
    }
    if (secretEnv !== null && data.is_test !== (secretEnv === "sandbox")) {
      throw new PaymosWebhookError(
        "environment_mismatch",
        "Webhook event environment does not match webhook signing secret environment.",
      );
    }
  }

  return payload as PaymosWebhookEvent<T>;
}

function assertWebhookEnvelope(value: unknown): asserts value is PaymosWebhookEvent {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new PaymosWebhookError("invalid_payload", "Webhook payload must be a JSON object.");
  }
  const event = value as Record<string, unknown>;
  if (typeof event.event_id !== "string" || event.event_id.trim() === "") {
    throw new PaymosWebhookError("invalid_payload", "Webhook event_id must be a non-empty string.");
  }
  if (typeof event.event_type !== "string" || event.event_type.trim() === "") {
    throw new PaymosWebhookError(
      "invalid_payload",
      "Webhook event_type must be a non-empty string.",
    );
  }
  if (!Number.isSafeInteger(event.version) || (event.version as number) < 1) {
    throw new PaymosWebhookError(
      "invalid_payload",
      "Webhook version must be a positive integer.",
    );
  }
  if (!Number.isSafeInteger(event.occurred_at) || (event.occurred_at as number) < 0) {
    throw new PaymosWebhookError(
      "invalid_payload",
      "Webhook occurred_at must be a non-negative Unix timestamp.",
    );
  }
  if (event.data === null || typeof event.data !== "object" || Array.isArray(event.data)) {
    throw new PaymosWebhookError("invalid_payload", "Webhook data must be a JSON object.");
  }
}

export function normalizeBaseUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new PaymosConfigurationError("baseUrl must be a non-empty URL.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PaymosConfigurationError("baseUrl is not a valid URL.");
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback =
    host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    throw new PaymosConfigurationError(
      "baseUrl must use HTTPS (plain HTTP is allowed only for loopback addresses).",
    );
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    throw new PaymosConfigurationError(
      "baseUrl must be an origin without a path prefix (use https://api.paymos.io).",
    );
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new PaymosConfigurationError("baseUrl must not contain query parameters or fragments.");
  }
  return parsed.origin;
}

export class PaymosClient {
  readonly baseUrl: string;
  readonly projectId: string;
  readonly timeoutMs: number;
  readonly webhookToleranceSeconds: number;

  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly webhookSecret: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly clock: () => number;

  constructor(options: PaymosClientOptions = {}) {
    this.apiKey = (options.apiKey ?? "").trim();
    this.apiSecret = (options.apiSecret ?? "").trim();
    this.projectId = (options.projectId ?? "").trim();
    this.webhookSecret = (options.webhookSecret ?? "").trim();
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_PAYMOS_BASE_URL);

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
      throw new PaymosConfigurationError("timeoutMs must be a positive integer.");
    }
    this.timeoutMs = timeoutMs;

    const tolerance = options.webhookToleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
    if (!Number.isSafeInteger(tolerance) || tolerance < 0) {
      throw new PaymosConfigurationError("webhookToleranceSeconds must be a non-negative integer.");
    }
    this.webhookToleranceSeconds = tolerance;

    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== "function") {
      throw new PaymosConfigurationError("A Fetch API implementation is required.");
    }
    this.fetchImpl = fetchFn;
    this.clock = options.clock ?? Date.now;
  }

  async createInvoice(input: CreateInvoiceInput): Promise<PaymosInvoice> {
    const projectId = (input.project_id ?? input.projectId ?? this.projectId).trim();
    if (!projectId) {
      throw new PaymosConfigurationError(
        "project_id is required (pass projectId/project_id or set PAYMOS_PROJECT_ID).",
      );
    }

    const amount = typeof input.amount === "string" ? input.amount.trim() : "";
    if (!amount) {
      throw new PaymosConfigurationError("amount must be a non-empty decimal string.");
    }

    const currency = typeof input.currency === "string" ? input.currency.trim().toUpperCase() : "";
    if (!currency) {
      throw new PaymosConfigurationError("currency must be a non-empty string.");
    }

    const externalOrderId = (input.external_order_id ?? input.externalOrderId ?? "").trim();
    if (!externalOrderId) {
      throw new PaymosConfigurationError("external_order_id must be a non-empty string.");
    }

    const payload: Record<string, unknown> = {
      project_id: projectId,
      amount,
      currency,
      external_order_id: externalOrderId,
    };

    if (input.network !== undefined && input.network !== null && String(input.network).trim() !== "") {
      payload.network = String(input.network).trim();
    }

    const customerFeePercent = input.customer_fee_percent ?? input.customerFeePercent;
    if (customerFeePercent !== undefined && customerFeePercent !== null) {
      payload.customer_fee_percent = customerFeePercent;
    }

    const clientId = input.client_id ?? input.clientId;
    if (clientId !== undefined && clientId !== null && String(clientId).trim() !== "") {
      payload.client_id = String(clientId).trim();
    }

    if (input.products === null) {
      payload.products = null;
    } else if (input.products !== undefined) {
      if (!Array.isArray(input.products)) {
        throw new PaymosConfigurationError("products must be an array or null.");
      }
      payload.products = input.products.map((item, index) => {
        if (item === null || typeof item !== "object" || Array.isArray(item)) {
          throw new PaymosConfigurationError(`products[${index}] must be a non-null object.`);
        }
        const record = item as unknown as Record<string, unknown>;
        const title = typeof record.title === "string" ? record.title.trim() : "";
        if (!title) {
          throw new PaymosConfigurationError(
            `products[${index}].title must be a non-empty string.`,
          );
        }
        if (
          typeof record.quantity !== "number" ||
          !Number.isSafeInteger(record.quantity) ||
          record.quantity < 1
        ) {
          throw new PaymosConfigurationError(
            `products[${index}].quantity must be an integer >= 1.`,
          );
        }
        const rawUnitAmount = record.unit_amount ?? record.unitAmount;
        if (typeof rawUnitAmount !== "string" || rawUnitAmount.trim() === "") {
          throw new PaymosConfigurationError(
            `products[${index}].unit_amount must be a non-empty decimal string.`,
          );
        }
        const normalized: Record<string, unknown> = {
          title,
          quantity: record.quantity,
          unit_amount: rawUnitAmount.trim(),
        };
        if (record.description !== undefined && record.description !== null) {
          if (typeof record.description !== "string") {
            throw new PaymosConfigurationError(
              `products[${index}].description must be a string or null.`,
            );
          }
          normalized.description = record.description;
        }
        return normalized;
      });
    }

    return this.request<PaymosInvoice>("POST", "/v1/invoices", payload);
  }

  async getInvoice(invoiceId: string): Promise<PaymosInvoice> {
    const id = requireResourceId(invoiceId, "invoiceId");
    return this.request<PaymosInvoice>("GET", `/v1/invoices/${encodePathSegment(id)}`);
  }

  async listInvoices(filters: ListInvoicesFilters = {}): Promise<PaymosInvoiceListPage> {
    const query = buildCanonicalQuery({
      limit: filters.limit,
      cursor: filters.cursor,
      status: filters.status,
      external_order_id: filters.external_order_id ?? filters.externalOrderId,
      project_id: filters.project_id ?? filters.projectId,
      created_from: filters.created_from ?? filters.createdFrom,
      created_to: filters.created_to ?? filters.createdTo,
    });
    return this.request<PaymosInvoiceListPage>("GET", "/v1/invoices", undefined, query);
  }

  async cancelInvoice(invoiceId: string, reason: string): Promise<PaymosInvoice> {
    const id = requireResourceId(invoiceId, "invoiceId");
    const trimmedReason = typeof reason === "string" ? reason.trim() : "";
    if (!trimmedReason) {
      throw new PaymosConfigurationError("reason is required and must be a non-empty string.");
    }
    if (trimmedReason.length > 500) {
      throw new PaymosConfigurationError("reason must be at most 500 characters.");
    }
    return this.request<PaymosInvoice>(
      "POST",
      `/v1/invoices/${encodePathSegment(id)}/cancel`,
      { reason: trimmedReason },
    );
  }

  async createRefund(input: CreateRefundInput): Promise<PaymosRefund> {
    const invoiceId = (input.invoice_id ?? input.invoiceId ?? "").trim();
    if (!invoiceId) {
      throw new PaymosConfigurationError("invoice_id must be a non-empty string.");
    }
    if (input.mode !== "full" && input.mode !== "overpayment") {
      throw new PaymosConfigurationError('Refund mode must be "full" or "overpayment".');
    }
    const externalOrderId = (input.external_order_id ?? input.externalOrderId ?? "").trim();
    if (!externalOrderId) {
      throw new PaymosConfigurationError("external_order_id must be a non-empty string.");
    }

    return this.request<PaymosRefund>("POST", "/v1/refunds", {
      invoice_id: invoiceId,
      mode: input.mode,
      external_order_id: externalOrderId,
    });
  }

  verifyWebhook<T = Record<string, unknown>>(
    signatureHeader: string,
    rawBody: string | Buffer,
    options: VerifyWebhookOptions = {},
  ): PaymosWebhookEvent<T> {
    const secret = (options.secret ?? this.webhookSecret).trim();
    const toleranceSeconds = options.toleranceSeconds ?? this.webhookToleranceSeconds;
    const now = options.now ?? Math.floor(this.clock() / 1000);
    const expectedEnvironment =
      options.expectedEnvironment ??
      (this.apiKey ? (classifyApiKeyEnvironment(this.apiKey) ?? undefined) : undefined);
    return verifyWebhook<T>({
      signatureHeader,
      rawBody,
      secret,
      toleranceSeconds,
      now,
      expectedEnvironment,
      requireIsTest: options.requireIsTest,
    });
  }

  signWebhook(rawBody: string | Buffer, options: SignWebhookOptions = {}): string {
    const secret = (options.secret ?? this.webhookSecret).trim();
    const timestamp = options.timestamp ?? Math.floor(this.clock() / 1000);
    return signWebhook(secret, rawBody, timestamp);
  }

  private async request<T>(
    method: string,
    path: string,
    payload?: Record<string, unknown>,
    query = "",
  ): Promise<T> {
    if (!this.apiKey || !this.apiSecret) {
      throw new PaymosConfigurationError(
        "Paymos API credentials are required (configure apiKey and apiSecret or PAYMOS_API_KEY and PAYMOS_API_SECRET).",
      );
    }
    if (/(?:^|\/)\.\.?(?:\/|$)/.test(path)) {
      throw new PaymosConfigurationError("Request path must not contain dot-segments.");
    }

    const body = payload === undefined ? "" : JSON.stringify(payload);
    const timestamp = String(Math.floor(this.clock() / 1000));
    const authorization = buildAuthorizationHeader(
      this.apiKey,
      this.apiSecret,
      timestamp,
      method,
      path,
      query,
      body,
    );

    const headers: Record<string, string> = {
      Authorization: authorization,
      "X-Request-Timestamp": timestamp,
      Accept: "application/json",
      "User-Agent": PLUGIN_USER_AGENT,
    };
    if (body !== "") {
      headers["Content-Type"] = "application/json";
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const init: RequestInit = {
        method,
        headers,
        signal: controller.signal,
        redirect: "manual",
      };
      if (body !== "") {
        init.body = body;
      }

      const response = await this.fetchImpl(`${this.baseUrl}${path}${query}`, init);
      if (
        response.type === "opaqueredirect" ||
        (response.status >= 300 && response.status < 400)
      ) {
        await response.body?.cancel().catch(() => undefined);
        throw new PaymosError(
          `Paymos API returned unexpected HTTP redirect (${response.status || "opaque"}); redirects are disabled.`,
        );
      }

      const responseText = await response.text();

      if (!response.ok) {
        throw parseApiError(response.status, responseText);
      }

      if (responseText === "") {
        return {} as T;
      }

      try {
        return JSON.parse(responseText) as T;
      } catch (error) {
        throw new PaymosError("Paymos API returned invalid JSON.", { cause: error });
      }
    } catch (error) {
      if (error instanceof PaymosError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new PaymosError(`Paymos request failed: ${message}`, { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }
}

function parseApiError(status: number, rawBody: string): PaymosApiError {
  let problem: PaymosProblemDetails | undefined;
  try {
    const parsed = JSON.parse(rawBody);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      problem = parsed as PaymosProblemDetails;
    }
  } catch {
    problem = undefined;
  }

  const message =
    problem?.detail ??
    problem?.title ??
    (rawBody.trim() || `Paymos API returned HTTP ${status}.`);

  return new PaymosApiError(status, message, rawBody, problem);
}
