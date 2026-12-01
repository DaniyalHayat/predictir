import test from 'node:test';
import assert from 'node:assert/strict';
import {createMarketServer} from '../cloud/server.mjs';

const secret='fixture-shared-access-edge-'.repeat(3),path='/api/internal/access-admission';
const regional={status:200,country:'US',ip:'198.51.100.81'};
const headers={'Content-Type':'application/json','X-Market-Edge-Secret':secret,'X-Market-Country':regional.country,'X-Market-Client-IP':regional.ip};
function quotaStore(){
  const values=new Map(),calls=[];
  return {calls,consume:async(key,limit,amount,ttl)=>{
    calls.push({key,limit,amount,ttl});const used=values.get(key)||0;
    if(used+amount>limit)return false;values.set(key,used+amount);return true;
  }};
}
async function fixture(t,options={}){
  const storage=quotaStore(),server=createMarketServer({production:true,shareAccess:true,edgeSecret:secret,
    storageEnabled:()=>true,storage:()=>storage,logger:()=>{},...options});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const base='http://127.0.0.1:'+server.address().port;
  return {base,storage,call:(options={})=>fetch(base+(options.path||path),{method:options.method||'POST',
    headers:{...headers,...options.headers},...(options.method==='GET'?{}:{body:options.body??JSON.stringify({kind:options.kind||'owner-sign-in'})})})};
}

test('shared access admission requires edge authorization and a trusted allowed regional identity',async t=>{
  const f=await fixture(t);
  for(const changes of [
    {'X-Market-Edge-Secret':'wrong'},
    {'X-Market-Edge-Secret':'',Authorization:'Bearer '+secret},
    {'X-Market-Client-IP':''},
    {'X-Market-Client-IP':'unknown'},
    {'X-Market-Country':''},
    {'X-Market-Country':'RU'},
  ])assert.equal((await f.call({headers:changes})).status,changes['X-Market-Edge-Secret']!==undefined?401:403);
  assert.equal(f.storage.calls.length,0);
  assert.equal((await f.call()).status,200);
  assert.ok(f.storage.calls.every(row=>!row.key.includes(regional.ip)));
});

test('shared admission rejects unsupported routes, methods, media types and quota-shaped input',async t=>{
  const f=await fixture(t);
  assert.equal((await f.call({path:path+'?scope=other'})).status,404);
  assert.equal((await f.call({path:path+'/extra'})).status,401);
  assert.equal((await f.call({method:'GET'})).status,405);
  assert.equal((await f.call({headers:{'Content-Type':'text/plain'}})).status,415);
  for(const body of ['null','[]','{}','{"kind":"arbitrary"}','{"kind":"owner-sign-in","limit":999}',JSON.stringify({kind:'owner-sign-in',fingerprint:'a'.repeat(64)})])
    assert.equal((await f.call({body})).status,body.length>80?413:400);
  assert.equal((await f.call({body:' '.repeat(81)})).status,413);
  assert.equal(f.storage.calls.length,0);
});

test('separate frontend and backend instances share the fixed identity allowance and reset by minute',async t=>{
  let now=1_800_000;const storage=quotaStore(),options={now:()=>now,storage:()=>storage};
  const first=await fixture(t,options),second=await fixture(t,options);
  for(let i=0;i<10;i++)assert.equal((await (i%2?first:second).call()).status,200);
  const rejected=await first.call();assert.equal(rejected.status,429);assert.equal(rejected.headers.get('retry-after'),'60');
  assert.deepEqual(await rejected.json(),{allowed:false});
  assert.equal((await second.call({kind:'failed-share'})).status,200);
  now+=60_000;assert.equal((await second.call()).status,200);
});

test('shared admission caps all identities together without accepting client quota limits',async t=>{
  const f=await fixture(t,{now:()=>1_800_000});
  for(let i=0;i<300;i++)assert.equal((await f.call({headers:{'X-Market-Client-IP':'198.51.100.'+(i%30+1)}})).status,200);
  assert.equal(f.storage.calls.length,600);
  assert.equal((await f.call({headers:{'X-Market-Client-IP':'203.0.113.9'}})).status,429);
  assert.equal((await f.call({headers:{'X-Market-Client-IP':'203.0.113.10'}})).status,429);
  assert.equal(f.storage.calls.length,600);
  assert.ok(f.storage.calls.some(row=>row.limit===300));
  assert.ok(f.storage.calls.some(row=>row.limit===10));
  assert.ok(f.storage.calls.every(row=>row.amount===1&&row.ttl===120));
});

