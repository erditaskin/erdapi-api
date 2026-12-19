import { z } from "zod";
import { ApiError } from "../core.js";

const columns = 6;
const rows = 8;
const cellsCount = columns * rows;

const index = z.number().int().min(0).max(cellsCount - 1);
export const actionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("fold"), from: index, to: index }),
  z.strictObject({ type: z.literal("blast"), index }),
  z.strictObject({ type: z.literal("continue") }),
]);
export const actionsSchema = z.array(actionSchema).min(1).max(4096);
export type Action = z.infer<typeof actionSchema>;
type Piece = { kind: number; layers: number; foldBonus?: number };

class RoundRandom {
  constructor(private state: number) {}
  private next() {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state;
  }
  integer(max: number) { return this.next() % max; }
  decimal() { return this.next() / 4294967296; }
}

const multiplier = (layers: number) =>
  layers <= 5 ? [1, 2, 3, 5, 10][layers - 1]! : 10 + 5 * (layers - 5) + (layers - 5) ** 2;

// These integer rules match the mobile Board's version-four difficulty curve.
export const targetForLevel = (level: number, rules = 7) => {
  if (rules >= 7) {
    const n = Math.max(0, level - 1);
    const base = 12000 + 850 * Math.min(n, 9) + 150 * Math.min(Math.max(0, n - 9), 30)
      + 20 * Math.min(Math.max(0, n - 39), 60) + 5 * Math.max(0, n - 99);
    return Math.round(Math.min(base, 27500) * (level % 10 === 0 ? 1.12 : 1));
  }
  const n = Math.max(0, level - 1), firstCity = Math.min(n, 9);
  return 15000 + 4000 * firstCity + 1500 * firstCity * firstCity + Math.max(0, n - 9) * 30000;
};
export const movesForLevel = (level: number, rules = 7) => rules < 7
  ? Math.max(12, 18 - Math.floor(Math.max(0, level - 1) / 2))
  : rules >= 8 ? Math.min(36, 16 + Math.floor(Math.max(0, level - 1) / 2) + (level >= 4 ? 2 : 0) + (level >= 12 ? 3 : 0)) + (rules >= 9 ? (level >= 30 ? 6 : 4) : 0) : level <= 3 ? 10 : level <= 10 ? 13 : level <= 30 ? 16 : 18;
export const openingSizeForLevel = (level: number, rules = 7) => rules < 7
  ? Math.max(2, 5 - Math.floor(Math.max(0, level - 1) / 2)) : level <= 3 ? 5 : 4;

const candyUnlockLevels = (rules: number) => rules < 7 ? [1,1,1,1,1,3,6,10] : [1,1,1,1,1,4,12,30];
export const candyCountForLevel = (level: number, rules = 7) => candyUnlockLevels(rules).filter(unlock => unlock <= level).length;

export const extraFoldMoves = 3;
export const extraFoldCost = 4;
export const isCityEnd = (level: number) => level <= 20 ? level % 10 === 0 : (level - 20) % 15 === 0;
export const levelDiamondReward = (level: number, rules = 11) =>
  (level % 5 === 0 ? 2 : 0) + ((rules >= 11 ? isCityEnd(level) : level % 10 === 0) ? 8 : 0);
export const collectionCardReward = (id: number) => id % 3 + 1;

