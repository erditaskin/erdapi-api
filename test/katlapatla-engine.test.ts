import { test } from "node:test";
import assert from "node:assert/strict";
import { replayRound, type Action } from "../src/katlapatla/engine.js";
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
