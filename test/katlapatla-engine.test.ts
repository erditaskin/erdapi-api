import { test } from "node:test";
import assert from "node:assert/strict";
import { replayRound, type Action } from "../src/katlapatla/engine.js";
import { parseConfig } from "../src/config.js";

test("Katla Patla seeded replay matches the mobile board and rejects incomplete rounds", () => {
  const actions: Action[] = [
    { type: "fold", from: 14, to: 15 },
    { type: "fold", from: 15, to: 21 },
    { type: "blast", index: 21 },
    ...Array.from({length:17}, ():Action => ({type:"blast",index:0})),
  ];
  assert.deepEqual(replayRound(123456789,actions),{score:1590,highestBlast:6});
  assert.throws(() => replayRound(123456789,actions.slice(0,-1)));
  assert.throws(() => replayRound(123456789,[{type:"fold",from:0,to:47},...actions]));
  assert.throws(() => replayRound(123456789,[...actions,{type:"blast",index:0}]));
});
test("Katla Patla production configuration accepts only its own database prefix", () => {
  const env={APP_TENANT:"katlapatla",NODE_ENV:"production",API_URL:"https://api.erdapi.com",SITE_ORIGIN:"https://api.erdapi.com",DATABASE_URL:"postgres://runtime:placeholder@localhost/katlapatla_prod"};
  assert.equal(parseConfig(env).tenant.headerPrefix,"x-erdapi");
  assert.throws(()=>parseConfig({...env,DATABASE_URL:"postgres://runtime:placeholder@localhost/masterland_prod"}));
});
