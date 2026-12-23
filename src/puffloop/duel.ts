import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { App } from "../http.js";
import { ApiError, ownerLock, type Executor } from "../core.js";
import { requireSession } from "../sessions.js";
import { wallet } from "./wallet.js";
import {
  roundBody,
  fire,
  replay,
  type Snapshot,
  type Board,
} from "./engine.js";
const params = z.object({ id: z.uuid() });
const path = "/v1/tenants/puffloop/duel/:id";
async function find(tx: Executor, id: string) {
  const [row] =
    await tx`select id,board,points,combo from duels where id=${id} and expires_at>now()`;
  if (!row) throw new ApiError("not_found");
  return {
    id: row.id as string,
    board: row.board as Board,
    points: Number(row.points),
    combo: Number(row.combo),
  };
}
let template: string | undefined;
function page() {
  if (!template) {
    let html = readFileSync(
      new URL("./web/index.html", import.meta.url),
      "utf8",
    );
    for (const name of [
      "Sunny",
      "Mint",
      "Bat",
      "Ember",
      "King",
      "Star",
      "Valley",
    ]) {
      const image = readFileSync(
        new URL("./web/" + name + ".png", import.meta.url),
      ).toString("base64");
      html = html.replaceAll(
        "@@" + name + "@@",
        "data:image/png;base64," + image,
      );
    }
    template = html;
  }
  return template;
}
export function registerDuel(app: App) {
  app.post(
    "/v1/duels",
    {
      schema: {
        body: z.strictObject({
          round: roundBody,
          turn: z.number().int().min(1).max(256),
        }),
      },
      config: { rateLimit: { max: 12, timeWindow: "1 minute" } },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const { round, turn } = request.body;
      if (
        turn > round.shots.length ||
        (round.daily &&
          round.daily >
            Number(new Date().toISOString().slice(0, 10).replaceAll("-", "")))
      )
        throw new ApiError("validation");
      return app.db.begin(async (tx) => {
        await ownerLock(tx, userID);
        const [existing] =
          await tx`select id from duels where owner=${userID} and round_id=${round.id} and turn=${turn} and expires_at>now()`;
        if (existing) return find(tx, existing.id);
        if (round.reviveAd) {
          const [ad] =
            await tx`select 1 from economy_ad_intents where id=${round.reviveAd} and user_id=${userID} and round_id=${round.id} and kind='revive' and transaction_id is not null`;
          if (!ad) throw new ApiError("forbidden");
        }
        const snap: Snapshot = { turn };
        const end = replay(round, (await wallet(tx, userID)).bank, snap);
        if (
          !end.complete ||
          !snap.board ||
          snap.combo === undefined ||
          snap.points === undefined
        )
          throw new ApiError("validation");
        const [created] =
          await tx`insert into duels(owner,round_id,turn,board,points,combo) values(${userID},${round.id},${turn},${tx.json(snap.board)},${snap.points},${snap.combo}) returning id`;
        return find(tx, created!.id);
      });
    },
  );
  app.get("/v1/duels/:id", { schema: { params } }, async (request) => {
    await requireSession(app, request);
    return find(app.db, request.params.id);
  });
  app.get(
    path,
    {
      schema: { params },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const stage = await find(app.db, request.params.id);
      const nonce = randomBytes(18).toString("base64");
      const store = app.config.PUFFLOOP_APP_STORE_ID;
      return reply
        .header(
          "Content-Security-Policy",
          "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; img-src data:; style-src 'nonce-" +
            nonce +
            "'; script-src 'nonce-" +
            nonce +
            "'",
        )
        .type("text/html; charset=utf-8")
        .send(
          page()
            .replaceAll("@@NONCE@@", nonce)
            .replace(
              "@@DATA@@",
              JSON.stringify(stage).replaceAll("<", "\\u003c"),
            )
            .replace(
              "@@APP@@",
              "puffloop://duel/" +
                stage.id +
                "?env=" +
                (app.config.API_URL.includes("api-test")
                  ? "sandbox"
                  : "production"),
            )
            .replace(
              "@@STORE@@",
              store
                ? '<a href="https://apps.apple.com/app/id' +
                    store +
                    '">App Store</a>'
                : "",
            ),
        );
    },
  );
  app.post(
    path + "/shot",
    {
      schema: {
        params,
        body: z.strictObject({
          angle: z.number().int().min(-1600000).max(1600000),
          first: z.boolean(),
        }),
      },
      config: { rateLimit: { max: 45, timeWindow: "1 minute" } },
    },
    async (request) => {
      const { id } = request.params;
      const { angle, first } = request.body;
      const { board } = await find(app.db, id);
      const result = fire(board, angle);
      await app.db`update duels set starts=starts+${first ? 1 : 0},best_points=greatest(best_points,${result.points}),best_combo=greatest(best_combo,${result.combo}) where id=${id}`;
      return result;
    },
  );
}
