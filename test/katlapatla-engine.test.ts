import { test } from "node:test";
import assert from "node:assert/strict";
import { createRoundBoard, replayRound, targetForLevel, movesForLevel, openingSizeForLevel, candyCountForLevel, candyKindsForLevel, levelDiamondReward, collectionCardReward, extraFoldCostForRules, extraFoldGoldCostForRules, type Action } from "../src/katlapatla/engine.js";
import { parseConfig } from "../src/config.js";

test("Previously issued version one rounds retain their original replay rules", () => {
  const actions: Action[] = [
    { type: "fold", from: 14, to: 15 },
    { type: "fold", from: 15, to: 21 },
    { type: "blast", index: 21 },
    ...Array.from({length:17}, ():Action => ({type:"blast",index:0})),
  ];
  assert.deepEqual(replayRound(123456789,actions,1),{score:1590,highestBlast:6});
  assert.throws(() => replayRound(123456789,actions));
  assert.throws(() => replayRound(123456789,actions.slice(0,-1),1));
  assert.throws(() => replayRound(123456789,[{type:"fold",from:0,to:47},...actions],1));
  assert.throws(() => replayRound(123456789,[...actions,{type:"blast",index:0}],1));
});
test("version two requires two layers and reproduces the mobile run", () => {
  const actions: Action[] = [
    { type: "fold", from: 14, to: 15 },
    { type: "fold", from: 15, to: 21 },
    { type: "blast", index: 21 },
  ];
  for (const [from,to] of [[2,8],[0,1],[0,6],[0,6],[1,7],[2,8],[2,3],[3,4],[2,3],[3,9],[2,8],[0,1],[3,4],[6,7],[0,6],[1,2],[1,2]] as const) {
    actions.push({type:"fold",from,to},{type:"blast",index:to});
  }
  assert.deepEqual(replayRound(123456789,actions,2),{score:5340,highestBlast:6});
  assert.throws(() => replayRound(123456789,Array.from({length:18},()=>({type:"blast",index:0}))));
  assert.throws(() => replayRound(123456789,actions.slice(0,-1)));
});
test("Katla Patla production configuration accepts only its own database prefix", () => {
  const env={APP_TENANT:"katlapatla",NODE_ENV:"production",API_URL:"https://api.erdapi.com",SITE_ORIGIN:"https://api.erdapi.com",DATABASE_URL:"postgres://runtime:placeholder@localhost/katlapatla_prod"};
  assert.equal(parseConfig(env).tenant.headerPrefix,"x-erdapi");
  assert.throws(()=>parseConfig({...env,DATABASE_URL:"postgres://runtime:placeholder@localhost/masterland_prod"}));
});

test("version three reproduces the mobile bonus candy and balanced scoring run", () => {
  const actions: Action[] = [{type:"fold",from:14,to:15},{type:"fold",from:15,to:21},{type:"blast",index:21}];
  for (const [from,to] of [[2,8],[0,1],[0,1],[0,1],[2,8],[1,7],[0,6],[1,2],[0,1],[2,8],[9,15],[2,3],[13,14],[2,3],[9,15],[2,3],[7,8]] as const) {
    actions.push({type:"fold",from,to},{type:"blast",index:to});
  }
  assert.deepEqual(replayRound(123456789,actions,3),{score:6510,highestBlast:6});
});


test("version four stops at the level goal and preserves the verified score", () => {
  const sequence = [[0,1],[1],[2,3],[2,3],[3,9],[9],[2,8],[7,8],[8,14],[14],[32,38],[37,38],[38],[0,1],[1,2],[2],[30,36],[36],[20,26],[26],[2,3],[3,9],[3,9],[9],[24,25],[25,31],[31],[6,12],[12],[30,36],[30,36],[36],[9,15],[46,47],[47],[21,27],[27],[41,47],[41,47],[47]];
  const actions: Action[] = sequence.map(pair => pair.length === 2 ? {type:"fold",from:pair[0]!,to:pair[1]!} : {type:"blast",index:pair[0]!});
  assert.deepEqual(replayRound(123456789,actions,4,1), {score:20370,highestBlast:10});
  assert.throws(() => replayRound(123456789,actions,3));
  assert.throws(() => replayRound(123456789,actions,4,2));
  assert.throws(() => replayRound(123456789,actions.slice(0,-1),4,1));
  assert.throws(() => replayRound(123456789,[...actions,{type:"fold",from:0,to:1}],4,1));
  assert.equal(targetForLevel(1,4),15000);
  assert.equal(targetForLevel(2,4),20500);
  assert.equal(targetForLevel(10,4),172500);
  assert.equal(movesForLevel(10,4),14);
  assert.equal(openingSizeForLevel(10,4),2);
  for(let level=2;level<=10;level++) assert.ok(targetForLevel(level,4)>targetForLevel(level-1,4));
});

