import { z } from "zod";
import { ApiError, errors, hash, ownerLock, type Executor } from "../core.js";
import { requireSession } from "../sessions.js";
import type { App } from "../http.js";
import { mutate, walletSchema } from "./wallet.js";
import { actionSchema, act, dateKey, eventStage } from "./journey.js";

const signal = z.strictObject({
  id: z.uuid(),
  event: z.enum([
    "open",
    "start",
    "shot",
    "echo",
    "combo",
    "loss",
    "finish",
    "leave",
    "retry",
    "offer",
    "watch",
    "verified",
    "ad_error",
    "buy_view",
    "purchase",
    "preview",
    "share",
    "invite",
    "duel",
    "mission",
    "hint",
    "ad_value",
    "gap",
    "ad_load_error",
    "ranked",
    "invite_play",
    "exit",
    "breach",
  ]),
  mode: z.enum([
    "normal",
    "daily",
    "duel",
    "event",
    "revive",
    "double",
    "gift",
    "ticket",
    "skin",
    "shop",
    "home",
    "clip",
  ]),
  amount: z.number().int().min(0).max(100000000000),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  at: z.number().int().positive(),
});
async function variant(tx: Executor, user: string) {
  const [row] =
    await tx`select percent from loop_experiments where name='offers-v1'`;
  return parseInt(hash("offers-v1:" + user).slice(0, 8), 16) % 100 <
    Number(row?.percent ?? 0)
    ? "B"
    : "A";
}
export function registerLoop(app: App) {
  // Neither Duels nor optional measurements should outlive the retention window.
  const clean = async () => {
    await app.db`delete from duels where expires_at<=now()`;
    await app.db`delete from loop_events where occurred_at<now()-interval '30 days'`;
  };
  const schedule = () => {
    void clean().catch(() => app.log.warn("Puffloop expiry sweep failed"));
  };
  let timer: NodeJS.Timeout | undefined;
  app.addHook("onReady", async () => {
    schedule();
    timer = setInterval(schedule, 3600000);
    timer.unref();
  });
  app.addHook("onClose", async () => {
    if (timer) clearInterval(timer);
  });
  app.get("/v1/loop", async (request) => {
    const { userID } = await requireSession(app, request);
    const day = dateKey();
    const invites =
      await app.db`select id,combo,points,starts,best_combo as "bestCombo",best_points as "bestPoints" from duels where owner=${userID} and expires_at>now() order by expires_at desc limit 5`;
    const [usage] =
      await app.db`select count(*)::int as used from economy_ad_intents where user_id=${userID} and created_at>=date_trunc('day',now() at time zone 'UTC') at time zone 'UTC' and (transaction_id is not null or expires_at>now())`;
    return {
      day,
      stage: eventStage(day),
      variant: await variant(app.db, userID),
      invites,
      remaining: Math.max(0, 5 - Number(usage?.used)),
    };
  });
  app.post(
    "/v1/loop/claim",
    {
      schema: {
        body: actionSchema,
        response: { 200: walletSchema, ...errors },
      },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      return app.db.begin((tx) =>
        mutate(tx, userID, request.body, async (w) =>
          act(tx, userID, w, request.body),
        ),
      );
    },
  );
  app.post(
    "/v1/loop/events",
    {
      schema: {
        body: z.strictObject({
          enabled: z.boolean(),
          events: z.array(signal).max(40),
        }),
      },
      config: { rateLimit: { max: 24, timeWindow: "1 minute" } },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const { events, enabled } = request.body;
      return app.db.begin(async (tx) => {
        await ownerLock(tx, userID);
        if (!enabled) {
          await tx`delete from loop_events where user_id=${userID}`;
          return { ok: true };
        }
        const group = await variant(tx, userID);
        const rows = events
          .filter(
            (e) =>
              e.at > Date.now() - 7 * 86400000 && e.at <= Date.now() + 300000,
          )
          .map((e) => ({
            user_id: userID,
            id: e.id,
            event: e.event,
            mode: e.mode,
            amount: e.amount,
            currency: e.currency ?? null,
            occurred_at: new Date(e.at),
            variant: group,
          }));
        if (rows.length)
          await tx`insert into loop_events ${tx(rows)} on conflict do nothing`;
        return { ok: true };
      });
    },
  );
  app.post(
    "/v1/loop/erase-invite",
    { schema: { body: z.strictObject({ id: z.uuid() }) } },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const [removed] =
        await app.db`delete from duels where owner=${userID} and id=${request.body.id} returning id`;
      if (!removed) throw new ApiError("not_found");
      return { ok: true };
    },
  );
}
