import { randomInt } from "node:crypto";
import { z } from "zod";
import { ApiError, errors, hash, ownerLock, type Executor } from "../core.js";
import type { App } from "../http.js";
import { ensureRankingProfile } from "../ranking.js";
import { readDevice, requireSession } from "../sessions.js";
import { actionSchema, replayRound, targetForLevel, collectionCardReward, levelDiamondReward, extraFoldCostForRules, extraFoldGoldCostForRules, goldForStars, xpForStars, type Action } from "./engine.js";

export const refillInterval = 30 * 60 * 1000;
export const walletSchema = z.object({
  lives: z.number().int().min(0).max(5),
  diamonds: z.number().int().nonnegative(),
  gold: z.number().int().nonnegative().optional(),
  xp: z.number().int().nonnegative().optional(),
  level: z.number().int().positive(),
  refill_at: z.number().int().nullable(),
  server_time: z.number().int(),
  rewarded_cards: z.array(z.number().int().min(0).max(71)).optional(),
  exceptional_groups:z.array(z.number().int().nonnegative()).optional(),
});
type Wallet = {
  lives: number;
  diamonds: number;
  gold?: number;
  xp?: number;
  level: number;
  refillAt: number | null;
  eventAt: number | null;
};
export const regenerate = (wallet: Wallet, now: number): Wallet => {
  if (wallet.refillAt === null || now < wallet.refillAt) return { ...wallet };
  const restored = Math.min(
    5 - wallet.lives,
    1 + Math.floor((now - wallet.refillAt) / refillInterval),
  );
  const lives = wallet.lives + restored;
  return {
    ...wallet,
    lives,
    refillAt: lives === 5 ? null : wallet.refillAt + restored * refillInterval,
  };
};
export const spendLife = (wallet: Wallet, now: number): Wallet => {
  if (wallet.lives === 0) throw new ApiError("conflict");
  return {
    ...wallet,
    lives: wallet.lives - 1,
    refillAt: wallet.refillAt ?? now + refillInterval,
  };
};
export const settleRoundLives = (wallet: Wallet, now: number, level: number, won: boolean, rulesVersion: number): Wallet => {
  const freeReplay = rulesVersion >= 9 && level < wallet.level;
  if (wallet.lives === 0 && !freeReplay) throw new ApiError("conflict");
  return won || freeReplay ? { ...wallet } : spendLife(wallet, now);
};
export const rankingCredit = (score: number, previousBest: number | null) =>
  previousBest === null ? score : Math.max(0, score - previousBest);

export const roundSeed = (root: number, sequence: number) =>
  (root + Math.imul(sequence + 1, 2654435761)) >>> 0;

