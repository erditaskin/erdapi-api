import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signInIdentity } from "./dist/auth/service.js";
import { parseConfig } from "./dist/config.js";
import { hash, token } from "./dist/core.js";
import { connect } from "./dist/db/client.js";

const origin = "http://nginx:8080";
const legacyOrigin = "http://nginx:8081";
const requestID = randomUUID();
const identity = {
  provider: "apple",
  subject: randomUUID(),
  email: `${requestID}@example.invalid`,
  fullName: null,
};
const tenants = [
  { id: "masterland", prefix: "x-masterland", gold: 15 },
  { id: "tenant-test", prefix: "x-erdapi", gold: 35 },
];
const request = (app, path, options = {}, baseURL = origin) =>
  fetch(`${baseURL}${path}`, {
    ...options,
    redirect: "manual",
    headers: { ...(app ? { App: app } : {}), ...options.headers },
  });
const json = (method, body) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const savePayload = (gold) => ({
  schema: 2,
  progressionVersion: 2,
  xp: 0,
  gold,
  gems: 0,
  stamina: 100,
  energyAt: 1,
  discoveries: [],
  titles: [],
  mastery: {},
  cityID: "city1",
  cities: {
    city1: {
      board: Array(63).fill(null),
      storage: [],
      storageCapacity: 12,
      owned: ["producer1"],
      opened: ["item1"],
      batches: { producer1: { remaining: 0, readyAt: 999999 } },
      introIndex: 0,
      repeatIndex: 0,
    },
  },
  sound: true,
  reducedMotion: false,
  serial: 0,
});
const headers = ({ prefix, login }) => ({
  authorization: `Bearer ${login.access_token}`,
  [`${prefix}-owner`]: login.user.id,
});

assert.equal((await request(undefined, "/v1/bootstrap")).status, 400);
assert.equal((await request("unknown", "/v1/bootstrap")).status, 400);
assert.equal((await request(undefined, "/v1/bootstrap", {}, legacyOrigin)).status, 200);
assert.equal((await request("tenant-test", "/v1/bootstrap", {}, legacyOrigin)).status, 400);

for (const tenant of tenants) {
  const config = parseConfig({
    APP_TENANT: tenant.id,
    DATABASE_URL: tenant.id === "masterland"
      ? process.env.DATABASE_URL
      : process.env.TENANT_TEST_DATABASE_URL,
  });
  const db = connect(config);
  try {
    const guest = await request(tenant.id, "/v1/auth/guest", json("POST", { request_id: requestID }));
    assert.equal(guest.status, 200);
    const guestLogin = await guest.json();
    const [session] = await db`select id, authenticated_at from sessions where token_hash=${hash(guestLogin.access_token)}`;
    tenant.login = await db.begin((tx) => signInIdentity(tx, config, identity, {
      id: session.id,
      userID: guestLogin.user.id,
      kind: "guest",
      authenticatedAt: session.authenticated_at,
    }, false));
    assert.equal(tenant.login.user.id, guestLogin.user.id);
    assert.equal(tenant.login.user.email, identity.email);
    assert.equal((await request(tenant.id, "/v1/auth/me", {
      headers: { authorization: `Bearer ${guestLogin.access_token}` },
    })).status, 401);

    const save = json("PUT", {
      expected_revision: 0,
      request_id: requestID,
      save_payload: savePayload(tenant.gold),
    });
    const written = await request(tenant.id, "/v1/save", {
      ...save,
      headers: { ...save.headers, ...headers(tenant) },
    });
    assert.equal(written.status, 200);
    assert.deepEqual(await written.json(), { kind: "saved", revision: 1 });

    tenant.state = token();
    await db`insert into oauth_attempts (provider, state_hash, challenge, nonce, provider_verifier, expires_at)
      values ('google', ${hash(tenant.state)}, ${token()}, ${token()}, ${token()}, now()+interval '2 minutes')`;
  } finally {
    await db.end();
  }
}

const [masterland, testTenant] = tenants;
assert.notEqual(masterland.login.user.id, testTenant.login.user.id);
for (const [tenant, other] of [[masterland, testTenant], [testTenant, masterland]]) {
  const mine = await request(tenant.id, "/v1/auth/me", { headers: headers(tenant) });
  assert.equal(mine.status, 200);
  assert.equal((await mine.json()).id, tenant.login.user.id);

  const save = await request(tenant.id, "/v1/save", { headers: headers(tenant) });
  assert.equal(save.status, 200);
  assert.equal((await save.json()).payload.gold, tenant.gold);

  for (const path of ["/v1/auth/me", "/v1/save"]) {
    assert.equal((await request(other.id, path, { headers: headers(tenant) })).status, 401);
  }
  const crossWrite = json("PUT", {
    expected_revision: 1,
    request_id: randomUUID(),
    save_payload: savePayload(0),
  });
  assert.equal((await request(other.id, "/v1/save", {
    ...crossWrite,
    headers: { ...crossWrite.headers, ...headers(tenant) },
  })).status, 401);
}

const testCallback = "/v1/tenants/tenant-test/auth/google/callback";
const rejectedCallback = await request(undefined, `${testCallback}?error=access_denied&state=${masterland.state}`);
assert.equal(rejectedCallback.status, 401);
const newCallback = await request(undefined, `${testCallback}?error=access_denied&state=${testTenant.state}`);
assert.equal(newCallback.status, 302);
assert.equal(new URL(newCallback.headers.get("location")).protocol, "erdapi-tenant-test:");
const oldCallback = await request(undefined, `/v1/auth/google/callback?error=access_denied&state=${masterland.state}`, {}, legacyOrigin);
assert.equal(oldCallback.status, 302);
assert.equal(new URL(oldCallback.headers.get("location")).protocol, "masterland:");
console.log("Verified account, session, save and OAuth state isolation through Nginx.");
