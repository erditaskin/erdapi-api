import { z } from "zod";
import { ApiError, errors, hash, ownerLock, uuid } from "../core.js";
import type { App } from "../http.js";
import { readDevice, requireSession } from "../sessions.js";
import { verifyAdmobSignature } from "../rewards/signature.js";
import { verifierKeys } from "../rewards/routes.js";
import {
  loadPurchaseVerifier,
  purchaseEnvironment,
  purchaseEnvironmentForOrigin,
  validatePurchase,
} from "../purchases/apple.js";
import {
  readWallet,
  regenerate,
  recordTransaction,
  saveWallet,
  walletSchema,
  walletView,
} from "./economy.js";

const kindSchema = z.enum(["life", "diamond"]);
type Kind = z.infer<typeof kindSchema>;
const limit = (kind: Kind) => (kind === "life" ? 3 : 2);
const bundle = "com.erditaskin.kpMobile";
const catalog = new Map(
  [20, 60, 150, 400].map((amount) => [bundle + ".diamonds" + amount, amount]),
);
const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);
export function registerKatlaMonetization(app: App) {
  const { config } = app;
  const unit = (os: "ios" | "android", kind: Kind) =>
    os === "ios"
      ? kind === "life"
        ? config.KATLA_ADMOB_IOS_LIFE_UNIT
        : config.KATLA_ADMOB_IOS_DIAMOND_UNIT
      : kind === "life"
        ? config.KATLA_ADMOB_ANDROID_LIFE_UNIT
        : config.KATLA_ADMOB_ANDROID_DIAMOND_UNIT;
  const environment = purchaseEnvironment.parse(
    config.APP_STORE_PURCHASE_ENVIRONMENT,
  );
  const storeEnabled = Boolean(
    config.APP_STORE_PURCHASE_SETTLEMENT_ENABLED &&
    config.KATLA_APP_STORE_ID &&
    config.APP_STORE_PURCHASE_ROOT_PATH &&
    purchaseEnvironmentForOrigin(config.API_URL) === environment &&
    (environment === "Production" ||
      new URL(config.DATABASE_URL).pathname.startsWith("/katlapatla_test")),
  );
  let verifier: ReturnType<typeof loadPurchaseVerifier> | undefined;
  const apple = () => {
    if (!storeEnabled) throw new ApiError("disabled");
    verifier ??= loadPurchaseVerifier(
      config.APP_STORE_PURCHASE_ROOT_PATH,
      environment,
      bundle,
      config.KATLA_APP_STORE_ID,
    ).catch(() => {
      verifier = undefined;
      throw new ApiError("provider_unavailable");
    });
    return verifier;
  };
  app.get(
    "/v1/economy/store",
    {
      schema: {
        response: {
          200: z.object({
            products: z.array(z.string()),
            ads: z.object({ life: z.boolean(), diamond: z.boolean() }),
            ad_remaining: z.object({ life: z.number().int(), diamond: z.number().int() }),
            google: z.boolean(),
            apple: z.boolean(),
          }),
          ...errors,
        },
      },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const device = readDevice(config, request);
      const os = device?.os ?? "ios";
      const usage = await app.db`select kind,count(*)::int as count from economy_ad_intents
        where user_id=${userID} and reward_day=${utcDay(Date.now())}
        and (transaction_id is not null or expires_at>now()) group by kind`;
      const remaining = (kind: Kind) => Math.max(0, limit(kind) - Number(usage.find((row) => row.kind === kind)?.count ?? 0));
      return {
        products:
          storeEnabled && os === "ios" ? Array.from(catalog.keys()) : [],
        ads: {
          life: config.ADMOB_SSV_ENABLED && !!unit(os, "life"),
          diamond: config.ADMOB_SSV_ENABLED && !!unit(os, "diamond"),
        },
        ad_remaining: { life: remaining("life"), diamond: remaining("diamond") },
        google: !!config.GOOGLE_CLIENT_ID && !!config.GOOGLE_CLIENT_SECRET,
        apple: os === "ios",
      };
    },
  );
  app.post(
    "/v1/economy/ad/prepare",
    {
      schema: {
        body: z.strictObject({ kind: kindSchema }),
        response: {
          200: z.object({
            intent_id: z.uuid(),
            user_id: z.uuid(),
            ad_unit: z.string(),
            remaining: z.number().int(),
          }),
          ...errors,
        },
      },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const device = readDevice(config, request);
      const kind = request.body.kind;
      if (!config.ADMOB_SSV_ENABLED || !device || !unit(device.os, kind))
        throw new ApiError("disabled");
      return app.db.begin(async (tx) => {
        await ownerLock(tx, userID);
        const wallet = regenerate(await readWallet(tx, userID), Date.now());
        if (kind === "life" && wallet.lives === 5)
          throw new ApiError("conflict");
        const day = utcDay(Date.now());
        const [usage] =
          await tx`select count(*)::int as count from economy_ad_intents where user_id=${userID} and reward_day=${day} and kind=${kind}
        and (transaction_id is not null or expires_at>now())`;
        const used = Number(usage?.count ?? 0);
        if (used >= limit(kind)) throw new ApiError("conflict");
        const id = uuid();
        await tx`insert into economy_ad_intents(id,user_id,kind,reward_day,expires_at) values (${id},${userID},${kind},${day},now()+interval '15 minutes')`;
        return {
          intent_id: id,
          user_id: userID,
          ad_unit: unit(device.os, kind),
          remaining: limit(kind) - used - 1,
        };
      });
    },
  );
  app.post(
    "/v1/economy/ad/:id/claim",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        response: {
          200: z.object({ credited: z.boolean(), wallet: walletSchema }),
          ...errors,
        },
      },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      return app.db.begin(async (tx) => {
        await ownerLock(tx, userID);
        const [intent] =
          await tx`select * from economy_ad_intents where id=${request.params.id} and user_id=${userID} for update`;
        if (!intent) throw new ApiError("not_found");
        const before = regenerate(await readWallet(tx, userID), Date.now());
        if (intent.redeemed_at)
          return { credited: true, wallet: walletView(before) };
        if (
          !intent.transaction_id ||
          (intent.kind === "life" && before.lives === 5)
        )
          return { credited: false, wallet: walletView(before) };
        const now = Date.now(),
          lives = before.lives + (intent.kind === "life" ? 1 : 0);
        const after = {
          ...before,
          lives,
          diamonds: before.diamonds + (intent.kind === "diamond" ? 2 : 0),
          refillAt: lives === 5 ? null : before.refillAt,
          eventAt: now,
        };
        await saveWallet(tx, userID, after);
        await recordTransaction(
          tx,
          userID,
          "ad:" + request.params.id,
          "rewarded_ad",
          hash(String(intent.transaction_id)),
          before,
          after,
        );
        await tx`update economy_ad_intents set redeemed_at=now() where id=${request.params.id}`;
        return { credited: true, wallet: walletView(after) };
      });
    },
  );
  app.get(
    "/v1/tenants/katlapatla/admob/ssv",
    {
      schema: {
        querystring: z.record(z.string(), z.string()),
        response: { 200: z.object({ status: z.string() }), ...errors },
      },
    },
    async (request) => {
      const keys = await verifierKeys(request.query.key_id ?? "");
      let params: URLSearchParams;
      try {
        params = verifyAdmobSignature(config.API_URL + request.raw.url, keys);
      } catch {
        throw new ApiError("validation");
      }
      if (!config.ADMOB_SSV_ENABLED) {
        return { status: "verified_rewards_disabled" };
      }
      const input = z
        .object({
          user: z.uuid(),
          intent: z.uuid(),
          transaction: z.string().regex(/^[a-f0-9]{16,128}$/i),
          stamp: z.coerce.number().int(),
          unit: z.string(),
          item: kindSchema,
          amount: z.literal("1"),
        })
        .safeParse({
          user: params.get("user_id"),
          intent: params.get("custom_data"),
          transaction: params.get("transaction_id"),
          stamp: params.get("timestamp"),
          unit: params.get("ad_unit"),
          item: params.get("reward_item"),
          amount: params.get("reward_amount"),
        });
      if (!input.success) throw new ApiError("validation");
      const d = input.data,
        now = Date.now();
      if (
        d.stamp < now - 86400000 ||
        d.stamp > now + 300000 ||
        ![unit("ios", d.item), unit("android", d.item)].some(
          (u) => u && u.split("/").at(-1) === d.unit,
        )
      )
        throw new ApiError("validation");
      return app.db.begin(async (tx) => {
        await ownerLock(tx, d.user);
        const [intent] =
          await tx`select * from economy_ad_intents where id=${d.intent} and user_id=${d.user} and reward_day=${utcDay(d.stamp)} for update`;
        if (
          !intent ||
          intent.kind !== d.item ||
          d.stamp > intent.expires_at.getTime()
        )
          throw new ApiError("validation");
        if (intent.transaction_id) {
          if (intent.transaction_id !== d.transaction)
            throw new ApiError("conflict");
          return { status: "duplicate" };
        }
        await tx`update economy_ad_intents set transaction_id=${d.transaction} where id=${d.intent}`;
        return { status: "verified" };
      });
    },
  );
  app.post(
    "/v1/economy/purchase/apple",
    {
      schema: {
        body: z.strictObject({
          signed_transaction: z.string().min(32).max(24000),
        }),
        response: { 200: walletSchema, ...errors },
      },
    },
    async (request) => {
      const session = await requireSession(app, request);
      if (session.kind !== "registered") throw new ApiError("forbidden");
      const verifier = await apple();
      const payload = await verifier
        .verifyAndDecodeTransaction(request.body.signed_transaction)
        .catch(() => {
          throw new ApiError("validation");
        });
      const purchase = validatePurchase(
        payload,
        session.userID,
        environment,
        bundle,
        catalog,
      );
      return app.db.begin(async (tx) => {
        const owner = session.userID;
        await ownerLock(tx, owner);
        const before = regenerate(await readWallet(tx, owner), Date.now());
        const [existing] =
          await tx`select user_id,product_id,refunded_at from economy_purchases where store='apple' and environment=${environment} and transaction_id=${purchase.transactionId}`;
        if (existing) {
          if (
            existing.user_id !== owner ||
            existing.product_id !== purchase.productId ||
            existing.refunded_at
          )
            throw new ApiError("forbidden");
          return walletView(before);
        }
        const after = {
          ...before,
          diamonds: before.diamonds + purchase.gems,
          eventAt: Date.now(),
        };
        await tx`insert into economy_purchases(store,environment,transaction_id,user_id,product_id,diamonds)
        values ('apple',${environment},${purchase.transactionId},${owner},${purchase.productId},${purchase.gems})`;
        await saveWallet(tx, owner, after);
        await recordTransaction(
          tx,
          owner,
          "apple:" + environment + ":" + purchase.transactionId,
          "purchase",
          hash(purchase.transactionId),
          before,
          after,
        );
        return walletView(after);
      });
    },
  );
  app.post(
    "/v1/tenants/katlapatla/apple/notifications",
    {
      schema: {
        body: z.strictObject({ signedPayload: z.string().min(32).max(24000) }),
        response: { 200: z.object({ accepted: z.boolean() }), ...errors },
      },
    },
    async (request) => {
      const verifier = await apple();
      const notification = await verifier
        .verifyAndDecodeNotification(request.body.signedPayload)
        .catch(() => {
          throw new ApiError("validation");
        });
      if (
        notification.notificationType !== "REFUND" &&
        notification.notificationType !== "REVOKE"
      )
        return { accepted: true };
      const signed = notification.data?.signedTransactionInfo;
      if (!signed) throw new ApiError("validation");
      const payload = await verifier
        .verifyAndDecodeTransaction(signed)
        .catch(() => {
          throw new ApiError("validation");
        });
      if (
        !payload.appAccountToken ||
        !payload.transactionId ||
        payload.bundleId !== bundle
      )
        throw new ApiError("validation");
      const owner = payload.appAccountToken.toLowerCase(),
        id = payload.transactionId;
      await app.db.begin(async (tx) => {
        await ownerLock(tx, owner);
        const [record] =
          await tx`select diamonds,refunded_at from economy_purchases where store='apple' and environment=${environment} and transaction_id=${id} and user_id=${owner} for update`;
        if (!record) {
          const amount = catalog.get(payload.productId ?? "");
          if (!amount) throw new ApiError("validation");
          await tx`insert into economy_purchases(store,environment,transaction_id,user_id,product_id,diamonds,refunded_at)
          values ('apple',${environment},${id},${owner},${payload.productId!},${amount},now()) on conflict do nothing`;
          return;
        }
        if (record.refunded_at) return;
        const before = regenerate(await readWallet(tx, owner), Date.now());
        const after = {
          ...before,
          diamonds: Math.max(0, before.diamonds - Number(record.diamonds)),
          eventAt: Date.now(),
        };
        await saveWallet(tx, owner, after);
        await recordTransaction(
          tx,
          owner,
          "refund:" + environment + ":" + id,
          "refund",
          hash(id),
          before,
          after,
        );
        await tx`update economy_purchases set refunded_at=now() where store='apple' and environment=${environment} and transaction_id=${id}`;
      });
      return { accepted: true };
    },
  );
}
