import { z } from "zod";
import { ApiError, ownerLock, type Executor } from "../core.js";
import { ensureRankingProfile } from "../ranking.js";

const card = z.strictObject({
  kind: z.number().int().min(0).max(23),
  tier: z.number().int().min(0).max(2),
  openedAt: z.iso.datetime({ offset: true }),
});
export const katlaSave = z.strictObject({
  coins: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  level: z.number().int().positive().max(1000000000),
  cards: z
    .array(card)
    .max(72)
    .refine(
      (cards) =>
        new Set(cards.map((c) => c.kind * 3 + c.tier)).size === cards.length,
    ),
  records: z
    .array(
      z.strictObject({
        score: z.number().int().nonnegative(),
        layers: z.number().int().nonnegative(),
      }),
    )
    .max(10),
});
type Save = z.infer<typeof katlaSave>;

export function mergeKatlaSaves(first: Save, second: Save): Save {
  const cards = new Map<number, Save["cards"][number]>();
  for (const incoming of [...first.cards, ...second.cards]) {
    const id = incoming.kind * 3 + incoming.tier;
    const previous = cards.get(id);
    if (
      !previous ||
      Date.parse(incoming.openedAt) < Date.parse(previous.openedAt)
    )
      cards.set(id, incoming);
  }
  const records = new Map(
    [...first.records, ...second.records].map((record) => [
      `${record.score}:${record.layers}`,
      record,
    ]),
  );
  return {
    coins: Math.max(first.coins, second.coins),
    level: Math.max(first.level, second.level),
    cards: [...cards.values()],
    records: [...records.values()]
      .sort((a, b) => b.score - a.score || b.layers - a.layers)
      .slice(0, 10),
  };
}

/** Import only a verified guest into the provider-owned account, once, under both owner locks. */
export async function mergeGuestProgress(
  tx: Executor,
  guest: string,
  owner: string,
  session: string,
) {
  for (const id of [guest, owner].sort()) await ownerLock(tx, id);
  const [validGuest] =
    await tx`select u.id from users u join sessions s on s.user_id=u.id
    where u.id=${guest} and u.kind='guest' and u.status='active' and not u.deleted
      and s.id=${session} and s.revoked_at is null and s.expires_at>now()`;
  if (!validGuest) throw new ApiError("unauthenticated");
  const [validOwner] =
    await tx`select id from users where id=${owner} and kind='registered' and status='active' and not deleted`;
  if (!validOwner) throw new ApiError("unauthenticated");

  await tx`insert into player_wallets(user_id) values (${owner}) on conflict do nothing`;
  await tx`update player_wallets destination set level=greatest(destination.level,source.level),xp=greatest(destination.xp,source.xp)
    from player_wallets source where destination.user_id=${owner} and source.user_id=${guest}`;
  const [source] =
    await tx`select payload from game_saves where user_id=${guest}`;
  const [destination] =
    await tx`select revision,payload from game_saves where user_id=${owner}`;
  if (source) {
    const snapshot = destination
      ? mergeKatlaSaves(
          katlaSave.parse(destination.payload),
          katlaSave.parse(source.payload),
        )
      : katlaSave.parse(source.payload);
    const revision = Number(destination?.revision ?? 0) + 1;
    await tx`insert into game_save_history(user_id,revision,payload) select user_id,revision,payload from game_saves where user_id=${owner}`;
    await tx`insert into game_saves(user_id,revision,payload) values (${owner},${revision},${tx.json(snapshot)})
      on conflict(user_id) do update set revision=excluded.revision,payload=excluded.payload,updated_at=now()`;
    await tx`delete from game_save_history where user_id=${owner} and revision < ${revision - 10}`;
  }
  await ensureRankingProfile(tx, owner);
  // Keep the registered account's existing credit. Imported rounds only add a new per-level best.
  await tx`with destination_best as (
      select level,max(score) as score from rounds where user_id=${owner} and completed_at is not null group by level
    ), imported as (
      select r.id,r.score,coalesce(d.score,0) as destination_score,
        coalesce(max(r.score) over(partition by r.level order by r.completed_at,r.id rows between unbounded preceding and 1 preceding),0) as previous_score
      from rounds r left join destination_best d on d.level=r.level where r.user_id=${guest} and r.completed_at is not null
    ) update rounds r set user_id=${owner},ranking_score=greatest(0,imported.score-greatest(imported.destination_score,imported.previous_score))
      from imported where r.id=imported.id`;
  // Copy verified card and exceptional reward markers without adding starter balances or rewards a second time.
  await tx`insert into wallet_transactions(user_id,request_id,kind,fingerprint,life_delta,diamond_delta,gold_delta,xp_delta)
    select ${owner},request_id,kind,fingerprint,0,0,0,0 from wallet_transactions
    where user_id=${guest} and kind in ('card_reward','card_legacy','exceptional_reward') on conflict do nothing`;
  // Retain guest data for audit, but retire its credentials and duplicate leaderboard identity.
  await tx`update sessions set revoked_at=now() where user_id=${guest} and revoked_at is null`;
  await tx`update users set deleted=true,guest_request_hash=null where id=${guest}`;
}
