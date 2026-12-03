# Erdapi production

The Ubuntu droplet runs host Nginx and Docker Compose. The API and panel publish loopback ports. PostgreSQL uses a private Docker network. Masterland game routes stay behind a cutover gate until a fresh production backup is restored and validated. Panel sign-in stays disabled until outbound verification email is explicitly enabled.

Build the two Linux/amd64 images from their source commits. Tag them as `erdapi-api:<12-character SHA>` and `evopanel:<12-character SHA>`. Transfer the saved images to the server and load them. Install the files under `/opt/erdapi`, together with evopanel's admin schema using `erdapi_owner` as database owner.

Set `EVOPANEL_USERNAME` and `EVOPANEL_EMAIL` in the server-only `secrets/admin-seed.env` file. Run `bootstrap database`, migrate with the new API image, then run `bootstrap reader`. Use `erdapi-deploy activate api <sha>` and `erdapi-deploy activate web <sha>`. The deploy command probes the services, records the current and previous releases, and restores the previous image when activation fails. Run database migrations separately and plan compatible rollback before activating a migration-dependent release.

The deploy command reads the optional Slack incoming webhook from the root-only `/opt/erdapi/secrets/slack-webhook` file. The backup timer writes verified PostgreSQL archives to the VPS. Configure an independent backup destination before moving live player data.

Verify the Cloudflare IP list against its official IPv4 and IPv6 exports before installing `cloudflare-realip.conf` in `/etc/nginx/conf.d`. Obtain origin TLS certificates before enabling the Cloudflare proxy.

Install `masterland-legacy-tls.conf` as a separate site. Use the deployed Masterland certificate and private key from the server secret store for this pre-cutover virtual host. The copied certificate does not renew on Erdapi. Set up renewal after moving DNS.

Both hosts gate game traffic on `/etc/nginx/erdapi-masterland-open`. Leave it absent, and keep `SAVE_MIGRATION_ENABLED=false`, until the coordinated restore, device check and cutover. Configure Masterland's original `API_URL` on the new server so registered OAuth callback URLs stay unchanged. Use `api.erdapi.com` with `App: masterland` for the migration-capable clients.

The verified December 2026 migration and the pending direct DNS switch are recorded in [Masterland cutover](masterland-cutover-2026-12-04.md).
