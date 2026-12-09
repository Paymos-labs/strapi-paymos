import config from "./config";
import paymosController from "./controllers/paymos";
import routes from "./routes";
import paymosService, { resolvePluginConfig } from "./services/paymos";
import type { StrapiInstance } from "./types";

export const services = {
  paymos: paymosService,
};

export const controllers = {
  paymos: paymosController,
};

export function register({ strapi }: { strapi: StrapiInstance }): void {
  strapi.log?.debug?.("Registered strapi-plugin-paymos.");
}

export function bootstrap({ strapi }: { strapi: StrapiInstance }): void {
  const cfg = resolvePluginConfig(strapi);
  if (!cfg.apiKey || !cfg.apiSecret) {
    strapi.log?.warn?.(
      "strapi-plugin-paymos: PAYMOS_API_KEY and PAYMOS_API_SECRET are not configured yet. API calls will fail until credentials are set.",
    );
  }
  if (!cfg.webhookSecret) {
    strapi.log?.warn?.(
      "strapi-plugin-paymos: PAYMOS_WEBHOOK_SECRET is not configured yet. Incoming webhooks will be rejected with HTTP 401 until configured.",
    );
  }
}

export { config, routes };

export * from "./client";
export * from "./config";
export * from "./types";
export { createPaymosService, resolvePluginConfig } from "./services/paymos";
export type { PaymosService } from "./services/paymos";
export {
  createPaymosController,
  PROBLEM_CONTENT_TYPE,
  PROBLEM_TYPE_BASE,
  UNPARSED_BODY_SYMBOL,
} from "./controllers/paymos";
export type { PaymosController } from "./controllers/paymos";
export { contentApiRoutes } from "./routes";
export type { StrapiRouteDefinition, StrapiRouterDefinition } from "./routes";

const strapiPluginPaymos = {
  register,
  bootstrap,
  config,
  controllers,
  routes,
  services,
};

export default strapiPluginPaymos;
