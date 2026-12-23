import { z } from "zod";
import { ApiError, type Executor } from "../core.js";
import type { Wallet } from "./wallet.js";
import { fire, replay, type Snapshot } from "./engine.js";

const zero = z.number().int().nonnegative().default(0);
export const journeySchema = z.object({
  day: zero,
  lastVisit: zero,
  streak: zero,
  games: zero,
  combo: zero,
  claims: z.array(z.string()).default([]),
  month: zero,
  xp: zero,
  premium: z.boolean().default(false),
  milestones: z.array(z.string()).default([]),
  owned: z.array(z.string()).default([]),
  trail: z.string().default("plain"),
  burst: z.string().default("plain"),
  crown: z.string().default("plain"),
  tries: zero,
  ticket: z.boolean().default(false),
  eventBest: zero,
  gift: z.boolean().default(false),
  shards: zero,
});
type Journey = z.infer<typeof journeySchema>;
export const dateKey = (time = Date.now()) =>
  Number(new Date(time).toISOString().slice(0, 10).replaceAll("-", ""));
export function rollover(current?: Journey, time = Date.now()) {
  const j = journeySchema.parse(current ?? {}),
    day = dateKey(time),
    month = Math.floor(day / 100);
  if (j.month !== month)
    Object.assign(j, { month, xp: 0, premium: false, milestones: [] });
  if (j.day !== day)
    Object.assign(j, {
      day,
      claims: [],
      games: 0,
      combo: 0,
      tries: 0,
      eventBest: 0,
      ticket: false,
      gift: false,
    });
  if (j.lastVisit !== day && j.lastVisit !== dateKey(time - 86400000))
    j.streak = 0;
  return j;
}
export function recordGame(w: Wallet, combo: number) {
  const j = (w.journey = rollover(w.journey));
  j.games++;
  j.combo = Math.max(j.combo, combo);
}
export const items = {
  fire: ["trail", 700],
  spark: ["trail", 900],
  nova: ["trail", 1200],
  ice: ["burst", 800],
  bloom: ["burst", 1100],
  solar: ["crown", 2200],
  comet: ["trail", 0],
  royal: ["crown", 0],
  aurora: ["burst", 0],
} as const;
const ids = Object.keys(items) as [
  keyof typeof items,
  ...(keyof typeof items)[],
];
export const actionSchema = z.strictObject({
  id: z.uuid(),
  day: z.number().int(),
  action: z.enum([
    "visit",
    "six",
    "eight",
    "three",
    "daily",
    "expert",
    "pass",
    "starter",
    "style",
    "plain",
    "tier",
    "event",
    "gift",
    "ticket",
  ]),
  item: z.enum(ids).optional(),
  slot: z.enum(["trail", "burst", "crown"]).optional(),
  step: z.number().int().min(1).max(4).optional(),
  premium: z.boolean().optional(),
  angle: z.number().int().min(-1600000).max(1600000).optional(),
  ad: z.uuid().optional(),
});
const fixture = [
  26, 148, 88, 39, -9, -152, 42, -143, 7, 30, 133, -65, -46, -33, -139, 132, 7,
  -112, -38, -60, -94, 123, -112, -111, 31, 24, 70, -109, 144, -148,
];
export function arena(turn = 30) {
  const capture: Snapshot = { turn };
  replay(
    {
      id: "fixture",
      rules: 1,
      shots: fixture.slice(0, turn).map((v) => v * 10000),
    },
    0,
    capture,
    8165396,
  );
  return {
    board: capture.board!,
    combo: capture.combo!,
    points: capture.points!,
  };
}
export const eventStage = (day: number) =>
  arena([18, 23, 24, 15, 30, 9, 2][day % 7]);
function requireCondition(ok: unknown): asserts ok {
  if (!ok) throw new ApiError("conflict");
}
export async function act(
  tx: Executor,
  owner: string,
  w: Wallet,
  b: z.infer<typeof actionSchema>,
) {
  const j = (w.journey = rollover(w.journey));
  requireCondition(j.day === b.day);
  const unlock = (name: string) => {
    if (!j.owned.includes(name)) j.owned.push(name);
  };
  const spend = (n: number) => {
    requireCondition(w.bank >= n);
    w.bank -= n;
  };
  const award = (n: number, xp: number) => {
    w.bank += n;
    j.xp += xp;
  };
  const action = b.action;
  switch (action) {
    case "visit":
      requireCondition(j.lastVisit !== j.day);
      j.streak = (j.streak % 7) + 1;
      j.lastVisit = j.day;
      award(10 * j.streak, 10);
      break;
    case "six":
    case "eight":
    case "three":
    case "daily":
    case "expert": {
      const [ok, stars, xp] = (
        {
          six: [j.combo >= 6, 15, 10],
          eight: [j.combo >= 8, 25, 15],
          three: [j.games >= 3, 35, 20],
          daily: [w.bonusDay === j.day, 25, 15],
          expert: [j.combo >= 12, 50, 30],
        } as const
      )[action];
      requireCondition(ok && !j.claims.includes(action));
      j.claims.push(action);
      award(stars, xp);
      break;
    }
    case "starter":
      requireCondition(!j.owned.includes("comet"));
      spend(600);
      unlock("comet");
      j.trail = "comet";
      if (!w.unlocked.includes("Mint")) w.unlocked.push("Mint");
      w.skin = "Mint";
      break;
    case "pass":
      requireCondition(!j.premium);
      spend(1450);
      j.premium = true;
      break;
    case "style": {
      requireCondition(b.item);
      const [slot, price] = items[b.item];
      if (!j.owned.includes(b.item)) {
        requireCondition(price > 0);
        spend(price);
        unlock(b.item);
      }
      j[slot] = b.item;
      break;
    }
    case "plain":
      requireCondition(b.slot);
      j[b.slot] = "plain";
      break;
    case "tier": {
      const step = b.step;
      requireCondition(step && j.xp >= step * 60 && (!b.premium || j.premium));
      const key = (b.premium ? "p" : "f") + step;
      requireCondition(!j.milestones.includes(key));
      j.milestones.push(key);
      if (b.premium && step === 4) {
        unlock("royal");
        j.crown = "royal";
      }
      award((b.premium ? 150 : 40) * step, 0);
      break;
    }
    case "event": {
      requireCondition(b.angle !== undefined && j.tries < (j.ticket ? 2 : 1));
      const stage = eventStage(j.day),
        hit = fire(stage.board, b.angle);
      j.tries++;
      j.eventBest = Math.max(j.eventBest, hit.combo);
      if (hit.combo >= stage.combo && !j.claims.includes("event")) {
        j.claims.push("event");
        award(35, 20);
      }
      break;
    }
    case "ticket":
    case "gift": {
      requireCondition(
        b.ad && (action === "ticket" ? j.tries === 1 && !j.ticket : !j.gift),
      );
      const [row] =
        await tx`update economy_ad_intents set redeemed_at=now() where id=${b.ad} and round_id=${b.id} and user_id=${owner} and kind=${action} and transaction_id is not null and redeemed_at is null returning id`;
      if (!row) throw new ApiError("forbidden");
      if (action === "ticket") j.ticket = true;
      else {
        j.gift = true;
        j.shards++;
        if (j.shards >= 3) {
          unlock("aurora");
          j.burst = "aurora";
        }
        award(15, 10);
      }
      break;
    }
  }
}
