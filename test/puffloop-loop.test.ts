import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parseConfig } from "../src/config.js";
import { connect } from "../src/db/client.js";
import { buildApp } from "../src/http.js";
import { arena, dateKey, rollover } from "../src/puffloop/journey.js";
import { fire, replay } from "../src/puffloop/engine.js";
import { sessionSchema } from "../src/sessions.js";
test("the 17-hit trailer, daily missions and UTC streak reset", () => {
  const shot = arena();
  assert.equal(shot.combo, 17);
  assert.equal(shot.points, 18200);
  assert.equal(fire(shot.board, -1480000).points, 18200);
  const t = Date.UTC(2027, 1, 28),
    a = rollover(undefined, t);
  a.lastVisit = a.day;
  a.streak = 3;
  a.xp = 120;
  a.premium = true;
  a.owned = ["fire"];
  const b = rollover(a, t + 86400000);
  assert.equal(b.streak, 3);
  assert.equal(b.premium, false);
  assert.equal(b.xp, 0);
  assert.deepEqual(b.owned, ["fire"]);
  assert.equal(rollover(a, t + 172800000).streak, 0);
});
const url = process.env.PUFFLOOP_TEST_DATABASE_URL;
test(
  "Puffloop isolated challenges, rewards, privacy and first-loss scores",
  { skip: !url },
  async () => {
    assert.equal(new URL(url!).hostname, "127.0.0.1");
    assert.match(new URL(url!).pathname, /^\/puffloop_test_/);
    const config = parseConfig({
      APP_TENANT: "puffloop",
      DATABASE_URL: url,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      ACCOUNT_DELETION_ENABLED: "true",
    });
    const db = connect(config),
      app = await buildApp(config, db);
    const a = sessionSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/v1/auth/guest",
          headers: { app: "puffloop" },
          payload: { request_id: randomUUID() },
        })
      ).json(),
    );
    const id = a.user.id,
      headers = {
        app: "puffloop",
        authorization: "Bearer " + a.access_token,
        "x-erdapi-owner": id,
      };
    const post = (url: string, payload: object) =>
      app.inject({ method: "POST", url, payload, headers });
    const get = (url: string) => app.inject({ url, headers });
    const act = (action: string, props = {}) =>
      post("/v1/loop/claim", {
        id: randomUUID(),
        day: dateKey(),
        action,
        ...props,
      });
    try {
      const visit = randomUUID();
      assert.equal((await act("visit", { id: visit })).json().bank, 10);
      assert.equal((await act("visit", { id: visit })).json().bank, 10);
      assert.equal((await act("visit")).statusCode, 409);
      assert.equal((await act("six")).statusCode, 409);
      const round = {
        id: randomUUID(),
        shots: [0] as number[],
        rules: 1 as const,
      };
      while (!replay(round, 0).complete) round.shots.push(0);
      const initial = replay(round, 0);
      const r = await post("/v1/duels", { round, turn: 1 });
      assert.equal(r.statusCode, 200, r.body);
      const link = r.json();
      assert.equal(link.combo, 6);
      assert.equal(link.points, 1050);
      assert(!r.body.includes(id));
      assert(!r.body.includes(round.id));
      const path = "/v1/tenants/puffloop/duel/" + link.id;
      const visitors = await Promise.all(
        [1, 2].map(() =>
          app.inject({ url: path, headers: { app: "puffloop" } }),
        ),
      );
      assert(visitors.every((v) => v.statusCode === 200));
      const page = await app.inject({
        url: path,
        headers: { app: "puffloop" },
      });
      assert.equal(page.statusCode, 200);
      assert(page.body.includes("puffloop://duel/"));
      assert(!page.body.includes("@@"));
      assert.match(String(page.headers["content-security-policy"]), /nonce-/);
      const result = await app.inject({
        url: path + "/shot",
        method: "POST",
        headers: { app: "puffloop" },
        payload: { angle: 0, first: true },
      });
      assert.equal(result.json().points, 1050);
      assert.equal((await get("/v1/save")).json().bank, 10);
      assert.equal((await get("/v1/loop")).json().invites[0].starts, 1);
      assert.equal(
        (await post("/v1/loop/erase-invite", { id: link.id })).statusCode,
        200,
      );
      assert.equal((await get(path)).statusCode, 404);
      assert.equal((await act("event", { angle: 0 })).statusCode, 200);
      assert.equal((await act("event", { angle: 0 })).statusCode, 409);
      assert.equal((await act("ticket", { ad: randomUUID() })).statusCode, 403);
      const ticket = randomUUID(),
        intent = randomUUID();
      await db`insert into economy_ad_intents(id,user_id,round_id,kind,transaction_id,expires_at)values(${intent},${id},${ticket},'ticket',${randomUUID()},now()+interval '5 minutes')`;
      assert.equal(
        (await act("ticket", { id: ticket, ad: intent })).statusCode,
        200,
      );
      assert.equal((await act("event", { angle: 0 })).statusCode, 200);
      assert.equal((await act("event", { angle: 0 })).statusCode, 409);
      await db`update game_saves set payload=jsonb_set(payload,'{bank}','6000') where user_id=${id}`;
      assert.equal((await act("style", { item: "fire" })).json().bank, 5300);
      assert.equal((await act("style", { item: "fire" })).json().bank, 5300);
      assert.equal((await act("style", { item: "royal" })).statusCode, 409);
      assert.equal((await act("pass")).json().bank, 3850);
      assert.equal((await act("starter")).json().bank, 3250);
      assert.equal(
        (await act("tier", { step: 4, premium: true })).statusCode,
        409,
      );
      const extended = {
        ...round,
        shots: [...round.shots, 0],
        revive: round.shots.length,
      };
      while (!replay(extended, 6000).complete) extended.shots.push(0);
      const saved = await post("/v1/economy/rounds", extended);
      assert.equal(saved.statusCode, 200, saved.body);
      assert(saved.json().best > initial.score);
      assert.equal(
        (await get("/v1/ranking?period=all")).json().me.score,
        initial.score,
      );
      assert.equal((await act("six")).statusCode, 200);
      const e = {
        id: randomUUID(),
        event: "open",
        mode: "home",
        at: Date.now(),
        amount: 0,
      };
      for (let i = 0; i < 2; i++)
        assert.equal(
          (await post("/v1/loop/events", { enabled: true, events: [e] }))
            .statusCode,
          200,
        );
      assert.equal(
        (await db`select id from loop_events where user_id=${id}`).length,
        1,
      );
      await post("/v1/loop/events", { enabled: false, events: [] });
      assert.equal(
        (await db`select id from loop_events where user_id=${id}`).length,
        0,
      );
    } finally {
      await db`delete from economy_ad_intents where user_id=${id}`;
      await db`delete from users where id=${id}`;
      await app.close();
      await db.end();
    }
  },
);
