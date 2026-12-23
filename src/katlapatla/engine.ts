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
  z.strictObject({ type: z.literal("booster"), booster: z.number().int().min(0).max(2), index }),
]);
export const actionsSchema = z.array(actionSchema).min(1).max(4096);
export type Action = z.infer<typeof actionSchema>;
type Piece = { kind: number; layers: number; foldBonus?: number; objective?: number };

class RoundRandom {
  constructor(private state: number, private useFullRange = false) {}
  private next() {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state;
  }
  integer(max: number) {
    const value = this.next();
    return this.useFullRange ? Math.floor(value / 4294967296 * max) : value % max;
  }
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
    const goal = Math.round(Math.min(base, 27500) * (level % 10 === 0 ? 1.12 : 1));
    // Existing round versions must retain exactly the target they started with.
    return rules >= 15 ? Math.floor(goal / 1000) * 1000 : goal;
  }
  const n = Math.max(0, level - 1), firstCity = Math.min(n, 9);
  return 15000 + 4000 * firstCity + 1500 * firstCity * firstCity + Math.max(0, n - 9) * 30000;
};
export const movesForLevel = (level: number, rules = 7) => rules < 7
  ? Math.max(12, 18 - Math.floor(Math.max(0, level - 1) / 2))
  : rules >= 8 ? Math.min(36, 16 + Math.floor(Math.max(0, level - 1) / 2) + (level >= 4 ? 2 : 0) + (level >= 12 ? 3 : 0)) + (rules >= 9 ? (level >= 30 ? 6 : 4) : 0) + (rules >= 16 && level >= 9 ? 2 : 0) : level <= 3 ? 10 : level <= 10 ? 13 : level <= 30 ? 16 : 18;
export const openingSizeForLevel = (level: number, rules = 7) => rules < 7
  ? Math.max(2, 5 - Math.floor(Math.max(0, level - 1) / 2)) : level <= 3 || (rules >= 16 && level >= 9) ? 5 : 4;

const candyUnlockLevels = (rules: number) => rules < 7 ? [1,1,1,1,1,3,6,10] : [1,1,1,1,1,4,12,30];
const legacyCatalogUnlocks = [1,1,1,1,1,4,12,30,16,22,28,36,42,48,54,60,66,72,78,84];
const currentCatalogUnlocks = [1,1,1,1,1,4,6,9,12,15,18,21,24,28,32,36,40,44,48,52,7,11,17,23];
export const candyKindsForLevel = (level: number, rules = 14) => {
  const catalogUnlocks = rules >= 14 ? currentCatalogUnlocks : legacyCatalogUnlocks;
  const available = catalogUnlocks.flatMap((unlock,i)=>unlock<=level?[i]:[]);
  if (available.length<=8) return available;
  const rotating=rules>=16?available:available.filter(i=>i!==4);
  const latest=rotating.reduce((a,b)=>catalogUnlocks[a]!>=catalogUnlocks[b]!?a:b);
  const chosen=new Set(rules>=16?[latest]:[4,latest]);
  for(let i=0; chosen.size<8;i++) chosen.add(rotating[(Math.floor(level/3)+i)%rotating.length]!);
  return [...chosen];
};
export const candyCountForLevel = (level: number, rules = 7) => rules>=12?candyKindsForLevel(level,rules).length:candyUnlockLevels(rules).filter(unlock => unlock <= level).length;
export const themeGroupForLevel=(level:number)=>level<=20?Math.floor((Math.max(1,level)-1)/10):2+Math.floor((level-21)/15);
export const goldForStars=(stars:number)=>stars>0?60+stars*5:0;
export const xpForStars=(stars:number)=>stars>0?25+stars*5:0;


export const extraFoldMoves = 3;
export const extraFoldCost = 4;
export const extraFoldGoldCost = 240;
export const extraFoldGoldCostForRules=(rules:number,currentPricing=false)=>rules>=(currentPricing?12:13)?520:extraFoldGoldCost;
export const extraFoldMovesForRules=(rules:number)=>rules>=12?10:extraFoldMoves;
export const extraFoldCostForRules=(rules:number,currentPricing=false)=>rules>=(currentPricing?12:13)?10:rules>=12?5:extraFoldCost;
export const isCityEnd = (level: number) => level <= 20 ? level % 10 === 0 : (level - 20) % 15 === 0;
export const levelDiamondReward = (level: number, rules = 11) =>
  rules>=12?(isCityEnd(level)?5:0):(level % 5 === 0 ? 2 : 0) + ((rules >= 11 ? isCityEnd(level) : level % 10 === 0) ? 8 : 0);
export const collectionCardReward = (id: number) => id % 3 + 1;

