import { z } from "zod";
import type { App } from "../http.js";
import { ApiError, errors } from "../core.js";
import { requireSession } from "../sessions.js";
import {
  ensureRankingProfile,
  registerRankingProfileRoutes,
} from "../ranking.js";
import { registerRoundRanking } from "../round-ranking.js";
import { roundBody, replay } from "./engine.js";
import { mutate, skin, wallet, walletSchema } from "./wallet.js";
import { registerStore } from "./store.js";
import { registerAds } from "./ads.js";

import { registerLoop } from "./loop.js";
import { registerDuel } from "./duel.js";
import { recordGame } from "./journey.js";
export const registerPuffloop = (app: App) => {
  registerRankingProfileRoutes(app, 14);
  registerRoundRanking(app);
  registerStore(app);
  registerAds(app);
  registerLoop(app);
  registerDuel(app);
  const response = { 200: walletSchema, ...errors };
  app.get("/v1/save", { schema: { response } }, async (request) => {
    const { userID } = await requireSession(app, request);
    return wallet(app.db, userID);
  });
  app.post(
    "/v1/economy/skin",
    { schema: { body: z.strictObject({ id: z.uuid(), skin }), response } },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const body = request.body;
      return app.db.begin((tx) =>
        mutate(tx, userID, body, async (w) => {
          if (!w.unlocked.includes(body.skin)) {
            const price = { Sunny: 0, Mint: 450, Rose: 1500 }[body.skin];
            if (w.bank < price) throw new ApiError("conflict");
            w.bank -= price;
            w.unlocked.push(body.skin);
          }
          w.skin = body.skin;
        }),
      );
    },
  );
  app.post(
    "/v1/economy/rounds",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: { body: roundBody, response },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const body = request.body;
      return app.db.begin((tx) =>
        mutate(tx, userID, body, async (w) => {
          const { daily, id } = body;
          if (daily) {
            const date = String(daily);
            const iso =
              date.slice(0, 4) + "-" + date.slice(4, 6) + "-" + date.slice(6);
            const d = Date.parse(iso);
            if (
              !Number.isFinite(d) ||
              new Date(d).toISOString().slice(0, 10) !== iso ||
              d > Date.now()
            )
              throw new ApiError("validation");
          }
          await ensureRankingProfile(
            tx,
            userID,
            request.headers["accept-language"],
          );
          const result = replay(body, w.bank);
          for (const [kind, intent] of [
            ["revive", body.reviveAd],
            ["double", body.doubleAd],
          ] as const) {
            if (!intent) continue;
            const [reward] =
              await tx`update economy_ad_intents set redeemed_at=now() where id=${intent}
         and kind=${kind} and user_id=${userID} and round_id=${id} and transaction_id is not null
         and redeemed_at is null returning id`;
            if (!reward) throw new ApiError("forbidden");
          }
          const { score, combo, stars, complete, survived, cost } = result;
          const [round] =
            await tx`insert into rounds(id,user_id,score,personal_score,stars,combo,daily_id,completed_at)
       values (${id},${userID},${result.ranked ?? score},${score},${stars},${combo},${daily ?? null},case when ${complete} then now() end)
       on conflict do nothing returning id`;
          if (!round) throw new ApiError("conflict");
          w.bank += stars * (body.doubleAd ? 2 : 1) - cost;
          if (complete) recordGame(w, combo);
          w.bestCombo = Math.max(w.bestCombo, combo);
          if (!daily) w.best = Math.max(w.best, score);
          else {
            if (w.lastDay <= daily) {
              w.dailyBest =
                w.lastDay === daily ? Math.max(w.dailyBest, score) : score;
              w.lastDay = daily;
            }
            if (
              survived &&
              daily > w.bonusDay &&
              String(daily) ===
                new Date().toISOString().slice(0, 10).replaceAll("-", "")
            ) {
              w.bank += 50;
              w.bonusDay = daily;
            }
          }
        }),
      );
    },
  );
};
