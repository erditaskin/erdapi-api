# Puffloop on ErdAPI

The iOS client uses bundle `com.erdi.puffloop`, header `App: puffloop` and the same device, owner and bearer headers as Katla Patla. Each environment has a separate Postgres database, role, process and keychain service. The build from 81bfc9b plus the Puffloop changes first ran as release `055592abd779`.

| Environment | Endpoint | Database | Loopback | Compose project |
| --- | --- | --- | --- | --- |
| Sandbox | https://api-test.erdapi.com | puffloop_test_apple | 4207 | erdapi-puffloop-sandbox |
| Production | https://api.erdapi.com | puffloop_prod | 4206 | erdapi-puffloop-production |

## Deploy

1. Run the repository build and tests. Set `PUFFLOOP_TEST_DATABASE_URL` to a disposable database on `127.0.0.1` whose name starts with `puffloop_test_`. The integration test needs the Puffloop schema. Build a versioned image using the repository Dockerfile.
2. On the existing ErdAPI host, run `python3 provision.py sandbox` from the directory containing `schema.sql`. For production, use `python3 provision.py production` after sandbox checks. The script creates a restricted role, a private environment file, a database on the existing Postgres instance and read grants for Evopanel. Keep `api.env` on the host. Reuse the file when updating.
3. Place `compose.yml` and the trusted Apple root certificate `AppleRootCA-G3.cer` under `/opt/erdapi/puffloop/<environment>/`. Set `PUFFLOOP_IMAGE`, `PUFFLOOP_RELEASE` and `PUFFLOOP_PORT` in the local `.env`. Run `docker compose -p erdapi-puffloop-<environment> up -d api` there. The networks are shared with the existing stack.
4. Check the loopback API, merge the Puffloop routes from the corresponding nginx config, validate with `nginx -t` and reload. Include `puffloop_prod` in the existing backup job. Check `/v1/bootstrap` and `/v1/economy/store` with the app header on the public origin. Verify the reported environment and check the existing tenants. For rollback, restore the previous image tag and release, then recreate only the affected service. Keep the database intact.

## Game and account

Guest login, identity linking, account deletion, display names, avatars and name reports use the shared modules. Cloud progress comes from `GET /v1/save`. Clients submit ordered moves to `POST /v1/economy/rounds` with a stable UUID, rules version 1, integer slopes in millionths, optional UTC daily date and optional continuation turn. Use the same body and ID on retry. The server replays the game, validates spending and records completed games for calendar month, year and all-time ranking. The score is each player's highest completed game in the period. Leaving early still records earned stars. Daily bonus requires submission on the same UTC day. Skin purchases and selection use `POST /v1/economy/skin`.

## Provider setup

Initial configuration exposes guest play and account deletion. Use separate Puffloop credentials for each environment. Keep credential files out of the repository and mount them read-only.

- Apple login uses `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY_PATH` and the bundle ID. Enable the corresponding iOS entitlement.
- Google and Facebook require their own `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, or `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET`. Register the environment's `/v1/tenants/puffloop/auth/{google,facebook}/callback` and native return `puffloop://auth/callback`.
- Consumables are `com.erdi.puffloop.stars250`, `.stars600`, `.stars1500` and `.stars4000` under the same bundle prefix. Configure `PUFFLOOP_APP_STORE_ID`, the Apple root certificate, `APP_STORE_PURCHASE_ENVIRONMENT` and the matching server notification URL ending in `/v1/tenants/puffloop/apple/notifications`. Keep `APP_STORE_PURCHASE_SETTLEMENT_ENABLED=false` until the products and registered-user login are ready. The server verifies the JWS and app account token. Repeated transactions and refunds are idempotent.
- AdMob requires `PUFFLOOP_ADMOB_UNIT`, matching app configuration, reward item `puffloop`, amount 1 and the signed callback `/v1/tenants/puffloop/admob/ssv`. Enable `ADMOB_SSV_ENABLED` only after setup. A verified intent is bound to one user, round and reward type.

## Echo Duel and progression

A client can opt into first-party gameplay measurement in Settings. POST /v1/loop/events accepts a bounded batch of named events, integer values and optional ISO currency. Sending enabled=false erases the account's events. The hourly expiry job removes events older than 30 days and expired boards. Each record belongs to a ranking profile and is removed when the account is deleted. Do not put raw touches or platform identifiers in the batch. Run deploy/puffloop/metrics.sql with authorised database access to inspect observed D1/D7 and reported gross amounts per currency. The first observed shot within the window can be a returning player's shot. Impression values depend on the provider. These are neither attributed installs nor settlement data. The offers-v1 row in loop_experiments controls the fraction receiving the contextual wording. Keep it unchanged within an experiment.

GET /v1/loop returns the daily UTC event, active invitations, optional offer variant and remaining ad capacity. POST /v1/loop/claim uses the same owner lock and receipt identity as the wallet. Visit, mission, monthly pass, tiers, style and event decisions are enforced on the server. The pass costs earned stars, expires monthly and never auto-renews. Ticket and gift require verified ad receipts. Product IDs already sold stay recognisable for settlement but the 4,000-star option is not offered. Each new round records the first loss in rounds.score and the full result in personal_score. Older scores remain untouched.

POST /v1/duels validates a run and turn, replays the game and saves only the isolated board, last two directions, powered state and targets. An invitation is accessible for seven days at /v1/tenants/puffloop/duel/{id}. POST its /shot endpoint with an angle in millionths. The web page and app both use this endpoint. Results update the shared challenge's personal bests, never grant wallet or ranked points. POST /v1/loop/erase-invite revokes the owner's link. When upgrading, include the assets from src/puffloop/web in dist and add the dedicated public path to the existing Puffloop-only reverse proxy matcher. Other tenants do not need to be restarted.
