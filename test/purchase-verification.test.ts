import { purchaseEnvironmentForOrigin } from "../src/purchases/apple.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Environment, Type } from "@apple/app-store-server-library";
import { validatePurchase } from "../src/purchases/apple.js";
import { parseConfig } from "../src/config.js";

const owner = "dfe84583-7214-4b91-bdc3-b3f7f9167cf5";
const sandbox = {
  transactionId: "24000012345",
  productId: "com.erditaskin.masterland.gems250",
  appAccountToken: owner,
  environment: Environment.SANDBOX,
  bundleId: "com.erditaskin.masterland",
  quantity: 1,
  type: Type.CONSUMABLE,
  purchaseDate: 1795246200000,
};

test("verified Apple payload maps product to the server catalog amount", () => {
  assert.equal(validatePurchase(sandbox, owner, Environment.SANDBOX).gems, 250);
});

test("purchase payload rejects wrong owner, environment, quantity, app and revoked transactions", () => {
  assert.throws(
    () =>
      validatePurchase(
        sandbox,
        "58e61bfb-9c78-45bc-8921-bc61b4baff7b",
        Environment.SANDBOX,
      ),
    /forbidden/,
  );
  assert.throws(
    () => validatePurchase(sandbox, owner, Environment.PRODUCTION),
    /forbidden/,
  );
  for (const override of [
    { quantity: 2 },
    { productId: "unknown" },
    { bundleId: "another.app" },
    { revocationDate: sandbox.purchaseDate + 1 },
    { type: Type.NON_CONSUMABLE },
    { appAccountToken: undefined },
  ])
    assert.throws(
      () =>
        validatePurchase(
          { ...sandbox, ...override },
          owner,
          Environment.SANDBOX,
        ),
      /validation/,
    );
});

test("Apple purchase environments are limited to the two Erdapi origins", () => {
  assert.equal(purchaseEnvironmentForOrigin("https://api.erdapi.com"), "Production");
  assert.equal(purchaseEnvironmentForOrigin("https://api-test.erdapi.com"), "Sandbox");
  assert.equal(purchaseEnvironmentForOrigin("https://api.masterland.app"), null);
  assert.equal(purchaseEnvironmentForOrigin("https://unrelated.example"), null);
});


test("Katla purchase environments cannot use the other environment's database", () => {
  const settings = { APP_TENANT: "katlapatla", NODE_ENV: "production" };
  const production = { ...settings, API_URL: "https://api.erdapi.com", DATABASE_URL: "postgres://localhost/katlapatla_prod" };
  const sandboxSettings = { ...settings, NODE_ENV: "test", API_URL: "https://api-test.erdapi.com", DATABASE_URL: "postgres://localhost/katlapatla_test_apple" };
  assert.equal(parseConfig(production).API_URL, production.API_URL);
  assert.equal(parseConfig(sandboxSettings).API_URL, sandboxSettings.API_URL);
  assert.throws(() => parseConfig({ ...sandboxSettings, DATABASE_URL: production.DATABASE_URL }), /sandbox database required/);
  assert.throws(() => parseConfig({ ...production, DATABASE_URL: sandboxSettings.DATABASE_URL }), /production database required/);
});
