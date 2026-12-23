import Fastify from "fastify";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { z } from "zod";
import type postgres from "postgres";
import { type Config } from "./config.js";
import { ApiError, errors, uuid } from "./core.js";
import { ensureRankingProfile, registerRanking } from "./ranking.js";
import { registerAuth } from "./auth/routes.js";
import {
  advertisesSaveMigration,
  registerCloud,
  saveMigrationHeader,
  saveMigrationID,
} from "./cloud.js";
import { registerPurchases } from "./purchases/routes.js";
import { registerRewards } from "./rewards/routes.js";
import { registerAppConfig } from "./app-config.js";
import { registerDeletion } from "./deletion.js";
import { registerPuffloop } from "./puffloop/routes.js";
import { registerKatlaPatla } from "./katlapatla/routes.js";

declare module "fastify" {
  interface FastifyInstance {
    db: postgres.Sql;
    config: Config;
  }
}
export type App = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  ZodTypeProvider
>;
export const buildApp = async (
  config: Config,
  db: postgres.Sql,
): Promise<App> => {
  const app = Fastify({
    bodyLimit: 1024 * 1024,
    requestTimeout: 30000,
    connectionTimeout: 10000,
    requestIdHeader: false,
    genReqId: () => uuid(),
    // The API only binds to loopback; nginx overwrites forwarded headers.
    trustProxy:
      config.NODE_ENV === "production" ? (_address, hop) => hop === 0 : false,
    logger:
      config.LOG_LEVEL === "silent"
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: [
              "req.headers.authorization",
              "req.headers.cookie",
              'res.headers["set-cookie"]',
              "token",
              "receipt",
              "identity_token",
              "apple_authorization_code",
              "client_secret",
            ],
            serializers: {
              req: (request) => ({
                method: request.method,
                path: String(request.url).split("?")[0],
                remoteAddress: request.ip,
              }),
              // Database/provider exceptions can contain secrets or entire save payloads. Never serialize them.
              err: () => ({
                type: "RequestFailure",
                message: "Request failed",
                stack: "",
              }),
            },
          },
  }).withTypeProvider<ZodTypeProvider>();
  app.decorate("db", db);
  app.decorate("config", config);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler((error, request, reply) => {
    const boundary = z
      .object({
        statusCode: z.number().optional(),
        validation: z.unknown().optional(),
      })
      .safeParse(error);
    const status =
      error instanceof ApiError
        ? error.statusCode
        : boundary.success && boundary.data.statusCode === 429
          ? 429
          : (boundary.success &&
                (boundary.data.validation ||
                  boundary.data.statusCode === 400)) ||
              error instanceof z.ZodError
            ? 422
            : 500;
    const code =
      error instanceof ApiError
        ? error.code
        : status === 429
          ? "rate_limited"
          : status === 422
            ? "validation"
            : "internal";
    if (status === 500)
      request.log.error({ requestId: request.id }, "Request failed");
    void reply.code(status).send({ error: { code, requestId: request.id } });
  });
  await app.register(helmet, { contentSecurityPolicy: true });
  await app.register(cors, {
    origin: [config.SITE_ORIGIN],
    credentials: false,
    methods: ["GET", "POST", "PUT", "OPTIONS"],
    allowedHeaders: [
      "content-type",
      "app",
      "accept-language",
      saveMigrationHeader,
      "authorization",
      `${config.tenant.headerPrefix}-owner`,
      `${config.tenant.headerPrefix}-progress-generation`,
      `${config.tenant.headerPrefix}-device-id`,
      `${config.tenant.headerPrefix}-device-os`,
    ],
    exposedHeaders: ["x-request-id"],
  });
  await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });
  app.addHook("onRequest", async (request, reply) => {
    void reply
      .header("x-request-id", request.id)
      .header("cache-control", "no-store");
    const path = request.url.split("?")[0]!;
    const puffloopPublic = ["/health", "/ready", "/v1/tenants/puffloop/apple/notifications",
      "/v1/tenants/puffloop/admob/ssv", "/v1/tenants/puffloop/auth/google/callback",
      "/v1/tenants/puffloop/auth/facebook/callback"].includes(path);
    if (
      (request.headers.app !== undefined ||
        (config.APP_TENANT === "puffloop" && !puffloopPublic) ||
        (config.APP_TENANT === "katlapatla" && !["/health", "/ready"].includes(request.url.split("?")[0]!) && !request.url.startsWith(config.tenant.callbackPrefix + "/") && !request.url.startsWith("/v1/tenants/katlapatla/admob/ssv") && !request.url.startsWith("/v1/tenants/katlapatla/apple/notifications"))) &&
      request.headers.app !== config.APP_TENANT
    )
      throw new ApiError("validation");
    if (config.APP_TENANT === "puffloop" && path.startsWith("/v1/auth/apple") &&
        !(config.APPLE_PRIVATE_KEY_PATH && config.APPLE_KEY_ID && config.APPLE_TEAM_ID && config.ACCOUNT_DELETION_ENABLED))
      throw new ApiError("disabled");
    // No cookies are accepted as API authority. Native requests use bearer sessions.
    if (request.headers.origin && request.headers.origin !== config.SITE_ORIGIN)
      throw new ApiError("forbidden");
  });
  app.setNotFoundHandler((request, reply) =>
    reply
      .code(404)
      .send({ error: { code: "not_found", requestId: request.id } }),
  );
  app.get(
    "/health",
    { schema: { response: { 200: z.object({ status: z.literal("ok") }) } } },
    async () => ({ status: "ok" as const }),
  );
  app.get(
    "/ready",
    {
      schema: {
        response: {
          200: z.object({ status: z.literal("ready"), release: z.string() }),
          ...errors,
        },
      },
    },
    async () => {
      await db`select 1 from users limit 1`;
      return {
        status: "ready" as const,
        release: process.env.RELEASE_ID ?? "local",
      };
    },
  );
  app.get(
    "/v1/bootstrap",
    {
      schema: {
        response: {
          200: z.object({
            progress_generation: z.number().int().nonnegative(),
            save_migration: z.literal(saveMigrationID).optional(),
          }),
        },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      return {
        progress_generation: config.PROGRESS_GENERATION,
        save_migration: advertisesSaveMigration(app, request.hostname)
          ? saveMigrationID
          : undefined,
      };
    },
  );
  app.addHook("preHandler", async (request) => {
    const route = request.routeOptions.url;
    if (config.PROGRESS_GENERATION === 0 || !route) return;
    const mutatesAccount =
      request.method === "POST" && route.startsWith("/v1/auth/");
    const writesProgress = request.method === "PUT" && route === "/v1/save";
    if (
      (mutatesAccount || writesProgress) &&
      request.headers[`${config.tenant.headerPrefix}-progress-generation`] !==
        String(config.PROGRESS_GENERATION)
    )
      throw new ApiError("generation_mismatch");
  });
  const isMasterland = config.APP_TENANT === "masterland";
  const isKatlaPatla = config.APP_TENANT === "katlapatla";
  const isPuffloop = config.APP_TENANT === "puffloop";
  registerAuth(app, isMasterland || isKatlaPatla || isPuffloop ? ensureRankingProfile : undefined);
  if (isPuffloop) {
    registerPuffloop(app);
    registerDeletion(app);
  } else if (isKatlaPatla) {
    registerKatlaPatla(app);
    registerDeletion(app);
  } else {
    registerCloud(app);
  }
  registerAppConfig(app);
  if (isMasterland) {
    registerRanking(app);
    registerRewards(app);
    registerPurchases(app);
    registerDeletion(app);
  }
  await app.ready();
  return app;
};
