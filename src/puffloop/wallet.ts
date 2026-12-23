import { z } from "zod";
import { ApiError, hash, ownerLock, type Executor } from "../core.js";

import { journeySchema, rollover } from "./journey.js";
export const skin = z.enum(["Sunny", "Mint", "Rose"]);
const count = z.number().int().nonnegative();
export const walletSchema = z.object({
  journey: journeySchema.optional(),
  revision: count,
  bank: count,
  best: count,
  bestCombo: count,
  dailyBest: count,
  lastDay: count,
  bonusDay: count,
  skin,
  unlocked: z.array(skin),
});
export type Wallet = z.infer<typeof walletSchema>;
export const wallet = async (tx: Executor, owner: string): Promise<Wallet> => {
  const [row] =
    await tx`select payload,revision from game_saves where user_id=${owner}`;
  const w: Wallet = row
    ? walletSchema.parse({ ...row.payload, revision: Number(row.revision) })
    : {
        revision: 0,
        bank: 0,
        best: 0,
        bestCombo: 0,
        dailyBest: 0,
        lastDay: 0,
        bonusDay: 0,
        skin: "Sunny",
        unlocked: ["Sunny"],
      };
  w.journey = rollover(w.journey);
  return w;
};
export const save = async (tx: Executor, owner: string, w: Wallet) => {
  const next = walletSchema.parse({ ...w, revision: w.revision + 1 });
  await tx`insert into game_save_history(user_id,revision,payload) select user_id,revision,payload from game_saves where user_id=${owner}`;
  await tx`insert into game_saves(user_id,revision,payload) values(${owner},${next.revision},${tx.json(next)})
 on conflict(user_id) do update set revision=excluded.revision,payload=excluded.payload,updated_at=now()`;
  await tx`delete from game_save_history where user_id=${owner} and revision<${next.revision - 10}`;
  return next;
};
export const mutate = async (
  tx: Executor,
  owner: string,
  body: { id: string },
  apply: (w: Wallet) => Promise<void>,
) => {
  await ownerLock(tx, owner);
  const fingerprint = hash(JSON.stringify(body));
  const [seen] =
    await tx`select fingerprint from game_save_receipts where user_id=${owner} and request_id=${body.id}`;
  const current = await wallet(tx, owner);
  if (seen) {
    if (seen.fingerprint !== fingerprint)
      throw new ApiError("idempotency_mismatch");
    return current;
  }
  await apply(current);
  const next = await save(tx, owner, current);
  await tx`insert into game_save_receipts(user_id,request_id,fingerprint,revision) values(${owner},${body.id},${fingerprint},${next.revision})`;
  return next;
};
