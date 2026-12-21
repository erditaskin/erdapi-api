import { z } from "zod";
import { ApiError, ownerLock, type Executor } from "./core.js";
import type { App } from "./http.js";
import { requireSession } from "./sessions.js";

const avatar = z.number().int().min(0).max(8);

// Clients with the original nine-avatar catalog cannot display newer IDs.
export const rankingAvatarForClient = (id: number, expanded: boolean) => !expanded && id > 8 ? 5 : id;
const player = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  nameRevision: z.number().int().nonnegative(),
  reportedByMe: z.boolean(),
  avatar,
  rank: z.number().int().positive(),
  score: z.object({ normal: z.number(), support: z.number(), levels: z.number(), towns: z.number(), total: z.number() }),
});
const pageSize = 50;

const languagePrefix = (header: string | undefined) => {
  const supported = (header ?? "").split(",").map((part) => {
    const [tag, quality] = part.trim().toLowerCase().split(";");
    return { language: tag?.split("-")[0], weight: quality ? Number(quality.trim().replace(/^q=/, "")) : 1 };
  }).filter(({ language, weight }) => (language === "tr" || language === "en") && weight > 0);
  supported.sort((a, b) => b.weight - a.weight);
  return supported[0]?.language === "tr" ? "Oyuncu" : "Player";
};

export const ensureRankingProfile = async (tx: Executor, owner: string, language?: string) => {
  const [existing] = await tx`select number from ranking_profiles where user_id=${owner}`;
  if (existing) return;
  await ownerLock(tx, owner);
  const [lockedProfile] = await tx`select number from ranking_profiles where user_id=${owner}`;
  if (lockedProfile) return;
  const prefix = languagePrefix(language);
  // A Katla Patla player can claim a free numeric name before the sequence reaches it.
  // Allocate the number and name together, retrying if that name is already occupied.
  while (true) {
    const [inserted] = await tx`with candidate as (
      select nextval(pg_get_serial_sequence('ranking_profiles', 'number')) as number
    ) insert into ranking_profiles (user_id, number, username, username_key)
      select ${owner}, number, ${prefix} || number, lower(${prefix} || number) from candidate
      on conflict do nothing returning number`;
    if (inserted) return;
  }
};

const anchors = [[1, 0], [8, 10500], [15, 41000], [24, 95000], [33, 175000], [42, 290000]] as const;
const currentFloors = Array.from({ length: 42 }, (_, index) => {
  const stage = index + 1;
  const upper = anchors.findIndex(([level]) => level >= stage);
  if (upper < 1) return 0;
  const [a, x] = anchors[upper - 1]!;
  const [b, y] = anchors[upper]!;
  return Math.round(x + (y - x) * ((stage - a) / (b - a)) ** 1.25);
});
const modernFloors = [0,20,60,120,320,720,1400,2300,3000,3800];
const legacyFloors = [0,20,60,120,200,320,480,680,920,1200];

const ranking = (db: Executor) => db`
  with inputs as (
    select p.number, p.user_id, p.username, p.name_revision, p.avatar, s.payload,
      coalesce((s.payload->>'xp')::numeric, 0) as xp
    from ranking_profiles p join users u on u.id=p.user_id
    left join game_saves s on s.user_id=u.id
    where not u.deleted and u.status='active' and p.username is not null
  ), points as (
    select number,user_id,username,name_revision,avatar,
      coalesce((payload #>> '{rankingOrders,normal}')::numeric,0)/4 as normal,
      coalesce((payload #>> '{rankingOrders,support}')::numeric,0)/4 as support,
      (case
        when payload->>'orderModelVersion'='1' then
          greatest(1, (select count(*) from unnest(${currentFloors}::integer[]) floor
            where floor <= xp + coalesce((payload->>'generalOrderOffset')::numeric,0)))
          + greatest(0, floor((xp+coalesce((payload->>'generalOrderOffset')::numeric,0)-290000)/16000))
        when payload->>'progressionVersion'='2' then
          (select count(*) from unnest(${modernFloors}::integer[]) floor where floor<=xp) + greatest(0,floor((xp-3800)/850))
        else (select count(*) from unnest(${legacyFloors}::integer[]) floor where floor<=xp) + greatest(0,floor((xp-1200)/400))
      end - 1)*100 as levels,
      greatest(0, (select count(*) from jsonb_object_keys(coalesce(payload->'cities','{}'::jsonb)) city
        where city in ('city1','city2','city3','city4','city5','city6'))-1)*320 as towns
    from inputs
  ), ranked as (
    select *, normal+support+levels+towns as total,
      row_number() over (order by normal+support+levels+towns desc, number asc) as rank,
      count(*) over () as count
    from points
  )
`;

const asPlayer = (row: Record<string, unknown>) => player.parse({
  id: Number(row.number), name: row.username, nameRevision: Number(row.name_revision), reportedByMe: row.reported_by_me === true, avatar: Number(row.avatar), rank: Number(row.rank),
  score: { normal: Number(row.normal), support: Number(row.support), levels: Number(row.levels), towns: Number(row.towns), total: Number(row.total) },
});

