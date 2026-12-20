import { randomInt } from "node:crypto";
import { z } from "zod";
import { ApiError, errors, hash, ownerLock } from "../core.js";
import type { App } from "../http.js";
import { ensureRankingProfile, rankingAvatarForClient, registerRankingProfileRoutes } from "../ranking.js";
import { requireSession } from "../sessions.js";
import { actionsSchema, replayRound } from "./engine.js";
import { registerEconomy } from "./economy.js";
import { registerKatlaMonetization } from "./monetization.js";

const pageSize = 50;
const period = z.enum(["month", "year", "all"]);
const player = z.object({
  id: z.number().int(), name: z.string(), nameRevision: z.number().int(),
  reportedByMe: z.boolean(), avatar: z.number().int(), rank: z.number().int(),
  score: z.number(),
});
const start = z.object({id: z.uuid(), seed: z.number().int().nonnegative()});
const result = z.object({score: z.number().int().positive(), highestBlast: z.number().int().positive()});
const card = z.strictObject({
  kind: z.number().int().min(0).max(23),
  tier: z.number().int().min(0).max(2),
  openedAt: z.iso.datetime({offset: true}),
});
const save = z.strictObject({
  coins: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  level: z.number().int().positive().max(1000000000),
  cards: z.array(card).max(72).refine(cards => new Set(cards.map(c => c.kind * 3 + c.tier)).size === cards.length),
  records: z.array(z.strictObject({score: z.number().int().nonnegative(), layers: z.number().int().nonnegative()})).max(10),
});
const cloudRow = z.object({
  user_id: z.uuid(), schema_version: z.literal(1), revision: z.number().int().positive(),
  payload: save, updated_at: z.iso.datetime(),
});
const write = z.object({kind: z.enum(["saved", "conflict"]), revision: z.number().int().nonnegative()});
const asPlayer = (row: Record<string, unknown>, expanded: boolean) => player.parse({
  id: Number(row.number), name: row.username, nameRevision: Number(row.name_revision),
  reportedByMe: row.reported_by_me === true, avatar: rankingAvatarForClient(Number(row.avatar), expanded),
  rank: Number(row.rank), score: Number(row.total),
});