test("version five replays progressive candy rounds from the mobile seeded board", () => {
  {
    const sequence = [[0,1],[1],[6,12],[12,13],[13],[33,34],[34],[0,1],[1],[12,18],[18],[4,5],[4,5],[5],[8,9],[9],[1,2],[2],[8,9],[9],[38,44],[44],[9,10],[10,16],[15,16],[16,17],[17,23],[23],[24,30],[30,31],[31,37],[37],[36,42],[42,43],[42,43],[43],[1,2],[2],[2,3],[27,28],[28,29],[23,29],[29]];
    const actions: Action[] = sequence.map(pair => pair.length === 2 ? {type:"fold",from:pair[0]!,to:pair[1]!} : {type:"blast",index:pair[0]!});
    assert.deepEqual(replayRound(123456789,actions,5,3),{score:31545,highestBlast:10});
  }
  {
    const sequence = [[0,1],[1],[0,6],[6,7],[7,8],[7,8],[8],[3,9],[9],[39,40],[40,46],[46],[1,2],[37,43],[43],[14],[5,11],[44,45],[45],[17],[3,9],[8,9],[9],[24,25],[25,26],[25,26],[26],[5,11],[11],[10,16],[15,16],[15,16],[16],[12,18],[12,18],[18],[15,21],[21],[6,7],[7,13],[13],[2,8],[7,8],[8]];
    const actions: Action[] = sequence.map(pair => pair.length === 2 ? {type:"fold",from:pair[0]!,to:pair[1]!} : {type:"blast",index:pair[0]!});
    assert.deepEqual(replayRound(123456789,actions,5,6),{score:20085,highestBlast:10});
  }
  {
    const sequence = [[0,1],[1],[0,6],[6,12],[12,13],[13],[0,1],[0,1],[1],[5,11],[11],[4,5],[5,11],[11,17],[17],[8,9],[9],[1,2],[2],[3,4],[4],[8,14],[14,15],[15,16],[15,16],[16,17],[17],[37,43],[37,43],[43],[0,6],[6,7],[7],[40,46],[46],[1,2],[2],[14,15],[15]];
    const actions: Action[] = sequence.map(pair => pair.length === 2 ? {type:"fold",from:pair[0]!,to:pair[1]!} : {type:"blast",index:pair[0]!});
    assert.deepEqual(replayRound(123456789,actions,5,10),{score:12570,highestBlast:6});
  }
  assert.deepEqual([1,3,6,10].map(level=>candyCountForLevel(level,5)), [5,6,7,8]);
});

