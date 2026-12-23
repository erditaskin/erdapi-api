import { z } from "zod";
import type { App } from "../http.js";
import { ApiError, errors, ownerLock, type Executor } from "../core.js";
import { requireSession } from "../sessions.js";
import {
  loadPurchaseVerifier,
  purchaseEnvironment,
  purchaseEnvironmentForOrigin,
  validatePurchase,
} from "../purchases/apple.js";
import { walletSchema, wallet, save } from "./wallet.js";

export const bundle = "com.erdi.puffloop";
export const catalog = new Map(
  [250, 600, 1500, 4000].map((n) => [bundle + ".stars" + n, n]),
);
const jws = z.string().min(32).max(24000);
export const settle = async (
  tx: Executor,
  owner: string,
  purchase: ReturnType<typeof validatePurchase>,
  refund = false,
) => {
  const { transactionId, environment, productId, gems: stars } = purchase;
  await ownerLock(tx, owner);
  const current = await wallet(tx, owner);
  const [existing] =
    await tx`select user_id,product_id,refunded_at from economy_purchases
   where transaction_id=${transactionId} and environment=${environment} for update`;
  if (existing) {
    if (
      existing.user_id !== owner ||
      existing.product_id !== productId ||
      (existing.refunded_at && !refund)
    )
      throw new ApiError("forbidden");
    if (!refund || existing.refunded_at) return current;
    await tx`update economy_purchases set refunded_at=now() where environment=${environment} and transaction_id=${transactionId}`;
    current.bank = Math.max(0, current.bank - stars);
  } else {
    await tx`insert into economy_purchases (environment,transaction_id,user_id,product_id,stars,purchased_at,refunded_at)
    values (${environment},${transactionId},${owner},${productId},${stars},${new Date(purchase.purchaseDate)},case when ${refund} then now() end)`;
    if (refund) return current;
    current.bank += stars;
  }
  return save(tx, owner, current);
};

export const registerStore = (app: App) => {
  const c = app.config,
    env = purchaseEnvironment.parse(c.APP_STORE_PURCHASE_ENVIRONMENT);
  const enabled = !!(
    c.APP_STORE_PURCHASE_SETTLEMENT_ENABLED &&
    c.PUFFLOOP_APP_STORE_ID &&
    c.APP_STORE_PURCHASE_ROOT_PATH &&
    purchaseEnvironmentForOrigin(c.API_URL) === env &&
    c.ACCOUNT_DELETION_ENABLED
  );
  let verifier: ReturnType<typeof loadPurchaseVerifier> | undefined;
  const apple = () => {
    if (!enabled || !c.PUFFLOOP_APP_STORE_ID) throw new ApiError("disabled");
    verifier ??= loadPurchaseVerifier(
      c.APP_STORE_PURCHASE_ROOT_PATH,
      env,
      bundle,
      c.PUFFLOOP_APP_STORE_ID,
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
            apple: z.boolean(),
            google: z.boolean(),
            facebook: z.boolean(),
            deletion: z.boolean(),
            adUnit: z.string(),
            environment: z.string(),
          }),
          ...errors,
        },
      },
    },
    async () => {
      const appleEnabled = Boolean(
        c.APPLE_PRIVATE_KEY_PATH &&
        c.APPLE_KEY_ID &&
        c.APPLE_TEAM_ID &&
        c.ACCOUNT_DELETION_ENABLED,
      );
      return {
        products: enabled
          ? [...catalog.keys()].filter((id) => !id.endsWith("stars4000"))
          : [],
        apple: appleEnabled,
        google: !!(c.GOOGLE_CLIENT_ID && c.GOOGLE_CLIENT_SECRET),
        facebook: !!(c.FACEBOOK_APP_ID && c.FACEBOOK_APP_SECRET),
        deletion: c.ACCOUNT_DELETION_ENABLED,
        adUnit: c.ADMOB_SSV_ENABLED ? c.PUFFLOOP_ADMOB_UNIT : "",
        environment: env,
      };
    },
  );
  app.get(
    "/v1/economy/purchases",
    {
      schema: {
        response: {
          200: z.array(
            z.object({
              product: z.string(),
              stars: z.number().int(),
              date: z.iso.datetime(),
              refunded: z.boolean(),
            }),
          ),
          ...errors,
        },
      },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const rows =
        await app.db`select product_id,stars,purchased_at,refunded_at from economy_purchases
    where user_id=${userID} order by purchased_at desc limit 100`;
      return rows.map((row) => ({
        product: String(row.product_id),
        stars: Number(row.stars),
        date: row.purchased_at.toISOString(),
        refunded: !!row.refunded_at,
      }));
    },
  );
  app.post(
    "/v1/economy/purchase/apple",
    {
      schema: {
        body: z.strictObject({ signed_transaction: jws }),
        response: { 200: walletSchema, ...errors },
      },
    },
    async (request) => {
      const session = await requireSession(app, request);
      if (session.kind !== "registered") throw new ApiError("forbidden");
      const v = await apple();
      const payload = await v
        .verifyAndDecodeTransaction(request.body.signed_transaction)
        .catch(() => {
          throw new ApiError("validation");
        });
      const purchase = validatePurchase(
        payload,
        session.userID,
        env,
        bundle,
        catalog,
      );
      return app.db.begin((tx) => settle(tx, session.userID, purchase));
    },
  );
  app.post(
    "/v1/tenants/puffloop/apple/notifications",
    {
      schema: {
        body: z.strictObject({ signedPayload: jws }),
        response: { 200: z.object({ accepted: z.boolean() }), ...errors },
      },
    },
    async (request) => {
      const v = await apple();
      const note = await v
        .verifyAndDecodeNotification(request.body.signedPayload)
        .catch(() => {
          throw new ApiError("validation");
        });
      if (
        note.notificationType === "REFUND" ||
        note.notificationType === "REVOKE"
      ) {
        const signed = note.data?.signedTransactionInfo;
        if (!signed) throw new ApiError("validation");
        const payload = await v.verifyAndDecodeTransaction(signed).catch(() => {
          throw new ApiError("validation");
        });
        const owner = z.uuid().parse(payload.appAccountToken).toLowerCase();
        const purchase = validatePurchase(
          { ...payload, revocationDate: undefined },
          owner,
          env,
          bundle,
          catalog,
        );
        await app.db.begin(async (tx) => {
          const [active] =
            await tx`select id from users where id=${owner} and status='active'`;
          if (active) await settle(tx, owner, purchase, true);
        });
      }
      return { accepted: true };
    },
  );
};
