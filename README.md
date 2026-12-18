# Erdapi

Erdapi hosts game APIs behind a shared Nginx entry point. Masterland is the first tenant, and `tenant-test` is a local-only isolation fixture. Its Fastify API, migrations and mobile contracts come from Masterland API commit `b31172396aaafa1606fcbd21a14c0270dd1d24d5`. PostgreSQL 16 stores Masterland data. MongoDB 8 is available to future game services on its private network.

## Local Ubuntu 24.04 environment

From the repository root:

```sh
docker compose up -d --build
docker compose ps -a
curl -fsS http://127.0.0.1:8080/ready
curl -fsS -H 'App: masterland' -H 'Accept-Language: tr-TR' http://127.0.0.1:8080/v1/bootstrap
```

Nginx and the API run on Ubuntu 24.04 images. PostgreSQL and MongoDB use their own official images and persistent volumes. Only Nginx publishes ports on the host, bound to loopback. Port 8080 is the shared entry point and port 8081 is a local alias for the legacy Masterland host. Local Compose passwords are disposable development defaults. Use `docker compose down` to stop the stack and retain data.

## Tenant routing and accounts

`App: masterland` selects a server-configured upstream. Missing or unknown app headers receive HTTP 400 on the shared endpoint. The legacy host `api.masterland.app` additionally accepts headerless clients and provider callbacks. `/health` and `/ready` are available without a tenant header. Test the legacy route locally with `curl -H 'Host: api.masterland.app' http://127.0.0.1:8080/v1/bootstrap`.

Each game owns its accounts, provider identities, sessions and progress. Masterland keeps its existing `public` tables in a dedicated database on the shared PostgreSQL instance. Its connection pool opens against that database at startup. The API derives the account ID from the bearer session in that database. Each tenant runs the same Fastify image with its own database pool and runtime role. `APP_TENANT` selects the configured tenant at startup. Shared authentication uses that tenant's provider settings, callback routes and session store. The test tenant uses Masterland's save contract as a fixture and has its own database, users and sessions. Its tenant-qualified OAuth callback accepts provider requests without an `App` header and checks the stored state in the test tenant database. Masterland keeps its original callback URLs and header names.

Per-schema isolation is also possible. With a pool dedicated to one tenant, its connection settings can specify a fixed, server-configured schema. A shared pool with per-request schemas requires a transaction and transaction-local schema selection for every transaction. Reusing a session-level schema switch on a shared pool can send a later query to another tenant.

For a smoke check, send `App: tenant-test` to `/ready`. The end-to-end check in `test/tenant-isolation.mjs` seeds accounts in both tenants. Run it only on a disposable Compose project with both API services and Nginx on the same Docker network. Pass the file to `node --input-type=module` on stdin inside the Masterland container and set `TENANT_TEST_DATABASE_URL` to the test tenant's runtime connection URL.

## Katla Patla production

Katla Patla uses `https://api.erdapi.com` with `App: katlapatla`, a separate connection pool and role, and the `katlapatla` schema inside `katlapatla_prod`. The shared identity, session, ranking-profile and deletion modules are reused. Its cloud saves and verified puzzle-round replay have a separate game-specific contract. Monthly and annual rankings use UTC calendar boundaries; all-time ranks include every completed, verified round. Replaying a finish request returns the original receipt.

The production-only Compose service and provisioner live in `deploy/katlapatla/`. The provisioner creates only the new database, runtime role, schema and Evopanel application record. The runtime and Evopanel reader use a server-configured schema search path; the reader receives column grants with session hashes excluded. The shared host routes the Katla Patla header to loopback port 4204, while Masterland keeps its existing upstream and legacy host. Use the release-specific image and `erdapi-katlapatla-open` readiness marker. The existing production backup script includes the new database.

## Masterland data move

1. Keep the Masterland API release and provider configuration aligned with the source. Record the progress generation, OAuth callback URLs, purchase environment, active feature flags and migration version. Transfer required secrets through the target secret store.
2. Rehearse with a custom-format dump in a fresh `masterland_*` database on the target. Restore the full database contents, including the Drizzle migration journal. Restore as the target owner with `pg_restore --exit-on-error --single-transaction --no-owner --no-acl`. An empty restore target avoids conflicts with the same tables created by migrations.
3. Compare user, identity, session, save, reward and purchase counts. Confirm a known existing session still resolves its original account and save revision. Test an older client through the legacy host and ensure provider callbacks still use their registered URLs.
4. For cutover, stop source writes before the final dump, restore, verify and switch the legacy host. Keep a single production writer. Before switching back after the target has accepted writes, reconcile or transfer those writes to the rollback database.

## VPS layout

Use host Nginx with TLS for the shared API and legacy host. Keep the API published on loopback only and the data services on private Docker networks. Use separate runtime and migration PostgreSQL credentials, configure secrets outside the code tree, and take encrypted off-host backups with restore checks. Use the versioned build, readiness and rollback flow in the Masterland deploy reference. This local Compose stack is the development entry point.

### Katla Patla economy (rules v7)

Apply the additive `deploy/katlapatla/schema.sql` to the dedicated Katla Patla database, then release only the Katla Patla API container. The migration initializes existing prototype players from their saved level. New players start at level 1, with 5 lives and 20 diamonds. The v7 economy stores wallet transactions and round sequence receipts independently of legacy cloud saves. Offline attempts use the device stream and deterministic action replay. The server credits a first city completion with five diamonds.

Provider integrations remain disabled until the Katla Patla app and products are registered. Use the Katla Patla bundle ID `com.erditaskin.kpMobile`, Apple App ID `KATLA_APP_STORE_ID`, the Apple root certificate, and existing purchase enablement settings with the Production environment. The catalog contains consumable product IDs `com.erditaskin.kpMobile.diamonds20`, `diamonds60`, `diamonds150` and `diamonds400` under the same bundle prefix. Real prices come from StoreKit. Sandbox JWS transactions cannot credit the production wallet.

Set the Katla Patla-specific rewarded unit IDs `KATLA_ADMOB_IOS_LIFE_UNIT`, `KATLA_ADMOB_IOS_DIAMOND_UNIT`, and the corresponding Android settings only for the correct application. Configure reward items `life` and `diamond`, amount 1, with SSV at `https://api.erdapi.com/v1/tenants/katlapatla/admob/ssv`. Apple notifications use `https://api.erdapi.com/v1/tenants/katlapatla/apple/notifications`. The tenant-specific callback locations must be installed on Nginx before enabling these provider flags. Masterland's settings, database and runtime are independent.