export const registerKatlaPatla = (app: App) => {
  registerRankingProfileRoutes(app, 14);
  registerEconomy(app);
  registerKatlaMonetization(app);
  app.post("/v1/rounds", {
    config: {rateLimit: {max: 20, timeWindow: "1 minute"}},
    schema: {body: z.strictObject({request_id: z.uuid(), rules_version: z.union([z.literal(2),z.literal(3),z.literal(4),z.literal(5),z.literal(6)]).default(2), level: z.number().int().min(1).max(1000000000).default(1)}), response: {200: start, ...errors}},
  }, async request => {
    const {userID} = await requireSession(app, request);
    return app.db.begin(async tx => {
      await ownerLock(tx, userID);
      await ensureRankingProfile(tx, userID, request.headers["accept-language"]);
      const id = request.body.request_id;
      const [wallet] = await tx`select 1 from player_wallets where user_id=${userID} and exists (select 1 from economy_rounds where user_id=${userID})`;
      const [issued] = await tx`select id from rounds where id=${id} and user_id=${userID}`;
      if(wallet && !issued) throw new ApiError("conflict");
      const seed = randomInt(0, 4294967296);
      const rulesVersion = request.body.rules_version;
      const level = rulesVersion >= 4 ? request.body.level : 1;
      await tx`insert into rounds (id,user_id,seed,rules_version,level) values (${id},${userID},${seed},${rulesVersion},${level}) on conflict (id) do nothing`;
      const [round] = await tx`select id,seed,rules_version,level from rounds where id=${id} and user_id=${userID}`;
      if (!round || Number(round.rules_version) !== rulesVersion || Number(round.level) !== level) throw new ApiError("conflict");
      return start.parse({id: round.id, seed: Number(round.seed)});
    });
  });
  app.post("/v1/rounds/:id/finish", {
    config: {rateLimit: {max: 20, timeWindow: "1 minute"}},
    schema: {params: z.object({id: z.uuid()}), body: z.strictObject({actions: actionsSchema}), response: {200: result, ...errors}},
  }, async request => {
    const {userID} = await requireSession(app, request);
    return app.db.begin(async tx => {
      await ownerLock(tx, userID);
      const [round] = await tx`select seed,score,highest_blast,fingerprint,rules_version,level from rounds where id=${request.params.id} and user_id=${userID} for update`;
      if (!round) throw new ApiError("not_found");
      const fingerprint = hash(JSON.stringify(request.body.actions));
      if (round.fingerprint !== null) {
        if (round.fingerprint !== fingerprint) throw new ApiError("idempotency_mismatch");
        return result.parse({score: Number(round.score), highestBlast: Number(round.highest_blast)});
      }
      const verified = replayRound(Number(round.seed), request.body.actions, Number(round.rules_version), Number(round.level));
      await tx`update rounds set score=${verified.score},highest_blast=${verified.highestBlast},fingerprint=${fingerprint},completed_at=now() where id=${request.params.id}`;
      return verified;
    });
  });
  app.get("/v1/ranking", {
    schema: {
      querystring: z.object({period: period.default("month"), page: z.coerce.number().int().min(0).max(100000).default(0), near: z.literal("me").optional(), avatar_set: z.literal("15").optional()}),
      response: {200: z.object({period, page: z.number(), count: z.number(), me: player, players: z.array(player)}), ...errors},
    },
  }, async request => {
    const {userID} = await requireSession(app, request);
    await app.db.begin(tx => ensureRankingProfile(tx, userID, request.headers["accept-language"]));
    const {period: selectedPeriod, page, near, avatar_set: avatarSet} = request.query;
    const expanded = avatarSet === "15";
    const rows = await app.db`
      with totals as (
        select p.number,p.user_id,p.username,p.name_revision,p.avatar,
          coalesce(sum(coalesce(r.ranking_score,r.score)),0) as total
        from ranking_profiles p join users u on u.id=p.user_id
        left join rounds r on r.user_id=p.user_id and r.completed_at is not null and
          (${selectedPeriod}='all' or r.completed_at >= date_trunc(
            case when ${selectedPeriod}='year' then 'year' else 'month' end,
            now() at time zone 'UTC') at time zone 'UTC')
        where not u.deleted and u.status='active' and p.username is not null
        group by p.number,p.user_id,p.username,p.name_revision,p.avatar
      ), ranked as (
        select *,row_number() over(order by total desc, number asc) as rank,count(*) over() as count
        from totals
      ), own as (select * from ranked where user_id=${userID}),
      selected as (
        select least(greatest(0,(count-1)/${pageSize}),
          case when ${near === "me"} then (rank-1)/${pageSize} else ${page} end) as page from own
      )
      select ranked.*,selected.page, ranked.user_id=${userID} as mine,
        exists(select 1 from ranking_name_reports report where report.reporter_id=${userID}
          and report.target_id=ranked.user_id and report.revision=ranked.name_revision) as reported_by_me
        from ranked cross join selected
        where ranked.user_id=${userID} or ranked.rank between selected.page*${pageSize}+1 and (selected.page+1)*${pageSize}
        order by ranked.rank`;
    const own = rows.find(row => row.mine);
    if (!own) throw new ApiError("not_found");
    const actualPage = Number(own.page);
    return {period: selectedPeriod, page: actualPage,count: Number(own.count),me: asPlayer(own, expanded),
      players: rows.filter(row => Math.floor((Number(row.rank)-1)/pageSize)===actualPage).map(row => asPlayer(row, expanded))};
  });
  app.get("/v1/save", {schema: {querystring: z.object({catalog:z.enum(["20","24"]).optional()}), response: {200: cloudRow.nullable(), ...errors}}}, async request => {
    const {userID} = await requireSession(app, request);
    const [row] = await app.db`select user_id,1 as schema_version,revision::float8 as revision,payload,updated_at from game_saves where user_id=${userID}`;
    if (!row) return null;
    const parsed = cloudRow.parse({...row,updated_at: row.updated_at.toISOString()});
    const limit = request.query.catalog === "24" ? 24 : request.query.catalog === "20" ? 20 : 8;
    parsed.payload.cards = parsed.payload.cards.filter(card => card.kind < limit);
    return parsed;
  });
  app.put("/v1/save", {
    schema: {body: z.strictObject({expected_revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER-1),
      request_id: z.uuid(), save_payload: save}),response: {200: write, ...errors}},
  }, async request => {
    const {userID} = await requireSession(app, request);
    const body = request.body;
    return app.db.begin(async tx => {
      await ownerLock(tx, userID);
      const fingerprint = hash(JSON.stringify({expected:body.expected_revision,save:body.save_payload}));
      const [receipt] = await tx`select revision,fingerprint from game_save_receipts where user_id=${userID} and request_id=${body.request_id}`;
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) throw new ApiError("idempotency_mismatch");
        return {kind:"saved" as const,revision:Number(receipt.revision)};
      }
      const [current] = await tx`select revision,payload from game_saves where user_id=${userID}`;
      const revision = Number(current?.revision ?? 0);
      if (body.expected_revision !== revision) return {kind:"conflict" as const,revision};
      await tx`insert into game_save_history (user_id,revision,payload) select user_id,revision,payload from game_saves where user_id=${userID}`;
      // Older app builds cannot represent cards beyond the original eight kinds.
      const cards = new Map(body.save_payload.cards.map(card => [card.kind * 3 + card.tier, card]));
      if (current?.payload) {
        for (const card of save.parse(current.payload).cards) {
          const key = card.kind * 3 + card.tier;
          if (card.kind >= 8 && !cards.has(key)) cards.set(key, card);
        }
      }
      const snapshot = { ...body.save_payload, cards: [...cards.values()] };
      await tx`insert into game_saves (user_id,revision,payload) values (${userID},${revision+1},${tx.json(snapshot)})
        on conflict(user_id) do update set revision=excluded.revision,payload=excluded.payload,updated_at=now()`;
      await tx`insert into game_save_receipts (user_id,request_id,fingerprint,revision) values (${userID},${body.request_id},${fingerprint},${revision+1})`;
      await tx`delete from game_save_history where user_id=${userID} and revision < ${revision+1-10}`;
      return {kind:"saved" as const,revision:revision+1};
    });
  });
};
