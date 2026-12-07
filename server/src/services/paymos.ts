import {
  DEFAULT_PAYMOS_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  PaymosClient,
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
      const projectId = input.project_id ?? input.projectId ?? cfg.projectId;
      return getClient().createInvoice({
        ...input,
        project_id: projectId,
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