export const createRoundBoard = (seed: number, level: number, rulesVersion: number) => {
  const random = new RoundRandom(seed, rulesVersion >= 16);
  const candyCount = rulesVersion >= 5 ? candyCountForLevel(level, rulesVersion) : 5;
  const activeKinds=candyKindsForLevel(level,rulesVersion);
  const spawn = (): Piece => ({
    kind: rulesVersion>=12?activeKinds[random.integer(activeKinds.length)]!:candyCount > 5 ? Math.floor(random.decimal() * candyCount) : random.integer(candyCount),
    layers: 1,
  });
  const cells: (Piece | null)[] = Array.from({ length: cellsCount }, spawn);
  const opening = [14, 15, 21, 16, 27];
  if (rulesVersion < 16 || level === 1) {
    for (const i of opening.slice(0, rulesVersion >= 4 ? openingSizeForLevel(level, rulesVersion) : opening.length)) cells[i] = {kind: 4, layers: 1};
  }
  if (rulesVersion >= 5 && rulesVersion < 12 && level > 1 && candyUnlockLevels(rulesVersion).includes(level)) {
    cells[0] = {kind: candyCount - 1, layers: 1};
    cells[1] = {kind: candyCount - 1, layers: 1};
  }
  if (rulesVersion>=12 && level>=4) {
    const base=(themeGroupForLevel(level)%5)*10;
    const goals=new Map([[base+level%10,level<8?1:2]]);
    if(level>=8)goals.set(base+(level+3)%10,level<20?1:2);
    const slots=[8,10,20,23,31,34,38,41,3,44];
    let cursor=level*3;
    for(const [id,count] of goals) for(let n=0;n<count;n++) {
      const i=slots[cursor++%slots.length]!;cells[i]={kind:cells[i]!.kind,layers:1,objective:id};
    }
  }
  if (rulesVersion >= 16 && level > 1) {
    const four = [
      [[0,0],[0,1],[1,0],[1,1]],
      [[0,0],[0,1],[0,2],[0,3]],
      [[0,0],[1,0],[2,0],[3,0]],
      [[0,0],[0,1],[0,2],[1,1]],
      [[0,0],[1,0],[2,0],[2,1]],
      [[0,1],[1,1],[1,0],[2,0]],
    ] as const;
    const five = [
      [[0,0],[0,1],[0,2],[1,1],[2,1]],
      [[0,0],[0,1],[1,0],[1,1],[2,0]],
      [[0,0],[1,0],[2,0],[2,1],[2,2]],
      [[0,1],[1,0],[1,1],[1,2],[2,1]],
    ] as const;
    const placements: number[][] = [];
    for (const shape of openingSizeForLevel(level, rulesVersion) === 5 ? five : four) {
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < columns; col++) {
          if (shape.some(([dy, dx]) => row + dy >= rows || col + dx >= columns)) continue;
          const indices = shape.map(([dy, dx]) => (row + dy) * columns + col + dx);
          if (indices.every(i => cells[i]?.objective === undefined)) placements.push(indices);
        }
      }
    }
    const cluster = placements[random.integer(placements.length)]!;
    const kind = activeKinds[random.integer(activeKinds.length)]!;
    for (const i of cluster) cells[i] = {kind, layers: 1};
  }
  return { cells, random, spawn };
};

