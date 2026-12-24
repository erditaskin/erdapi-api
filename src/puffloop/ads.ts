import { z } from "zod";
import type { App } from "../http.js";
import { ApiError, errors, ownerLock, uuid } from "../core.js";
import { requireSession } from "../sessions.js";
import { verifyAdmobSignature } from "../rewards/signature.js";
import { verifierKeys } from "../rewards/routes.js";

const kind = z.enum(["revive", "double", "gift", "ticket"]);
export const registerAds = (app: App) => {
  const unit = app.config.PUFFLOOP_ADMOB_UNIT;
  const enabled = app.config.ADMOB_SSV_ENABLED && unit;
  app.post(
    "/v1/economy/ad/prepare",
    {
      schema: {
        body: z.strictObject({ kind, round_id: z.uuid() }),
        response: {
          200: z.object({ intent_id: z.uuid(), user_id: z.uuid() }),
          ...errors,
        },
      },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      if (!enabled) throw new ApiError("disabled");
      return app.db.begin(async (tx) => {
        await ownerLock(tx, userID);
        const [usage] =
          await tx`select count(*)::int as n from economy_ad_intents where user_id=${userID}
       and created_at>=date_trunc('day',now() at time zone 'UTC') at time zone 'UTC'
       and (transaction_id is not null or expires_at>now())`;
        if (Number(usage?.n) >= 5) throw new ApiError("conflict");
        const id = uuid();
        await tx`insert into economy_ad_intents(id,user_id,round_id,kind,expires_at)
       values(${id},${userID},${request.body.round_id},${request.body.kind},now()+interval '15 minutes')`;
        return { intent_id: id, user_id: userID };
      });
    },
  );
  app.get(
    "/v1/economy/ad/:id",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        response: { 200: z.object({ verified: z.boolean() }), ...errors },
      },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const [ad] =
        await app.db`select transaction_id from economy_ad_intents where user_id=${userID} and id=${request.params.id} and redeemed_at is null`;
      return { verified: !!ad?.transaction_id };
    },
  );
  app.get(
    "/v1/tenants/puffloop/admob/ssv",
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
        params = verifyAdmobSignature(
          app.config.API_URL + request.raw.url,
          keys,
        );
      } catch {
        throw new ApiError("validation");
      }
      // AdMob signs the console probe with sample metadata. It must never grant a reward.
      if (!enabled) return { status: "verified_rewards_disabled" };
      const user = z.uuid().parse(params.get("user_id")),
        intent = z.uuid().parse(params.get("custom_data"));
      const stamp = z.coerce.number().int().parse(params.get("timestamp"));
      const id = z
        .string()
        .regex(/^[a-f0-9]{16,128}$/i)
        .parse(params.get("transaction_id"));
      if (
        params.get("reward_amount") !== "1" ||
        params.get("reward_item") !== "puffloop" ||
        unit.split("/").at(-1) !== params.get("ad_unit") ||
        stamp < Date.now() - 86400000 ||
        stamp > Date.now() + 300000
      )
        throw new ApiError("validation");
      const [row] =
        await app.db`update economy_ad_intents set transaction_id=${id} where id=${intent} and user_id=${user}
    and ${new Date(stamp)} between created_at-interval '1 minute' and expires_at
    and (transaction_id is null or transaction_id=${id}) returning id`;
      if (!row) throw new ApiError("validation");
      return { status: "verified" };
    },
  );
};