export async function readWallet(tx: Executor, owner: string): Promise<Wallet> {
  await tx`insert into player_wallets (user_id) values (${owner}) on conflict (user_id) do nothing`;
  const [row] =
    await tx`select lives,diamonds,gold,xp,level,refill_at,event_at from player_wallets where user_id=${owner} for update`;
  if (!row) throw new ApiError("internal");
  return {
    lives: Number(row.lives),
    diamonds: Number(row.diamonds),
    gold: Number(row.gold ?? 20),
    xp: Number(row.xp ?? 0),
    level: Number(row.level),
    refillAt: row.refill_at ? row.refill_at.getTime() : null,
    eventAt: row.event_at ? row.event_at.getTime() : null,
  };
}
export async function saveWallet(tx: Executor, owner: string, wallet: Wallet) {
  await tx`update player_wallets set lives=${wallet.lives}, diamonds=${wallet.diamonds}, gold=${wallet.gold ?? 20}, xp=${wallet.xp ?? 0},
    level=${wallet.level}, refill_at=${wallet.refillAt === null ? null : new Date(wallet.refillAt)},
    event_at=${wallet.eventAt === null ? null : new Date(wallet.eventAt)} where user_id=${owner}`;
}
export const walletView = (wallet: Wallet, now = Date.now()) => {
  const current = regenerate(wallet, now);
  return {
    lives: current.lives,
    diamonds: current.diamonds,
    gold: current.gold ?? 20,
    xp: current.xp ?? 0,
    level: current.level,
    refill_at: current.refillAt,
    server_time: now,
  };
};
export async function recordTransaction(
  tx: Executor,
  owner: string,
  id: string,
  kind: string,
  fingerprint: string,
  before: Wallet,
  after: Wallet,
) {
  await tx`insert into wallet_transactions(user_id,request_id,kind,fingerprint,life_delta,diamond_delta,gold_delta,xp_delta)
    values (${owner},${id},${kind},${fingerprint},${after.lives - before.lives},${after.diamonds - before.diamonds},${(after.gold??20)-(before.gold??20)},${(after.xp??0)-(before.xp??0)})`;
}
const streamSchema = z.object({
  root: z.number().int().min(0).max(4294967295),
  next_sequence: z.number().int().nonnegative(),
});
const roundBody = z.strictObject({
  id: z.uuid(),
  root: streamSchema.shape.root,
  sequence: z.number().int().min(0).max(2147483646),
  level: z.number().int().min(1).max(1000000000),
  occurred_at: z.number().int().positive().max(8640000000000000),
  abandoned: z.boolean(),
  actions: z.array(actionSchema).max(4096),
  // Older Flutter builds persisted this local-only stream flag in their upload.
  stream_ready: z.boolean().optional(),
  rules_version: z.union([z.literal(7), z.literal(8), z.literal(9), z.literal(10), z.literal(11), z.literal(12), z.literal(13), z.literal(14), z.literal(15), z.literal(16)]).optional(),
  continuation_currency: z.enum(["gold","diamonds"]).optional(),
});
const roundResult = z.object({
  wallet: walletSchema,
  score: z.number().int().nonnegative(),
  highestBlast: z.number().int().nonnegative(),
  won: z.boolean(),
  earned_diamonds: z.number().int().nonnegative().optional(),
  earned_gold: z.number().int().nonnegative().optional(),
  earned_xp: z.number().int().nonnegative().optional(),
});
export const starsForScore = (score: number, target: number, rules = 7) => {
  if (score < target) return 0;
  const threshold = (percent: number) => rules >= 15
    ? Math.floor(target * percent / 100000) * 1000
    : Math.ceil(target * percent / 100);
  return score >= threshold(175) ? 3 : score >= threshold(135) ? 2 : 1;
};

async function lockRoundStream(tx: Executor, userID: string, deviceID: string, root: number, sequence: number, level: number, wallet: Wallet) {
  await tx`insert into round_streams(user_id,device_id,root) values (${userID},${deviceID},${root}) on conflict do nothing`;
  const [stream] = await tx`select root,next_sequence from round_streams where user_id=${userID} and device_id=${deviceID} for update`;
  if (Number(stream?.root) !== root && sequence === 0 && Number(stream?.next_sequence) === 0) {
    await tx`update round_streams set root=${root} where user_id=${userID} and device_id=${deviceID}`;
  } else if (Number(stream?.root) !== root) throw new ApiError("conflict");
  if (Number(stream?.next_sequence) !== sequence || level > wallet.level) throw new ApiError("conflict");
}
const continuationFingerprint = (id: string, device: string, root: number, sequence: number, level: number, actions: Action[], rules=10, currency:"gold"|"diamonds"="diamonds") =>
  hash(JSON.stringify({ id, device, root, sequence, level, actions, ...(rules>=12?{rules,currency}:{}) }));
const continuationBody = roundBody.pick({ id: true, root: true, sequence: true, level: true, actions: true, rules_version: true }).extend({currency:z.enum(["gold","diamonds"]).optional(),price_version:z.literal(2).optional()});
async function rewardedCards(tx: Executor, userID: string) {
  const rows = await tx`select request_id from wallet_transactions where user_id=${userID} and kind in ('card_reward','card_legacy')`;
  return rows.map(row => Number(String(row.request_id).slice(5))).filter(id => Number.isInteger(id) && id >= 0 && id < 72);
}

