import { z } from "zod";

const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");
const httpsOrigin = z.url().refine((v) => new URL(v).origin === v);
const tenants = {
  masterland: {
    databasePrefix: "masterland_",
    callbackPrefix: "/v1/auth",
    nativeCallback: "masterland://auth/callback",
    appleClientID: "com.erditaskin.masterland",
    appleTeamID: "F3F723W4SF",
    facebookAppID: "999025329335282",
    headerPrefix: "x-masterland",
  },
  puffloop: {
    databasePrefix: "puffloop_",
    callbackPrefix: "/v1/tenants/puffloop/auth",
    nativeCallback: "puffloop://auth/callback",
    appleClientID: "com.erdi.puffloop",
    appleTeamID: "F3F723W4SF",
    facebookAppID: "",
    headerPrefix: "x-erdapi",
  },
  katlapatla: {
    databasePrefix: "katlapatla_",
    callbackPrefix: "/v1/tenants/katlapatla/auth",
    nativeCallback: "katlapatla://auth/callback",
    appleClientID: "com.erditaskin.kpMobile",
    appleTeamID: "",
    facebookAppID: "",
    headerPrefix: "x-erdapi",
  },
  "tenant-test": {
    databasePrefix: "tenant_test_",
    callbackPrefix: "/v1/tenants/tenant-test/auth",
    nativeCallback: "erdapi-tenant-test://auth/callback",
    appleClientID: "com.erditaskin.erdapi.tenant-test",
    appleTeamID: "",
    facebookAppID: "",
    headerPrefix: "x-erdapi",
  },
} as const;

const schema = z.object({
  APP_TENANT: z
    .enum(["masterland", "tenant-test", "katlapatla", "puffloop"])
    .default("masterland"),
  NODE_ENV: z.enum(["local", "test", "production"]).default("local"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4200),
  API_URL: httpsOrigin.default("http://127.0.0.1:4200"),
  SITE_ORIGIN: httpsOrigin.default("https://masterland.app"),
  DATABASE_URL: z.string().url(),
  SAVE_MIGRATION_ENABLED: flag,
  PROGRESS_GENERATION: z.coerce
    .number()
    .int()
    .nonnegative()
    .max(2147483647)
    .default(0),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(10).default(3),
  LOG_LEVEL: z
    .enum(["silent", "error", "warn", "info", "debug"])
    .default("info"),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  FACEBOOK_APP_ID: z.string().optional(),
  FACEBOOK_APP_SECRET: z.string().default(""),
  FACEBOOK_API_VERSION: z
    .string()
    .regex(/^v\d+\.\d+$/)
    .default("v25.0"),
  APPLE_CLIENT_ID: z.string().min(1).optional(),
  APPLE_TEAM_ID: z.string().optional(),
  APPLE_KEY_ID: z.string().default(""),
  APPLE_PRIVATE_KEY_PATH: z.string().default(""),
  APP_STORE_PURCHASE_API_URL: httpsOrigin.optional(),
  APP_STORE_PURCHASE_ENVIRONMENT: z
    .enum(["Sandbox", "Production"])
    .default("Sandbox"),
  APP_STORE_PURCHASE_SETTLEMENT_ENABLED: flag,
  APP_STORE_PURCHASE_ROOT_PATH: z.string().default(""),
  ADMOB_SSV_ENABLED: flag,
  ADMOB_REWARDED_UNIT_ID: z
    .string()
    .default("ca-app-pub-2972187520207492/2927598891"),
  ADMOB_PRODUCER_REWARDED_UNIT_ID: z
    .string()
    .default("ca-app-pub-2972187520207492/2798328693"),
  PUFFLOOP_APP_STORE_ID: z.coerce.number().int().positive().optional(),
  PUFFLOOP_ADMOB_UNIT: z.string().default(""),
  KATLA_APP_STORE_ID: z.coerce.number().int().positive().optional(),
  KATLA_ADMOB_IOS_LIFE_UNIT: z.string().default(""),
  KATLA_ADMOB_IOS_DIAMOND_UNIT: z.string().default(""),
  KATLA_ADMOB_ANDROID_LIFE_UNIT: z.string().default(""),
  KATLA_ADMOB_ANDROID_DIAMOND_UNIT: z.string().default(""),
  ACCOUNT_DELETION_ENABLED: flag,
});
export type Config = z.infer<typeof schema> & {
  tenant: (typeof tenants)[keyof typeof tenants];
  APPLE_CLIENT_ID: string;
  APPLE_TEAM_ID: string;
  FACEBOOK_APP_ID: string;
};
export const parseConfig = (input: NodeJS.ProcessEnv): Config => {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw Error(
      `Invalid configuration keys: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`,
    );
  const config = parsed.data;
  const tenant = tenants[config.APP_TENANT];
  const database = new URL(config.DATABASE_URL).pathname.slice(1);
  if (
    !database.startsWith(tenant.databasePrefix) ||
    !/^[a-z0-9_]+$/.test(database.slice(tenant.databasePrefix.length))
  )
    throw Error("Tenant database required");
  if (
    config.NODE_ENV === "test" &&
    config.APP_TENANT === "masterland" &&
    !database.startsWith("masterland_test")
  )
    throw Error("Test database required");
  if (
    config.APP_TENANT === "katlapatla" &&
    config.API_URL === "https://api-test.erdapi.com" &&
    !database.startsWith("katlapatla_test")
  )
    throw Error("Katla Patla sandbox database required");
  if (
    config.APP_TENANT === "katlapatla" &&
    config.API_URL === "https://api.erdapi.com" &&
    database.startsWith("katlapatla_test")
  )
    throw Error("Katla Patla production database required");
  if (config.APP_TENANT === "puffloop") {
    const sandbox = database.startsWith("puffloop_test");
    if ((config.NODE_ENV === "test" && !sandbox) ||
        (config.API_URL === "https://api-test.erdapi.com" && !sandbox) ||
        (config.API_URL === "https://api.erdapi.com" && database !== "puffloop_prod") ||
        (config.NODE_ENV === "production" && config.API_URL !== "https://api.erdapi.com"))
      throw Error("Puffloop environment mismatch");
  }
  if (config.NODE_ENV === "production" && config.APP_TENANT === "tenant-test")
    throw Error("Test tenant is local only");
  if (config.APPLE_CLIENT_ID && config.APPLE_CLIENT_ID !== tenant.appleClientID)
    throw Error("Apple client ID must match the tenant");
  if (
    config.NODE_ENV === "production" &&
    (!config.API_URL.startsWith("https://") ||
      !config.SITE_ORIGIN.startsWith("https://"))
  )
    throw Error("Production requires HTTPS");
  return {
    ...config,
    tenant,
    APPLE_CLIENT_ID: tenant.appleClientID,
    APPLE_TEAM_ID: config.APPLE_TEAM_ID ?? tenant.appleTeamID,
    FACEBOOK_APP_ID: config.FACEBOOK_APP_ID ?? tenant.facebookAppID,
  };
};
