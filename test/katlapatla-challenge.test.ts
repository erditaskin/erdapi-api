import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {parseConfig} from '../src/config.js';
import {connect} from '../src/db/client.js';
import {buildApp} from '../src/http.js';
import {ensureRankingProfile} from '../src/ranking.js';
import {seasonWindow} from '../src/katlapatla/economy.js';

test('season boundary is UTC and has a new receipt period',()=>{
  const before=seasonWindow(new Date('2026-12-31T23:59:59Z'));
  const after=seasonWindow(new Date('2027-01-01T00:00:00Z'));
  assert.equal(before.period,'2026-12');assert.equal(before.end.toISOString(),'2027-01-01T00:00:00.000Z');assert.equal(after.period,'2027-01');
});
const database=process.env.KATLA_CHALLENGE_TEST_DATABASE_URL;
test('Katla challenges grant verified achievements and season rewards once', {skip:!database},async()=>{
  const parsed=new URL(database!);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/katlapatla_test_/);
  const config=parseConfig({APP_TENANT:'katlapatla',NODE_ENV:'test',DATABASE_URL:database,LOG_LEVEL:'silent'});
  const db=connect(config), app=await buildApp(config,db);
  let owner:string|undefined;
  try{
    const login=await app.inject({method:'POST',url:'/v1/auth/guest',headers:{app:'katlapatla'},payload:{request_id:randomUUID()}});
    assert.equal(login.statusCode,200,login.body);const session=login.json();owner=session.user.id;
    const headers={app:'katlapatla',authorization:`Bearer ${session.access_token}`};
    await db.begin(async tx=>{await ensureRankingProfile(tx,owner!,'en');await tx`insert into player_wallets(user_id,level) values (${owner!},6) on conflict(user_id) do update set level=6`;for(let level=1;level<=3;level++) await tx`insert into rounds(id,user_id,seed,rules_version,level,score,ranking_score,highest_blast,fingerprint,completed_at,won) values (${randomUUID()},${owner!},1,12,${level},24000,24000,7,'challenge_fixture',now(),true)`;});
    const list=await app.inject({url:'/v1/economy/challenges',headers});assert.equal(list.statusCode,200,list.body);
    const {period,challenges}=list.json();assert.equal(challenges.find((c:any)=>c.id==='levels-5').progress,5);assert.equal(challenges.find((c:any)=>c.id==='season-3').progress,3);
    const claim=(id:string)=>app.inject({method:'POST',url:'/v1/economy/challenges/claim',headers,payload:{id,period}});
    const a=await Promise.all([claim('levels-5'),claim('levels-5')]);for(const response of a)assert.equal(response.statusCode,200,response.body);
    const season=await claim('season-3');assert.equal(season.statusCode,200,season.body);
    assert.equal(season.json().gold,200);assert.equal(season.json().xp,70);assert.equal(season.json().diamonds,21);
    assert.equal((await claim('levels-50')).statusCode,409);
    const [row]=await db`select count(*)::int as count from wallet_transactions where user_id=${owner!} and kind='challenge_reward'`;assert.equal(row?.count,2);
  }finally{await app.close();if(owner)await db`delete from users where id=${owner}`;await db.end();}
});


test('Katla v15 settlement accepts rounded wins and preserves legacy validation', {skip:!database}, async()=>{
  const parsed = new URL(database!);
  assert.equal(parsed.hostname,'127.0.0.1');
  assert.match(parsed.pathname,/^\/katlapatla_test_/);
  const config = parseConfig({APP_TENANT:'katlapatla',NODE_ENV:'test',DATABASE_URL:database,LOG_LEVEL:'silent'});
  const db = connect(config), app = await buildApp(config,db);
  let owner: string | undefined;
  try {
    const device = randomUUID();
    const deviceHeaders = {app:'katlapatla','x-erdapi-device-id':device,'x-erdapi-device-os':'ios'};
    const login = await app.inject({method:'POST',url:'/v1/auth/guest',headers:deviceHeaders,payload:{request_id:randomUUID()}});
    assert.equal(login.statusCode,200,login.body);
    const session = login.json();
    owner = session.user.id;
    const headers = {...deviceHeaders,authorization:`Bearer ${session.access_token}`};
    await db`insert into player_wallets(user_id,level) values (${owner!},2) on conflict(user_id) do update set level=2`;
    const payload = {
      id:randomUUID(), root:(3-2654435761)>>>0, sequence:0,level:2,occurred_at:Date.now(),abandoned:false,
      actions:[{type:'fold',from:15,to:16},{type:'fold',from:20,to:21},{type:'fold',from:1,to:7},{type:'blast',index:7},{type:'fold',from:22,to:21},{type:'fold',from:13,to:19},{type:'fold',from:32,to:31},{type:'blast',index:31}],
    };
    const old = await app.inject({method:'POST',url:'/v1/economy/rounds',headers,payload:{...payload,rules_version:14}});
    assert.equal(old.statusCode,422,old.body);
    const current = await app.inject({method:'POST',url:'/v1/economy/rounds',headers,payload:{...payload,rules_version:15}});
    assert.equal(current.statusCode,200,current.body);
    assert.equal(current.json().won,true);
    assert.equal(current.json().score,12825);
    assert.equal(current.json().wallet.level,3);
    assert.equal(current.json().wallet.lives,5);
    const retry = await app.inject({method:'POST',url:'/v1/economy/rounds',headers,payload:{...payload,rules_version:15}});
    assert.equal(retry.statusCode,200,retry.body);
    const first = current.json(), repeated = retry.json();
    delete first.wallet.server_time;
    delete repeated.wallet.server_time;
    assert.deepEqual(repeated,first);
    const history = await app.inject({url:'/v1/economy/level-results',headers});
    assert.equal(history.statusCode,200,history.body);
    assert.deepEqual(history.json(),[{level:2,score:12825,stars:1}]);
  } finally {await app.close();if(owner)await db`delete from users where id=${owner}`;await db.end();}
});