test('shared admission fails closed when private access or quota storage is unavailable',async t=>{
  assert.equal((await (await fixture(t,{shareAccess:false})).call()).status,404);
  assert.equal((await (await fixture(t,{storageEnabled:()=>false})).call()).status,503);
  assert.equal((await (await fixture(t,{storage:()=>({consume:async()=>{throw new Error('private database detail');}})})).call()).status,503);
});

test('the frontend admission helper sends only the fixed kind and preserves a bounded cooldown',async()=>{
  const {sharedAccessAdmission}=await import('../lib/workspace/access-admission.mjs');let observed;
  const env={NODE_ENV:'production',MARKET_BACKEND_URL:'https://backend.example/unused',MARKET_EDGE_SECRET:secret};
  const result=await sharedAccessAdmission('failed-share',regional,{env,fetcher:async(url,options)=>{
    observed={url:String(url),...options};return Response.json({allowed:false},{status:429,headers:{'Retry-After':'60'}});
  }});
  assert.deepEqual(result,{allowed:false,status:429,retryAfterSeconds:60});
  assert.equal(observed.url,'https://backend.example'+path);assert.equal(observed.redirect,'error');assert.equal(observed.cache,'no-store');
  assert.equal(observed.headers['X-Market-Client-IP'],regional.ip);assert.equal(observed.headers['X-Market-Country'],'US');
  assert.equal(observed.body,'{"kind":"failed-share"}');assert.ok(!observed.body.includes(secret));assert.ok(observed.signal instanceof AbortSignal);
});

test('the frontend helper rejects invalid configuration, cancelled calls and invalid responses without retrying',async()=>{
  const {sharedAccessAdmission}=await import('../lib/workspace/access-admission.mjs');
  const env={NODE_ENV:'production',MARKET_BACKEND_URL:'https://backend.example',MARKET_EDGE_SECRET:secret};let calls=0;
  const fetcher=async()=>{calls++;return Response.json({allowed:true});};
  for(const args of [
    ['other',regional,{env,fetcher}],
    ['owner-sign-in',{...regional,ip:'unknown'},{env,fetcher}],
    ['owner-sign-in',{...regional,country:'RU'},{env,fetcher}],
    ['owner-sign-in',regional,{env:{...env,MARKET_BACKEND_URL:'http://backend.example'},fetcher}],
    ['owner-sign-in',regional,{env:{...env,MARKET_BACKEND_URL:'https://user:password@backend.example'},fetcher}],
    ['owner-sign-in',regional,{env,fetcher,signal:AbortSignal.abort()}],
  ])assert.equal((await sharedAccessAdmission(...args)).allowed,false);
  assert.equal(calls,0);
  for(const response of [new Response('x'.repeat(257)),Response.json({allowed:true,extra:1}),Response.json({allowed:true},{status:503}),Response.json({allowed:false})]){
    let attempts=0;const result=await sharedAccessAdmission('owner-sign-in',regional,{env,fetcher:async()=>{attempts++;return response;}});
    assert.deepEqual(result,{allowed:false,status:503});assert.equal(attempts,1);
  }
});

test('the frontend helper reaches the real backend and cancels an unfinished response on caller abort',async t=>{
  const {sharedAccessAdmission}=await import('../lib/workspace/access-admission.mjs'),f=await fixture(t);
  const env={NODE_ENV:'test',MARKET_BACKEND_URL:f.base,MARKET_EDGE_SECRET:secret};
  assert.deepEqual(await sharedAccessAdmission('owner-sign-in',regional,{env}),{allowed:true,status:200});
  let cancelled=false;const controller=new AbortController();
  const response=new Response(new ReadableStream({start(stream){stream.enqueue(new TextEncoder().encode('{"allowed":'));},cancel(){cancelled=true;}}),
    {headers:{'Content-Type':'application/json'}});
  const pending=sharedAccessAdmission('owner-sign-in',regional,{env,signal:controller.signal,fetcher:async()=>response});
  await new Promise(resolve=>setImmediate(resolve));controller.abort();
  assert.deepEqual(await pending,{allowed:false,status:503});assert.equal(cancelled,true);
});
