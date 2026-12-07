export interface StrapiRouteDefinition {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  handler: string;
  config: {
    auth?: false | { scope?: string[] };
    policies?: string[];
    middlewares?: string[];
  };
}

export interface StrapiRouterDefinition {
  type: "content-api" | "admin";
  routes: StrapiRouteDefinition[];
}

export const contentApiRoutes: StrapiRouterDefinition = {
  type: "content-api",
  routes: [
    {
      method: "POST",
      path: "/invoices",
      handler: "paymos.createInvoice",
      config: {
        policies: [],
      },
    },
    {
      method: "GET",
      path: "/invoices/:id",
      handler: "paymos.getInvoice",
      config: {
        policies: [],
      },
    },
    {
      method: "POST",
      path: "/webhook",
      handler: "paymos.webhook",
      config: {
        auth: false,
        policies: [],
      },
    },
  ],
};

const routes: Record<string, StrapiRouterDefinition> = {
  "content-api": contentApiRoutes,
};

export default routes;
