# strapi-plugin-paymos

Official [Paymos](https://paymos.io) custodial crypto payment gateway plugin for **Strapi v5**.

Accept **4 stablecoins** (`USDT`, `USDC`, `USD1`, `DAI`) and **1 gold-backed asset** (`XAUT`) across **13 mainnet networks** for deposits (`TRC20`, `ERC20`, `BEP20`, `POLYGON`, `ARBITRUM`, `OPTIMISM`, `BASE`, `TON`, `AVAX`, `SOL`, `NEAR`, `PLASMA`, `SUI`) and **11 networks** for withdrawals (`NEAR` and `SUI` are deposit-only). All settled payments credit a unified merchant balance per asset kept separately in the Paymos double-entry ledger, with no rolling reserves, no forced conversion, a standard 1.0% processing fee, and 0% Paymos withdrawal commission.

- Website: [paymos.io](https://paymos.io)
- Documentation: [paymos.io/docs/overview](https://paymos.io/docs/overview)
- Server SDK Docs: [paymos.io/docs/server-sdks](https://paymos.io/docs/server-sdks)

## Features

- **Zero external runtime dependencies** — uses native Node.js `node:crypto` and `fetch`.
- **Single API base URL** — `https://api.paymos.io` serves both Sandbox (`pk_test_*`) and Production (`pk_live_*`) environments.
- **Canonical HMAC-SHA256 request signing** — signs every request with `X-Request-Timestamp` and `Authorization: HMAC-SHA256 {api_key}:{signature}`.
- **Strict webhook verification** — verifies `X-Webhook-Signature` (`t={unix},v1={hex}`) against Strapi's raw unparsed body (`Symbol.for('unparsedBody')`) with `crypto.timingSafeEqual`, dual-`v1` secret rotation, and a 300-second replay window.
- **Strapi v5 service & Content API routes** — create invoices, inspect invoice status, cancel invoices, issue server-calculated full or overpayment refunds, and process verified webhooks.

## Requirements

- Strapi `^5.0.0`
- Node.js `>=20.0.0`

## Installation

```bash
npm install strapi-plugin-paymos
```

## Configuration

### 1. Environment Variables

Set your Paymos Payment API credentials in `.env`:

```env
# Use pk_test_* for Sandbox or pk_live_* for Production
PAYMOS_API_KEY=pk_live_...
PAYMOS_API_SECRET=...
PAYMOS_PROJECT_ID=prj_...
PAYMOS_WEBHOOK_SECRET=whsec_...
# Optional (defaults to https://api.paymos.io for both Sandbox and Production)
PAYMOS_BASE_URL=https://api.paymos.io
# Optional: lock non-admin crypto invoices (USDT, USDC, USD1, DAI, XAUT) to a single network
PAYMOS_DEFAULT_NETWORK=TRC20
# Optional: server-pinned customer fee share (0..100)
PAYMOS_CUSTOMER_FEE_PERCENT=0
# Optional opt-in overrides (default: false — keep disabled unless explicitly needed)
PAYMOS_ALLOW_CLIENT_ID_OVERRIDE=false
PAYMOS_ALLOW_CROSS_USER_INVOICE_ACCESS=false
```

### 2. Enable Raw Body Parsing for Webhooks (`config/middlewares.ts`)

Paymos webhook signatures are computed over the exact raw request bytes. Enable `includeUnparsed: true` on `strapi::body` in `config/middlewares.ts`:

```ts
export default [
  "strapi::logger",
  "strapi::errors",
  "strapi::security",
  "strapi::cors",
  "strapi::poweredBy",
  "strapi::query",
  {
    name: "strapi::body",
    config: {
      includeUnparsed: true,
    },
  },
  "strapi::session",
  "strapi::favicon",
  "strapi::public",
];
```

### 3. Plugin Configuration (`config/plugins.ts`)

```ts
export default ({ env }) => ({
  paymos: {
    enabled: true,
    config: {
      apiKey: env("PAYMOS_API_KEY", ""),
      apiSecret: env("PAYMOS_API_SECRET", ""),
      projectId: env("PAYMOS_PROJECT_ID", ""),
      webhookSecret: env("PAYMOS_WEBHOOK_SECRET", ""),
      baseUrl: env("PAYMOS_BASE_URL", "https://api.paymos.io"),
      webhookToleranceSeconds: 300,
      defaultNetwork: env("PAYMOS_DEFAULT_NETWORK", "") || undefined,
      customerFeePercent: undefined, // optional number (0..100)
      allowClientIdOverride: false,
      allowCrossUserInvoiceAccess: false,
      async onWebhookEvent(event, { strapi }) {
        if (event.event_type === "invoice.paid" || event.event_type === "invoice.paid_over") {
          strapi.log.info(`Order paid for invoice ${String(event.data.invoice_id)}`);
          // Update your Strapi order content type here
        }
      },
    },
  },
});
```

## Content API Endpoints & Security Model

Strapi mounts this plugin's Content API routes under `/api/paymos`:

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/paymos/invoices` | Required (authenticated user or admin) | Create a hosted Paymos invoice (`amount`, `currency`, optional `externalOrderId`, `network`, `products`). |
| `GET` | `/api/paymos/invoices/:id` | Required (invoice owner or admin) | Retrieve live invoice status and payment details from Paymos. |
| `POST` | `/api/paymos/webhook` | Public (`auth: false`, HMAC verified) | Receive and strictly verify Paymos webhooks using `X-Webhook-Signature` and `Symbol.for('unparsedBody')`. |

Configure permissions for `createInvoice` and `getInvoice` in Strapi's Users & Permissions roles or admin scopes. Do **not** disable authentication on invoice endpoints in production.

### Built-In Defense-in-Depth Enforcement

- **Fail-closed authentication (`401 authentication_required`)**: Both `POST /api/paymos/invoices` and `GET /api/paymos/invoices/:id` verify an authenticated user (`ctx.state.user.id`) or admin context (`user.isAdmin`, `auth.strategy.name === "admin"`, `auth.credentials.isAdmin`, or `admin` / `strapi-super-admin` role) before touching the Paymos API.
- **Invoice ownership enforcement (`403 forbidden_invoice_access`)**: `GET /api/paymos/invoices/:id` verifies that `invoice.order.client_id === String(ctx.state.user.id)` unless the caller is an admin or `allowCrossUserInvoiceAccess: true` is explicitly configured.
- **Server-pinned parameters for non-admin callers (`403`)**:
  - `projectId` / `project_id` is locked to `config.projectId` (`403 forbidden_project_id` on mismatch).
  - `clientId` / `client_id` is bound to `String(ctx.state.user.id)` (`403 forbidden_client_id` on mismatch unless `allowClientIdOverride: true`).
  - `customerFeePercent` / `customer_fee_percent` is locked to `config.customerFeePercent` (`403 forbidden_customer_fee_percent` on mismatch).
  - `network` is stripped for fiat currencies and locked to `config.defaultNetwork` when configured on crypto currencies (`USDT`, `USDC`, `USD1`, `DAI`, `XAUT`; `403 forbidden_network` on mismatch).
  - `externalOrderId` / `external_order_id` is automatically scoped with `u_<userId>_` (truncated to 128 characters) to prevent cross-user order collisions.

### Error Responses (RFC 9457)

All HTTP error responses from `/api/paymos/*` endpoints return **RFC 9457 Problem Details** with `Content-Type: application/problem+json; charset=utf-8`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`:

```json
{
  "type": "https://paymos.io/docs/errors/codes#invalid_signature",
  "title": "Unauthorized",
  "status": 401,
  "detail": "Invalid Paymos webhook signature.",
  "code": "invalid_signature"
}
```

Internal error messages, middleware details, and raw upstream responses are never echoed to HTTP callers; redacted details are recorded through `strapi.log`. On the public `/api/paymos/webhook` endpoint, authentication and server-configuration failures return a uniform `401 invalid_signature` response to avoid exposing configuration state.

## Programmatic Service Usage

Access the Paymos service from any Strapi controller, service, or lifecycle hook:

```ts
const paymos = strapi.plugin("paymos").service("paymos");

// Create an invoice
const invoice = await paymos.createInvoice({
  amount: "49.00",
  currency: "USD",
  externalOrderId: "order-1001",
});

// Fetch an invoice
const current = await paymos.getInvoice(invoice.invoice_id);

// Cancel an unpaid invoice
await paymos.cancelInvoice(invoice.invoice_id, "customer_cancelled");

// Create a server-calculated refund ("full" or "overpayment")
const refund = await paymos.createRefund({
  invoiceId: invoice.invoice_id,
  mode: "full",
  externalOrderId: "refund-1001",
});

// Verify a webhook signature manually
const event = paymos.verifyWebhook(signatureHeader, rawBody);
```

## Supported Assets & Networks

- **4 stablecoins:** `USDT`, `USDC`, `USD1`, `DAI`
- **1 gold-backed asset:** `XAUT`
- **13 deposit networks:** `TRC20`, `ERC20`, `BEP20`, `POLYGON`, `ARBITRUM`, `OPTIMISM`, `BASE`, `TON`, `AVAX`, `SOL`, `NEAR`, `PLASMA`, `SUI`
- **11 withdrawal networks:** `TRC20`, `ERC20`, `BEP20`, `POLYGON`, `ARBITRUM`, `OPTIMISM`, `BASE`, `TON`, `AVAX`, `SOL`, `PLASMA` (`NEAR` and `SUI` are deposit-only)

## License

MIT — Copyright (c) 2026 Paymos Labs
