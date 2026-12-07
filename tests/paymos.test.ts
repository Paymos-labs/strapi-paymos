import { describe, expect, it, vi } from "vitest";
import plugin, {
  DEFAULT_PAYMOS_BASE_URL,
  DEPOSIT_NETWORKS,
  PaymosApiError,
  PaymosClient,
  PaymosConfigurationError,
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
  sha256Hex,
  signRequestHeaders,
  signWebhook,
  validateConfig,
  verifyWebhook,
  type PaymosPluginConfig,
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

function createMockCtx(init: Partial<StrapiRequestContext> = {}): StrapiRequestContext & {
  getResult: () => { status: number; body: unknown };
} {
  const ctx: StrapiRequestContext = {
    params: init.params ?? {},
    query: init.query ?? {},
    headers: init.headers ?? {},
    request: {
      body: init.request?.body,
      rawBody: init.request?.rawBody,
      headers: init.request?.headers ?? {},
      header: init.request?.header,
    },
    status: 200,
    body: undefined,
    send(payload: unknown, status?: number) {
      if (status !== undefined) {
        ctx.status = status;
      }
      ctx.body = payload;
      return payload;
    },
    badRequest(message?: string, details?: unknown) {
      ctx.status = 400;
      ctx.body = { error: { status: 400, message, details } };
      return ctx.body;
    },
    unauthorized(message?: string, details?: unknown) {
      ctx.status = 401;
      ctx.body = { error: { status: 401, message, details } };
      return ctx.body;
    },
    notFound(message?: string, details?: unknown) {
      ctx.status = 404;
      ctx.body = { error: { status: 404, message, details } };
      return ctx.body;
    },
    internalServerError(message?: string, details?: unknown) {
      ctx.status = 500;
      ctx.body = { error: { status: 500, message, details } };
      return ctx.body;
    },
  };

  return Object.assign(ctx, {
    getResult: () => ({ status: ctx.status ?? 200, body: ctx.body }),
  });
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
      expect(headers["User-Agent"]).toBe("paymos-strapi/1.0.0");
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
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      if (String(input).endsWith("/v1/invoices")) {
        return new Response(
          JSON.stringify({
            invoice_id: "inv_strapi_1",
            project_id: "prj_1",
            status: "awaiting_client",
            is_final: false,
            is_test: true,
            payment_url: "https://pay.paymos.io/i/inv_strapi_1",
            order: { external_id: "strapi-ord-1", amount: "25.00", currency: "USD" },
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
          order: { external_id: "strapi-ord-1", amount: "25.00", currency: "USD" },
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
      request: {
        body: { amount: "25.00", currency: "usd", externalOrderId: "strapi-ord-1" },
      },
    });
    await controller.createInvoice(createCtx);
    expect(createCtx.getResult().status).toBe(201);
    expect((createCtx.getResult().body as { invoice_id: string }).invoice_id).toBe("inv_strapi_1");

    const getCtx = createMockCtx({ params: { id: "inv_strapi_1" } });
    await controller.getInvoice(getCtx);
    expect(getCtx.getResult().status).toBe(200);
    expect((getCtx.getResult().body as { status: string }).status).toBe("paid");
  });

  it("controller preserves HTTP 502 on upstream 5xx even when ctx.internalServerError is defined", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          type: "about:blank",
          title: "Service Unavailable",
          status: 503,
          detail: "Upstream unavailable.",
          code: "unavailable",
        }),
        { status: 503 },
      ),
    );

    const { strapi } = createMockStrapi({
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const controller = strapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");

    const ctx = createMockCtx({ params: { id: "inv_503" } });
    const internalSpy = vi.fn(ctx.internalServerError);
    ctx.internalServerError = internalSpy;

    await controller.getInvoice(ctx);
    expect(internalSpy).not.toHaveBeenCalled();
    expect(ctx.getResult().status).toBe(502);
    expect(ctx.getResult().body).toMatchObject({
      error: {
        status: 502,
        message: "Upstream unavailable.",
      },
    });
  });

  it("controller.createInvoice returns HTTP 400 (not 500) for malformed products payloads", async () => {
    const fetchMock = vi.fn();
    const { strapi } = createMockStrapi({
      fetchImpl: fetchMock as unknown as typeof fetch,
      clock: () => 1700000000 * 1000,
    });
    const controller = strapi
      .plugin("paymos")
      .controller<ReturnType<typeof createPaymosController>>("paymos");

    const nullItemCtx = createMockCtx({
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
    expect(nullItemCtx.getResult().status).toBe(400);

    const nonStringUnitAmountCtx = createMockCtx({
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
    expect(nonStringUnitAmountCtx.getResult().status).toBe(400);

    const badQuantityCtx = createMockCtx({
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
    expect(badQuantityCtx.getResult().status).toBe(400);

    const nonArrayProductsCtx = createMockCtx({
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
    expect(nonArrayProductsCtx.getResult().status).toBe(400);

    expect(fetchMock).not.toHaveBeenCalled();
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
      '{"event_id":"evt_123","event_type":"invoice.paid","version":1,"occurred_at":1700000000,"data":{"invoice_id":"inv_123"}}';
    const parsedWithSymbol: Record<PropertyKey, unknown> = JSON.parse(rawBody);
    parsedWithSymbol[UNPARSED_BODY_SYMBOL] = rawBody;

    const ctx = createMockCtx({
      request: {
        body: parsedWithSymbol,
        headers: {
          "X-Webhook-Signature":
            "t=1700000000,v1=ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff,v1=8f62822925c2d12af1b822edcc1e9392ce064c20d003cbbc11f131485348005b",
        },
      },
    });

    await controller.webhook(ctx);
    expect(ctx.getResult()).toEqual({
      status: 200,
      body: {
        received: true,
        verified: true,
        event_id: "evt_123",
        event_type: "invoice.paid",
      },
    });
    expect(onWebhookEvent).toHaveBeenCalledTimes(1);
    expect(onWebhookEvent.mock.calls[0]?.[0]).toMatchObject({
      event_id: "evt_123",
      event_type: "invoice.paid",
    });
  });

  it("controller.webhook rejects missing unparsedBody, missing header, non-canonical header, and invalid signatures", async () => {
    const { strapi } = createMockStrapi({
      webhookSecret: "whsec_test_secret",
      clock: () => 1700000000 * 1000,
    });
    const controller = strapi.plugin("paymos").controller<ReturnType<typeof createPaymosController>>("paymos");

    const rawBody =
      '{"event_id":"evt_123","event_type":"invoice.paid","version":1,"occurred_at":1700000000,"data":{"invoice_id":"inv_123"}}';
    const validSig =
      "t=1700000000,v1=8f62822925c2d12af1b822edcc1e9392ce064c20d003cbbc11f131485348005b";

    // 1. Missing Symbol.for('unparsedBody') -> 400
    const noRawCtx = createMockCtx({
      request: {
        body: JSON.parse(rawBody),
        headers: { "X-Webhook-Signature": validSig },
      },
    });
    await controller.webhook(noRawCtx);
    expect(noRawCtx.getResult().status).toBe(400);

    // 2. Missing X-Webhook-Signature header -> 401
    const withRaw = Object.assign(JSON.parse(rawBody), { [UNPARSED_BODY_SYMBOL]: rawBody });
    const missingHeaderCtx = createMockCtx({
      request: {
        body: withRaw,
        headers: {},
      },
    });
    await controller.webhook(missingHeaderCtx);
    expect(missingHeaderCtx.getResult().status).toBe(401);

    // 3. Non-canonical wrong header is never accepted -> 401
    const wrongHeaderCtx = createMockCtx({
      request: {
        body: withRaw,
        headers: {
          "x-paymos-signature": validSig, // never accept non-canonical header
        },
      },
    });
    await controller.webhook(wrongHeaderCtx);
    expect(wrongHeaderCtx.getResult().status).toBe(401);

    // 4. Tampered raw body -> 401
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
    expect(tamperedCtx.getResult().status).toBe(401);

    // 5. Missing webhook secret -> 500
    const { strapi: noSecretStrapi } = createMockStrapi({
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
    expect(noSecretCtx.getResult().status).toBe(500);
  });
});
