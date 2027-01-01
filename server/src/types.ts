export type PaymosAsset = "USDT" | "USDC" | "USD1" | "DAI" | "XAUT";

export type PaymosDepositNetwork =
  | "TRC20"
  | "ERC20"
  | "BEP20"
  | "POLYGON"
  | "ARBITRUM"
  | "OPTIMISM"
  | "BASE"
  | "TON"
  | "AVAX"
  | "SOL"
  | "NEAR"
  | "PLASMA"
  | "SUI";

export type PaymosWithdrawalNetwork = Exclude<PaymosDepositNetwork, "NEAR" | "SUI">;

export type PaymosNetworkCode = PaymosDepositNetwork | (string & {});

export type PaymosInvoiceStatus =
  | "awaiting_client"
  | "awaiting_payment"
  | "confirming"
  | "underpaid_waiting"
  | "paid"
  | "paid_over"
  | "underpaid"
  | "expired"
  | "cancelled";

export type PaymosRefundMode = "full" | "overpayment";

export interface PaymosInvoiceProductInput {
  title: string;
  description?: string | null;
  quantity: number;
  unitAmount?: string;
  unit_amount?: string;
}

export interface PaymosInvoiceProduct {
  title: string;
  description?: string;
  quantity: number;
  unit_amount: string;
}

export interface CreateInvoiceInput {
  projectId?: string;
  project_id?: string;
  amount: string;
  currency: string;
  externalOrderId?: string;
  external_order_id?: string;
  network?: PaymosNetworkCode | null;
  customerFeePercent?: number | null;
  customer_fee_percent?: number | null;
  clientId?: string | null;
  client_id?: string | null;
  products?: PaymosInvoiceProductInput[] | null;
}

export interface ListInvoicesFilters {
  limit?: number;
  cursor?: string;
  status?: PaymosInvoiceStatus | PaymosInvoiceStatus[];
  external_order_id?: string;
  externalOrderId?: string;
  project_id?: string;
  projectId?: string;
  created_from?: number;
  createdFrom?: number;
  created_to?: number;
  createdTo?: number;
}

export interface PaymosOrder {
  external_id: string;
  client_id?: string;
  amount: string;
  currency: string;
  network?: PaymosNetworkCode;
  products?: PaymosInvoiceProduct[];
}

export interface PaymosTransfer {
  tx_hash: string;
  amount: string;
  status: "confirming" | "confirmed";
  created_at: number;
  confirmed_at?: number;
  required_confirmations?: number;
  estimated_confirmation_at?: number;
  explorer_url?: string;
}

export interface PaymosPaymentDetails {
  currency: string;
  network: PaymosNetworkCode;
  chain_id?: number;
  contract_address?: string;
  expected: string;
  address?: string;
  exchange_rate?: string;
  paid?: string;
  remaining?: string;
  fee?: string;
  net?: string;
  transfers?: PaymosTransfer[];
}

export interface PaymosInvoice {
  invoice_id: string;
  project_id: string;
  status: PaymosInvoiceStatus;
  is_final: boolean;
  is_test: boolean;
  payment_url: string;
  order: PaymosOrder;
  payment?: PaymosPaymentDetails;
  created_at: number;
  updated_at: number;
  expires_at?: number;
  completed_at?: number;
  paid_late_at?: number | null;
}

export interface PaymosInvoiceListPage {
  items: Array<Record<string, unknown>>;
  next_cursor: string | null;
}

export interface CreateRefundInput {
  invoiceId?: string;
  invoice_id?: string;
  mode: PaymosRefundMode;
  externalOrderId?: string;
  external_order_id?: string;
}

export interface PaymosRefund {
  withdrawal_id: string;
  invoice_id: string;
  type: "refund";
  project_id: string;
  mode: PaymosRefundMode;
  external_order_id?: string;
  status: string;
  is_final?: boolean;
  is_test?: boolean;
  amount: string;
  fee?: string;
  currency: string;
  network: PaymosNetworkCode;
  destination_address?: string;
  first_sender: string;
  tx_hash?: string;
  explorer_url?: string;
  created_at: number;
  completed_at?: number;
  failed_at?: number;
  cancelled_at?: number;
}

export interface PaymosWebhookEvent<T = Record<string, unknown>> {
  event_id: string;
  event_type: string;
  version: number;
  occurred_at: number;
  data: T;
}

export interface PaymosProblemErrorItem {
  code?: string;
  field?: string;
  message?: string;
}

export interface PaymosProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  code?: string;
  field?: string;
  errors?: PaymosProblemErrorItem[];
}

export interface PaymosProblemResponse {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
}

export interface PaymosPluginConfig {
  apiKey: string;
  apiSecret: string;
  projectId: string;
  webhookSecret: string;
  baseUrl: string;
  webhookToleranceSeconds: number;
  timeoutMs: number;
  defaultNetwork?: string;
  customerFeePercent?: number;
  allowClientIdOverride?: boolean;
  allowCrossUserInvoiceAccess?: boolean;
  fetchImpl?: typeof globalThis.fetch;
  clock?: () => number;
  onWebhookEvent?: (
    event: PaymosWebhookEvent,
    context: { strapi: StrapiInstance },
  ) => void | Promise<void>;
}

export interface StrapiEnvHelper {
  (key: string, defaultValue?: string): string;
  int?: (key: string, defaultValue?: number) => number;
}

export interface StrapiLogger {
  debug?: (message: string, ...args: unknown[]) => void;
  info?: (message: string, ...args: unknown[]) => void;
  warn?: (message: string, ...args: unknown[]) => void;
  error?: (message: string, ...args: unknown[]) => void;
}

export interface StrapiPluginHandle {
  config<T = unknown>(key?: string, defaultValue?: T): T;
  service<T = unknown>(name: string): T;
  controller<T = unknown>(name: string): T;
}

export interface StrapiInstance {
  log?: StrapiLogger;
  config?: {
    get<T = unknown>(path: string, defaultValue?: T): T;
  };
  plugin(name: string): StrapiPluginHandle;
}

export interface StrapiAuthUser {
  id?: string | number;
  isAdmin?: boolean;
  role?: {
    type?: string;
    code?: string;
  } | null;
}

export interface StrapiAuthState {
  strategy?: {
    name?: string;
  } | null;
  credentials?: {
    id?: string | number;
    isAdmin?: boolean;
  } | null;
}

export interface StrapiRequestState {
  user?: StrapiAuthUser | null;
  auth?: StrapiAuthState | null;
}

export interface StrapiRequestContext {
  params?: Record<string, string | undefined>;
  query?: Record<string, string | string[] | undefined>;
  state?: StrapiRequestState;
  request: {
    body?: unknown;
    rawBody?: string | Buffer;
    headers?: Record<string, string | string[] | undefined>;
    header?: Record<string, string | string[] | undefined>;
  };
  headers?: Record<string, string | string[] | undefined>;
  status?: number;
  body?: unknown;
  type?: string;
  get?: (headerName: string) => string | undefined;
  set?: (headerName: string, value: string | string[]) => void;
  send?: (payload: unknown, status?: number) => unknown;
  badRequest?: (message?: string, details?: unknown) => unknown;
  unauthorized?: (message?: string, details?: unknown) => unknown;
  forbidden?: (message?: string, details?: unknown) => unknown;
  notFound?: (message?: string, details?: unknown) => unknown;
  conflict?: (message?: string, details?: unknown) => unknown;
  tooManyRequests?: (message?: string, details?: unknown) => unknown;
  internalServerError?: (message?: string, details?: unknown) => unknown;
  badGateway?: (message?: string, details?: unknown) => unknown;
}
