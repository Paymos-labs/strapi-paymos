import { describe, expect, it, vi } from "vitest";
import plugin, {
  DEFAULT_PAYMOS_BASE_URL,
  DEPOSIT_NETWORKS,
  PLUGIN_USER_AGENT,
  PLUGIN_VERSION,
  PROBLEM_CONTENT_TYPE,
  PROBLEM_TYPE_BASE,
  PaymosApiError,
  PaymosClient,
  PaymosConfigurationError,
  PaymosError,
  PaymosWebhookError,
  SUPPORTED_ASSETS,
  UNPARSED_BODY_SYMBOL,
  WITHDRAWAL_NETWORKS,
  buildAuthorizationHeader,
  buildCanonicalQuery,
  buildStringToSign,
  computeRequestSignature,
  createDefaultConfig,
  createPaymosController,
  createPaymosService,
  encodePathSegment,
  sha256Hex,
  signRequestHeaders,
  signWebhook,
  validateConfig,
  verifyWebhook,
  type PaymosPluginConfig,
  type PaymosProblemResponse,
  type StrapiInstance,
  type StrapiRequestContext,
} from "../server/src/index";

function createMockStrapi(overrides: Partial<PaymosPluginConfig> = {}): {
  strapi: StrapiInstance;
  logs: { info: unknown[][]; warn: unknown[][]; error: unknown[][] };
} {
  const cfg: PaymosPluginConfig = {
    ...createDefaultConfig(),
    apiKey: "pk_test_key",
    apiSecret: "sk_test_secret",
    projectId: "prj_1",
    webhookSecret: "whsec_test_secret",
    baseUrl: DEFAULT_PAYMOS_BASE_URL,
    webhookToleranceSeconds: 300,
    timeoutMs: 30_000,
    ...overrides,
  };

  const logs = {
    info: [] as unknown[][],
    warn: [] as unknown[][],
    error: [] as unknown[][],
  };

  let serviceInstance: ReturnType<typeof createPaymosService> | undefined;
  let controllerInstance: ReturnType<typeof createPaymosController> | undefined;

  const strapi: StrapiInstance = {
    log: {
      debug: vi.fn(),
      info: (...args: unknown[]) => logs.info.push(args),
      warn: (...args: unknown[]) => logs.warn.push(args),
      error: (...args: unknown[]) => logs.error.push(args),
    },
    config: {
      get: <T = unknown>(path: string, defaultValue?: T): T => {
        if (path === "plugin::paymos") {
          return cfg as unknown as T;
        }
        return defaultValue as T;
      },
    },
    plugin(name: string) {
      if (name !== "paymos") {
        throw new Error(`Unexpected plugin lookup: ${name}`);
      }
      return {
        config: <T = unknown>(key?: string): T =>
          (key ? (cfg as unknown as Record<string, unknown>)[key] : cfg) as T,
        service: <T = unknown>(serviceName: string): T => {
          if (serviceName !== "paymos") {
            throw new Error(`Unexpected service lookup: ${serviceName}`);
          }
          if (!serviceInstance) {
            serviceInstance = createPaymosService({ strapi });
          }
          return serviceInstance as unknown as T;
        },
        controller: <T = unknown>(controllerName: string): T => {
          if (controllerName !== "paymos") {
            throw new Error(`Unexpected controller lookup: ${controllerName}`);
          }
          if (!controllerInstance) {
            controllerInstance = createPaymosController({ strapi });
          }
          return controllerInstance as unknown as T;
        },
      };
    },
  };

  return { strapi, logs };
}

type MockCtx = StrapiRequestContext & {
  responseHeaders: Record<string, string | string[]>;
  legacySpies: {
    badRequest: ReturnType<typeof vi.fn>;
    unauthorized: ReturnType<typeof vi.fn>;
    forbidden: ReturnType<typeof vi.fn>;
    notFound: ReturnType<typeof vi.fn>;
    conflict: ReturnType<typeof vi.fn>;
    tooManyRequests: ReturnType<typeof vi.fn>;
    internalServerError: ReturnType<typeof vi.fn>;
    badGateway: ReturnType<typeof vi.fn>;
  };
  getResult: () => {
    status: number;
    body: unknown;
    type: string | undefined;
    headers: Record<string, string | string[]>;
  };
};

function createMockCtx(init: Partial<StrapiRequestContext> = {}): MockCtx {
  const responseHeaders: Record<string, string | string[]> = {};
  const legacySpies = {
    badRequest: vi.fn((message?: string, details?: unknown) => {
      ctx.status = 400;
      ctx.body = { error: { status: 400, message, details } };
      return ctx.body;
    }),
    unauthorized: vi.fn((message?: string, details?: unknown) => {
      ctx.status = 401;
      ctx.body = { error: { status: 401, message, details } };
      return ctx.body;
    }),
    forbidden: vi.fn((message?: string, details?: unknown) => {
      ctx.status = 403;
      ctx.body = { error: { status: 403, message, details } };
      return ctx.body;
    }),
    notFound: vi.fn((message?: string, details?: unknown) => {
      ctx.status = 404;
      ctx.body = { error: { status: 404, message, details } };
      return ctx.body;
    }),
    conflict: vi.fn((message?: string, details?: unknown) => {
      ctx.status = 409;
      ctx.body = { error: { status: 409, message, details } };
      return ctx.body;
    }),
    tooManyRequests: vi.fn((message?: string, details?: unknown) => {
      ctx.status = 429;
      ctx.body = { error: { status: 429, message, details } };
      return ctx.body;
    }),
    internalServerError: vi.fn((message?: string, details?: unknown) => {
      ctx.status = 500;
      ctx.body = { error: { status: 500, message, details } };
      return ctx.body;
    }),
    badGateway: vi.fn((message?: string, details?: unknown) => {
      ctx.status = 502;
      ctx.body = { error: { status: 502, message, details } };
      return ctx.body;
    }),
  };

  const ctx: StrapiRequestContext = {
    params: init.params ?? {},
    query: init.query ?? {},
    headers: init.headers ?? {},
    state: init.state,
    request: {
      body: init.request?.body,
      rawBody: init.request?.rawBody,
      headers: init.request?.headers ?? {},
      header: init.request?.header,
    },
    status: 200,
    body: undefined,
    type: undefined,
    set(headerName: string, value: string | string[]) {
      responseHeaders[headerName.toLowerCase()] = value;
    },
    send(payload: unknown, status?: number) {
      if (status !== undefined) {
        ctx.status = status;
      }
      ctx.body = payload;
      // Simulate Koa resetting Content-Type to JSON when body is assigned an object.
      ctx.type = "application/json; charset=utf-8";
      responseHeaders["content-type"] = "application/json; charset=utf-8";
      return payload;
    },
    badRequest: legacySpies.badRequest,
    unauthorized: legacySpies.unauthorized,
    forbidden: legacySpies.forbidden,
    notFound: legacySpies.notFound,
    conflict: legacySpies.conflict,
    tooManyRequests: legacySpies.tooManyRequests,
    internalServerError: legacySpies.internalServerError,
    badGateway: legacySpies.badGateway,
  };

  return Object.assign(ctx, {
    responseHeaders,
    legacySpies,
    getResult: () => ({
      status: ctx.status ?? 200,
      body: ctx.body,
      type: ctx.type,
      headers: { ...responseHeaders },
    }),
  });
}

function expectProblemResponse(
  ctx: MockCtx,
  expected: { status: number; title: string; code: string; forbiddenCanaries?: string[] },
): PaymosProblemResponse {
  const result = ctx.getResult();
  expect(result.status).toBe(expected.status);
  expect(result.type).toBe(PROBLEM_CONTENT_TYPE);
  expect(result.headers["content-type"]).toBe(PROBLEM_CONTENT_TYPE);
  expect(result.headers["x-content-type-options"]).toBe("nosniff");
  expect(result.headers["cache-control"]).toBe("no-store");

  for (const spy of Object.values(ctx.legacySpies)) {
    expect(spy).not.toHaveBeenCalled();
  }

  const body = result.body as Record<string, unknown>;
  expect(body).toBeTruthy();
  expect(typeof body).toBe("object");
  expect(Object.keys(body).sort()).toEqual(["code", "detail", "status", "title", "type"]);
  expect("error" in body).toBe(false);
  expect(body.type).toBe(`${PROBLEM_TYPE_BASE}#${expected.code}`);
  expect(body.title).toBe(expected.title);
  expect(body.status).toBe(expected.status);
  expect(body.code).toBe(expected.code);
  expect(typeof body.detail).toBe("string");
  expect((body.detail as string).trim().length).toBeGreaterThan(0);

  const serialized = JSON.stringify(body);
  for (const canary of expected.forbiddenCanaries ?? []) {
    expect(serialized).not.toContain(canary);
  }

  return body as unknown as PaymosProblemResponse;
}