export const replayRound = (seed: number, actions: Action[], rulesVersion = 3, level = 1, abandoned = false, discoveredCards?: Set<number>) => {
  const random = new RoundRandom(seed);
  const candyCount = rulesVersion >= 5 ? candyCountForLevel(level, rulesVersion) : 5;
  const spawn = (): Piece => ({
    kind: candyCount > 5 ? Math.floor(random.decimal() * candyCount) : random.integer(candyCount),
    layers: 1,
  });
  const cells: (Piece | null)[] = Array.from({ length: cellsCount }, spawn);
  const opening = [14, 15, 21, 16, 27];
  for (const i of opening.slice(0, rulesVersion >= 4 ? openingSizeForLevel(level, rulesVersion) : opening.length)) cells[i] = {kind: 4, layers: 1};
  if (rulesVersion >= 5 && level > 1 && candyUnlockLevels(rulesVersion).includes(level)) {
    cells[0] = {kind: candyCount - 1, layers: 1};
    cells[1] = {kind: candyCount - 1, layers: 1};
  }
  let moves = rulesVersion >= 4 ? movesForLevel(level, rulesVersion) : 18;
  const bonusInterval = rulesVersion < 7 ? 4 : level <= 3 ? 2 : level <= 10 ? 3 : 4;
  let score = 0, highestBlast = 0, actionCount = 0, nextBonusAction = bonusInterval;
  const ended = () => (rulesVersion >= 4 && score >= targetForLevel(level, rulesVersion)) || (moves === 0 && (rulesVersion < 8 || !cells.some(piece => (piece?.layers ?? 0) >= 2)));
  let mentorTarget: number | null = null, mentorMultiplier = 1, mentorAppeared = false;
  const clearMentor = () => { mentorTarget = null; mentorMultiplier = 1; };
  const canFold = (from: number, to: number) => {
    const a = cells[from], b = cells[to];
    return !ended() && (rulesVersion < 8 || moves > 0) && !!a && !!b && a.kind === b.kind &&
      Math.abs(Math.floor(from / columns) - Math.floor(to / columns)) + Math.abs(from % columns - to % columns) === 1;
  };
  const maybeMarkCandy = () => {
    if (rulesVersion < 3 || ended() || actionCount < nextBonusAction || cells.some(piece => (piece?.foldBonus ?? 1) > 1)) return;
    const candidates = cells.flatMap((piece, i) =>
      piece?.layers === 1 && (
        (i % columns > 0 && canFold(i,i-1)) ||
        (i % columns < columns-1 && canFold(i,i+1)) ||
        (i >= columns && canFold(i,i-columns)) ||
        (i+columns < cells.length && canFold(i,i+columns))
      ) ? [i] : []);
    if (candidates.length === 0) return;
    const index = candidates[random.integer(candidates.length)]!;
    let bonus: number;
    if (rulesVersion >= 6) {
      const roll = random.integer(100);
      const thresholds = rulesVersion < 7 ? [50,75,90,97]
        : level <= 3 ? [20,45,70,90] : level <= 10 ? [30,60,80,95]
        : level <= 30 ? [40,65,85,95] : [50,75,90,97];
      bonus = 2 + thresholds.filter(cutoff => roll >= cutoff).length;
    } else {
      bonus = random.integer(4) === 0 ? 3 : 2;
    }
    cells[index] = {kind: cells[index]!.kind,layers:1,foldBonus:bonus};
    nextBonusAction = actionCount + bonusInterval + random.integer(3);
  };
  const ensurePlayable = () => {
    if (rulesVersion < 2 || ended() || cells.some(piece => piece && piece.layers >= 2)) return;
    for (let i = 0; i < cells.length; i++) {
      if (i % columns < columns - 1 && canFold(i,i+1)) return;
      if (i + columns < cells.length && canFold(i,i+columns)) return;
    }
    // Same deterministic swap as the mobile board, preserving all candies.
    for (let i = 0; i < cells.length; i++) {
      const match = cells.findIndex((piece, index) => index > i && piece?.kind === cells[i]!.kind);
      if (match === -1) continue;
      const neighbor = i % columns === columns - 1 ? i - 1 : i + 1;
      const displaced = cells[neighbor]!;
      cells[neighbor] = cells[match]!;
      cells[match] = displaced;
      return;
    }
  };
  const refill = () => {
    for (let col = 0; col < columns; col++) {
      const remaining: Piece[] = [];
      for (let row = rows - 1; row >= 0; row--) {
        const piece = cells[row * columns + col];
        if (piece) remaining.push(piece);
      }
      for (let row = rows - 1; row >= 0; row--)
        cells[row * columns + col] = remaining[rows - 1 - row] ?? spawn();
    }
    ensurePlayable();
    maybeMarkCandy();
  };
  const area = (center: number, layers: number) => {
    const row = Math.floor(center / columns), col = center % columns;
    return Array.from({length: cellsCount}, (_, i) => i).filter(i => {
      const dy = Math.abs(Math.floor(i / columns) - row), dx = Math.abs(i % columns - col);
      if (layers === 1) return i === center;
      if (layers === 2) return dy + dx <= 1;
      if (layers === 3) return dy <= 1 && dx <= 1;
      if (layers === 4) return dy + dx <= 2;
      if (layers <= 6) return dy <= 2 && dx <= 2;
      if (layers <= 9) return dy <= 3 && dx <= 3;
      return true;
    });
  };
  let extraMovesUsed = false;
  for (const action of actions) {
    if (action.type === "continue") {
      if (rulesVersion < 10 || !ended() || score >= targetForLevel(level, rulesVersion) || extraMovesUsed) throw new ApiError("validation");
      extraMovesUsed = true;
      actionCount++;
      moves += extraFoldMoves;
      ensurePlayable();
      maybeMarkCandy();
      continue;
    }
    if (ended()) throw new ApiError("validation");
    actionCount++;
    if (action.type === "fold") {
      const {from, to} = action;
      const a = cells[from], b = cells[to];
      const adjacent = Math.abs(Math.floor(from / columns) - Math.floor(to / columns)) +
        Math.abs(from % columns - to % columns) === 1;
      if ((rulesVersion >= 8 && moves === 0) || !a || !b || a.kind !== b.kind || !adjacent) throw new ApiError("validation");
      if (rulesVersion >= 8) moves--;
      clearMentor();
      const layer = a.layers * (a.foldBonus ?? 1) + b.layers * (b.foldBonus ?? 1);
      cells[to] = {kind: b.kind, layers: layer};
      if (layer >= 3 && (!mentorAppeared || random.decimal() < .25)) {
        mentorAppeared = true;
        mentorTarget = to;
        mentorMultiplier = random.decimal() < .15 ? 3 : 2;
      }
      cells[from] = spawn();
      maybeMarkCandy();
      continue;
    }
    const center = action.index, root = cells[center];
    if (!root || (rulesVersion >= 2 && root.layers < 2)) throw new ApiError("validation");
    if (rulesVersion < 8) moves--;
    const boost = mentorTarget === center ? mentorMultiplier : 1;
    const power = root.layers * boost;
    const impact = root.layers >= 10 ? root.layers : Math.min(root.layers <= 5 ? 6 : 9, root.layers + boost - 1);
    clearMentor();
    const queue = [{origin: center, piece: {kind: root.kind, layers: power}}];
    const scheduled = new Set([center]);
    for (let step = 0; step < queue.length; step++) {
      const {origin, piece} = queue[step]!;
      let base = 0;
      for (const i of area(origin, origin === center ? impact : piece.layers)) {
        const hit = cells[i];
        if (!hit) continue;
        base += 30 + (hit.layers - 1) * 45;
        cells[i] = null;
        if (hit.layers > 1 && !scheduled.has(i)) {
          scheduled.add(i);
          queue.push({origin: i, piece: hit});
        }
      }
      highestBlast = Math.max(highestBlast, piece.layers);
      const stack = origin === center ? root : piece;
      if (discoveredCards) {
        [3, 6, 10].forEach((threshold, tier) => {
          if (stack.layers >= threshold) discoveredCards.add(stack.kind * 3 + tier);
        });
      }
      const boosted = origin === center && power > root.layers;
      const bonusMax = rulesVersion >= 3
        ? Math.min(5, 1 + Math.floor(stack.layers / 3) + (boosted ? 1 : 0))
        : Math.min(5, 1 + Math.floor(piece.layers / 3));
      const bonus = 1 + random.integer(bonusMax);
      score += base + (30 + (stack.layers - 1) * 45) * (multiplier(stack.layers) * bonus - 1);
    }
    refill();
  }
  if ((!abandoned && (!ended() || score <= 0)) || !Number.isSafeInteger(score)) throw new ApiError("validation");
  return {score, highestBlast};
};
