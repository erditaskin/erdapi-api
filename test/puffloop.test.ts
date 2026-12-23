import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Environment, Type } from "@apple/app-store-server-library";
import { parseConfig } from "../src/config.js";
import { connect } from "../src/db/client.js";
import { buildApp } from "../src/http.js";
import { signInIdentity } from "../src/auth/service.js";
import { sessionSchema } from "../src/sessions.js";
import { hash } from "../src/core.js";
import { validatePurchase } from "../src/purchases/apple.js";
import { replay, roundBody } from "../src/puffloop/engine.js";
import { bundle, catalog, settle } from "../src/puffloop/store.js";

const body = {
  id: "00000000-0000-4000-8000-000000000001",
  rules: 1 as const,
  shots: [0, 0, 0, 0, 0, 0],
};
test("Puffloop matches Swift incl. daily, validates aim and permits exactly one paid continuation", () => {
  assert.deepEqual(replay(body, 0), {
    score: 1260,
    stars: 11,
    combo: 6,
    complete: true,
    survived: false,
    cost: 0,
  });
  const daily = replay(
    {
      ...body,
      daily: 20261222,
      shots: [
        -1429537, 758842, -816871, 167183, -533868, 1101524, 933168, 871023,
        -1170281, 1328730, 143667, 1555586,
      ],
    },
    0,
  );
  assert.deepEqual([daily.score, daily.stars, daily.combo], [18910, 75, 8]);
  assert.throws(() => replay({ ...body, revive: 6 }, 38));
  assert.equal(replay({ ...body, revive: 6 }, 39).cost, 50);
  assert.throws(() => replay({ ...body, shots: [...body.shots, 0] }, 1000));
  assert.throws(() => replay({ ...body, revive: 2 }, 1000));
  for (const shots of [[], [1600001], [-0.5], Array(257).fill(0)])
    assert.equal(roundBody.safeParse({ ...body, shots }).success, false);
});
test("Puffloop rejects wrong origins, accounts, products and StoreKit environments", () => {
  const c = {
    APP_TENANT: "puffloop",
    DATABASE_URL: "postgres://localhost/puffloop_prod",
    API_URL: "https://api.erdapi.com",
  };
  assert.equal(parseConfig(c).APPLE_CLIENT_ID, bundle);
  assert.throws(() =>
    parseConfig({ ...c, DATABASE_URL: "postgres://localhost/katlapatla_prod" }),
  );
  assert.throws(() =>
    parseConfig({ ...c, API_URL: "https://api-test.erdapi.com" }),
  );
  assert.throws(() =>
    parseConfig({
      ...c,
      DATABASE_URL: "postgres://localhost/puffloop_test_apple",
    }),
  );
  const proof = transaction(randomUUID());
  for (const invalid of [
    { environment: "Production" },
    { appAccountToken: randomUUID() },
    { bundleId: "com.erditaskin.kpMobile" },
    { productId: bundle + ".stars1" },
    { quantity: 2 },
    { revocationDate: 123 },
  ])
    assert.throws(() =>
      validatePurchase(
        { ...proof, ...invalid },
        proof.appAccountToken,
        Environment.SANDBOX,
        bundle,
        catalog,
      ),
    );
});
const transaction = (owner: string) => ({
  transactionId: "41728650",
  productId: bundle + ".stars600",
  appAccountToken: owner,
  environment: Environment.SANDBOX,
  bundleId: bundle,
  quantity: 1,
  type: Type.CONSUMABLE,
  purchaseDate: Date.now(),
});
const url = process.env.PUFFLOOP_TEST_DATABASE_URL;
test(
  "Puffloop tenant, sessions, replay receipts, leaderboard, store, refund and erasure",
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
    const guest = async () => {
      const result = await app.inject({
        method: "POST",
        url: "/v1/auth/guest",
        headers: { app: "puffloop", "accept-language": "tr" },
        payload: { request_id: randomUUID() },
      });
      assert.equal(result.statusCode, 200);
      return sessionSchema.parse(result.json());
    };
    const a = await guest(),
      b = await guest(),
      owner = a.user.id;
    const headers = {
      app: "puffloop",
      authorization: "Bearer " + a.access_token,
      "x-erdapi-owner": owner,
    };
    const post = (path: string, payload: object) =>
      app.inject({ method: "POST", url: path, headers, payload });
    const get = (path: string) => app.inject({ url: path, headers });
    const send = (p: object) => post("/v1/economy/rounds", p);
    try {
      for (const wrong of [{ app: "masterland" }, { app: "katlapatla" }, {}])
        assert.equal(
          (await app.inject({ url: "/v1/bootstrap", headers: wrong }))
            .statusCode,
          422,
        );
      assert.equal(
        (
          await app.inject({
            url: "/v1/save",
            headers: { ...headers, "x-erdapi-owner": b.user.id },
          })
        ).statusCode,
        403,
      );
      assert.equal((await get("/v1/auth/me")).json().id, owner);
      assert.equal((await get("/v1/save")).json().bank, 0);
      assert.equal(
        (
          await app.inject({
            method: "PUT",
            url: "/v1/save",
            headers,
            payload: { bank: 10000 },
          })
        ).statusCode,
        404,
      );
      assert.equal((await send({ ...body, score: 123 })).statusCode, 422);
      assert.equal(
        (await send({ ...body, doubleAd: randomUUID() })).statusCode,
        403,
      );
      const responses = await Promise.all([send(body), send(body)]);
      for (const res of responses) assert.equal(res.json().bank, 11, res.body);
      assert.equal((await send({ ...body, shots: [1] })).statusCode, 409);
      assert.equal(
        (await post("/v1/economy/skin", { id: randomUUID(), skin: "Mint" }))
          .statusCode,
        409,
      );
      const renamed = await app.inject({
        method: "PUT",
        url: "/v1/ranking/profile?avatar_set=15",
        headers,
        payload: { name: "Yankı", avatar: 14 },
      });
      assert.equal(renamed.statusCode, 200);
      for (const period of ["month", "year", "all"]) {
        const list = await get(
          "/v1/ranking?near=me&avatar_set=15&period=" + period,
        );
        assert.equal(list.statusCode, 200, list.body);
        assert.equal(list.json().me.score, 1260);
        assert.equal(list.json().me.name, "Yankı");
        assert.equal(list.json().me.avatar, 14);
      }
      assert.deepEqual((await get("/v1/economy/store")).json().products, []);
      assert.equal(
        (
          await post("/v1/economy/purchase/apple", {
            signed_transaction: "x".repeat(48),
          })
        ).statusCode,
        403,
      );
      assert.equal(
        (
          await post("/v1/economy/ad/prepare", {
            kind: "revive",
            round_id: randomUUID(),
          })
        ).statusCode,
        503,
      );
      // Use a synthetic provider identity after the shared OAuth verification boundary.
      const identity = {
        provider: "google" as const,
        subject: randomUUID(),
        email: null,
        fullName: null,
      };
      const [prior] = await db`select id from sessions where user_id=${owner} and revoked_at is null`;
      const linked = await db.begin((tx) =>
        signInIdentity(tx, config, identity, {
          id: String(prior!.id),
          userID: owner,
          kind: "guest",
          authenticatedAt: new Date(),
        }, false),
      );
      assert.equal(linked.user.id, owner);
      assert.equal(linked.user.is_anonymous, false);
      assert.equal((await get("/v1/auth/me")).statusCode, 401);
      headers.authorization = "Bearer " + linked.access_token;
      assert.equal((await get("/v1/save")).json().bank, 11);
      assert.equal((await post("/v1/auth/logout", {})).statusCode, 200);
      assert.equal((await get("/v1/auth/me")).statusCode, 401);
      const returning = await db.begin((tx) =>
        signInIdentity(tx, config, identity, null, false),
      );
      headers.authorization = "Bearer " + returning.access_token;
      assert.equal(returning.user.id, owner);
      assert.equal((await get("/v1/ranking?period=all")).json().me.score, 1260);
      assert.equal(
        (await post("/v1/economy/purchase/apple", {
          signed_transaction: "x".repeat(48),
        })).statusCode,
        503,
      );
      const proof = validatePurchase(
        transaction(owner),
        owner,
        Environment.SANDBOX,
        bundle,
        catalog,
      );
      const purchase = (refund = false) =>
        db.begin((tx) => settle(tx, owner, proof, refund));
      for (const value of await Promise.all([purchase(), purchase()]))
        assert.equal(value.bank, 611);
      assert.equal((await get("/v1/economy/purchases")).json().length, 1);
      for (const value of await Promise.all([purchase(true), purchase(true)]))
        assert.equal(value.bank, 11);
      await assert.rejects(purchase());
      const receipt = { request_id: randomUUID(), receipt: hash(randomUUID()) };
      assert.equal(
        (
          await post("/v1/account/deletion", {
            ...receipt,
            confirmation: "DELETE",
          })
        ).json().auth_deleted,
        true,
      );
      assert.equal(
        (await post("/v1/account/deletion/status", receipt)).json()
          .auth_deleted,
        true,
      );
      assert.equal((await get("/v1/save")).statusCode, 401);
      assert.equal(
        (await db`select id from rounds where user_id=${owner}`).length,
        0,
      );
    } finally {
      await db`delete from account_deletions where owner_id=${owner}`;
      await db`delete from users where id in (${owner},${b.user.id})`;
      await app.close();
      await db.end();
    }
  },
);
