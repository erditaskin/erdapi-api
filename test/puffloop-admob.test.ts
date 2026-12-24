import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import test from "node:test";
import { replay } from "../src/puffloop/engine.js";
import { parseConfig } from "../src/config.js";
import { connect } from "../src/db/client.js";
import { buildApp } from "../src/http.js";

const database = process.env.PUFFLOOP_TEST_DATABASE_URL;
test(
  "Puffloop signed AdMob setup and one-time double stars",
  { skip: !database },
  async (t) => {
    assert.equal(new URL(database!).hostname, "127.0.0.1");
    assert.match(new URL(database!).pathname, /^\/puffloop_test_/);
    const { publicKey, privateKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    t.mock.method(
      globalThis,
      "fetch",
      async (input: string | URL | Request) => {
        assert.equal(
          String(input),
          "https://www.gstatic.com/admob/reward/verifier-keys.json",
        );
        return Response.json({
          keys: [
            {
              keyId: 123,
              pem: publicKey.export({ type: "spki", format: "pem" }),
            },
          ],
        });
      },
    );
    function callback(params: Record<string, string>) {
      const raw = new URLSearchParams(params).toString();
      const signature = sign("sha256", Buffer.from(raw), privateKey).toString(
        "base64url",
      );
      return (
        "/v1/tenants/puffloop/admob/ssv?" +
        raw +
        "&signature=" +
        signature +
        "&key_id=123"
      );
    }
    for (const enabled of [false, true]) {
      const config = parseConfig({
        APP_TENANT: "puffloop",
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        DATABASE_URL: database,
        ADMOB_SSV_ENABLED: String(enabled),
        PUFFLOOP_ADMOB_UNIT: "ca-app-pub-3940256099942544/1712485313",
      });
      const db = connect(config),
        app = await buildApp(config, db);
      try {
        const sample = callback({
          ad_unit: "1234567890",
          transaction_id: "123456789",
        });
        assert.equal(
          (await app.inject(sample.replace("1234567890", "111"))).statusCode,
          422,
        );
        const probe = await app.inject(sample);
        if (!enabled) {
          assert.equal(probe.statusCode, 200, probe.body);
          assert.equal(probe.json().status, "verified_rewards_disabled");
          continue;
        }
        assert.notEqual(probe.statusCode, 200);
        const guest = await app.inject({
          method: "POST",
          url: "/v1/auth/guest",
          headers: { app: "puffloop" },
          payload: { request_id: randomUUID() },
        });
        const { user, access_token } = guest.json();
        const headers = {
          app: "puffloop",
          authorization: "Bearer " + access_token,
          "x-erdapi-owner": user.id,
        };
        const post = (url: string, payload: object) =>
          app.inject({ method: "POST", url, headers, payload });
        const round_id = randomUUID();
        const intent = (
          await post("/v1/economy/ad/prepare", { kind: "double", round_id })
        ).json();
        const play = { id: round_id, rules: 1 as const, shots: [0] };
        while (!replay(play, 0).complete && play.shots.length < 256)
          play.shots.push(0);
        const expected = replay(play, 0).stars * 2;
        assert.ok(expected > 0);
        const body = { ...play, doubleAd: intent.intent_id };
        assert.equal((await post("/v1/economy/rounds", body)).statusCode, 403);
        const real = {
          ad_unit: "1712485313",
          user_id: intent.user_id,
          custom_data: intent.intent_id,
          reward_item: "puffloop",
          reward_amount: "1",
          transaction_id: randomUUID().replaceAll("-", ""),
          timestamp: String(Date.now()),
        };
        for (const override of [
          { user_id: randomUUID() },
          { ad_unit: "1234567890" },
          { reward_amount: "2" },
          { reward_item: "other" },
        ]) {
          assert.equal(
            (await app.inject(callback({ ...real, ...override }))).statusCode,
            422,
          );
        }
        for (let i = 0; i < 2; i++)
          assert.equal((await app.inject(callback(real))).statusCode, 200);
        for (let i = 0; i < 2; i++)
          assert.equal(
            (await post("/v1/economy/rounds", body)).json().bank,
            expected,
          );
        assert.equal(
          (
            await app.inject({
              url: "/v1/economy/ad/" + intent.intent_id,
              headers,
            })
          ).json().verified,
          false,
        );
      } finally {
        await app.close();
        await db.end();
      }
    }
  },
);