export const replayRound = (seed: number, actions: Action[], rulesVersion = 3, level = 1, abandoned = false, discoveredCards?: Set<number>) => {
  const {cells, random, spawn} = createRoundBoard(seed, level, rulesVersion);
  let moves = rulesVersion >= 4 ? movesForLevel(level, rulesVersion) : 18;
  const bonusInterval = rulesVersion < 7 ? 4 : level <= 3 ? 2 : level <= 10 ? 3 : 4;
  let score = 0, highestBlast = 0, actionCount = 0, nextBonusAction = bonusInterval;
  const won = () => score>=targetForLevel(level,rulesVersion) && (rulesVersion<12 || !cells.some(p=>p?.objective!==undefined));
  const ended = () => (rulesVersion >= 4 && won()) || (moves === 0 && (rulesVersion < 8 || !cells.some(piece => (piece?.layers ?? 0) >= 2)));
  let mentorTarget: number | null = null, mentorMultiplier = 1, mentorAppeared = false;
  const clearMentor = () => { mentorTarget = null; mentorMultiplier = 1; };
  const canFold = (from: number, to: number) => {
    const a = cells[from], b = cells[to];
    return !ended() && (rulesVersion < 8 || moves > 0) && !!a && !!b && a.objective===undefined && b.objective===undefined && a.kind === b.kind &&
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
      if(cells[i]?.objective!==undefined) continue;
      const match = cells.findIndex((piece, index) => index > i && piece?.kind === cells[i]!.kind && piece?.objective===undefined);
      if (match === -1) continue;
      let neighbor = i % columns === columns - 1 ? i - 1 : i + 1;
      if(rulesVersion>=12 && cells[neighbor]?.objective!==undefined){
        const candidates=[...(i%columns>0?[i-1]:[]),...(i%columns<columns-1?[i+1]:[]),...(i>=columns?[i-columns]:[]),...(i+columns<cells.length?[i+columns]:[])];
        const next=candidates.find(j=>cells[j]?.objective===undefined);if(next===undefined)continue;neighbor=next;
      }
      const displaced = cells[neighbor]!;
      cells[neighbor] = cells[match]!;
      cells[match] = displaced;
      return;
    }
  };
  const refill = () => {
    for(let col=0;col<columns;col++) {
      let bottom=rows-1;
      while(bottom>=0){
        if(cells[bottom*columns+col]?.objective!==undefined){bottom--;continue;}
        let top=bottom;
        while(top>0 && cells[(top-1)*columns+col]?.objective===undefined)top--;
        const remaining:Piece[]=[];
        for(let row=bottom;row>=top;row--){const item=cells[row*columns+col];if(item)remaining.push(item);}
        for(let row=bottom;row>=top;row--)cells[row*columns+col]=remaining[bottom-row]??spawn();
        bottom=top-1;
      }
    }
    ensurePlayable();maybeMarkCandy();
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
  const usedBoosters=[0,0,0];
  const boosterAllowance=(type:number)=>rulesVersion<12?0:type===0?(level>=4?1:0):type===1?(level>=7&&(level===7||level%3===1)?1:0):(level>=10&&(rulesVersion>=13?(level-10)%8===0:level%4===2)?1:0);
  let extraMovesUsed = false;
  for (const action of actions) {
    if (action.type === "continue") {
      if (rulesVersion < 10 || !ended() || won() || extraMovesUsed) throw new ApiError("validation");
      extraMovesUsed = true;
      actionCount++;
      moves += extraFoldMovesForRules(rulesVersion);
      ensurePlayable();
      maybeMarkCandy();
      continue;
    }
    if (ended()) throw new ApiError("validation");
    if (action.type === "fold") {
      actionCount++;
      const {from, to} = action;
      const a = cells[from], b = cells[to];
      const adjacent = Math.abs(Math.floor(from / columns) - Math.floor(to / columns)) +
        Math.abs(from % columns - to % columns) === 1;
      if ((rulesVersion >= 8 && moves === 0) || !a || !b || a.objective!==undefined || b.objective!==undefined || a.kind !== b.kind || !adjacent) throw new ApiError("validation");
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
    let center=action.index;
    let initialArea:number[]|undefined;
    if(action.type==="booster"){
      const type=action.booster;
      if(usedBoosters[type]!>=boosterAllowance(type)||!cells[center])throw new ApiError("validation");
      if(type===2&&rulesVersion>=13){
        if(cells[center]!.objective!==undefined)throw new ApiError("validation");
        for(const i of area(center,3)){
          const piece=cells[i];
          if(!piece||piece.objective!==undefined)continue;
          const distance=Math.abs(Math.floor(center/columns)-Math.floor(i/columns))+Math.abs(center%columns-i%columns);
          const charge=distance===0?6:distance===1?4:2;
          cells[i]={...piece,layers:Math.max(piece.layers,charge)};
        }
        usedBoosters[type]!++;
        actionCount++;
        continue;
      }
      if(type===1){
        const kinds=[...new Set(cells.flatMap(p=>p&&p.objective===undefined?[p.kind]:[]))].sort((a,b)=>a-b);
        if(!kinds.length)throw new ApiError("validation");
        const kind=kinds[(level+actionCount)%kinds.length];
        center=cells.findIndex(p=>p&&p.kind===kind&&p.objective===undefined);
        initialArea=[...new Set(cells.flatMap((p,i)=>p&&p.kind===kind&&p.objective===undefined?area(i,p.layers):[]))];
      } else initialArea=type===2?area(center,3):Array.from({length:cellsCount},(_,i)=>i).filter(i=>Math.floor(i/columns)===Math.floor(center/columns)||i%columns===center%columns);
      usedBoosters[type]!++;
    }
    actionCount++;
    const root=cells[center];
    if(!root||(!initialArea&&(root.objective!==undefined||(rulesVersion>=2&&root.layers<2))))throw new ApiError("validation");
    if(rulesVersion<8)moves--;
    const boost=initialArea?1:mentorTarget===center?mentorMultiplier:1;
    const power=root.layers*boost;
    const impact=initialArea?3:root.layers>=10?root.layers:Math.min(root.layers<=5?6:9,root.layers+boost-1);
    clearMentor();
    const queue: {origin:number;piece:Piece}[] = [{origin: center, piece: {kind: root.kind, layers: power}}];
    const scheduled = new Set([center]);
    for (let step = 0; step < queue.length; step++) {
      const {origin, piece} = queue[step]!;
      let base = 0;
      for (const i of step===0 && initialArea ? initialArea : area(origin, origin === center ? impact : piece.layers)) {
        const hit = cells[i];
        if (!hit) continue;
        base += 30 + (hit.layers - 1) * 45;
        cells[i] = null;
        if (hit.objective===undefined && hit.layers > 1 && !scheduled.has(i)) {
          scheduled.add(i);
          queue.push({origin: i, piece: hit});
        }
      }
      highestBlast = Math.max(highestBlast, piece.layers);
      const stack = origin === center ? root : piece;
      if (discoveredCards && stack.objective===undefined) {
        (rulesVersion>=12?[3]:[3, 6, 10]).forEach((threshold, tier) => {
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
  return {score, highestBlast, ...(rulesVersion>=12?{objectivesComplete:!cells.some(p=>p?.objective!==undefined),won:won()}: {})};
};