test("version six replays sugar god bonuses from mobile rounds", () => {
  {
    const sequence = [[0,1],[1],[2,3],[2,3],[10,11],[11],[1,2],[1,2],[2,8],[8],[1,2],[2],[2,3],[3],[4,5],[24,30],[24,30],[30,36],[36,37],[37]];
    const actions: Action[] = sequence.map(pair => pair.length === 2 ? {type:"fold",from:pair[0]!,to:pair[1]!} : {type:"blast",index:pair[0]!});
    assert.deepEqual(replayRound(123456789,actions,6,1),{score:47850,highestBlast:8});
  }
  {
    const sequence = [[0,1],[1],[6,12],[12,13],[33,34],[33,34],[34]];
    const actions: Action[] = sequence.map(pair => pair.length === 2 ? {type:"fold",from:pair[0]!,to:pair[1]!} : {type:"blast",index:pair[0]!});
    assert.deepEqual(replayRound(123456789,actions,6,3),{score:30390,highestBlast:14});
  }
  {
    const sequence = [[0,1],[1],[0,6],[6,7],[14,15],[15,21],[21],[0,1],[1],[16,22],[22],[1,2],[2],[6,12],[6,12],[12],[8,9],[8,9],[9],[12,13],[12,13],[13],[4,5],[4,5],[13,14],[13,14],[14,20],[20],[6,7],[7,13],[13],[0,1],[1],[1,2],[2],[7,13],[27,28],[28],[13],[2,3],[3,4],[18,19],[19],[4]];
    const actions: Action[] = sequence.map(pair => pair.length === 2 ? {type:"fold",from:pair[0]!,to:pair[1]!} : {type:"blast",index:pair[0]!});
    assert.deepEqual(replayRound(123456789,actions,6,6),{score:63975,highestBlast:14});
  }
  {
    const sequence = [[0,1],[1],[0,6],[6,12],[15,21],[20,21],[21],[0,1],[1],[27,33],[27,33],[33,39],[39],[6,12],[12],[14,20],[20],[3,9],[9],[6,7],[7],[14,15],[15,16],[16],[9,10],[10],[8,9],[18,19],[19,20],[20],[26,27],[26,27],[27],[1,2],[1,2],[2,3],[3],[34,40],[40]];
    const actions: Action[] = sequence.map(pair => pair.length === 2 ? {type:"fold",from:pair[0]!,to:pair[1]!} : {type:"blast",index:pair[0]!});
    assert.deepEqual(replayRound(123456789,actions,6,10),{score:47505,highestBlast:14});
  }
});

test("version seven uses gentle progression and keeps legacy rules independent",()=>{
  assert.deepEqual([1,3,4,10,11,30,31,500].map(level=>movesForLevel(level)),[10,10,13,13,16,16,18,18]);
  assert.deepEqual([1,4,12,30].map(level=>candyCountForLevel(level)),[5,6,7,8]);
  assert.equal(targetForLevel(1),12000);
  assert.equal(targetForLevel(10),22008);
  assert.equal(targetForLevel(500),30632);
  assert.equal(openingSizeForLevel(3),5);
  assert.equal(openingSizeForLevel(4),4);
  assert.deepEqual(replayRound(123456789,[],7,1,true),{score:0,highestBlast:0});
  assert.throws(()=>replayRound(123456789,[],7,1));
});

test("version seven replays a complete mobile game with a blessing and chain",()=>{
  const sequence=[[0,1],[1],[24,25],[25],[1,7],[25,31],[31],[37],[1,7],[6,7],[7],[21,22],[16,22],[22]];
  const actions:Action[]=sequence.map(pair=>pair.length===2?{type:"fold",from:pair[0]!,to:pair[1]!}:{type:"blast",index:pair[0]!});
  assert.deepEqual(replayRound(123456789,actions,7,1),{score:14475,highestBlast:14});
});

test("version eight consumes each fold and permits the final blast at zero moves", () => {
  const sequence = [[0,6],[6],[6,12],[12],[0,6],[6],[1,7],[7],[0,6],[6],[0,1],[1],[1,2],[2],[2,3],[3],[1,2],[2],[6,7],[7],[2,3],[3],[14,15],[15],[2,8],[8],[1,7],[7],[2,8],[8],[1,2],[2],[2,8],[8],[2,3],[3],[2,8],[8],[3,9],[9],[4,10],[10],[6,12],[12]];
  const actions: Action[] = sequence.map(pair => pair.length === 2 ? {type:"fold",from:pair[0]!,to:pair[1]!} : {type:"blast",index:pair[0]!});
  assert.equal(movesForLevel(10,8),22);
  assert.throws(() => replayRound(123456789,actions.slice(0,-1),8,10));
  assert.throws(() => replayRound(123456789,[...actions.slice(0,-1),{type:"fold",from:6,to:12}],8,10));
  assert.deepEqual(replayRound(123456789,actions,8,10),{score:5580,highestBlast:2});
  assert.throws(() => replayRound(123456789,[...actions,{type:"fold",from:6,to:12}],8,10));
});

