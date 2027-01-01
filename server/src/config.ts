import {
  DEFAULT_PAYMOS_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  PaymosConfigurationError,
  classifyApiKeyEnvironment,
  classifyWebhookSecretEnvironment,
  normalizeBaseUrl,
} from "./client";
import type { PaymosPluginConfig, StrapiEnvHelper } from "./types";

function readEnv(
  env: StrapiEnvHelper | undefined,
  key: string,
  fallback: string,
): string {
  if (typeof env === "function") {
    return String(env(key, fallback) ?? fallback);
  }
  return process.env[key] ?? fallback;
}

export function createDefaultConfig({
  env,
}: { env?: StrapiEnvHelper } = {}): PaymosPluginConfig {
  const rawDefaultNetwork = readEnv(env, "PAYMOS_DEFAULT_NETWORK", "").trim();
  const rawCustomerFeePercent = readEnv(env, "PAYMOS_CUSTOMER_FEE_PERCENT", "").trim();
  const customerFeePercent =
    rawCustomerFeePercent !== "" ? Number(rawCustomerFeePercent) : undefined;

  return {
    apiKey: readEnv(env, "PAYMOS_API_KEY", ""),
    apiSecret: readEnv(env, "PAYMOS_API_SECRET", ""),
    projectId: readEnv(env, "PAYMOS_PROJECT_ID", ""),
    webhookSecret: readEnv(env, "PAYMOS_WEBHOOK_SECRET", ""),
    baseUrl: readEnv(env, "PAYMOS_BASE_URL", DEFAULT_PAYMOS_BASE_URL) || DEFAULT_PAYMOS_BASE_URL,
    webhookToleranceSeconds: DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    defaultNetwork: rawDefaultNetwork || undefined,
    customerFeePercent,
    allowClientIdOverride: readEnv(env, "PAYMOS_ALLOW_CLIENT_ID_OVERRIDE", "").trim() === "true",
    allowCrossUserInvoiceAccess:
      readEnv(env, "PAYMOS_ALLOW_CROSS_USER_INVOICE_ACCESS", "").trim() === "true",
  };
}

export function validateConfig(rawConfig: unknown): void {
  if (rawConfig === null || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
    throw new PaymosConfigurationError("Paymos plugin configuration must be an object.");
  }

  const cfg = rawConfig as Partial<PaymosPluginConfig>;

  for (const field of [
    "apiKey",
    "apiSecret",
    "projectId",
    "webhookSecret",
    "baseUrl",
    "defaultNetwork",
  ] as const) {
    const val = cfg[field];
    if (val !== undefined && typeof val !== "string") {
      throw new PaymosConfigurationError(`Paymos config "${field}" must be a string.`);
    }
  }

  const apiKey = (cfg.apiKey ?? "").trim();
  const apiSecret = (cfg.apiSecret ?? "").trim();

  if ((apiKey !== "" && apiSecret === "") || (apiKey === "" && apiSecret !== "")) {
    throw new PaymosConfigurationError(
      'Paymos config requires both "apiKey" and "apiSecret" to be set together.',
    );
  }

  if (apiKey !== "" && !apiKey.startsWith("pk_live_") && !apiKey.startsWith("pk_test_")) {
    throw new PaymosConfigurationError(
      'Paymos "apiKey" must be a Payment API key starting with "pk_live_" or "pk_test_".',
    );
  }

  const webhookSecret = (cfg.webhookSecret ?? "").trim();
  if (apiKey !== "" && webhookSecret !== "") {
    const apiEnv = classifyApiKeyEnvironment(apiKey);
    const webhookEnv = classifyWebhookSecretEnvironment(webhookSecret);
    if (apiEnv !== null && webhookEnv !== null && apiEnv !== webhookEnv) {
      throw new PaymosConfigurationError(
        `Paymos "webhookSecret" environment (${webhookEnv}) does not match "apiKey" environment (${apiEnv}).`,
      );
    }
  }

  const baseUrl = (cfg.baseUrl ?? DEFAULT_PAYMOS_BASE_URL).trim();
  normalizeBaseUrl(baseUrl);

  if (cfg.webhookToleranceSeconds !== undefined) {
    if (
      typeof cfg.webhookToleranceSeconds !== "number" ||
      !Number.isSafeInteger(cfg.webhookToleranceSeconds) ||
      cfg.webhookToleranceSeconds < 0
    ) {
      throw new PaymosConfigurationError(
        'Paymos config "webhookToleranceSeconds" must be a non-negative integer.',
      );
    }
  }

  if (cfg.timeoutMs !== undefined) {
    if (
      typeof cfg.timeoutMs !== "number" ||
      !Number.isSafeInteger(cfg.timeoutMs) ||
      cfg.timeoutMs <= 0
    ) {
      throw new PaymosConfigurationError(
        'Paymos config "timeoutMs" must be a positive integer.',
      );
    }
  }

  if (cfg.customerFeePercent !== undefined) {
    if (
      typeof cfg.customerFeePercent !== "number" ||
      !Number.isFinite(cfg.customerFeePercent) ||
      cfg.customerFeePercent < 0 ||
      cfg.customerFeePercent > 100
    ) {
      throw new PaymosConfigurationError(
        'Paymos config "customerFeePercent" must be a finite number between 0 and 100.',
      );
    }
  }

  if (
    cfg.allowClientIdOverride !== undefined &&
    typeof cfg.allowClientIdOverride !== "boolean"
  ) {
    throw new PaymosConfigurationError(
      'Paymos config "allowClientIdOverride" must be a boolean.',
    );
  }

  if (
    cfg.allowCrossUserInvoiceAccess !== undefined &&
    typeof cfg.allowCrossUserInvoiceAccess !== "boolean"
  ) {
    throw new PaymosConfigurationError(
      'Paymos config "allowCrossUserInvoiceAccess" must be a boolean.',
    );
  }

  if (cfg.onWebhookEvent !== undefined && typeof cfg.onWebhookEvent !== "function") {
    throw new PaymosConfigurationError('Paymos config "onWebhookEvent" must be a function.');
  }

  if (cfg.fetchImpl !== undefined && typeof cfg.fetchImpl !== "function") {
    throw new PaymosConfigurationError('Paymos config "fetchImpl" must be a function.');
  }

  if (cfg.clock !== undefined && typeof cfg.clock !== "function") {
    throw new PaymosConfigurationError('Paymos config "clock" must be a function.');
  }
}

const config = {
  default: createDefaultConfig,
  validator: validateConfig,
};

export default config;
