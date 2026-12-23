import { z } from "zod";
import { ApiError, errors } from "./core.js";
import type { App } from "./http.js";
import { ensureRankingProfile, rankingAvatarForClient } from "./ranking.js";
import { requireSession } from "./sessions.js";

const pageSize = 50;
const period = z.enum(["month", "year", "all"]);
const player = z.object({
  id: z.number().int(),
  name: z.string(),
  nameRevision: z.number().int(),
  reportedByMe: z.boolean(),
  avatar: z.number().int(),
  rank: z.number().int(),
  score: z.number(),
});
const asPlayer = (row: Record<string, unknown>, expanded: boolean) =>
  player.parse({
    id: Number(row.number),
    name: row.username,
    nameRevision: Number(row.name_revision),
    reportedByMe: row.reported_by_me === true,
    avatar: rankingAvatarForClient(Number(row.avatar), expanded),
    rank: Number(row.rank),
    score: Number(row.total),
  });

export const registerRoundRanking = (app: App) => {
  app.get(
    "/v1/ranking",
    {
      schema: {
        querystring: z.object({
          period: period.default("month"),
          page: z.coerce.number().int().min(0).max(100000).default(0),
          near: z.literal("me").optional(),
          avatar_set: z.literal("15").optional(),
        }),
        response: {
          200: z.object({
            period,
            page: z.number(),
            count: z.number(),
            me: player,
            players: z.array(player),
          }),
          ...errors,
        },
      },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      await app.db.begin((tx) =>
        ensureRankingProfile(tx, userID, request.headers["accept-language"]),
      );
      const {
        period: selectedPeriod,
        page,
        near,
        avatar_set: avatarSet,
      } = request.query;
      const expanded = avatarSet === "15";
      const aggregate =
        app.config.APP_TENANT === "puffloop"
          ? app.db`max(r.score)`
          : app.db`sum(coalesce(r.ranking_score,r.score))`;
      const rows = await app.db`
      with totals as (
        select p.number,p.user_id,p.username,p.name_revision,p.avatar,
          coalesce(${aggregate},0) as total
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
      const own = rows.find((row) => row.mine);
      if (!own) throw new ApiError("not_found");
      const actualPage = Number(own.page);
      return {
        period: selectedPeriod,
        page: actualPage,
        count: Number(own.count),
        me: asPlayer(own, expanded),
        players: rows
          .filter(
            (row) =>
              Math.floor((Number(row.rank) - 1) / pageSize) === actualPage,
          )
          .map((row) => asPlayer(row, expanded)),
      };
    },
  );
};