test('Katla v16 mission win advances wallet once and records new rules', {skip:!database}, async()=>{
  const parsed = new URL(database!);
  assert.equal(parsed.hostname,'127.0.0.1');
  assert.match(parsed.pathname,/^\/katlapatla_test_/);
  const config = parseConfig({APP_TENANT:'katlapatla',NODE_ENV:'test',DATABASE_URL:database,LOG_LEVEL:'silent'});
  const db = connect(config), app = await buildApp(config,db);
  let owner: string | undefined;
  try {
    const deviceHeaders = {app:'katlapatla','x-erdapi-device-id':randomUUID(),'x-erdapi-device-os':'ios'};
    const login = await app.inject({method:'POST',url:'/v1/auth/guest',headers:deviceHeaders,payload:{request_id:randomUUID()}});
    assert.equal(login.statusCode,200,login.body);
    const session = login.json(); owner = session.user.id;
    const headers = {...deviceHeaders,authorization:`Bearer ${session.access_token}`};
    await db`insert into player_wallets(user_id,level) values (${owner!},10) on conflict(user_id) do update set level=10`;
    const payload = {id:randomUUID(),root:(1-2654435761)>>>0,sequence:0,level:10,occurred_at:Date.now(),abandoned:false,rules_version:16,
      actions: [{"type":"fold","from":3,"to":9},{"type":"blast","index":9},{"type":"fold","from":7,"to":8},{"type":"fold","from":23,"to":17},{"type":"fold","from":21,"to":22},{"type":"blast","index":22},{"type":"fold","from":2,"to":3},{"type":"fold","from":16,"to":10},{"type":"fold","from":40,"to":41},{"type":"blast","index":41},{"type":"fold","from":10,"to":16},{"type":"fold","from":40,"to":46},{"type":"fold","from":13,"to":19},{"type":"fold","from":19,"to":25},{"type":"blast","index":25},{"type":"fold","from":7,"to":8},{"type":"fold","from":26,"to":25},{"type":"fold","from":37,"to":43},{"type":"blast","index":43},{"type":"fold","from":2,"to":3},{"type":"fold","from":25,"to":26},{"type":"blast","index":26},{"type":"fold","from":11,"to":17},{"type":"fold","from":31,"to":30},{"type":"blast","index":30},{"type":"fold","from":34,"to":40},{"type":"blast","index":40}]};
    const first = await app.inject({method:'POST',url:'/v1/economy/rounds',headers,payload});
    assert.equal(first.statusCode,200,first.body);
    assert.equal(first.json().won,true);
    assert.equal(first.json().score,22065);
    assert.equal(first.json().wallet.level,11);
    assert.equal(first.json().wallet.lives,5);
    const retry = await app.inject({method:'POST',url:'/v1/economy/rounds',headers,payload});
    assert.equal(retry.statusCode,200,retry.body);
    assert.equal(retry.json().wallet.level,11);
    const [round] = await db`select rules_version from rounds where id=${payload.id}`;
    assert.equal(Number(round?.rules_version),16);
    const history = await app.inject({url:'/v1/economy/level-results',headers});
    assert.equal(history.statusCode,200,history.body);
    assert.deepEqual(history.json(),[{level:10,score:22065,stars:1}]);
  } finally {await app.close();if(owner)await db`delete from users where id=${owner}`;await db.end();}
});