describe("Paymos canonical conformance vectors (contract.json)", () => {
  it("pins vector 1: post_signing", () => {
    const body = '{"amount":"10.00"}';
    expect(sha256Hex(body)).toBe(
      "e9eb495accbce2a0e95bbe079b9f9e42ccae20371c1516e3ed3036d2a787cf53",
    );

    const signature = computeRequestSignature(
      "sk_test_secret",
      "1700000000",
      "POST",
      "/v1/invoices",
      "",
      body,
    );
    expect(signature).toBe("AS+pbf8GlSGee9Oh5XhpasBpXB488AGEoqjDMx+dwak=");

    const headers = signRequestHeaders({
      apiKey: "pk_test_key",
      apiSecret: "sk_test_secret",
      timestamp: "1700000000",
      method: "POST",
      path: "/v1/invoices",
      query: "",
      body,
    });
    expect(headers["X-Request-Timestamp"]).toBe("1700000000");
    expect(headers.Authorization).toBe(
      "HMAC-SHA256 pk_test_key:AS+pbf8GlSGee9Oh5XhpasBpXB488AGEoqjDMx+dwak=",
    );
  });

  it("pins vector 2: post_empty_body_signing (empty body_hash is empty string)", () => {
    expect(sha256Hex("")).toBe("");
    expect(
      buildStringToSign(
        "1700000000",
        "POST",
        "/v1/invoices/inv_74BPZFhr9qy9Uz2fbRkdJX/cancel",
        "",
        "",
      ),
    ).toBe("1700000000\nPOST\n/v1/invoices/inv_74BPZFhr9qy9Uz2fbRkdJX/cancel\n\n");

    const signature = computeRequestSignature(
      "sk_test_secret",
      "1700000000",
      "POST",
      "/v1/invoices/inv_74BPZFhr9qy9Uz2fbRkdJX/cancel",
      "",
      "",
    );
    expect(signature).toBe("3vOr/bIyVDPQWapX33E1H5tdzAseP+orHIX0q/HNuR8=");

    const auth = buildAuthorizationHeader(
      "pk_test_key",
      "sk_test_secret",
      "1700000000",
      "POST",
      "/v1/invoices/inv_74BPZFhr9qy9Uz2fbRkdJX/cancel",
      "",
      "",
    );
    expect(auth).toBe(
      "HMAC-SHA256 pk_test_key:3vOr/bIyVDPQWapX33E1H5tdzAseP+orHIX0q/HNuR8=",
    );
  });

  it("pins vector 3: get_query_signing with sorted RFC3986 query", () => {
    const query = buildCanonicalQuery({
      status: ["paid_over", "paid"],
      project_id: "prj/a",
      limit: 50,
    });
    expect(query).toBe("?limit=50&project_id=prj%2Fa&status=paid&status=paid_over");

    const signature = computeRequestSignature(
      "sk_test_secret",
      "1700000000",
      "GET",
      "/v1/invoices",
      query,
      "",
    );
    expect(signature).toBe("O8M5GGSzzJAgj5w1jDViIWS4njJvohvnZi7+twuG+e0=");
  });

  it("pins vector 4: webhook dual-v1 secret rotation and 300s replay window", () => {
    const secret = "whsec_test_secret";
    const rawBody =
      '{"event_id":"evt_123","event_type":"invoice.paid","version":1,"occurred_at":1700000000,"data":{"invoice_id":"inv_123"}}';
    const expectedSig = "8f62822925c2d12af1b822edcc1e9392ce064c20d003cbbc11f131485348005b";
    const dualV1Header =
      "t=1700000000,v1=ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff,v1=8f62822925c2d12af1b822edcc1e9392ce064c20d003cbbc11f131485348005b";

    expect(signWebhook(secret, rawBody, 1700000000)).toBe(`t=1700000000,v1=${expectedSig}`);

    const event = verifyWebhook({
      signatureHeader: dualV1Header,
      rawBody,
      secret,
      toleranceSeconds: 300,
      now: 1700000000,
    });
    expect(event.event_id).toBe("evt_123");
    expect(event.event_type).toBe("invoice.paid");
    expect(event.data).toEqual({ invoice_id: "inv_123" });

    // Boundary inside tolerance (300s) passes
    expect(
      verifyWebhook({
        signatureHeader: dualV1Header,
        rawBody,
        secret,
        toleranceSeconds: 300,
        now: 1700000300,
      }).event_id,
    ).toBe("evt_123");

    // Outside replay window (301s) fails
    expect(() =>
      verifyWebhook({
        signatureHeader: dualV1Header,
        rawBody,
        secret,
        toleranceSeconds: 300,
        now: 1700000301,
      }),
    ).toThrowError(PaymosWebhookError);

    // Tampered payload fails
    expect(() =>
      verifyWebhook({
        signatureHeader: dualV1Header,
        rawBody: rawBody.replace("inv_123", "inv_999"),
        secret,
        toleranceSeconds: 300,
        now: 1700000000,
      }),
    ).toThrowError(PaymosWebhookError);
  });
});

describe("PaymosClient HTTP requests", () => {
  it("exposes accurate product constants (5 assets, 13 deposit networks, 11 withdrawal networks)", () => {
    expect(PLUGIN_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(PLUGIN_USER_AGENT).toBe(`paymos-strapi/${PLUGIN_VERSION}`);
    expect(SUPPORTED_ASSETS).toEqual(["USDT", "USDC", "USD1", "DAI", "XAUT"]);
    expect(DEPOSIT_NETWORKS).toHaveLength(13);
    expect(WITHDRAWAL_NETWORKS).toHaveLength(11);
    expect(WITHDRAWAL_NETWORKS).not.toContain("NEAR");
    expect(WITHDRAWAL_NETWORKS).not.toContain("SUI");
  });

  it("creates an invoice via POST /v1/invoices with canonical headers", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.paymos.io/v1/invoices");
      expect(init?.method).toBe("POST");

      const headers = init?.headers as Record<string, string>;
      expect(headers["X-Request-Timestamp"]).toBe("1700000000");
      expect(headers.Authorization).toMatch(/^HMAC-SHA256 pk_test_key:/);
      expect(headers["User-Agent"]).toBe(PLUGIN_USER_AGENT);
      expect(headers["Content-Type"]).toBe("application/json");

      const sentBody = JSON.parse(String(init?.body));
      expect(sentBody).toEqual({
        project_id: "prj_1",
        amount: "47.00",
        currency: "USD",
        external_order_id: "order-product-single",
        products: [
          {
            title: "Studio Pro",
            description: "One-month access",
            quantity: 2,
            unit_amount: "24.50",
          },
        ],
      });

      return new Response(
        JSON.stringify({
          invoice_id: "inv_prod_1",
          project_id: "prj_1",
          status: "awaiting_client",
          is_final: false,
          is_test: true,
          payment_url: "https://pay.paymos.io/i/inv_prod_1",
          order: {
            external_id: "order-product-single",
            amount: "47.00",
            currency: "USD",
          },
          created_at: 1700000000,
          updated_at: 1700000000,
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    });

    const client = new PaymosClient({
      apiKey: "pk_test_key",
      apiSecret: "sk_test_secret",
      projectId: "prj_1",
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });

    const invoice = await client.createInvoice({
      amount: "47.00",
      currency: "usd",
      externalOrderId: "order-product-single",
      products: [
        {
          title: "Studio Pro",
          description: "One-month access",
          quantity: 2,
          unitAmount: "24.50",
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(invoice.invoice_id).toBe("inv_prod_1");
    expect(invoice.payment_url).toBe("https://pay.paymos.io/i/inv_prod_1");
  });

  it("gets, lists, cancels with required reason, and refunds using canonical paths", async () => {
    const calls: Array<{ url: string; method: string; auth: string; body: string | undefined }> =
      [];

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      calls.push({
        url: String(input),
        method: String(init?.method),
        auth: headers.Authorization ?? "",
        body: init?.body ? String(init.body) : undefined,
      });

      if (String(input).endsWith("/v1/refunds")) {
        return new Response(
          JSON.stringify({
            withdrawal_id: "wdr_ref_1",
            invoice_id: "inv_74BPZFhr9qy9Uz2fbRkdJX",
            type: "refund",
            project_id: "prj_1",
            mode: "full",
            amount: "10.00",
            currency: "USDT",
            network: "TRC20",
            status: "created",
            first_sender: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
            created_at: 1700000000,
          }),
          { status: 201 },
        );
      }

      if (String(input).includes("/v1/invoices?")) {
        return new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200 });
      }

      return new Response(
        JSON.stringify({
          invoice_id: "inv_74BPZFhr9qy9Uz2fbRkdJX",
          project_id: "prj_1",
          status: "cancelled",
          is_final: true,
          is_test: true,
          payment_url: "https://pay.paymos.io/i/inv_74BPZFhr9qy9Uz2fbRkdJX",
          order: { external_id: "ord_1", amount: "10.00", currency: "USD" },
          created_at: 1700000000,
          updated_at: 1700000000,
        }),
        { status: 200 },
      );
    });

    const client = new PaymosClient({
      apiKey: "pk_test_key",
      apiSecret: "sk_test_secret",
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });

    await client.getInvoice("inv_74BPZFhr9qy9Uz2fbRkdJX");
    await client.listInvoices({
      limit: 50,
      project_id: "prj/a",
      status: ["paid_over", "paid"],
    });
    await client.cancelInvoice("inv_74BPZFhr9qy9Uz2fbRkdJX", "customer_cancelled");
    const refund = await client.createRefund({
      invoiceId: "inv_74BPZFhr9qy9Uz2fbRkdJX",
      mode: "full",
      externalOrderId: "refund-order-1",
    });

    expect(calls[0]).toMatchObject({
      url: "https://api.paymos.io/v1/invoices/inv_74BPZFhr9qy9Uz2fbRkdJX",
      method: "GET",
      body: undefined,
    });
    expect(calls[1]).toMatchObject({
      url: "https://api.paymos.io/v1/invoices?limit=50&project_id=prj%2Fa&status=paid&status=paid_over",
      method: "GET",
      auth: "HMAC-SHA256 pk_test_key:O8M5GGSzzJAgj5w1jDViIWS4njJvohvnZi7+twuG+e0=",
    });
    expect(calls[2]).toMatchObject({
      url: "https://api.paymos.io/v1/invoices/inv_74BPZFhr9qy9Uz2fbRkdJX/cancel",
      method: "POST",
      body: JSON.stringify({ reason: "customer_cancelled" }),
    });
    expect(calls[3]).toMatchObject({
      url: "https://api.paymos.io/v1/refunds",
      method: "POST",
      body: JSON.stringify({
        invoice_id: "inv_74BPZFhr9qy9Uz2fbRkdJX",
        mode: "full",
        external_order_id: "refund-order-1",
      }),
    });
    expect(refund.withdrawal_id).toBe("wdr_ref_1");

    await expect(
      client.cancelInvoice("inv_74BPZFhr9qy9Uz2fbRkdJX", "   "),
    ).rejects.toThrowError(PaymosConfigurationError);
    await expect(
      client.cancelInvoice("inv_74BPZFhr9qy9Uz2fbRkdJX", "x".repeat(501)),
    ).rejects.toThrowError(PaymosConfigurationError);
  });

  it("parses RFC 7807 Problem Details errors into PaymosApiError", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          type: "about:blank",
          title: "Conflict",
          status: 409,
          detail: "Conflict.",
          code: "conflict",
          field: "client_request_id",
        }),
        { status: 409 },
      ),
    );

    const client = new PaymosClient({
      apiKey: "pk_test_key",
      apiSecret: "sk_test_secret",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.getInvoice("inv_conflict")).rejects.toMatchObject({
      name: "PaymosApiError",
      status: 409,
      code: "conflict",
      field: "client_request_id",
    } satisfies Partial<PaymosApiError>);
  });
});

