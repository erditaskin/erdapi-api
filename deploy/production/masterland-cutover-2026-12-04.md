# Masterland cutover

## Verified on 4 December 2026

The final backup contains 66 users, 58 sessions and 51 game saves. All 14 source tables matched the restored database by row count and content digest before the Erdapi migration ran. All 51 save payloads passed API validation. The backup and its checksum are stored in `/opt/erdapi/backups` on the Erdapi server.

Erdapi release `bce8ff537a2c` is the sole writer. The old API container is stopped with its restart policy disabled. The Cloudflare A record for `api.masterland.app` still points to `142.93.88.194`. The old Nginx server relays its API traffic to Erdapi at `104.248.238.193` over verified TLS. The relay preserves the original host and encoded request URI. The Erdapi virtual host accepts legacy requests without an `App` header. Both public hosts reached the same release.

The physical iPhone retained its existing session and loaded its previous progress. The live save advanced from revision 31 to 40. The database recorded one `erdapi-v1` marker at revision 33 and seven later save receipts. The local suite passed 43 tests, including replaying the original request ID without creating a second revision. Masterland's progress generation is 1. The save-migration flag is active on the shared host.

## Direct DNS switch planned for 11 December 2026

1. Before changing DNS, verify Erdapi's legacy TLS certificate and readiness using `curl --resolve api.masterland.app:443:104.248.238.193 https://api.masterland.app/ready`. Verify that its bootstrap responds without an `App` header and reports progress generation 1. Confirm that the shared host accepts `App: masterland`.
2. In the Cloudflare Masterland zone, update only the proxied A record for `api.masterland.app` from `142.93.88.194` to `104.248.238.193`. Keep the old relay up while routing converges. Existing and direct routes share the same writer.
3. Verify the direct origin in Erdapi Nginx logs. Test the published mobile build over the legacy hostname without an `App` header. Check its existing session, save read and a normal save. Verify the provider callback paths and keep the existing callback URLs.
4. Configure renewal for the legacy TLS certificate on Erdapi. Remove the relay and its IP trust entry after the transition. If DNS needs to revert, point the record back to the old relay and leave the old API container stopped.