export const registerRanking = (app: App) => {
  app.get("/v1/ranking", {
    schema: {
      querystring: z.object({ page: z.coerce.number().int().min(0).max(100000).default(0), near: z.enum(["me"]).optional() }),
      response: { 200: z.object({ page: z.number(), count: z.number(), me: player, players: z.array(player) }) },
    },
  }, async (request) => {
    const { userID } = await requireSession(app, request);
    await app.db.begin((tx) => ensureRankingProfile(tx, userID, request.headers["accept-language"]));
    const rows = await app.db`${ranking(app.db)}, own as (
      select * from ranked where user_id=${userID}
    ), selected as (
      select least(greatest(0, (count-1)/${pageSize}),
        ${request.query.near === "me"}::boolean
          ::integer * ((rank-1)/${pageSize}) + ${request.query.near ? 0 : request.query.page}) as page
      from own
    )
    select ranked.*, selected.page, ranked.user_id=${userID} as mine,
      exists(select 1 from ranking_name_reports report where report.reporter_id=${userID}
        and report.target_id=ranked.user_id and report.revision=ranked.name_revision) as reported_by_me
    from ranked cross join selected
    where ranked.user_id=${userID} or ranked.rank between selected.page*${pageSize}+1 and (selected.page+1)*${pageSize}
    order by ranked.rank`;
    const own = rows.find((row) => row.mine);
    if (!own) throw new ApiError("not_found");
    const page = Number(own.page);
    return { page, count: Number(own.count), me: asPlayer(own),
      players: rows.filter((row) => Math.floor((Number(row.rank) - 1)/pageSize) === page).map(asPlayer) };
  });

  registerRankingProfileRoutes(app);
};

export const registerRankingProfileRoutes = (app: App, avatarMax = 8) => {
  const profileAvatar = avatarMax === 8 ? avatar : z.number().int().min(0).max(avatarMax);
  app.post("/v1/ranking/reports", {
    config: { rateLimit: { max: 12, timeWindow: "1 minute" } },
    schema: { body: z.strictObject({ player: z.number().int().positive().max(2147483647), revision: z.number().int().nonnegative().max(2147483647) }) },
  }, async (request, reply) => {
    const { userID } = await requireSession(app, request);
    const { player: number, revision } = request.body;
    await app.db.begin(async (tx) => {
      const [target] = await tx`select p.user_id, p.username, p.name_revision
        from ranking_profiles p join users u on u.id=p.user_id
        where p.number=${number} and not u.deleted and u.status='active' and p.username is not null`;
      if (!target) throw new ApiError("not_found");
      if (target.user_id === userID) throw new ApiError("validation");
      if (target.name_revision !== revision) throw new ApiError("conflict");
      await tx`insert into ranking_name_reports (reporter_id,target_id,name,revision)
        values (${userID},${target.user_id},${target.username},${revision}) on conflict do nothing`;
    });
    return reply.send({ ok: true });
  });

  app.get("/v1/ranking/notices", { schema: { response: { 200: z.array(z.uuid()) } } }, async (request, reply) => {
    const { userID } = await requireSession(app, request);
    reply.header("Cache-Control", "no-store");
    const rows = await app.db`select id from ranking_name_notices
      where user_id=${userID} and read_at is null order by created_at,id limit 30`;
    return rows.map(({ id }) => String(id));
  });

  app.post("/v1/ranking/notices/:id/read", { schema: { params: z.object({ id: z.uuid() }) } }, async (request, reply) => {
    const { userID } = await requireSession(app, request);
    const [notice] = await app.db`update ranking_name_notices set read_at=coalesce(read_at,now())
      where user_id=${userID} and id=${request.params.id} returning id`;
    if (!notice) throw new ApiError("not_found");
    return reply.send({ ok: true });
  });

  app.put("/v1/ranking/profile", {
    schema: { querystring: z.object({ avatar_set: z.literal("15").optional() }),
      body: z.object({ name: z.string().min(1).max(80), avatar: profileAvatar }).strict(),
      response: { 200: z.object({ name: z.string(), avatar: profileAvatar }) } },
  }, async (request) => {
    const { userID } = await requireSession(app, request);
    const expanded = avatarMax > 8 && request.query.avatar_set === "15";
    if (!expanded && request.body.avatar > 8) throw new ApiError("validation");
    const name = request.body.name.trim().normalize("NFKC");
    const key = name.replace(/İ/g, "i").replace(/ı/g, "i").toLowerCase().normalize("NFKC");
    if (!/^[\p{L}\p{N}_-]{3,20}$/u.test(name)) throw new ApiError("validation");
    try {
      return await app.db.begin(async (tx) => {
        await ensureRankingProfile(tx, userID, request.headers["accept-language"]);
        await ownerLock(tx, userID);
        const [existing] = await tx`select number,username_key,avatar from ranking_profiles where user_id=${userID}`;
        const reserved = /^(oyuncu|player)\d+$/.test(key);
        if (app.config.APP_TENANT !== "katlapatla" && reserved && key !== existing?.username_key) throw new ApiError("conflict");
        const priorAvatar = Number(existing?.avatar ?? 0);
        const selectedAvatar = !expanded && priorAvatar > 8 && request.body.avatar === rankingAvatarForClient(priorAvatar, false)
          ? priorAvatar : request.body.avatar;
        const [updated] = await tx`update ranking_profiles p set username=${name},username_key=${key},avatar=${selectedAvatar},
          name_revision=p.name_revision + (p.username is distinct from ${name})::integer
          from users u where p.user_id=${userID} and u.id=p.user_id and u.status='active' and not u.deleted returning p.avatar`;
        if (!updated) throw new ApiError("unauthenticated");
        return { name, avatar: rankingAvatarForClient(Number(updated.avatar), expanded) };
      });
    } catch (error) {
      if (typeof error === "object" && error && "code" in error && error.code === "23505") throw new ApiError("conflict");
      throw error;
    }
  });
};
