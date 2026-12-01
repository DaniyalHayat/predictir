import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {createMarketServer} from '../cloud/server.mjs';
import {makePostgresStore} from '../lib/postgres-store.mjs';

const origin='https://fixture.front.eastus2.azurecontainerapps.io';
const edgeSecret='fixture-ai-edge-'.repeat(4),serviceSecret='fixture-ai-service-'.repeat(4);
const fingerprint='e'.repeat(64),reserve='/internal/assistant/reserve-azure';
const variables=['PREDICTIR_MODE','APP_ORIGIN','AZURE_AI_ENABLED','AZURE_AI_DAILY_CALLS','AZURE_AI_MONTHLY_CALLS',
  'AZURE_FOUNDRY_ENABLED','AZURE_FOUNDRY_DAILY_CALLS','AZURE_FOUNDRY_MONTHLY_CALLS'];

function quotaStorage({fail}={}){
  const counters=new Map(),queries=[];
  const pool={async query(sql,parameters){
    assert.match(sql,/INSERT INTO market_lab\.quotas/);
    assert.match(sql,/ON CONFLICT\(key\) DO UPDATE/);
    assert.match(sql,/market_lab\.quotas\.used<=\$4 RETURNING used/);
    const [key,amount,ttl,threshold]=parameters;
    assert.equal(amount,1);assert.ok(ttl>0);queries.push({key,threshold});
    await Promise.resolve();
    if(fail?.(key))throw new Error('private-fixture-database-failure');
    const used=counters.get(key)||0;
    if(used>threshold)return {rowCount:0,rows:[]};
    counters.set(key,used+amount);
    return {rowCount:1,rows:[{used:used+amount}]};
  }};
  return {storage:makePostgresStore({pool}),counters,queries};
}