describe("Strapi v5 plugin config, routes, service, and controller", () => {
  it("exports Strapi v5 server plugin lifecycle and registries", () => {
    expect(typeof plugin.register).toBe("function");
    expect(typeof plugin.bootstrap).toBe("function");
    expect(typeof plugin.config.default).toBe("function");
    expect(typeof plugin.config.validator).toBe("function");
    expect(typeof plugin.services.paymos).toBe("function");
    expect(typeof plugin.controllers.paymos).toBe("function");
    expect(plugin.routes["content-api"]?.type).toBe("content-api");
  });

  it("defaults baseUrl to https://api.paymos.io and validates strictly", () => {
    const envMap: Record<string, string> = {
      PAYMOS_API_KEY: "pk_test_123",
      PAYMOS_API_SECRET: "sk_test_456",
      PAYMOS_PROJECT_ID: "prj_abc",
      PAYMOS_WEBHOOK_SECRET: "whsec_xyz",
    };
    const cfg = createDefaultConfig({
      env: (key, fallback = "") => envMap[key] ?? fallback,
    });

    expect(cfg.baseUrl).toBe("https://api.paymos.io");
    expect(cfg.apiKey).toBe("pk_test_123");
    expect(() => validateConfig(cfg)).not.toThrow();

    expect(() =>
      validateConfig({ ...cfg, apiKey: "invalid_key_prefix" }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({ ...cfg, apiSecret: "" }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({ ...cfg, baseUrl: "http://api.paymos.io" }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({ ...cfg, baseUrl: "https://api.paymos.io/v1" }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({ ...cfg, webhookToleranceSeconds: -1 }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({ ...cfg, defaultNetwork: 123 as unknown as string }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({ ...cfg, customerFeePercent: -1 }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({ ...cfg, customerFeePercent: 101 }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({ ...cfg, customerFeePercent: Number.NaN }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({ ...cfg, allowClientIdOverride: "true" as unknown as boolean }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({ ...cfg, allowCrossUserInvoiceAccess: 1 as unknown as boolean }),
    ).toThrowError(PaymosConfigurationError);

    expect(() =>
      validateConfig({
        ...cfg,
        defaultNetwork: "TRC20",
        customerFeePercent: 50,
        allowClientIdOverride: false,
        allowCrossUserInvoiceAccess: false,
      }),
    ).not.toThrow();
  });

  it("configures content-api routes with auth: false ONLY on POST /webhook", () => {
    const contentRoutes = plugin.routes["content-api"]?.routes ?? [];
    expect(contentRoutes).toHaveLength(3);

    const createRoute = contentRoutes.find(
      (r) => r.method === "POST" && r.path === "/invoices",
    );
    const getRoute = contentRoutes.find(
      (r) => r.method === "GET" && r.path === "/invoices/:id",
    );
    const webhookRoute = contentRoutes.find(
      (r) => r.method === "POST" && r.path === "/webhook",
    );

    expect(createRoute?.handler).toBe("paymos.createInvoice");
    expect(createRoute?.config.auth).not.toBe(false);

    expect(getRoute?.handler).toBe("paymos.getInvoice");
    expect(getRoute?.config.auth).not.toBe(false);

    expect(webhookRoute?.handler).toBe("paymos.webhook");
    expect(webhookRoute?.config.auth).toBe(false);
  });

  it("controller.createInvoice and controller.getInvoice call Paymos via mock fetch", async () => {
    let sentCreatePayload: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/v1/invoices")) {
        sentCreatePayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            invoice_id: "inv_strapi_1",
            project_id: "prj_1",
            status: "awaiting_client",
            is_final: false,
            is_test: true,
            payment_url: "https://pay.paymos.io/i/inv_strapi_1",
            order: {
              external_id: "u_user-1_strapi-ord-1",
              client_id: "user-1",
              amount: "25.00",
              currency: "USD",
            },
            created_at: 1700000000,
            updated_at: 1700000000,
          }),
          { status: 201 },
        );
      }
      return new Response(
        JSON.stringify({
          invoice_id: "inv_strapi_1",
          project_id: "prj_1",
          status: "paid",
          is_final: true,
          is_test: true,
          payment_url: "https://pay.paymos.io/i/inv_strapi_1",
          order: {
            external_id: "u_user-1_strapi-ord-1",
            client_id: "user-1",
            amount: "25.00",
            currency: "USD",
          },
          created_at: 1700000000,
          updated_at: 1700000005,
        }),
        { status: 200 },
      );
    });

    const { strapi } = createMockStrapi({
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const controller = strapi.plugin("paymos").controller<ReturnType<typeof createPaymosController>>("paymos");

    const createCtx = createMockCtx({
      state: { user: { id: "user-1" } },
      request: {
        body: { amount: "25.00", currency: "usd", externalOrderId: "strapi-ord-1" },
      },
    });
    await controller.createInvoice(createCtx);
    expect(createCtx.getResult().status).toBe(201);
    expect((createCtx.getResult().body as { invoice_id: string }).invoice_id).toBe("inv_strapi_1");
    expect(sentCreatePayload).toMatchObject({
      project_id: "prj_1",
      amount: "25.00",
      currency: "USD",
      external_order_id: "u_user-1_strapi-ord-1",
      client_id: "user-1",
    });

    const getCtx = createMockCtx({
      state: { user: { id: "user-1" } },
      params: { id: "inv_strapi_1" },
    });
    await controller.getInvoice(getCtx);
    expect(getCtx.getResult().status).toBe(200);
    expect((getCtx.getResult().body as { status: string }).status).toBe("paid");
  });

  it("controller preserves HTTP 502 RFC 9457 ProblemDetails on upstream 5xx without leaking upstream message", async () => {
    const canary = "CANARY_UPSTREAM_503_DETAIL_DO_NOT_LEAK";
    const upstreamCodeCanary = "upstream_maintenance_canary_503";
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          type: "about:blank",
          title: "Service Unavailable",
          status: 503,
          detail: canary,
          code: upstreamCodeCanary,
        }),
        { status: 503 },
      ),
    );

    const { strapi, logs } = createMockStrapi({
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const controller = strapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");

    const ctx = createMockCtx({
      state: { user: { id: "user-1" } },
      params: { id: "inv_503" },
    });

    await controller.getInvoice(ctx);
    const problem = expectProblemResponse(ctx, {
      status: 502,
      title: "Bad Gateway",
      code: "upstream_error",
      forbiddenCanaries: [canary, upstreamCodeCanary],
    });
    expect(problem.detail).toBe("Paymos upstream service is currently unavailable.");
    expect(logs.error.length).toBeGreaterThan(0);
  });

  it("controller.createInvoice returns HTTP 400 RFC 9457 ProblemDetails for malformed payloads", async () => {
    const fetchMock = vi.fn();
    const { strapi } = createMockStrapi({
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const controller = strapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");
    const authState = { user: { id: "user-1" } };

    const nonObjectCtx = createMockCtx({ state: authState, request: { body: ["bad"] } });
    await controller.createInvoice(nonObjectCtx);
    expectProblemResponse(nonObjectCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_request",
    });

    const missingAmountCtx = createMockCtx({ state: authState, request: { body: { currency: "USD" } } });
    await controller.createInvoice(missingAmountCtx);
    expectProblemResponse(missingAmountCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_amount",
    });

    const badCurrencyCtx = createMockCtx({
      state: authState,
      request: { body: { amount: "25.00", currency: 123 } },
    });
    await controller.createInvoice(badCurrencyCtx);
    expectProblemResponse(badCurrencyCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_currency",
    });

    const nullItemCtx = createMockCtx({
      state: authState,
      request: {
        body: {
          amount: "25.00",
          currency: "USD",
          externalOrderId: "ord-bad-1",
          products: [null],
        },
      },
    });
    await controller.createInvoice(nullItemCtx);
    expectProblemResponse(nullItemCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_products",
    });

    const nonStringUnitAmountCtx = createMockCtx({
      state: authState,
      request: {
        body: {
          amount: "25.00",
          currency: "USD",
          externalOrderId: "ord-bad-2",
          products: [{ title: "Item", quantity: 1, unit_amount: 25 }],
        },
      },
    });
    await controller.createInvoice(nonStringUnitAmountCtx);
    expectProblemResponse(nonStringUnitAmountCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_products",
    });

    const badQuantityCtx = createMockCtx({
      state: authState,
      request: {
        body: {
          amount: "25.00",
          currency: "USD",
          externalOrderId: "ord-bad-3",
          products: [{ title: "Item", quantity: 0, unit_amount: "25.00" }],
        },
      },
    });
    await controller.createInvoice(badQuantityCtx);
    expectProblemResponse(badQuantityCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_products",
    });

    const nonArrayProductsCtx = createMockCtx({
      state: authState,
      request: {
        body: {
          amount: "25.00",
          currency: "USD",
          externalOrderId: "ord-bad-4",
          products: "not-an-array",
        },
      },
    });
    await controller.createInvoice(nonArrayProductsCtx);
    expectProblemResponse(nonArrayProductsCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_products",
    });

    const badDescriptionCtx = createMockCtx({
      state: authState,
      request: {
        body: {
          amount: "25.00",
          currency: "USD",
          externalOrderId: "ord-bad-5",
          products: [{ title: "Item", quantity: 1, unit_amount: "25.00", description: 99 }],
        },
      },
    });
    await controller.createInvoice(badDescriptionCtx);
    expectProblemResponse(badDescriptionCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_products",
    });

    const missingIdCtx = createMockCtx({ state: authState, params: { id: "   " } });
    await controller.getInvoice(missingIdCtx);
    expectProblemResponse(missingIdCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_invoice_id",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps upstream PaymosApiError statuses to RFC 9457 ProblemDetails and never leaks error.message or secrets", async () => {
    const cases: Array<{
      upstreamStatus: number;
      expectedStatus: number;
      expectedTitle: string;
      expectedCode: string;
    }> = [
      { upstreamStatus: 400, expectedStatus: 400, expectedTitle: "Bad Request", expectedCode: "upstream_bad_request" },
      { upstreamStatus: 401, expectedStatus: 401, expectedTitle: "Unauthorized", expectedCode: "upstream_unauthorized" },
      { upstreamStatus: 403, expectedStatus: 403, expectedTitle: "Forbidden", expectedCode: "upstream_forbidden" },
      { upstreamStatus: 404, expectedStatus: 404, expectedTitle: "Not Found", expectedCode: "upstream_not_found" },
      { upstreamStatus: 409, expectedStatus: 409, expectedTitle: "Conflict", expectedCode: "upstream_conflict" },
      { upstreamStatus: 422, expectedStatus: 422, expectedTitle: "Unprocessable Entity", expectedCode: "upstream_unprocessable_entity" },
      { upstreamStatus: 429, expectedStatus: 429, expectedTitle: "Too Many Requests", expectedCode: "upstream_rate_limited" },
      { upstreamStatus: 500, expectedStatus: 502, expectedTitle: "Bad Gateway", expectedCode: "upstream_error" },
    ];

    for (const tc of cases) {
      const canary = `CANARY_API_LEAK_${tc.upstreamStatus}`;
      const secretCanary = `sk_live_secretCanary${tc.upstreamStatus}`;
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            type: "about:blank",
            title: "Upstream Failure",
            status: tc.upstreamStatus,
            detail: `${canary} ${secretCanary}`,
            code: "internal_upstream_code",
            field: "internal_field",
          }),
          { status: tc.upstreamStatus },
        ),
      );

      const { strapi, logs } = createMockStrapi({
        fetchImpl: fetchMock as unknown as typeof fetch,
        clock: () => 1700000000 * 1000,
      });
      const controller = strapi
        .plugin("paymos")
        .controller<ReturnType<typeof createPaymosController>>("paymos");

      const ctx = createMockCtx({
        state: { user: { id: "user-1" } },
        params: { id: "inv_test" },
      });
      await controller.getInvoice(ctx);

      expectProblemResponse(ctx, {
        status: tc.expectedStatus,
        title: tc.expectedTitle,
        code: tc.expectedCode,
        forbiddenCanaries: [canary, secretCanary, "internal_upstream_code", "internal_field"],
      });

      const loggedText = logs.error.map((args) => args.join(" ")).join("\n");
      expect(loggedText).not.toContain(secretCanary);
      expect(loggedText).toContain("[REDACTED_KEY]");
    }
  });

  it("never leaks canary messages from PaymosConfigurationError, PaymosApiError, PaymosWebhookError, transport errors, or unexpected errors", async () => {
    const configCanary = "CANARY_CONFIG_ERROR_MSG pk_live_leak123 sk_live_leak456";
    const apiCanary = "CANARY_API_ERROR_MSG whsec_leak789";
    const webhookSecretCanary = "CANARY_WEBHOOK_SECRET_ERR whsec_secret000";
    const webhookSigCanary = "CANARY_WEBHOOK_SIG_ERR";
    const webhookPayloadCanary = "CANARY_WEBHOOK_PAYLOAD_ERR";
    const unexpectedCanary = "CANARY_UNEXPECTED_THROW_MSG";

    const createCustomStrapi = (serviceOverrides: Partial<ReturnType<typeof createPaymosService>>) => {
      const { strapi, logs } = createMockStrapi();
      const baseService = strapi.plugin("paymos").service<ReturnType<typeof createPaymosService>>("paymos");
      const customService = { ...baseService, ...serviceOverrides };
      const wrappedStrapi: StrapiInstance = {
        ...strapi,
        plugin(name: string) {
          const handle = strapi.plugin(name);
          return {
            ...handle,
            service: <T = unknown>() => customService as unknown as T,
          };
        },
      };
      return {
        controller: createPaymosController({ strapi: wrappedStrapi }),
        logs,
      };
    };

    // 1. PaymosConfigurationError -> 500 configuration_error
    {
      const { controller, logs } = createCustomStrapi({
        createInvoice: vi.fn(async () => {
          throw new PaymosConfigurationError(configCanary);
        }),
      });
      const ctx = createMockCtx({
        state: { user: { id: "user-1" } },
        request: { body: { amount: "10.00", currency: "USD" } },
      });
      await controller.createInvoice(ctx);
      expectProblemResponse(ctx, {
        status: 500,
        title: "Internal Server Error",
        code: "configuration_error",
        forbiddenCanaries: ["CANARY_CONFIG_ERROR_MSG", "pk_live_leak123", "sk_live_leak456"],
      });
      const logged = logs.error.map((args) => args.join(" ")).join("\n");
      expect(logged).not.toContain("pk_live_leak123");
      expect(logged).not.toContain("sk_live_leak456");
    }

    // 2. PaymosApiError -> mapped status + no canary leak
    {
      const { controller, logs } = createCustomStrapi({
        getInvoice: vi.fn(async () => {
          throw new PaymosApiError(409, apiCanary, JSON.stringify({ detail: apiCanary }));
        }),
      });
      const ctx = createMockCtx({
        state: { user: { id: "user-1" } },
        params: { id: "inv_canary" },
      });
      await controller.getInvoice(ctx);
      expectProblemResponse(ctx, {
        status: 409,
        title: "Conflict",
        code: "upstream_conflict",
        forbiddenCanaries: ["CANARY_API_ERROR_MSG", "whsec_leak789"],
      });
      const logged = logs.error.map((args) => args.join(" ")).join("\n");
      expect(logged).not.toContain("whsec_leak789");
      expect(logged).toContain("[REDACTED_SECRET]");
    }

    // 3. Unexpected non-Paymos Error -> 500 internal_error + no canary leak
    {
      const { controller, logs } = createCustomStrapi({
        getInvoice: vi.fn(async () => {
          throw new Error(unexpectedCanary);
        }),
      });
      const ctx = createMockCtx({
        state: { user: { id: "user-1" } },
        params: { id: "inv_boom" },
      });
      await controller.getInvoice(ctx);
      expectProblemResponse(ctx, {
        status: 500,
        title: "Internal Server Error",
        code: "internal_error",
        forbiddenCanaries: [unexpectedCanary],
      });
      expect(logs.error.length).toBeGreaterThan(0);
    }

    // 4. Transport/network PaymosError -> 502 upstream_error + no canary leak
    {
      const netCanary = "CANARY_ECONNREFUSED_10_0_0_1";
      const fetchMock = vi.fn(async () => {
        throw new Error(netCanary);
      });
      const { strapi, logs } = createMockStrapi({
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      const controller = strapi
        .plugin("paymos")
        .controller<ReturnType<typeof createPaymosController>>("paymos");
      const ctx = createMockCtx({
        state: { user: { id: "user-1" } },
        params: { id: "inv_net" },
      });
      await controller.getInvoice(ctx);
      expectProblemResponse(ctx, {
        status: 502,
        title: "Bad Gateway",
        code: "upstream_error",
        forbiddenCanaries: [netCanary],
      });
      expect(logs.error.length).toBeGreaterThan(0);
    }

    // 5. PaymosWebhookError canaries for missing_secret (uniform 401), signature_mismatch (401), invalid_payload (400)
    for (const tc of [
      {
        reason: "missing_secret" as const,
        message: webhookSecretCanary,
        status: 401,
        title: "Unauthorized",
        code: "invalid_signature",
        detail: "Invalid Paymos webhook signature.",
        expectErrorLog: true,
      },
      {
        reason: "signature_mismatch" as const,
        message: webhookSigCanary,
        status: 401,
        title: "Unauthorized",
        code: "invalid_signature",
        detail: "Invalid Paymos webhook signature.",
        expectErrorLog: false,
      },
      {
        reason: "invalid_payload" as const,
        message: webhookPayloadCanary,
        status: 400,
        title: "Bad Request",
        code: "invalid_payload",
        detail: "Invalid Paymos webhook payload.",
        expectErrorLog: false,
      },
    ]) {
      const { controller, logs } = createCustomStrapi({
        verifyWebhook: vi.fn(() => {
          throw new PaymosWebhookError(tc.reason, tc.message);
        }),
      });
      const rawBody = '{"event_id":"evt_1"}';
      const bodyWithRaw = Object.assign(JSON.parse(rawBody), { [UNPARSED_BODY_SYMBOL]: rawBody });
      const ctx = createMockCtx({
        request: {
          body: bodyWithRaw,
          headers: { "X-Webhook-Signature": "t=1700000000,v1=deadbeef" },
        },
      });
      await controller.webhook(ctx);
      const problem = expectProblemResponse(ctx, {
        status: tc.status,
        title: tc.title,
        code: tc.code,
        forbiddenCanaries: [tc.message, "whsec_secret000", "configuration_error"],
      });
      expect(problem.detail).toBe(tc.detail);
      if (tc.expectErrorLog) {
        const logged = logs.error.map((args) => args.join(" ")).join("\n");
        expect(logged).toContain("missing_secret");
        expect(logged).not.toContain("whsec_secret000");
        expect(logged).toContain("[REDACTED_SECRET]");
      }
    }

    // 5b. PaymosConfigurationError on public webhook returns uniform 401 invalid_signature (no 500 config oracle)
    {
      const webhookConfigCanary = "CANARY_WEBHOOK_CFG_LEAK sk_live_whcfg123";
      const { controller, logs } = createCustomStrapi({
        verifyWebhook: vi.fn(() => {
          throw new PaymosConfigurationError(webhookConfigCanary);
        }),
      });
      const rawBody = '{"event_id":"evt_1"}';
      const bodyWithRaw = Object.assign(JSON.parse(rawBody), { [UNPARSED_BODY_SYMBOL]: rawBody });
      const ctx = createMockCtx({
        request: {
          body: bodyWithRaw,
          headers: { "X-Webhook-Signature": "t=1700000000,v1=deadbeef" },
        },
      });
      await controller.webhook(ctx);
      const problem = expectProblemResponse(ctx, {
        status: 401,
        title: "Unauthorized",
        code: "invalid_signature",
        forbiddenCanaries: [webhookConfigCanary, "sk_live_whcfg123", "configuration_error"],
      });
      expect(problem.detail).toBe("Invalid Paymos webhook signature.");
      const logged = logs.error.map((args) => args.join(" ")).join("\n");
      expect(logged).toContain("configuration error");
      expect(logged).not.toContain("sk_live_whcfg123");
      expect(logged).toContain("[REDACTED_KEY]");
    }

    // 6. Error thrown inside onWebhookEvent callback -> 500 internal_error + no canary leak
    {
      const callbackCanary = "CANARY_WEBHOOK_HANDLER_DB_CRASH whsec_cb999";
      const { strapi, logs } = createMockStrapi({
        webhookSecret: "whsec_test_secret",
        clock: () => 1700000000 * 1000,
        onWebhookEvent: async () => {
          throw new Error(callbackCanary);
        },
      });
      const controller = strapi
        .plugin("paymos")
        .controller<ReturnType<typeof createPaymosController>>("paymos");
      const rawBody =
        '{"event_id":"evt_123","event_type":"invoice.paid","version":1,"occurred_at":1700000000,"data":{"invoice_id":"inv_123","is_test":true}}';
      const withRaw = Object.assign(JSON.parse(rawBody), { [UNPARSED_BODY_SYMBOL]: rawBody });
      const ctx = createMockCtx({
        request: {
          body: withRaw,
          headers: {
            "X-Webhook-Signature": signWebhook("whsec_test_secret", rawBody, 1700000000),
          },
        },
      });
      await controller.webhook(ctx);
      expectProblemResponse(ctx, {
        status: 500,
        title: "Internal Server Error",
        code: "internal_error",
        forbiddenCanaries: ["CANARY_WEBHOOK_HANDLER_DB_CRASH", "whsec_cb999"],
      });
      const logged = logs.error.map((args) => args.join(" ")).join("\n");
      expect(logged).not.toContain("whsec_cb999");
      expect(logged).toContain("[REDACTED_SECRET]");
    }
  });

  it("controller.webhook verifies raw body via Symbol.for('unparsedBody') and invokes onWebhookEvent", async () => {
    const onWebhookEvent = vi.fn();
    const { strapi } = createMockStrapi({
      webhookSecret: "whsec_test_secret",
      clock: () => 1700000000 * 1000,
      onWebhookEvent,
    });
    const controller = strapi.plugin("paymos").controller<ReturnType<typeof createPaymosController>>("paymos");

    const rawBody =
      '{"event_id":"evt_123","event_type":"invoice.paid","version":1,"occurred_at":1700000000,"data":{"invoice_id":"inv_123","is_test":true}}';
    const parsedWithSymbol: Record<PropertyKey, unknown> = JSON.parse(rawBody);
    parsedWithSymbol[UNPARSED_BODY_SYMBOL] = rawBody;
    const validDualHeader = signWebhook("whsec_test_secret", rawBody, 1700000000).replace(
      "t=1700000000,v1=",
      "t=1700000000,v1=ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff,v1=",
    );

    const ctx = createMockCtx({
      request: {
        body: parsedWithSymbol,
        headers: {
          "X-Webhook-Signature": validDualHeader,
        },
      },
    });

    await controller.webhook(ctx);
    expect(ctx.getResult().status).toBe(200);
    expect(ctx.getResult().body).toEqual({
      received: true,
      verified: true,
      event_id: "evt_123",
      event_type: "invoice.paid",
    });
    expect(onWebhookEvent).toHaveBeenCalledTimes(1);
    expect(onWebhookEvent.mock.calls[0]?.[0]).toMatchObject({
      event_id: "evt_123",
      event_type: "invoice.paid",
    });
  });

  it("controller.webhook rejects missing unparsedBody without leaking middleware details, and returns uniform 401 invalid_signature across auth/config failures", async () => {
    const { strapi, logs } = createMockStrapi({
      webhookSecret: "whsec_test_secret",
      clock: () => 1700000000 * 1000,
    });
    const controller = strapi.plugin("paymos").controller<ReturnType<typeof createPaymosController>>("paymos");

    const rawBody =
      '{"event_id":"evt_123","event_type":"invoice.paid","version":1,"occurred_at":1700000000,"data":{"invoice_id":"inv_123"}}';
    const validSig =
      "t=1700000000,v1=8f62822925c2d12af1b822edcc1e9392ce064c20d003cbbc11f131485348005b";
    const expectedUniform401: PaymosProblemResponse = {
      type: `${PROBLEM_TYPE_BASE}#invalid_signature`,
      title: "Unauthorized",
      status: 401,
      detail: "Invalid Paymos webhook signature.",
      code: "invalid_signature",
    };

    // 1. Missing Symbol.for('unparsedBody') -> 400 invalid_payload (no strapi::body / includeUnparsed leak)
    const noRawCtx = createMockCtx({
      request: {
        body: JSON.parse(rawBody),
        headers: { "X-Webhook-Signature": validSig },
      },
    });
    await controller.webhook(noRawCtx);
    const missingRawProblem = expectProblemResponse(noRawCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_payload",
      forbiddenCanaries: ["strapi::body", "includeUnparsed", "unparsed"],
    });
    expect(missingRawProblem.detail).toBe("Raw request body is required.");
    expect(logs.error.map((args) => args.join(" ")).join("\n")).toContain("strapi::body");
    expect(logs.error.map((args) => args.join(" ")).join("\n")).toContain("includeUnparsed");

    // 2. Missing X-Webhook-Signature header -> uniform 401 invalid_signature
    const withRaw = Object.assign(JSON.parse(rawBody), { [UNPARSED_BODY_SYMBOL]: rawBody });
    const missingHeaderCtx = createMockCtx({
      request: {
        body: withRaw,
        headers: {},
      },
    });
    await controller.webhook(missingHeaderCtx);
    expect(
      expectProblemResponse(missingHeaderCtx, {
        status: 401,
        title: "Unauthorized",
        code: "invalid_signature",
      }),
    ).toEqual(expectedUniform401);

    // 3. Non-canonical wrong header is never accepted -> uniform 401 invalid_signature
    const wrongHeaderCtx = createMockCtx({
      request: {
        body: withRaw,
        headers: {
          "x-paymos-signature": validSig, // never accept non-canonical header
        },
      },
    });
    await controller.webhook(wrongHeaderCtx);
    expect(
      expectProblemResponse(wrongHeaderCtx, {
        status: 401,
        title: "Unauthorized",
        code: "invalid_signature",
      }),
    ).toEqual(expectedUniform401);

    // 4a. Malformed X-Webhook-Signature header -> uniform 401 invalid_signature
    const malformedHeaderCtx = createMockCtx({
      request: {
        body: withRaw,
        headers: { "X-Webhook-Signature": "not-a-valid-header" },
      },
    });
    await controller.webhook(malformedHeaderCtx);
    expect(
      expectProblemResponse(malformedHeaderCtx, {
        status: 401,
        title: "Unauthorized",
        code: "invalid_signature",
      }),
    ).toEqual(expectedUniform401);

    // 4b. Tampered raw body -> uniform 401 invalid_signature
    const tamperedRaw = rawBody.replace("inv_123", "inv_tampered");
    const tamperedBody = Object.assign(JSON.parse(tamperedRaw), {
      [UNPARSED_BODY_SYMBOL]: tamperedRaw,
    });
    const tamperedCtx = createMockCtx({
      request: {
        body: tamperedBody,
        headers: { "X-Webhook-Signature": validSig },
      },
    });
    await controller.webhook(tamperedCtx);
    expect(
      expectProblemResponse(tamperedCtx, {
        status: 401,
        title: "Unauthorized",
        code: "invalid_signature",
      }),
    ).toEqual(expectedUniform401);

    // 5. Timestamp outside replay window -> uniform 401 invalid_signature
    const { strapi: lateStrapi } = createMockStrapi({
      webhookSecret: "whsec_test_secret",
      clock: () => 1700000500 * 1000,
    });
    const lateController = lateStrapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");
    const staleCtx = createMockCtx({
      request: {
        body: withRaw,
        headers: { "X-Webhook-Signature": validSig },
      },
    });
    await lateController.webhook(staleCtx);
    expect(
      expectProblemResponse(staleCtx, {
        status: 401,
        title: "Unauthorized",
        code: "invalid_signature",
      }),
    ).toEqual(expectedUniform401);

    // 6. Valid signature over invalid JSON payload -> 400 invalid_payload
    const invalidJsonRaw = "{not-valid-json";
    const invalidJsonSig = signWebhook("whsec_test_secret", invalidJsonRaw, 1700000000);
    const invalidPayloadCtx = createMockCtx({
      request: {
        body: invalidJsonRaw,
        headers: { "X-Webhook-Signature": invalidJsonSig },
      },
    });
    await controller.webhook(invalidPayloadCtx);
    expectProblemResponse(invalidPayloadCtx, {
      status: 400,
      title: "Bad Request",
      code: "invalid_payload",
    });

    // 7. Missing webhook secret -> uniform 401 invalid_signature (zero config-presence oracle; logged via strapi.log.error)
    const { strapi: noSecretStrapi, logs: noSecretLogs } = createMockStrapi({
      webhookSecret: "",
      clock: () => 1700000000 * 1000,
    });
    const noSecretController = noSecretStrapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");
    const noSecretCtx = createMockCtx({
      request: {
        body: withRaw,
        headers: { "X-Webhook-Signature": validSig },
      },
    });
    await noSecretController.webhook(noSecretCtx);
    expect(
      expectProblemResponse(noSecretCtx, {
        status: 401,
        title: "Unauthorized",
        code: "invalid_signature",
        forbiddenCanaries: ["configuration_error", "not configured", "secret"],
      }),
    ).toEqual(expectedUniform401);
    expect(noSecretLogs.error.map((args) => args.join(" ")).join("\n")).toContain("missing_secret");

    // 8. Misconfigured plugin config (invalid webhookToleranceSeconds / baseUrl / timeoutMs) -> uniform 401 invalid_signature
    for (const badConfig of [
      { webhookToleranceSeconds: -1 },
      { baseUrl: "http://api.paymos.io" },
      { timeoutMs: 0 },
    ] as Partial<PaymosPluginConfig>[]) {
      const { strapi: badCfgStrapi, logs: badCfgLogs } = createMockStrapi({
        webhookSecret: "whsec_test_secret",
        clock: () => 1700000000 * 1000,
        ...badConfig,
      });
      const badCfgController = badCfgStrapi
        .plugin("paymos")
        .controller<ReturnType<typeof createPaymosController>>("paymos");
      const badCfgCtx = createMockCtx({
        request: {
          body: withRaw,
          headers: { "X-Webhook-Signature": validSig },
        },
      });
      await badCfgController.webhook(badCfgCtx);
      expect(
        expectProblemResponse(badCfgCtx, {
          status: 401,
          title: "Unauthorized",
          code: "invalid_signature",
          forbiddenCanaries: [
            "configuration_error",
            "webhookToleranceSeconds",
            "baseUrl",
            "timeoutMs",
          ],
        }),
      ).toEqual(expectedUniform401);
      expect(badCfgLogs.error.length).toBeGreaterThan(0);
    }
  });

  it("enforces R9-A4-03 whsec_live_/whsec_test_ config parity and HTTP 403 environment_mismatch before dispatch", async () => {
    // 1. validateConfig rejects explicit whsec_live_/whsec_test_ conflicts against apiKey env
    expect(() =>
      validateConfig({
        apiKey: "pk_live_prod",
        apiSecret: "sk_live_prod",
        webhookSecret: "whsec_test_wrong",
      }),
    ).toThrowError(PaymosConfigurationError);
    expect(() =>
      validateConfig({
        apiKey: "pk_test_sb",
        apiSecret: "sk_test_sb",
        webhookSecret: "whsec_live_wrong",
      }),
    ).toThrowError(PaymosConfigurationError);
    expect(() =>
      validateConfig({
        apiKey: "pk_live_prod",
        apiSecret: "sk_live_prod",
        webhookSecret: "whsec_live_ok",
      }),
    ).not.toThrow();

    // 2. Sandbox event delivered to Live config -> HTTP 403 environment_mismatch BEFORE onWebhookEvent
    const onWebhookEvent = vi.fn();
    const liveSecret = "whsec_live_strapi_1";
    const { strapi: liveStrapi } = createMockStrapi({
      apiKey: "pk_live_prod",
      apiSecret: "sk_live_prod",
      webhookSecret: liveSecret,
      clock: () => 1700000000 * 1000,
      onWebhookEvent,
    });
    const liveController = liveStrapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");

    const sandboxRaw = JSON.stringify({
      event_id: "evt_sb_in_live",
      event_type: "invoice.paid",
      version: 1,
      occurred_at: 1700000000,
      data: { invoice_id: "inv_1", is_test: true },
    });
    const sbCtx = createMockCtx({
      request: {
        body: Object.assign(JSON.parse(sandboxRaw), { [UNPARSED_BODY_SYMBOL]: sandboxRaw }),
        headers: { "X-Webhook-Signature": signWebhook(liveSecret, sandboxRaw, 1700000000) },
      },
    });
    await liveController.webhook(sbCtx);
    expectProblemResponse(sbCtx, {
      status: 403,
      title: "Forbidden",
      code: "environment_mismatch",
    });
    expect(onWebhookEvent).not.toHaveBeenCalled();

    // 3. Missing or non-boolean data.is_test -> HTTP 403 environment_mismatch
    for (const badData of [
      { invoice_id: "inv_missing" },
      { invoice_id: "inv_str", is_test: "false" },
      { invoice_id: "inv_zero", is_test: 0 },
      { invoice_id: "inv_null", is_test: null },
    ]) {
      const badRaw = JSON.stringify({
        event_id: "evt_bad_is_test",
        event_type: "invoice.paid",
        version: 1,
        occurred_at: 1700000000,
        data: badData,
      });
      const badCtx = createMockCtx({
        request: {
          body: Object.assign(JSON.parse(badRaw), { [UNPARSED_BODY_SYMBOL]: badRaw }),
          headers: { "X-Webhook-Signature": signWebhook(liveSecret, badRaw, 1700000000) },
        },
      });
      await liveController.webhook(badCtx);
      expectProblemResponse(badCtx, {
        status: 403,
        title: "Forbidden",
        code: "environment_mismatch",
      });
    }
    expect(onWebhookEvent).not.toHaveBeenCalled();

    // 4. Conflicting apiKey=pk_live_ + webhookSecret=whsec_test_ -> HTTP 403 environment_mismatch
    const testSecret = "whsec_test_strapi_conflict";
    const { strapi: conflictStrapi } = createMockStrapi({
      apiKey: "pk_live_prod",
      apiSecret: "sk_live_prod",
      webhookSecret: testSecret,
      clock: () => 1700000000 * 1000,
      onWebhookEvent,
    });
    const conflictController = conflictStrapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");
    const liveRaw = JSON.stringify({
      event_id: "evt_live_ok",
      event_type: "invoice.paid",
      version: 1,
      occurred_at: 1700000000,
      data: { invoice_id: "inv_live_1", is_test: false },
    });
    const conflictCtx = createMockCtx({
      request: {
        body: Object.assign(JSON.parse(liveRaw), { [UNPARSED_BODY_SYMBOL]: liveRaw }),
        headers: { "X-Webhook-Signature": signWebhook(testSecret, liveRaw, 1700000000) },
      },
    });
    await conflictController.webhook(conflictCtx);
    expectProblemResponse(conflictCtx, {
      status: 403,
      title: "Forbidden",
      code: "environment_mismatch",
    });
    expect(onWebhookEvent).not.toHaveBeenCalled();

    // 5. Matching Live event passes cleanly -> HTTP 200 and dispatches onWebhookEvent
    const liveOkCtx = createMockCtx({
      request: {
        body: Object.assign(JSON.parse(liveRaw), { [UNPARSED_BODY_SYMBOL]: liveRaw }),
        headers: { "X-Webhook-Signature": signWebhook(liveSecret, liveRaw, 1700000000) },
      },
    });
    await liveController.webhook(liveOkCtx);
    expect(liveOkCtx.getResult().status).toBe(200);
    expect(onWebhookEvent).toHaveBeenCalledTimes(1);
  });

  it("refuses HTTP 3xx and opaqueredirect responses with redirect:'manual' (R9-A4-04)", async () => {
    for (const status of [301, 302, 307, 308]) {
      let bodyRead = false;
      const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        expect(init?.redirect).toBe("manual");
        return {
          type: "basic",
          status,
          ok: false,
          headers: new Headers({ location: "https://evil.example/steal" }),
          body: { cancel: vi.fn(async () => undefined) },
          text: async () => {
            bodyRead = true;
            return "";
          },
        } as unknown as Response;
      });
      const client = new PaymosClient({
        apiKey: "pk_test_key",
        apiSecret: "sk_test_secret",
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      await expect(client.getInvoice("inv_redir")).rejects.toThrowError(PaymosError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(bodyRead).toBe(false);
    }

    let opaqueBodyRead = false;
    const opaqueFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return {
        type: "opaqueredirect",
        status: 0,
        ok: false,
        headers: new Headers(),
        body: { cancel: vi.fn(async () => undefined) },
        text: async () => {
          opaqueBodyRead = true;
          return "";
        },
      } as unknown as Response;
    });
    const opaqueClient = new PaymosClient({
      apiKey: "pk_test_key",
      apiSecret: "sk_test_secret",
      fetchImpl: opaqueFetch as unknown as typeof fetch,
    });
    await expect(opaqueClient.getInvoice("inv_opaque")).rejects.toThrowError(PaymosError);
    expect(opaqueBodyRead).toBe(false);
  });

  it("rejects '.' and '..' dot-segments in resource IDs and GET /invoices/:id while keeping encodePathSegment('a/b') === 'a%2Fb' (R9-A4-05)", async () => {
    expect(encodePathSegment("a/b")).toBe("a%2Fb");

    const fetchMock = vi.fn();
    const client = new PaymosClient({
      apiKey: "pk_test_key",
      apiSecret: "sk_test_secret",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    for (const dotId of [".", "..", " . ", " .. "]) {
      await expect(client.getInvoice(dotId)).rejects.toThrowError(PaymosConfigurationError);
      await expect(client.cancelInvoice(dotId, "customer requested")).rejects.toThrowError(
        PaymosConfigurationError,
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();

    const { strapi } = createMockStrapi({ fetchImpl: fetchMock as unknown as typeof fetch });
    const controller = strapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");

    for (const dotId of [".", ".."]) {
      const ctx = createMockCtx({
        state: { user: { id: "user-1" } },
        params: { id: dotId },
      });
      await controller.getInvoice(ctx);
      expectProblemResponse(ctx, {
        status: 400,
        title: "Bad Request",
        code: "invalid_invoice_id",
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects anonymous requests to createInvoice and getInvoice with 401 authentication_required without hitting Paymos API", async () => {
    const fetchMock = vi.fn();
    const { strapi } = createMockStrapi({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const controller = strapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");

    const anonymousStates: Array<StrapiRequestContext["state"]> = [
      undefined,
      {},
      { user: null },
      { user: {} },
      { user: { id: "" } },
      { user: { id: "   " } },
      { user: { id: Number.NaN } },
      { auth: { strategy: { name: "api-token" }, credentials: { id: 99, isAdmin: false } } },
    ];

    for (const state of anonymousStates) {
      const createCtx = createMockCtx({
        state,
        request: { body: { amount: "20.00", currency: "USD" } },
      });
      await controller.createInvoice(createCtx);
      expectProblemResponse(createCtx, {
        status: 401,
        title: "Unauthorized",
        code: "authentication_required",
      });

      const getCtx = createMockCtx({
        state,
        params: { id: "inv_1" },
      });
      await controller.getInvoice(getCtx);
      expectProblemResponse(getCtx, {
        status: 401,
        title: "Unauthorized",
        code: "authentication_required",
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces invoice ownership on getInvoice (403 IDOR, owner 200, admin 200, opt-in allowCrossUserInvoiceAccess)", async () => {
    const invoiceById: Record<string, Record<string, unknown>> = {
      inv_user_b: {
        invoice_id: "inv_user_b",
        project_id: "prj_1",
        status: "paid",
        is_final: true,
        is_test: true,
        payment_url: "https://pay.paymos.io/i/inv_user_b",
        order: { external_id: "u_42_ord1", client_id: "42", amount: "50.00", currency: "USD" },
        created_at: 1700000000,
        updated_at: 1700000000,
      },
      inv_unowned: {
        invoice_id: "inv_unowned",
        project_id: "prj_1",
        status: "paid",
        is_final: true,
        is_test: true,
        payment_url: "https://pay.paymos.io/i/inv_unowned",
        order: { external_id: "legacy_ord1", amount: "10.00", currency: "USD" },
        created_at: 1700000000,
        updated_at: 1700000000,
      },
    };

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const id = String(input).split("/").pop() ?? "";
      return new Response(JSON.stringify(invoiceById[id] ?? invoiceById.inv_user_b), {
        status: 200,
      });
    });

    const { strapi } = createMockStrapi({
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const controller = strapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");

    // 1. Non-admin User A (id: 7) reading User B's invoice (client_id: "42") -> 403 forbidden_invoice_access
    const idorCtx = createMockCtx({
      state: { user: { id: 7, role: { type: "authenticated" } } },
      params: { id: "inv_user_b" },
    });
    await controller.getInvoice(idorCtx);
    expectProblemResponse(idorCtx, {
      status: 403,
      title: "Forbidden",
      code: "forbidden_invoice_access",
      forbiddenCanaries: ["inv_user_b", "u_42_ord1"],
    });

    // 2. Non-admin reading unowned invoice (no client_id) -> 403 fail-closed
    const unownedCtx = createMockCtx({
      state: { user: { id: 7 } },
      params: { id: "inv_unowned" },
    });
    await controller.getInvoice(unownedCtx);
    expectProblemResponse(unownedCtx, {
      status: 403,
      title: "Forbidden",
      code: "forbidden_invoice_access",
    });

    // 3. Owner with numeric user.id: 42 matching string client_id: "42" -> 200
    const ownerCtx = createMockCtx({
      state: { user: { id: 42 } },
      params: { id: "inv_user_b" },
    });
    await controller.getInvoice(ownerCtx);
    expect(ownerCtx.getResult().status).toBe(200);
    expect((ownerCtx.getResult().body as { invoice_id: string }).invoice_id).toBe("inv_user_b");

    // 4. All Strapi admin contexts can read User B's invoice -> 200
    const adminStates: Array<NonNullable<StrapiRequestContext["state"]>> = [
      { user: { id: 1, isAdmin: true } },
      { auth: { strategy: { name: "admin" } } },
      { auth: { credentials: { id: 1, isAdmin: true } } },
      { user: { id: 9, role: { type: "admin" } } },
      { user: { id: 9, role: { type: "strapi-super-admin" } } },
      { user: { id: 9, role: { code: "strapi-super-admin" } } },
    ];
    for (const adminState of adminStates) {
      const adminCtx = createMockCtx({
        state: adminState,
        params: { id: "inv_user_b" },
      });
      await controller.getInvoice(adminCtx);
      expect(adminCtx.getResult().status).toBe(200);
    }

    // 5. Opt-in allowCrossUserInvoiceAccess: true -> non-admin can read User B's invoice
    const { strapi: optInStrapi } = createMockStrapi({
      allowCrossUserInvoiceAccess: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const optInController = optInStrapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");
    const optInCtx = createMockCtx({
      state: { user: { id: 7 } },
      params: { id: "inv_user_b" },
    });
    await optInController.getInvoice(optInCtx);
    expect(optInCtx.getResult().status).toBe(200);
  });

  it("locks projectId, clientId, customerFeePercent, defaultNetwork, strips fiat network, and scopes externalOrderId for non-admins on createInvoice", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sentBodies.push(parsed);
      return new Response(
        JSON.stringify({
          invoice_id: "inv_locked_1",
          project_id: parsed.project_id,
          status: "awaiting_client",
          is_final: false,
          is_test: true,
          payment_url: "https://pay.paymos.io/i/inv_locked_1",
          order: {
            external_id: parsed.external_order_id,
            client_id: parsed.client_id,
            amount: parsed.amount,
            currency: parsed.currency,
          },
          created_at: 1700000000,
          updated_at: 1700000000,
        }),
        { status: 201 },
      );
    });

    const { strapi } = createMockStrapi({
      projectId: "prj_locked",
      defaultNetwork: "TRC20",
      customerFeePercent: 50,
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const controller = strapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");
    const userState = { user: { id: 42 } };

    // 1. Mismatched projectId / project_id / dual-key smuggling -> 403 forbidden_project_id
    for (const badBody of [
      { amount: "10.00", currency: "USD", projectId: "prj_evil" },
      { amount: "10.00", currency: "USD", project_id: "prj_evil" },
      { amount: "10.00", currency: "USD", projectId: "prj_locked", project_id: "prj_evil" },
    ]) {
      const ctx = createMockCtx({ state: userState, request: { body: badBody } });
      await controller.createInvoice(ctx);
      expectProblemResponse(ctx, {
        status: 403,
        title: "Forbidden",
        code: "forbidden_project_id",
      });
    }

    // 2. Foreign clientId / client_id / dual-key smuggling -> 403 forbidden_client_id
    for (const badBody of [
      { amount: "10.00", currency: "USD", clientId: "99" },
      { amount: "10.00", currency: "USD", client_id: "99" },
      { amount: "10.00", currency: "USD", clientId: "42", client_id: "99" },
    ]) {
      const ctx = createMockCtx({ state: userState, request: { body: badBody } });
      await controller.createInvoice(ctx);
      expectProblemResponse(ctx, {
        status: 403,
        title: "Forbidden",
        code: "forbidden_client_id",
      });
    }

    // 3. Mismatched or nullified customerFeePercent / customer_fee_percent -> 403 forbidden_customer_fee_percent
    for (const badBody of [
      { amount: "10.00", currency: "USD", customerFeePercent: 0 },
      { amount: "10.00", currency: "USD", customer_fee_percent: 100 },
      { amount: "10.00", currency: "USD", customerFeePercent: null },
      { amount: "10.00", currency: "USD", customerFeePercent: 50, customer_fee_percent: 0 },
    ]) {
      const ctx = createMockCtx({ state: userState, request: { body: badBody } });
      await controller.createInvoice(ctx);
      expectProblemResponse(ctx, {
        status: 403,
        title: "Forbidden",
        code: "forbidden_customer_fee_percent",
      });
    }

    // 4. Mismatched network on crypto currency -> 403 forbidden_network
    const badNetCtx = createMockCtx({
      state: userState,
      request: { body: { amount: "10.00", currency: "USDT", network: "ERC20" } },
    });
    await controller.createInvoice(badNetCtx);
    expectProblemResponse(badNetCtx, {
      status: 403,
      title: "Forbidden",
      code: "forbidden_network",
    });

    expect(fetchMock).not.toHaveBeenCalled();

    // 5. Fiat currency strips caller network & configured defaultNetwork, applies locked projectId/clientId/customerFeePercent, scopes externalOrderId
    const fiatCtx = createMockCtx({
      state: userState,
      request: {
        body: {
          amount: "25.00",
          currency: "USD",
          projectId: "prj_locked",
          clientId: "42",
          customerFeePercent: 50,
          network: "ERC20",
          externalOrderId: "order-1",
        },
      },
    });
    await controller.createInvoice(fiatCtx);
    expect(fiatCtx.getResult().status).toBe(201);
    expect(sentBodies.at(-1)).toEqual({
      project_id: "prj_locked",
      amount: "25.00",
      currency: "USD",
      external_order_id: "u_42_order-1",
      client_id: "42",
      customer_fee_percent: 50,
    });

    // 6. Crypto currency receives configured defaultNetwork; already-prefixed externalOrderId is not double-prefixed
    const cryptoCtx = createMockCtx({
      state: userState,
      request: {
        body: {
          amount: "30.00",
          currency: "usdc",
          externalOrderId: "u_42_prefixed",
        },
      },
    });
    await controller.createInvoice(cryptoCtx);
    expect(cryptoCtx.getResult().status).toBe(201);
    expect(sentBodies.at(-1)).toEqual({
      project_id: "prj_locked",
      amount: "30.00",
      currency: "USDC",
      external_order_id: "u_42_prefixed",
      network: "TRC20",
      client_id: "42",
      customer_fee_percent: 50,
    });

    // 7. Long externalOrderId is prefixed and safely truncated to 128 chars; another user's prefix is isolated
    const longCtx = createMockCtx({
      state: userState,
      request: {
        body: {
          amount: "12.00",
          currency: "XAUT",
          network: "trc20",
          externalOrderId: "u_99_" + "a".repeat(140),
        },
      },
    });
    await controller.createInvoice(longCtx);
    expect(longCtx.getResult().status).toBe(201);
    const longSent = sentBodies.at(-1)!;
    expect(String(longSent.external_order_id).startsWith("u_42_u_99_")).toBe(true);
    expect(String(longSent.external_order_id).length).toBe(128);
    expect(longSent.network).toBe("TRC20");

    // 8. Admin can override projectId, clientId, customerFeePercent, network (on crypto), and externalOrderId
    const adminCtx = createMockCtx({
      state: { user: { id: 1, isAdmin: true } },
      request: {
        body: {
          amount: "100.00",
          currency: "USDT",
          projectId: "prj_admin",
          clientId: "customer-99",
          customerFeePercent: 0,
          network: "ERC20",
          externalOrderId: "admin-ord-1",
        },
      },
    });
    await controller.createInvoice(adminCtx);
    expect(adminCtx.getResult().status).toBe(201);
    expect(sentBodies.at(-1)).toEqual({
      project_id: "prj_admin",
      amount: "100.00",
      currency: "USDT",
      external_order_id: "admin-ord-1",
      network: "ERC20",
      client_id: "customer-99",
      customer_fee_percent: 0,
    });

    // 9. When customerFeePercent is unconfigured (undefined), non-admin cannot inject any customerFeePercent
    const { strapi: noFeeStrapi } = createMockStrapi({
      projectId: "prj_locked",
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const noFeeController = noFeeStrapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");
    const injectFeeCtx = createMockCtx({
      state: userState,
      request: { body: { amount: "10.00", currency: "USD", customer_fee_percent: 0 } },
    });
    await noFeeController.createInvoice(injectFeeCtx);
    expectProblemResponse(injectFeeCtx, {
      status: 403,
      title: "Forbidden",
      code: "forbidden_customer_fee_percent",
    });

    // 10. Opt-in allowClientIdOverride: true lets non-admin override clientId while keeping projectId lock
    const { strapi: overrideStrapi } = createMockStrapi({
      projectId: "prj_locked",
      allowClientIdOverride: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const overrideController = overrideStrapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");
    const overrideCtx = createMockCtx({
      state: userState,
      request: {
        body: { amount: "15.00", currency: "USD", clientId: "cust-77", externalOrderId: "o1" },
      },
    });
    await overrideController.createInvoice(overrideCtx);
    expect(overrideCtx.getResult().status).toBe(201);
    expect(sentBodies.at(-1)).toMatchObject({
      project_id: "prj_locked",
      client_id: "cust-77",
      external_order_id: "u_42_o1",
    });
  });

  it("service.createInvoice honors configured defaultNetwork (crypto only) and customerFeePercent", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sentBodies.push(parsed);
      return new Response(
        JSON.stringify({
          invoice_id: "inv_svc_1",
          project_id: parsed.project_id,
          status: "awaiting_client",
          is_final: false,
          is_test: true,
          payment_url: "https://pay.paymos.io/i/inv_svc_1",
          order: {
            external_id: parsed.external_order_id,
            amount: parsed.amount,
            currency: parsed.currency,
          },
          created_at: 1700000000,
          updated_at: 1700000000,
        }),
        { status: 201 },
      );
    });

    const { strapi } = createMockStrapi({
      projectId: "prj_svc",
      defaultNetwork: "POLYGON",
      customerFeePercent: 25,
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const service = strapi.plugin("paymos").service<ReturnType<typeof createPaymosService>>("paymos");

    await service.createInvoice({
      amount: "10.00",
      currency: "USDT",
      externalOrderId: "svc-crypto-1",
    });
    expect(sentBodies.at(-1)).toEqual({
      project_id: "prj_svc",
      amount: "10.00",
      currency: "USDT",
      external_order_id: "svc-crypto-1",
      network: "POLYGON",
      customer_fee_percent: 25,
    });

    await service.createInvoice({
      amount: "10.00",
      currency: "USD",
      network: "ERC20",
      externalOrderId: "svc-fiat-1",
    });
    expect(sentBodies.at(-1)).toEqual({
      project_id: "prj_svc",
      amount: "10.00",
      currency: "USD",
      external_order_id: "svc-fiat-1",
      customer_fee_percent: 25,
    });
  });
});