const challengeCatalog = [
  {id:"levels-1", type:"levels", goal:1, gold:50, xp:20, diamonds:0},
  {id:"levels-5", type:"levels", goal:5, gold:100, xp:40, diamonds:1},
  {id:"levels-10", type:"levels", goal:10, gold:160, xp:60, diamonds:2},
  {id:"levels-25", type:"levels", goal:25, gold:240, xp:100, diamonds:3},
  {id:"levels-50", type:"levels", goal:50, gold:350, xp:150, diamonds:4},
  {id:"blast-5", type:"blast", goal:5, gold:60, xp:20, diamonds:0},
  {id:"blast-10", type:"blast", goal:10, gold:100, xp:40, diamonds:1},
  {id:"blast-20", type:"blast", goal:20, gold:180, xp:80, diamonds:2},
  {id:"cards-5", type:"cards", goal:5, gold:80, xp:30, diamonds:0},
  {id:"cards-10", type:"cards", goal:10, gold:140, xp:50, diamonds:1},
  {id:"cards-20", type:"cards", goal:20, gold:250, xp:100, diamonds:3},
  {id:"season-3", type:"season", goal:3, gold:80, xp:30, diamonds:0},
  {id:"season-10", type:"season", goal:10, gold:180, xp:70, diamonds:1},
  {id:"season-25", type:"season", goal:25, gold:300, xp:120, diamonds:3},
  {id:"levels-75", type:"levels", goal:75, gold:450, xp:200, diamonds:4},
  {id:"levels-100", type:"levels", goal:100, gold:650, xp:300, diamonds:6},
  {id:"levels-200", type:"levels", goal:200, gold:1000, xp:500, diamonds:8},
  {id:"levels-500", type:"levels", goal:500, gold:1800, xp:900, diamonds:12},
  {id:"levels-1000", type:"levels", goal:1000, gold:3000, xp:1500, diamonds:20},
  {id:"blast-30", type:"blast", goal:30, gold:300, xp:120, diamonds:3},
  {id:"blast-50", type:"blast", goal:50, gold:600, xp:250, diamonds:5},
  {id:"cards-15", type:"cards", goal:15, gold:180, xp:70, diamonds:2},
  {id:"cards-24", type:"cards", goal:24, gold:400, xp:180, diamonds:5},
  {id:"perfect-5", type:"perfect", goal:5, gold:150, xp:70, diamonds:1},
  {id:"perfect-15", type:"perfect", goal:15, gold:350, xp:150, diamonds:3},
  {id:"perfect-30", type:"perfect", goal:30, gold:600, xp:300, diamonds:5},
  {id:"perfect-60", type:"perfect", goal:60, gold:1000, xp:500, diamonds:8},
  {id:"score-50000", type:"score", goal:50000, gold:200, xp:80, diamonds:1},
  {id:"score-150000", type:"score", goal:150000, gold:500, xp:200, diamonds:3},
  {id:"score-350000", type:"score", goal:350000, gold:900, xp:400, diamonds:7},
  {id:"season-50", type:"season", goal:50, gold:600, xp:250, diamonds:5},
] as const;
const challengeSchema = z.object({id:z.string(), type:z.enum(["levels","blast","cards","season","perfect","score"]), goal:z.number().int(), progress:z.number().int(), gold:z.number().int(),xp:z.number().int(),diamonds:z.number().int(),claimed:z.boolean()});
const challengesSchema=z.object({period:z.string(), ends_at:z.number().int(), challenges:z.array(challengeSchema)});
export const seasonWindow=(date:Date)=>{
  const year=date.getUTCFullYear(), month=date.getUTCMonth();
  return {period:`${year}-${String(month+1).padStart(2,"0")}`, start:new Date(Date.UTC(year,month,1)), end:new Date(Date.UTC(year,month+1,1))};
};
const challengeReceipt=(type:string,id:string,period:string)=>type==="season"?`season:${period}:${id}`:`achievement:${id}`;
async function challengesFor(tx:Executor, userID:string, wallet:Wallet, now:Date){
  const window=seasonWindow(now);
  const [best]=await tx`select coalesce(max(highest_blast),0) as blast, coalesce(max(score),0) as score from rounds where user_id=${userID} and completed_at is not null`;
  const cards=new Set((await rewardedCards(tx,userID)).map(card=>Math.floor(card/3))).size;
  const results=await tx`select level,rules_version,won,max(score) as score from rounds where user_id=${userID} and completed_at>=${window.start} and completed_at<${window.end} group by level,rules_version,won`;
  const wins=new Set(results.filter(row=>Number(row.rules_version)>=12?row.won===true:Number(row.score)>=targetForLevel(Number(row.level),Number(row.rules_version))).map(row=>Number(row.level))).size;
  const claims=new Set((await tx`select request_id from wallet_transactions where user_id=${userID} and kind='challenge_reward'`).map(row=>String(row.request_id)));
  const completed=await tx`select level,rules_version,max(score) as score from rounds where user_id=${userID} and completed_at is not null and (rules_version<12 or won is true) group by level,rules_version`;
  const perfect=new Set(completed.filter(row=>starsForScore(Number(row.score),targetForLevel(Number(row.level),Number(row.rules_version)),Number(row.rules_version))===3).map(row=>Number(row.level))).size;
  const counts={perfect,score:Number(best?.score??0),levels:wallet.level-1,blast:Number(best?.blast??0),cards,season:wins};
  return {period:window.period,ends_at:window.end.getTime(),challenges:challengeCatalog.map(challenge=>({...challenge,progress:Math.min(challenge.goal,counts[challenge.type]),claimed:claims.has(challengeReceipt(challenge.type,challenge.id,window.period))}))};
}

