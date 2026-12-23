import { z } from "zod";
import { ApiError, hash } from "../core.js";

// Integer millionths preserve the exact same input through Swift, JSON and JS.
export const roundBody = z.strictObject({
  id: z.uuid().toLowerCase(),
  rules: z.literal(1),
  daily: z.number().int().min(20000101).max(29991231).optional(),
  shots: z.array(z.number().int().min(-1600000).max(1600000)).min(1).max(256),
  revive: z.number().int().min(1).max(256).optional(),
  reviveAd: z.uuid().optional(),
  doubleAd: z.uuid().optional(),
});
type Enemy = {
  x: number;
  y: number;
  hp: number;
  kind: "bat" | "ember" | "king";
};
type Attempt = z.infer<typeof roundBody>;
export const seedForRound = (id: string) =>
  Number.parseInt(hash(id.toLowerCase()).slice(0, 8), 16);
export type Board = { enemies: Enemy[]; charged: boolean; echoes: number[] };
export type Snapshot = {
  turn: number;
  board?: Board;
  points?: number;
  combo?: number;
};
export function fire(board: Board, angle: number) {
  let score = 0,
    stars = 0,
    lives = 0;
  const { enemies, charged } = board,
    events: number[][] = [];
  const contacts: { time: number; flight: number; index: number }[] = [];
  for (let f = 0; f <= board.echoes.length; f++) {
    const slope = (f === 0 ? angle : board.echoes[f - 1]!) / 1e6;
    const radius = f ? 11 : charged ? 34 : 15;
    const touched = new Set<number>();
    for (let step = 0; step <= 360; step++) {
      const fraction = step / 360,
        travel = 1020 * fraction;
      const y = 510 - Math.abs(travel - 510),
        offset = (Math.abs(slope) * travel + 162) % 648;
      const x = (slope < 0 ? -1 : 1) * (162 - Math.abs(offset - 324));
      for (let i = 0; i < enemies.length; i++) {
        const enemy = enemies[i]!;
        if (Math.abs(enemy.y - y) > 64 || touched.has(i)) continue;
        const r = radius + (enemy.kind === "king" ? 27 : 18);
        if ((x - enemy.x) ** 2 + (y - enemy.y) ** 2 <= r * r) {
          touched.add(i);
          contacts.push({
            time: f * 0.105 + fraction * (1.04 + Math.abs(slope) * 0.21),
            flight: f,
            index: i,
          });
        }
      }
    }
  }
  contacts.sort(
    (a, b) => a.time - b.time || a.flight - b.flight || a.index - b.index,
  );
  let chain = 0;
  for (const hit of contacts) {
    const queue = [hit.index];
    while (queue.length) {
      const i = queue.pop()!,
        e = enemies[i]!;
      if (e.hp <= 0) continue;
      e.hp -= charged && hit.flight === 0 && i === hit.index ? 2 : 1;
      if (e.hp > 0) {
        events.push([Math.round(hit.time * 1000), i, e.hp, chain, 10]);
        score += 10;
        continue;
      }
      chain++;

      const points =
        (e.kind === "king" ? 500 : 50) *
        Math.min(10, chain) *
        (hit.flight ? 2 : 1);
      score += points;
      events.push([Math.round(hit.time * 1000), i, 0, chain, points]);
      stars += e.kind === "king" ? 10 : chain >= 5 ? 2 : 1;
      if (e.kind === "king") lives++;
      if (e.kind === "ember")
        enemies.forEach((other, j) => {
          if (
            other.hp > 0 &&
            (other.x - e.x) ** 2 + (other.y - e.y) ** 2 < 110 ** 2
          )
            queue.push(j);
        });
    }
  }

  return { points: score, combo: chain, stars, hearts: lives, events };
}
export const replay = (
  attempt: Attempt,
  startingStars: number,
  snapshot?: Snapshot,
  fixtureSeed?: number,
) => {
  const { daily, shots, revive, reviveAd, doubleAd } = attempt;
  if (
    (daily && (revive || shots.length > 12)) ||
    (reviveAd && !revive) ||
    (revive && revive > shots.length)
  )
    throw new ApiError("validation");
  let state = BigInt(daily ?? fixtureSeed ?? seedForRound(attempt.id));
  const draw = (limit: number) => {
    state = BigInt.asUintN(
      64,
      state * 6364136223846793005n + 1442695040888963407n,
    );
    return Number(state >> 32n) % limit;
  };
  let score = 0,
    stars = 0,
    combo = 0,
    charge = 0,
    lives = 3,
    turns = 0;
  let ranked: number | undefined;
  let enemies: Enemy[] = [];
  const add = (col: number, y: number, kind: Enemy["kind"], hp: number) =>
    enemies.push({ x: 67 * col, y, kind, hp });
  const spawn = (y = 455) => {
    const level = turns + (daily ? 14 : 0);
    if (turns > 0 && turns % 6 === 0) {
      add(0, y, "king", Math.min(12, 4 + Math.floor(level / 6)));
      for (const col of [-2, 2]) add(col, y, "bat", 1 + Math.floor(level / 18));
      return;
    }
    const slots = [-2, -1, 0, 1, 2],
      count = Math.min(5, 2 + Math.floor(level / 8) + draw(2));
    for (let i = 0; i < count; i++) {
      const col = slots.splice(draw(slots.length), 1)[0]!;
      const bomb = i === 0 && draw(100) < 20;
      const hp =
        1 + Math.floor(level / 9) + Number(draw(100) < Math.min(82, level * 5));
      add(col, y, bomb ? "ember" : "bat", bomb ? 1 : hp);
    }
  };
  for (let row = 0; row < 4; row++) {
    const y = 455 - row * 76;
    if (daily) spawn(y);
    else
      for (const x of row % 2 ? [-1, 1] : [-2, 0, 2])
        add(x, y, row === 2 && x === 0 ? "ember" : "bat", 1);
  }
  for (const angle of shots) {
    if (lives === 0) throw new ApiError("validation");
    const charged = charge >= 18;
    if (charged) charge = 0;
    const board = {
      enemies,
      charged,
      echoes: shots.slice(Math.max(0, turns - 2), turns).reverse(),
    };
    if (snapshot && snapshot.turn === turns + 1)
      snapshot.board = structuredClone(board);
    const result = fire(board, angle);
    score += result.points;
    stars += result.stars;
    lives = Math.min(3, lives + result.hearts);
    charge = Math.min(18, charge + result.combo);
    const chain = result.combo;
    if (snapshot && snapshot.turn === turns + 1) {
      snapshot.points = result.points;
      snapshot.combo = chain;
    }
    combo = Math.max(combo, chain);
    turns++;
    enemies = enemies.filter((e) => {
      if (e.hp <= 0) return false;
      e.y -= 76;
      if (e.y >= 64) return true;
      lives = Math.max(0, lives - (e.kind === "king" ? 2 : 1));
      return false;
    });
    if (revive === turns) {
      ranked = score;
      if (lives !== 0 || (!reviveAd && startingStars + stars < 50))
        throw new ApiError("conflict");
      charge = 18;
      lives = 2;
      enemies = enemies.filter((e) => e.y >= 160);
    }
    if (lives > 0 && !(daily && turns === 12)) spawn();
  }
  const survived = !!daily && lives > 0 && turns === 12;
  const complete = survived || !lives;
  if (doubleAd && !complete) throw new ApiError("validation");
  return {
    score,
    stars,
    combo,
    complete,
    survived,
    ...(ranked === undefined ? {} : { ranked }),
    cost: revive && !reviveAd ? 50 : 0,
  };
};
