import {
  DEFAULT_PAYMOS_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  PaymosClient,
  SUPPORTED_ASSETS,
  type SignWebhookOptions,
  type VerifyWebhookOptions,
} from "../client";
import { createDefaultConfig } from "../config";
import type {
  CreateInvoiceInput,
  CreateRefundInput,
  PaymosInvoice,
  PaymosPluginConfig,
  PaymosRefund,
  PaymosWebhookEvent,
  StrapiInstance,
} from "../types";

export interface PaymosService {
  getConfig(): PaymosPluginConfig;
  getClient(): PaymosClient;
  createInvoice(input: CreateInvoiceInput): Promise<PaymosInvoice>;
  getInvoice(invoiceId: string): Promise<PaymosInvoice>;
  cancelInvoice(invoiceId: string, reason: string): Promise<PaymosInvoice>;
  createRefund(input: CreateRefundInput): Promise<PaymosRefund>;
  verifyWebhook<T = Record<string, unknown>>(
    signatureHeader: string,
    rawBody: string | Buffer,
    options?: VerifyWebhookOptions,
  ): PaymosWebhookEvent<T>;
  signWebhook(rawBody: string | Buffer, options?: SignWebhookOptions): string;
}

export function resolvePluginConfig(strapi: StrapiInstance): PaymosPluginConfig {
  const defaults = createDefaultConfig();
  let configured: Partial<PaymosPluginConfig> | undefined;

  if (strapi.config && typeof strapi.config.get === "function") {
    configured = strapi.config.get<Partial<PaymosPluginConfig>>("plugin::paymos");
  }

  if ((!configured || typeof configured !== "object") && typeof strapi.plugin === "function") {
    const pluginHandle = strapi.plugin("paymos");
    if (pluginHandle && typeof pluginHandle.config === "function") {
      configured = {
        apiKey: pluginHandle.config<string>("apiKey"),
        apiSecret: pluginHandle.config<string>("apiSecret"),
        projectId: pluginHandle.config<string>("projectId"),
        webhookSecret: pluginHandle.config<string>("webhookSecret"),
        baseUrl: pluginHandle.config<string>("baseUrl"),
        webhookToleranceSeconds: pluginHandle.config<number>("webhookToleranceSeconds"),
        timeoutMs: pluginHandle.config<number>("timeoutMs"),
        defaultNetwork: pluginHandle.config<string | undefined>("defaultNetwork"),
        customerFeePercent: pluginHandle.config<number | undefined>("customerFeePercent"),
        allowClientIdOverride: pluginHandle.config<boolean | undefined>("allowClientIdOverride"),
        allowCrossUserInvoiceAccess: pluginHandle.config<boolean | undefined>(
          "allowCrossUserInvoiceAccess",
        ),
        fetchImpl: pluginHandle.config<typeof globalThis.fetch>("fetchImpl"),
        clock: pluginHandle.config<() => number>("clock"),
        onWebhookEvent: pluginHandle.config<PaymosPluginConfig["onWebhookEvent"]>("onWebhookEvent"),
      };
    }
  }

  return {
    apiKey: configured?.apiKey ?? defaults.apiKey,
    apiSecret: configured?.apiSecret ?? defaults.apiSecret,
    projectId: configured?.projectId ?? defaults.projectId,
    webhookSecret: configured?.webhookSecret ?? defaults.webhookSecret,
    baseUrl: configured?.baseUrl || defaults.baseUrl || DEFAULT_PAYMOS_BASE_URL,
    webhookToleranceSeconds:
      configured?.webhookToleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
    timeoutMs: configured?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    defaultNetwork: configured?.defaultNetwork ?? defaults.defaultNetwork,
    customerFeePercent: configured?.customerFeePercent ?? defaults.customerFeePercent,
    allowClientIdOverride:
      configured?.allowClientIdOverride ?? defaults.allowClientIdOverride ?? false,
    allowCrossUserInvoiceAccess:
      configured?.allowCrossUserInvoiceAccess ?? defaults.allowCrossUserInvoiceAccess ?? false,
    fetchImpl: configured?.fetchImpl,
    clock: configured?.clock,
    onWebhookEvent: configured?.onWebhookEvent,
  };
}

export function createPaymosService({ strapi }: { strapi: StrapiInstance }): PaymosService {
  const getConfig = (): PaymosPluginConfig => resolvePluginConfig(strapi);

  const getClient = (): PaymosClient => {
    const cfg = getConfig();
    return new PaymosClient({
      apiKey: cfg.apiKey,
      apiSecret: cfg.apiSecret,
      projectId: cfg.projectId,
      webhookSecret: cfg.webhookSecret,
      baseUrl: cfg.baseUrl,
      timeoutMs: cfg.timeoutMs,
      webhookToleranceSeconds: cfg.webhookToleranceSeconds,
      fetchImpl: cfg.fetchImpl,
      clock: cfg.clock,
    });
  };

  return {
    getConfig,
    getClient,

    createInvoice(input: CreateInvoiceInput): Promise<PaymosInvoice> {
      const cfg = getConfig();
      const inputProjectId =
        typeof input.project_id === "string" && input.project_id.trim() !== ""
          ? input.project_id.trim()
          : typeof input.projectId === "string" && input.projectId.trim() !== ""
            ? input.projectId.trim()
            : undefined;
      const projectId = inputProjectId ?? cfg.projectId;

      const currency = (input.currency ?? "").trim().toUpperCase();
      const isCrypto = (SUPPORTED_ASSETS as readonly string[]).includes(currency);
      const rawNetwork =
        typeof input.network === "string" && input.network.trim() !== ""
          ? input.network.trim().toUpperCase()
          : undefined;
      const configuredDefaultNetwork =
        typeof cfg.defaultNetwork === "string" && cfg.defaultNetwork.trim() !== ""
          ? cfg.defaultNetwork.trim().toUpperCase()
          : undefined;
      const network = isCrypto
        ? input.network === null
          ? null
          : (rawNetwork ?? configuredDefaultNetwork)
        : undefined;

      const rawCustomerFeePercent = input.customer_fee_percent ?? input.customerFeePercent;
      const customerFeePercent =
        rawCustomerFeePercent !== undefined ? rawCustomerFeePercent : cfg.customerFeePercent;

      return getClient().createInvoice({
        ...input,
        project_id: projectId,
        network,
        customer_fee_percent: customerFeePercent,
      });
    },

    getInvoice(invoiceId: string): Promise<PaymosInvoice> {
      return getClient().getInvoice(invoiceId);
    },

    cancelInvoice(invoiceId: string, reason: string): Promise<PaymosInvoice> {
      return getClient().cancelInvoice(invoiceId, reason);
    },

    createRefund(input: CreateRefundInput): Promise<PaymosRefund> {
      return getClient().createRefund(input);
    },

    verifyWebhook<T = Record<string, unknown>>(
      signatureHeader: string,
      rawBody: string | Buffer,
      options?: VerifyWebhookOptions,
    ): PaymosWebhookEvent<T> {
      return getClient().verifyWebhook<T>(signatureHeader, rawBody, options);
    },

    signWebhook(rawBody: string | Buffer, options?: SignWebhookOptions): string {
      return getClient().signWebhook(rawBody, options);
    },
  };
}

export default createPaymosService;