export function registerEconomy(app: App) {
  app.get(
    "/v1/economy/level-results",
    {
      schema: {
        response: {
          200: z.array(
            z.object({
              level: z.number().int().positive(),
              score: z.number().int().nonnegative(),
              stars: z.number().int().min(1).max(3),
            }),
          ),
          ...errors,
        },
      },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const rows =
        await app.db`select level,rules_version,max(score) as score from rounds
        where user_id=${userID} and completed_at is not null and (rules_version<12 or won is true)
        group by level,rules_version order by level`;
      const best = new Map<
        number,
        { level: number; score: number; stars: number }
      >();
      for (const row of rows) {
        const level = Number(row.level);
        const score = Number(row.score);
        const stars = starsForScore(
          score,
          targetForLevel(level, Number(row.rules_version)),
          Number(row.rules_version),
        );
        if (stars === 0) continue;
        const previous = best.get(level);
        best.set(level, {
          level,
          score: Math.max(score, previous?.score ?? 0),
          stars: Math.max(stars, previous?.stars ?? 0),
        });
      }
      return [...best.values()];
    },
  );

  app.get(
    "/v1/economy",
    { schema: { response: { 200: walletSchema, ...errors } } },
    async (request) => {
      const { userID } = await requireSession(app, request);
      return app.db.begin(async (tx) => {
        await ownerLock(tx, userID);
        // Return computed regeneration without advancing the event clock. An offline
        // attempt arriving later still settles against its original timestamp.
        const exceptional=await tx`select request_id from wallet_transactions where user_id=${userID} and kind='exceptional_reward'`;
        return { ...walletView(await readWallet(tx, userID)), rewarded_cards: await rewardedCards(tx, userID), exceptional_groups:exceptional.map(row=>Number(String(row.request_id).split(':')[1])).filter(Number.isSafeInteger) };
      });
    },
  );
  app.get(
    "/v1/economy/stream",
    { schema: { response: { 200: streamSchema, ...errors } } },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const device = readDevice(app.config, request);
      if (!device) throw new ApiError("validation");
      return app.db.begin(async (tx) => {
        await ownerLock(tx, userID);
        await tx`insert into round_streams(user_id,device_id,root) values (${userID},${device.id},${randomInt(0, 4294967296)}) on conflict do nothing`;
        const [stream] =
          await tx`select root,next_sequence from round_streams where user_id=${userID} and device_id=${device.id}`;
        return {
          root: Number(stream!.root),
          next_sequence: Number(stream!.next_sequence),
        };
      });
    },
  );
  app.post(
    "/v1/economy/rounds/continue",
    { schema: { body: continuationBody, response: { 200: walletSchema, ...errors } } },
    async request => {
      const { userID } = await requireSession(app, request);
      const device = readDevice(app.config, request);
      if (!device) throw new ApiError("validation");
      const body = request.body;
      const receiptID = "continue:" + device.id + ":" + body.sequence;
      const rulesVersion=body.rules_version??10;
      const currency=body.currency??"diamonds";
      if(rulesVersion<10||(rulesVersion<12&&currency!=="diamonds"))throw new ApiError("validation");
      const fingerprint = continuationFingerprint(body.id, device.id, body.root, body.sequence, body.level, body.actions,rulesVersion,currency);
      return app.db.begin(async tx => {
        await ownerLock(tx, userID);
        const wallet = await readWallet(tx, userID);
        const [receipt] = await tx`select fingerprint from wallet_transactions where user_id=${userID} and request_id=${receiptID} and kind='extra_moves'`;
        if (receipt) {
          if (receipt.fingerprint !== fingerprint) throw new ApiError("idempotency_mismatch");
          return walletView(wallet);
        }
        await lockRoundStream(tx, userID, device.id, body.root, body.sequence, body.level, wallet);
        if (body.actions.some(action => action.type === "continue")) throw new ApiError("validation");
        const verified = replayRound(roundSeed(body.root, body.sequence), body.actions, rulesVersion, body.level);
        if (rulesVersion>=12?verified.won===true:verified.score >= targetForLevel(body.level, rulesVersion)) throw new ApiError("validation");
        const now = Date.now();
        const before = regenerate(wallet, now);
        const currentPricing=body.price_version===2;
        const cost=currency==="gold"?extraFoldGoldCostForRules(rulesVersion,currentPricing):extraFoldCostForRules(rulesVersion,currentPricing);
        if ((currency==="gold"?(before.gold??20)<cost:before.diamonds<cost) || (before.lives === 0 && body.level >= before.level)) throw new ApiError("conflict");
        const after = { ...before, gold:(before.gold??20)-(currency==="gold"?cost:0),diamonds: before.diamonds - (currency==="diamonds"?cost:0), eventAt: now };
        await saveWallet(tx, userID, after);
        await recordTransaction(tx, userID, receiptID, "extra_moves", fingerprint, before, after);
        return walletView(after);
      });
    },
  );
  app.post(
    "/v1/economy/rounds",
    { schema: { body: roundBody, response: { 200: roundResult, ...errors } } },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const device = readDevice(app.config, request);
      if (!device) throw new ApiError("validation");
      const body = { ...request.body };
      delete body.stream_ready;
      const rulesVersion = body.rules_version ?? 7;
      if (rulesVersion === 7) delete body.rules_version;
      const fingerprint = hash(JSON.stringify(body));
      return app.db.begin(async (tx) => {
        await ownerLock(tx, userID);
        const [previous] =
          await tx`select fingerprint,won,score,highest_blast from economy_rounds where id=${body.id} and user_id=${userID}`;
        const wallet = await readWallet(tx, userID);
        if (previous) {
          if (previous.fingerprint !== fingerprint)
            throw new ApiError("idempotency_mismatch");
          const [transaction] = await tx`select diamond_delta,gold_delta,xp_delta from wallet_transactions where user_id=${userID} and request_id=${body.id}`;
          return {
            wallet: walletView(wallet),
            earned_diamonds: Math.max(0, Number(transaction?.diamond_delta ?? 0)),
            earned_gold: Math.max(0, Number(transaction?.gold_delta ?? 0)),
            earned_xp: Math.max(0, Number(transaction?.xp_delta ?? 0)),
            score: Number(previous.score),
            highestBlast: Number(previous.highest_blast),
            won: previous.won as boolean,
          };
        }
        await lockRoundStream(tx, userID, device.id, body.root, body.sequence, body.level, wallet);
        const continuationIndex = body.actions.findIndex(action => action.type === "continue");
        const [continuation] = await tx`select fingerprint from wallet_transactions where user_id=${userID} and request_id=${"continue:" + device.id + ":" + body.sequence} and kind='extra_moves'`;
        if (continuationIndex >= 0) {
          if (!continuation || rulesVersion < 10 || continuation.fingerprint !== continuationFingerprint(body.id, device.id, body.root, body.sequence, body.level, body.actions.slice(0, continuationIndex),rulesVersion,body.continuation_currency??"diamonds")) throw new ApiError("conflict");
        } else if (continuation) throw new ApiError("conflict");
        if (!body.abandoned && body.actions.length === 0)
          throw new ApiError("validation");
        const seed = roundSeed(body.root, body.sequence);
        const discoveries = new Set<number>();
        const verified = replayRound(
          seed,
          body.actions,
          rulesVersion,
          body.level,
          body.abandoned,
          rulesVersion >= 10 ? discoveries : undefined,
        );
        const won =
          !body.abandoned && (rulesVersion>=12?verified.won===true:verified.score >= targetForLevel(body.level, rulesVersion));
        const now = Date.now();
        const event = Math.max(
          wallet.eventAt ?? 0,
          Math.min(now, body.occurred_at),
        );
        const before = regenerate(wallet, event);
        let after = settleRoundLives(before, event, body.level, won, rulesVersion);
        let earned = 0, earnedGold=0, earnedXp=0;
        if(rulesVersion>=12 && won) {
          const previousRows=await tx`select rules_version,max(score) as score from rounds where user_id=${userID} and level=${body.level} and completed_at is not null and (rules_version<12 or won is true) group by rules_version`;
          const previousStars=previousRows.reduce((best,row)=>Math.max(best,starsForScore(Number(row.score),targetForLevel(body.level,Number(row.rules_version)),Number(row.rules_version))),0);
          const stars=starsForScore(verified.score,targetForLevel(body.level,rulesVersion),rulesVersion);
          if(stars>previousStars) {
            earnedGold=goldForStars(stars)-goldForStars(previousStars);
            earnedXp=xpForStars(stars)-xpForStars(previousStars);
          }
          if(verified.score>=targetForLevel(body.level,rulesVersion)*3) {
            const key="exceptional:"+Math.floor((body.level-1)/5);
            const [marker]=await tx`insert into wallet_transactions(user_id,request_id,kind,fingerprint,life_delta,diamond_delta) values (${userID},${key},'exceptional_reward',${hash(key)},0,0) on conflict do nothing returning request_id`;
            if(marker)earned++;
          }
        }
        if (won && body.level === after.level) {
          after.level++;
          earned += rulesVersion >= 10 ? levelDiamondReward(body.level, rulesVersion) : body.level % 10 === 0 ? 5 : 0;
        }
        for (const card of discoveries) {
          const [marker] = await tx`insert into wallet_transactions(user_id,request_id,kind,fingerprint,life_delta,diamond_delta)
            values (${userID},${"card:" + card},'card_reward',${hash(String(card))},0,0) on conflict do nothing returning request_id`;
          if (marker && rulesVersion < 12) earned += collectionCardReward(card);
        }
        after = { ...after, diamonds: after.diamonds + earned, gold:(after.gold??20)+earnedGold,xp:(after.xp??0)+earnedXp,eventAt: event };
        await saveWallet(tx, userID, after);
        await recordTransaction(
          tx,
          userID,
          body.id,
          won ? "round_won" : body.abandoned ? "abandoned" : "round_lost",
          fingerprint,
          before,
          after,
        );
        await tx`insert into economy_rounds(id,user_id,device_id,sequence,fingerprint,won,abandoned,score,highest_blast,completed_at)
        values (${body.id},${userID},${device.id},${body.sequence},${fingerprint},${won},${body.abandoned},${verified.score},${verified.highestBlast},${new Date(event)})`;
        if (!body.abandoned) {
          await ensureRankingProfile(
            tx,
            userID,
            request.headers["accept-language"],
          );
          let previousBest: number | null = null;
          if (body.level < before.level) {
            const [best] = await tx`select coalesce(max(score),0) as score from rounds where user_id=${userID} and level=${body.level} and completed_at is not null`;
            previousBest = Number(best?.score ?? 0);
          }
          const credit = rankingCredit(verified.score, previousBest);
          await tx`insert into rounds(id,user_id,seed,rules_version,level,score,ranking_score,highest_blast,fingerprint,completed_at,won)
          values (${body.id},${userID},${seed},${rulesVersion},${body.level},${verified.score},${credit},${verified.highestBlast},${fingerprint},${new Date(event)},${won})`;
        }
        await tx`update round_streams set next_sequence=next_sequence+1 where user_id=${userID} and device_id=${device.id}`;
        return { wallet: walletView(after), ...verified, won, earned_diamonds: earned, earned_gold:earnedGold, earned_xp:earnedXp };
      });
    },
  );
  app.get("/v1/economy/challenges", {schema:{response:{200:challengesSchema,...errors}}}, async request=>{
    const {userID}=await requireSession(app,request);
    return app.db.begin(async tx=>{await ownerLock(tx,userID);return challengesFor(tx,userID,await readWallet(tx,userID),new Date());});
  });
  app.post("/v1/economy/challenges/claim", {schema:{body:z.strictObject({id:z.string().max(40),period:z.string().regex(/^\d{4}-\d{2}$/)}),response:{200:walletSchema,...errors}}},async request=>{
    const {userID}=await requireSession(app,request);
    return app.db.begin(async tx=>{
      await ownerLock(tx,userID);
      const wallet=await readWallet(tx,userID), current=await challengesFor(tx,userID,wallet,new Date());
      const challenge=current.challenges.find(item=>item.id===request.body.id);
      if(!challenge || (challenge.type==="season" && request.body.period!==current.period)) throw new ApiError("validation");
      if(challenge.claimed) return walletView(wallet);
      if(challenge.progress<challenge.goal) throw new ApiError("conflict");
      const receipt=challengeReceipt(challenge.type,challenge.id,current.period);
      // The claim leaves the round event clock untouched and is protected by the owner lock.
      const after={...wallet,gold:(wallet.gold??20)+challenge.gold,xp:(wallet.xp??0)+challenge.xp,diamonds:wallet.diamonds+challenge.diamonds};
      await saveWallet(tx,userID,after);
      await recordTransaction(tx,userID,receipt,"challenge_reward",hash(receipt),wallet,after);
      return walletView(after);
    });
  });
  app.post(
    "/v1/economy/lives",
    {
      schema: {
        body: z.strictObject({
          request_id: z.uuid(),
          quantity: z.union([z.literal(1), z.literal(5)]),
        }),
        response: { 200: walletSchema, ...errors },
      },
    },
    async (request) => {
      const { userID } = await requireSession(app, request);
      const { request_id, quantity } = request.body;
      return app.db.begin(async (tx) => {
        await ownerLock(tx, userID);
        const wallet = await readWallet(tx, userID);
        const fingerprint = hash(String(quantity));
        const [receipt] =
          await tx`select fingerprint,kind from wallet_transactions where user_id=${userID} and request_id=${request_id}`;
        if (receipt) {
          if (
            receipt.fingerprint !== fingerprint ||
            receipt.kind !== "life_purchase"
          )
            throw new ApiError("idempotency_mismatch");
          return walletView(wallet);
        }
        const now = Date.now(),
          before = regenerate(wallet, now),
          cost = quantity === 1 ? 5 : 20;
        if (before.diamonds < cost || before.lives + quantity > 5)
          throw new ApiError("conflict");
        const lives = before.lives + quantity;
        const after = {
          ...before,
          lives,
          diamonds: before.diamonds - cost,
          refillAt: lives === 5 ? null : before.refillAt,
          eventAt: now,
        };
        await saveWallet(tx, userID, after);
        await recordTransaction(
          tx,
          userID,
          request_id,
          "life_purchase",
          fingerprint,
          before,
          after,
        );
        return walletView(after);
      });
    },
  );
}