test("version ten requires exhaustion, grants exactly three purchased folds and preserves replay parity", () => {
  const sequence = [[0,6],[6],[6,12],[12],[0,6],[6],[1,7],[7],[0,6],[6],[0,1],[1],[1,2],[2],[2,3],[3],[1,2],[2],[6,7],[7],[2,3],[3],[14,15],[15],[2,8],[8],[1,7],[7],[2,8],[8],[1,2],[2],[2,8],[8],[2,3],[3],[2,8],[8],[3,9],[9],[4,10],[10],[6,12],[12],[14,15],[15],[4,5],[5],[13,14],[14],[3,4],[4],[],[3,4],[4],[6,7],[7],[2,8],[8]];
  const actions: Action[] = sequence.map(pair => pair.length === 2 ? {type:"fold",from:pair[0]!,to:pair[1]!} : pair.length === 1 ? {type:"blast",index:pair[0]!} : {type:"continue"});
  const prefix = actions.slice(0,52);
  assert.deepEqual(replayRound(123456789,prefix,10,10),{score:6570,highestBlast:2});
  assert.deepEqual(replayRound(123456789,actions,10,10),{score:7350,highestBlast:2});
  assert.deepEqual(replayRound(123456789,actions,11,10), replayRound(123456789,actions,10,10));
  assert.throws(()=>replayRound(123456789,[{type:"continue"},...prefix],10,10));
  assert.throws(()=>replayRound(123456789,[...actions,{type:"continue"}],10,10));
  assert.throws(()=>replayRound(123456789,actions,9,10));
  assert.deepEqual([1,5,10,20].map(level => levelDiamondReward(level)), [0,2,10,10]);
  assert.deepEqual([0,1,2,3,4,5].map(collectionCardReward), [1,2,3,1,2,3]);
});

test("city rewards use the first two ten-level cities and fifteen-level cities from v11", () => {
  assert.deepEqual([10,20,30,35,40,50,65,80].map(level => levelDiamondReward(level, 11)), [10,10,2,10,2,10,10,10]);
  assert.deepEqual([10,20,30,35,40,50,65,80].map(level => levelDiamondReward(level, 10)), [10,10,10,2,10,10,2,10]);
});

test("v12 booster areas and fixed objectives match the mobile seeded board", () => {
  const actions: Action[] = [
    {type:"booster", booster:0, index:14},
    {type:"booster", booster:1, index:14},
    {type:"booster", booster:2, index:14},
  ];
  assert.deepEqual(replayRound(333, actions, 12, 10, true), {
    score:960, highestBlast:1, objectivesComplete:false, won:false,
  });
  assert.throws(() => replayRound(333, [...actions, actions[0]!], 12, 10, true));
});


test("v13 thunder seal charges without scoring and subsequent chain matches mobile", () => {
  const charge: Action = {type:"booster",booster:2,index:14};
  assert.deepEqual(replayRound(333,[charge],13,10,true),{score:0,highestBlast:0,objectivesComplete:false,won:false});
  assert.deepEqual(replayRound(333,[charge,{type:"blast",index:14}],13,10,true),{score:7725,highestBlast:6,objectivesComplete:true,won:false});
  assert.throws(()=>replayRound(333,[charge,charge],13,10,true));
  assert.throws(()=>replayRound(333,[charge],13,14,true));
  assert.equal(extraFoldGoldCostForRules(12),240);
  assert.equal(extraFoldGoldCostForRules(12,true),520);
  assert.equal(extraFoldGoldCostForRules(13),520);
  assert.equal(extraFoldCostForRules(12),5);
  assert.equal(extraFoldCostForRules(12,true),10);
  assert.equal(extraFoldCostForRules(13),10);
});

test("version fourteen unlocks new candy sprites and preserves the version thirteen catalog", () => {
  assert.deepEqual(candyKindsForLevel(6,13), [0,1,2,3,4,5]);
  assert.ok(candyKindsForLevel(6,14).includes(6));
  for (const [level,kind] of [[7,20],[11,21],[17,22],[23,23]]) {
    assert.ok(candyKindsForLevel(level!,14).includes(kind!));
    assert.ok(!candyKindsForLevel(level!,13).includes(kind!));
  }
  for(let level=1;level<=100;level++) assert.ok(candyKindsForLevel(level,14).length<=8);
});


