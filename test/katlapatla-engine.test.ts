import { test } from "node:test";
import assert from "node:assert/strict";
import { replayRound, targetForLevel, movesForLevel, openingSizeForLevel, type Action } from "../src/katlapatla/engine.js";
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
  assert.equal(targetForLevel(1),15000);
  assert.equal(targetForLevel(2),20500);
  assert.equal(targetForLevel(10),172500);
  assert.equal(movesForLevel(10),14);
  assert.equal(openingSizeForLevel(10),2);
  for(let level=2;level<=10;level++) assert.ok(targetForLevel(level)>targetForLevel(level-1));
});
