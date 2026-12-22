import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parseConfig } from "../src/config.js";
import { connect } from "../src/db/client.js";
import { buildApp } from "../src/http.js";
import { hash } from "../src/core.js";
import { signInIdentity } from "../src/auth/service.js";
import { ensureRankingProfile } from "../src/ranking.js";
import { mergeKatlaSaves } from "../src/katlapatla/progress.js";

const save = (level: number, kind: number) => ({
  coins: level * 10,
  level,
  cards: [{ kind, tier: 0, openedAt: "2026-01-01T00:00:00Z" }],
  records: [{ score: level * 1000, layers: 4 }],
});
test("Katla save merge is monotonic and keeps the best records and all cards", () => {
  const local = save(9, 1),
    remote = save(4, 2);
  const combined = mergeKatlaSaves(local, remote);
  assert.equal(combined.level, 9);
  assert.equal(combined.coins, 90);
  assert.equal(combined.cards.length, 2);
  assert.equal(combined.records[0]!.score, 9000);
  assert.deepEqual(mergeKatlaSaves(combined, remote), combined);
  assert.equal(mergeKatlaSaves(remote, local).level, 9);
});

const database = process.env.KATLA_CHALLENGE_TEST_DATABASE_URL;
for (const provider of ["apple", "google"] as const) {
  for (const [guestLevel, remoteLevel] of [
    [8, 3],
    [3, 8],
  ] as const) {
    test(
      `${provider}: merge verified guest ${guestLevel} with account ${remoteLevel}`,
      { skip: !database },
      async () => {
        const parsed = new URL(database!);
        assert.equal(parsed.hostname, "127.0.0.1");
        assert.match(parsed.pathname, /^\/katlapatla_test_/);
        const config = parseConfig({
          APP_TENANT: "katlapatla",
          NODE_ENV: "test",
          DATABASE_URL: database,
          LOG_LEVEL: "silent",
        });
        const db = connect(config),
          app = await buildApp(config, db);
        const owners: string[] = [];
        try {
          const identity = {
            provider,
            subject: randomUUID(),
            email: null,
            fullName: null,
          };
          const registered = await db.begin((tx) =>
            signInIdentity(tx, config, identity, null, false),
          );
          owners.push(registered.user.id);
          const guestLogin = await app.inject({
            method: "POST",
            url: "/v1/auth/guest",
            headers: { app: "katlapatla" },
            payload: { request_id: randomUUID() },
          });
          assert.equal(guestLogin.statusCode, 200, guestLogin.body);
          const guest = guestLogin.json(),
            owner = registered.user.id,
            guestID = guest.user.id as string;
          owners.push(guestID);
          await db.begin(async (tx) => {
            await ensureRankingProfile(tx, owner, "en");
            for (const [id, level, kind] of [
              [guestID, guestLevel, 1],
              [owner, remoteLevel, 2],
            ] as const) {
              await tx`insert into player_wallets(user_id,level,diamonds,gold,xp) values (${id},${level},${id === owner ? 180 : 999},${id === owner ? 650 : 999},${level * 10}) on conflict(user_id) do update set level=excluded.level,diamonds=excluded.diamonds,gold=excluded.gold,xp=excluded.xp`;
              await tx`insert into game_saves(user_id,revision,payload) values (${id},1,${tx.json(save(level, kind))})`;
              await tx`insert into rounds(id,user_id,seed,rules_version,level,score,ranking_score,highest_blast,fingerprint,completed_at,won) values (${randomUUID()},${id},1,15,1,${id === owner ? 21000 : 23000},${id === owner ? 21000 : 23000},7,'fixture',now(),true)`;
            }
            await tx`insert into rounds(id,user_id,seed,rules_version,level,score,ranking_score,highest_blast,fingerprint,completed_at,won) values (${randomUUID()},${guestID},1,15,2,25000,25000,7,'fixture',now(),true)`;
          });
          const [session] =
            await db`select id from sessions where token_hash=${hash(guest.access_token)}`;
          const previous = {
            id: String(session!.id),
            userID: guestID,
            kind: "guest" as const,
            authenticatedAt: new Date(),
          };
          const merged = await db.begin((tx) =>
            signInIdentity(
              tx,
              config,
              identity,
              previous,
              false,
              undefined,
              true,
            ),
          );
          assert.equal(merged.user.id, owner);
          assert.ok(
            "progress_merged" in merged && merged.progress_merged === true,
          );
          const headers = {
            app: "katlapatla",
            authorization: `Bearer ${merged.access_token}`,
          };
          const wallet = (
            await app.inject({ url: "/v1/economy", headers })
          ).json();
          assert.equal(wallet.level, Math.max(guestLevel, remoteLevel));
          assert.equal(wallet.diamonds, 180);
          assert.equal(wallet.gold, 650);
          assert.equal(wallet.xp, 80);
          const read = (
            await app.inject({ url: "/v1/save?catalog=24", headers })
          ).json();
          assert.equal(read.payload.level, Math.max(guestLevel, remoteLevel));
          assert.equal(read.payload.cards.length, 2);
          const results = (
            await app.inject({ url: "/v1/economy/level-results", headers })
          ).json();
          assert.deepEqual(results, [
            { level: 1, score: 23000, stars: 3 },
            { level: 2, score: 25000, stars: 3 },
          ]);
          const [credit] =
            await db`select sum(ranking_score)::int as total from rounds where user_id=${owner}`;
          assert.equal(credit!.total, 48000);
          assert.equal(
            (
              await app.inject({
                url: "/v1/auth/me",
                headers: {
                  app: "katlapatla",
                  authorization: `Bearer ${guest.access_token}`,
                },
              })
            ).statusCode,
            401,
          );
          await assert.rejects(
            db.begin((tx) =>
              signInIdentity(
                tx,
                config,
                identity,
                previous,
                false,
                undefined,
                true,
              ),
            ),
          );
          const staleWrite = await app.inject({
            method: "PUT",
            url: "/v1/save",
            headers,
            payload: {
              expected_revision: read.revision,
              request_id: randomUUID(),
              save_payload: save(1, 3),
            },
          });
          assert.equal(staleWrite.statusCode, 200, staleWrite.body);
          const latest = (
            await app.inject({ url: "/v1/save?catalog=24", headers })
          ).json();
          assert.equal(latest.payload.level, Math.max(guestLevel, remoteLevel));
          assert.equal(latest.payload.cards.length, 3);
        } finally {
          await app.close();
          for (const owner of owners)
            await db`delete from users where id=${owner}`;
          await db.end();
        }
      },
    );
  }
}