async function fixture(t,{env={},available=true,fail,now=()=>Date.parse('2026-12-01T12:00:00Z')}={}){
  const previous=Object.fromEntries(variables.map(name=>[name,process.env[name]]));
  for(const name of variables)delete process.env[name];
  Object.assign(process.env,{PREDICTIR_MODE:'live',APP_ORIGIN:origin,...env});
  t.after(()=>{for(const [name,value]of Object.entries(previous)){
    if(value===undefined)delete process.env[name];else process.env[name]=value;
  }});
  const quota=quotaStorage({fail});
  const server=createMarketServer({production:true,shareAccess:true,edgeSecret,serviceSecret,now,
    feed:{status:'fixture'},storageEnabled:()=>available,storage:()=>quota.storage,logger:()=>{},databaseReadinessEnabled:false});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const base='http://127.0.0.1:'+server.address().port;
  const post=async({headers={},body={kind:'foundry',fingerprint}}={})=>{
    const response=await fetch(base+reserve,{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+serviceSecret,
      'X-Market-Edge-Secret':edgeSecret,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json()};
  };
  return {...quota,post};
}

test('generic Azure AI limits gate the real handler through conditional Postgres quota writes',async t=>{
  let stamp=Date.parse('2026-12-01T12:00:00Z');
  const {post,counters,queries}=await fixture(t,{now:()=>stamp,env:{AZURE_AI_ENABLED:'1',AZURE_AI_DAILY_CALLS:'2',AZURE_AI_MONTHLY_CALLS:'3'}});
  const first=await Promise.all(Array.from({length:8},()=>post()));
  assert.ok(first.every(result=>result.status===200));
  assert.equal(first.filter(result=>result.body.allowed).length,2);
  assert.equal(counters.get('azure-assistant#foundry#2026-12-01'),2);
  assert.equal(counters.get('azure-assistant#foundry#2026-12'),2);
  stamp+=86400000;
  const next=await Promise.all(Array.from({length:4},()=>post()));
  assert.equal(next.filter(result=>result.body.allowed).length,1);
  assert.equal(counters.get('azure-assistant#foundry#2026-12'),3);
  assert.ok(counters.get('azure-assistant#foundry#2026-12-02')<=2);
  assert.ok(queries.filter(row=>row.key.endsWith('#2026-12')).every(row=>row.threshold===2));
});

test('legacy Foundry flags retain the same counters and explicit generic flags take precedence',async t=>{
  const {post,counters,queries}=await fixture(t,{env:{AZURE_FOUNDRY_ENABLED:'1',AZURE_FOUNDRY_DAILY_CALLS:'2',AZURE_FOUNDRY_MONTHLY_CALLS:'3'}});
  assert.equal((await post()).body.allowed,true);
  process.env.AZURE_AI_ENABLED='0';
  const before=queries.length;
  assert.deepEqual(await post(),{status:200,body:{allowed:false}});
  assert.equal(queries.length,before);
  process.env.AZURE_AI_ENABLED='1';process.env.AZURE_AI_DAILY_CALLS='1';process.env.AZURE_AI_MONTHLY_CALLS='2';
  assert.deepEqual(await post(),{status:200,body:{allowed:false}});
  assert.equal(counters.get('azure-assistant#foundry#2026-12-01'),1);
  process.env.AZURE_AI_DAILY_CALLS='invalid';
  const blocked=queries.length;
  assert.equal((await post()).body.allowed,false);assert.equal(queries.length,blocked);
});

test('missing, disabled and invalid generic quotas never consume a model allowance',async t=>{
  const valid={AZURE_AI_ENABLED:'1',AZURE_AI_DAILY_CALLS:'2',AZURE_AI_MONTHLY_CALLS:'3'};
  const cases=[['unconfigured',{}],['generic numeric defaults',{AZURE_AI_ENABLED:'1'}],['legacy numeric defaults',{AZURE_FOUNDRY_ENABLED:'1'}],
    ['disabled',{...valid,AZURE_AI_ENABLED:'0'}],['empty daily limit',{...valid,AZURE_AI_DAILY_CALLS:''}],
    ['zero daily limit',{...valid,AZURE_AI_DAILY_CALLS:'0'}],['excess daily limit',{...valid,AZURE_AI_DAILY_CALLS:'31'}],
    ['fractional daily limit',{...valid,AZURE_AI_DAILY_CALLS:'1.5'}],['monthly below daily',{...valid,AZURE_AI_MONTHLY_CALLS:'1'}],
    ['excess monthly limit',{...valid,AZURE_AI_MONTHLY_CALLS:'301'}]];
  for(const [label,env]of cases)await t.test(label,async t=>{
    const {post,queries}=await fixture(t,{env});
    assert.deepEqual(await post(),{status:200,body:{allowed:false}});assert.equal(queries.length,0);
  });
});

test('edge identity cannot replace service authorization at the real paid reservation route',async t=>{
  const {post,queries}=await fixture(t,{env:{AZURE_AI_ENABLED:'1',AZURE_AI_DAILY_CALLS:'2',AZURE_AI_MONTHLY_CALLS:'3'}});
  for(const headers of [{Authorization:''},{Authorization:'Bearer wrong'},{Authorization:'Bearer wrong','X-Market-Edge-Secret':'wrong'}]){
    assert.equal((await post({headers})).status,401);
  }
  assert.equal((await post({headers:{Origin:'https://other.example'}})).status,403);
  assert.equal((await post({body:{kind:'foundry',fingerprint:'wrong'}})).status,400);
  assert.equal(queries.length,0);
  assert.deepEqual(await post(),{status:200,body:{allowed:true}});
});

test('missing or failing quota storage cannot authorize a provider call or expose its failure details',async t=>{
  const env={AZURE_AI_ENABLED:'1',AZURE_AI_DAILY_CALLS:'2',AZURE_AI_MONTHLY_CALLS:'3'};
  await t.test('unconfigured storage',async t=>{
    const {post,queries}=await fixture(t,{env,available:false});
    const result=await post();assert.equal(result.status,503);assert.notEqual(result.body.allowed,true);assert.equal(queries.length,0);
  });
  for(const period of ['day','month'])await t.test(period+' storage failure',async t=>{
    const {post}=await fixture(t,{env,fail:key=>period==='day'||key.endsWith('#2026-12')});
    const result=await post();assert.equal(result.status,503);assert.notEqual(result.body.allowed,true);
    assert.doesNotMatch(JSON.stringify(result.body),/private-fixture-database-failure|azure-assistant#/);
  });
});