test("version fifteen rounds level goals down without changing legacy goals", () => {
  for (const level of [...Array.from({ length: 1000 }, (_, i) => i + 1), 999999999, 1000000000]) {
    const old = targetForLevel(level, 14);
    const rounded = targetForLevel(level, 15);
    assert.equal(rounded, Math.floor(old / 1000) * 1000);
    assert.ok(rounded <= old);
    assert.equal(rounded % 1000, 0);
    assert.equal(movesForLevel(level, 15), movesForLevel(level, 14));
    assert.deepEqual(candyKindsForLevel(level, 15), candyKindsForLevel(level, 14));
  }
  assert.deepEqual([1, 2, 3, 5, 10, 20, 500, 1000000000].map(level => targetForLevel(level, 15)), [12000,12000,13000,15000,22000,23000,30000,30000]);
});


test("a v15 level two win at 12825 remains an unfinished v14 round", () => {
  const actions: Action[] = [
    {type:"fold",from:15,to:16}, {type:"fold",from:20,to:21},
    {type:"fold",from:1,to:7}, {type:"blast",index:7},
    {type:"fold",from:22,to:21}, {type:"fold",from:13,to:19},
    {type:"fold",from:32,to:31}, {type:"blast",index:31},
  ];
  const current = replayRound(3, actions, 15, 2);
  assert.equal(current.score, 12825);
  assert.equal(current.won, true);
  const legacy = replayRound(3, actions, 14, 2, true);
  assert.equal(legacy.score, current.score);
  assert.equal(legacy.won, false);
  assert.throws(() => replayRound(3, actions, 14, 2));
});


test("v16 generates distinct playable boards and keeps objective slots", () => {
  for (const level of [2,4,9,10,11,30,100,1000000000]) {
    const signatures = new Set<string>();
    let fixedGrapes = 0;
    for (let sequence=0; sequence<1000; sequence++) {
      const seed = (123456789 + Math.imul(sequence+1,2654435761)) >>> 0;
      const {cells} = createRoundBoard(seed,level,16);
      const legacy = createRoundBoard(seed,level,15).cells;
      signatures.add(cells.map(p => p?.objective === undefined ? String(p!.kind) : `o${p.objective}`).join(","));
      assert.deepEqual(cells.map(p=>p?.objective),legacy.map(p=>p?.objective));
      assert.ok(cells.some((piece,i)=>piece?.objective===undefined && [i%6<5?i+1:-1,i+6].some(j=>j>=0&&j<48&&cells[j]?.objective===undefined&&cells[j]?.kind===piece?.kind)));
      if ([14,15,16,21].every(i=>cells[i]?.kind===4&&cells[i]?.objective===undefined)) fixedGrapes++;
    }
    assert.equal(signatures.size,1000,`level ${level}`);
    assert.ok(fixedGrapes<50);
  }
  for (const seed of [0,1,0xffffffff]) assert.ok([14,15,16,21,27].every(i=>createRoundBoard(seed,1,16).cells[i]?.kind===4));
});

test("v16 mission board and deterministic replay agree with Flutter",()=>{
  const {cells}=createRoundBoard(123456789,10,16);
  assert.deepEqual(cells.map(p=>p!.objective===undefined?p!.kind:-1-p!.objective),[3,1,6,4,6,4,4,6,-1,3,-1,4,4,4,20,4,1,1,6,0,-4,6,5,6,20,5,0,1,4,7,3,4,0,5,5,1,7,1,0,0,0,5,6,1,7,3,0,4]);
  const actions:Action[]=[];
  for(const [from,to] of [[5,11],[4,10],[4,10],[4,5],[4,10],[3,4],[3,4],[2,3],[4,10],[6,12],[0,6],[0,6]] as const) actions.push({type:"fold",from,to},{type:"blast",index:to});
  const result = replayRound(123456789,actions,16,10,true);
  assert.equal(result.score,2970);
  assert.equal(result.highestBlast,2);
  assert.equal(result.won,false);
});
