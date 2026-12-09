# Masterland Apple Sandbox

`https://api-test.erdapi.com` runs the pinned Erdapi image in an independent Compose project. Its listener is bound to `127.0.0.1:4202`; the separate Nginx virtual host terminates TLS. Cloudflare serves a DNS-only A record for this hostname so Let's Encrypt webroot validation reaches port 80.

The PostgreSQL cluster is shared, but `masterland_test_apple` is a separately migrated database. The `masterland_sandbox` login can create migration and application objects in that database only. Verify that the role cannot connect to production, pre-cutover, or Evopanel databases before starting or replacing its service. Keep only the sandbox connection string in `/opt/erdapi/sandbox/api.env` (mode 0600). Set the image explicitly via `SANDBOX_IMAGE` in the Compose `.env`. Mount Apple's DER Root CA G3 as `/opt/erdapi/sandbox/AppleRootCA-G3.cer`.

From `/opt/erdapi/sandbox`:

```sh
docker compose run --rm --no-deps -T api node dist/db/migrate.js
docker compose up -d
curl --fail https://api-test.erdapi.com/ready
curl --fail -H 'App: masterland' https://api-test.erdapi.com/v1/purchases/status
```

The purchase status must report `Sandbox`. Install `reload-nginx-after-renewal` in Certbot's deploy-hooks directory so Nginx picks up the renewed certificate.

## Mobile acceptance

Allowlist `https://api-test.erdapi.com` for the mobile test backend, sending `App: masterland`. Build with `EXPO_PUBLIC_BACKEND_ENABLED=true`, `EXPO_PUBLIC_BACKEND_ENV=test`, `EXPO_PUBLIC_API_URL=https://api-test.erdapi.com`, `EXPO_PUBLIC_DISTRIBUTION_CHANNEL=testflight`, `EXPO_PUBLIC_CONTROLLED_ACCEPTANCE=true`, `EXPO_PUBLIC_TEST_MODE=false` and `EXPO_PUBLIC_APP_STORE_PURCHASES_ENABLED=true`. Use a separate test session and save slot.

Use a physical iPhone and an Apple Sandbox account for StoreKit. Log in to Masterland with a registered test account. Verify that a 100-gem purchase changes the balance by exactly 100 and advances the cloud revision, that the balance survives relaunch, and that replay and cancellation grant no additional gems. Capture the product and price screen for review.
