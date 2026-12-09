import { readFile } from "node:fs/promises";
import { ApiError } from "./core.js";
import type { App } from "./http.js";
import { z } from "zod";

const copy = (max: number) => z.strictObject({
  tr: z.string().trim().min(1).max(max),
  en: z.string().trim().min(1).max(max),
});

export const launchMessageSchema = z.strictObject({
  id: z.string().regex(/^[\w-]{1,80}$/),
  kind: z.enum(["release", "announcement", "campaign", "action"]),
  title: copy(100),
  body: copy(2500),
  startsAt: z.iso.datetime({ offset: true }).optional(),
  endsAt: z.iso.datetime({ offset: true }).optional(),
  appVersion: z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
  action: z.strictObject({ target: z.enum(["atlas", "cities", "market"]), label: copy(40) }).optional(),
}).refine((message) => (message.kind === "action") === Boolean(message.action))
  .refine(({ startsAt, endsAt }) => !startsAt || !endsAt || Date.parse(startsAt) < Date.parse(endsAt));
export type LaunchMessage = z.infer<typeof launchMessageSchema>;

export const appConfigSchema = z.strictObject({
  version: z.literal(1),
  launchMessages: z.array(launchMessageSchema).max(30)
    .refine((messages) => new Set(messages.map(({ id }) => id)).size === messages.length).optional(),
  gemStoreEnabled: z.boolean(),
  rewardedAdsEnabled: z.boolean(),
  announcement: z.strictObject({
    tr: z.string().trim().min(1).max(500),
    en: z.string().trim().min(1).max(500),
  }).nullable(),
});
export type AppConfig = z.infer<typeof appConfigSchema>;

export const defaultAppConfig: AppConfig = {
  version: 1, gemStoreEnabled: true, rewardedAdsEnabled: true, announcement: null,
};

export function registerAppConfig(app: App) {
  app.get("/v1/app-config", { schema: { response: { 200: appConfigSchema } } }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.headers.app !== app.config.APP_TENANT) throw new ApiError("not_found");
    const path = process.env.ERDAPI_APP_CONFIG_FILE;
    if (!path) throw new ApiError("not_found");
    try {
      return appConfigSchema.parse(JSON.parse(await readFile(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ApiError("not_found");
      throw error;
    }
  });
}
