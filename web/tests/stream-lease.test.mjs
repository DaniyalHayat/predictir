import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {request} from 'node:http';
import {createMarketServer} from '../cloud/server.mjs';
import {issueShareCookie} from '../lib/private-access.mjs';

const edgeSecret='fixture-stream-edge-'.repeat(4),origin='https://predictir.dev';
const headers={'x-market-edge-secret':edgeSecret,'x-market-country':'US','x-market-client-ip':'198.51.100.52'};
const writeHeaders={...headers,Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json'};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function fixture(t,options={}){
  const listeners=new Set(),responses=[];let removed=0;
  const feed={status:'connected',metrics:()=>({subscribers:listeners.size}),add:async(_ticker,listener)=>{listeners.add(listener);listener({kind:'connection',status:'connected'});return()=>{if(listeners.delete(listener))removed++;};}};
  const instance=createMarketServer({production:true,edgeSecret,shareAccess:false,storageEnabled:()=>false,logger:()=>{},streamMaxConnections:1,streamMaxPerIP:1,feed,...options});
  instance.on('request',(req,res)=>{if(req.url.startsWith('/api/stream?'))responses.push(res);});
  await new Promise(resolve=>instance.listen(0,'127.0.0.1',resolve));
  let closing;
  const close=()=>closing||(closing=(async()=>{instance.closeAllConnections();await new Promise(resolve=>instance.close(resolve));await new Promise(resolve=>setImmediate(resolve));})());
  t.after(close);
  const url='http://127.0.0.1:'+instance.address().port;
  return {url,listeners,responses,close,removed:()=>removed,health:async extra=>(await fetch(url+'/api/health',{headers:{...headers,...extra}})).json(),
    open:(lease=randomUUID(),extra={})=>fetch(url+'/api/stream?ticker=TEST-A&stream_lease='+lease,{headers:{...headers,...extra}}),
    renew:(lease,extra={},body={lease_id:lease},path='/api/stream/lease')=>fetch(url+path,{method:'POST',headers:{...writeHeaders,...extra},body:JSON.stringify(body)})};
}

test('lost browser heartbeats release the actual SSE socket, native subscriber and capacity',async t=>{
  let time=1000;const f=await fixture(t,{now:()=>time}),lease=randomUUID(),stream=await f.open(lease);
  assert.equal(stream.status,200);assert.equal(stream.headers.get('x-stream-lease-ms'),'45000');
  assert.equal((await f.health()).streaming.connections,1);assert.equal(f.listeners.size,1);
  const excess=await f.open();assert.equal(excess.status,429);await excess.arrayBuffer();
  time+=45001;
  await assert.rejects(stream.text(),TypeError);
  assert.equal((await f.health()).streaming.connections,0);assert.equal(f.listeners.size,0);assert.equal(f.removed(),1);
  const replacement=await f.open();assert.equal(replacement.status,200);await replacement.body.cancel();
});

test('an expired lease releases capacity even while its actual socket is backpressured and unread',{timeout:4000},async t=>{
  let time=1000;const f=await fixture(t,{now:()=>time}),lease=randomUUID();
  const incoming=request(f.url+'/api/stream?ticker=TEST-A&stream_lease='+lease,{headers});
  incoming.on('error',()=>{});t.after(()=>incoming.destroy());
  const received=new Promise(resolve=>incoming.on('response',value=>{value.pause();value.socket.pause();resolve(value);}));incoming.end();
  const response=await received;t.after(()=>response.destroy());
  const socket=f.responses[0].socket;
  assert.equal(f.responses[0].write(':'+'x'.repeat(1024*1024)+'\n\n'),false);assert.ok(f.responses[0].writableLength>0);
  time+=45001;
  let current;for(let i=0;i<8;i++){current=await f.health();if(!current.streaming.connections)break;await sleep(50);}
  assert.equal(current.streaming.connections,0);assert.equal(f.listeners.size,0);assert.equal(f.removed(),1);assert.equal(socket.destroyed,true);assert.equal(f.responses[0].writableFinished,false);
});

test('active browser heartbeats retain one live subscription and cannot renew an expired lease',async t=>{
  let time=1000;const f=await fixture(t,{now:()=>time}),lease=randomUUID(),stream=await f.open(lease);
  time+=15000;const renewed=await f.renew(lease);assert.equal(renewed.status,200);assert.deepEqual(await renewed.json(),{renewed:true});
  time=47000;await sleep(120);
  assert.equal((await f.health()).streaming.connections,1);assert.equal(f.listeners.size,1);
  const again=await f.renew(lease);assert.equal(again.status,200);await again.arrayBuffer();
  time=92000;
  const expired=await f.renew(lease);assert.equal(expired.status,404);await expired.arrayBuffer();
  await assert.rejects(stream.text(),TypeError);assert.equal((await f.health()).streaming.connections,0);assert.equal(f.removed(),1);
});

test('lease renewal cannot create capacity or extend another trusted client identity',async t=>{
  let time=1000;const f=await fixture(t,{now:()=>time}),lease=randomUUID();
  const unknown=await f.renew(lease);assert.equal(unknown.status,404);await unknown.arrayBuffer();assert.equal((await f.health()).streaming.connections,0);
  const stream=await f.open(lease);
  time=40000;
  const wrongIP=await f.renew(lease,{'x-market-client-ip':'198.51.100.53'});assert.equal(wrongIP.status,404);await wrongIP.arrayBuffer();
  time=46001;await assert.rejects(stream.text(),TypeError);assert.equal((await f.health()).streaming.connections,0);
});

test('lease admission rejects reused or invalid identifiers and downstream cancellation deletes its lease',async t=>{
  const f=await fixture(t,{streamMaxConnections:2,streamMaxPerIP:2}),lease=randomUUID(),stream=await f.open(lease);
  const duplicate=await f.open(lease);assert.equal(duplicate.status,409);await duplicate.arrayBuffer();
  const invalid=await f.open('guessable');assert.equal(invalid.status,400);await invalid.arrayBuffer();
  assert.equal((await f.health()).streaming.connections,1);
  await stream.body.cancel();await sleep(30);
  const stale=await f.renew(lease);assert.equal(stale.status,404);await stale.arrayBuffer();assert.equal(f.listeners.size,0);
});

test('lease renewal rejects invalid HTTP boundaries and bounded malformed payloads without extending a stream',async t=>{
  let time=1000;const f=await fixture(t,{now:()=>time}),lease=randomUUID(),stream=await f.open(lease);
  const cases=[
    [await fetch(f.url+'/api/stream/lease',{headers}),405],
    [await f.renew(lease,{Origin:'https://other.test'}),403],
    [await f.renew(lease,{'Sec-Fetch-Site':'cross-site'}),403],
    [await f.renew(lease,{'Content-Type':'text/plain'}),415],
    [await f.renew(lease,{},undefined,'/api/stream/lease?lease_id='+lease),400],
    [await f.renew(lease,{},{}),400],
    [await f.renew(lease,{}, {lease_id:lease,extra:true}),400],
    [await f.renew(lease,{}, {lease_id:'x'.repeat(300)}),413],
    [await fetch(f.url+'/api/stream/lease',{method:'POST',headers:writeHeaders,body:'{' }),400],
    [await fetch(f.url+'/api/stream/lease',{method:'POST',headers:writeHeaders,body:'{"lease_id":"'+lease+'","lease_id":"'+lease+'"}'}),400],
  ];
  for(const [response,status] of cases){assert.equal(response.status,status);await response.arrayBuffer();}
  time+=45001;await assert.rejects(stream.text(),TypeError);assert.equal(f.removed(),1);
});

test('a canary lease cannot be renewed using a different authenticated capability kind',async t=>{
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const env={PREDICTIR_SHARE_ACCESS:'1',PREDICTIR_SHARE_TOKEN_HASH:hash('share-fixture'),PREDICTIR_CANARY_TOKEN_HASH:hash('canary-fixture'),MARKET_EDGE_SECRET:edgeSecret};
  const cookie=kind=>issueShareCookie(env,Date.now(),kind).split(';')[0];
  const canary=cookie('canary'),share=cookie('share');
  const f=await fixture(t,{shareAccess:true,shareTokenHash:env.PREDICTIR_SHARE_TOKEN_HASH,canaryTokenHash:env.PREDICTIR_CANARY_TOKEN_HASH}),lease=randomUUID();
  const missing=await f.renew(lease);assert.equal(missing.status,401);await missing.arrayBuffer();
  const stream=await f.open(lease,{Cookie:canary});assert.equal(stream.status,200);
  const different=await f.renew(lease,{Cookie:share});assert.equal(different.status,404);await different.arrayBuffer();
  const valid=await f.renew(lease,{Cookie:canary});assert.equal(valid.status,200);await valid.arrayBuffer();await stream.body.cancel();
});

test('failed stream quota admission deletes the proposed lease before a later successful opening',async t=>{
  let allowed=false;const f=await fixture(t,{storageEnabled:()=>true,storage:()=>({consume:async()=>allowed})}),lease=randomUUID();
  const refused=await f.open(lease);assert.equal(refused.status,429);await refused.arrayBuffer();
  const missing=await f.renew(lease);assert.equal(missing.status,404);await missing.arrayBuffer();
  allowed=true;const stream=await f.open(lease);assert.equal(stream.status,200);await stream.body.cancel();
});

test('renewal has bounded per-lease admission without any database quota or exchange work',async t=>{
  let time=1000;const charged=[];
  const f=await fixture(t,{now:()=>time,storageEnabled:()=>true,storage:()=>({consume:async(...args)=>{charged.push(args);return true;}})}),lease=randomUUID(),stream=await f.open(lease);
  const initial=charged.length;time+=15000;
  const first=await f.renew(lease);assert.equal(first.status,200);await first.arrayBuffer();
  time+=1000;
  const fast=await f.renew(lease);assert.equal(fast.status,429);assert.equal(fast.headers.get('retry-after'),'4');await fast.arrayBuffer();
  time+=4000;const resumed=await f.renew(lease);assert.equal(resumed.status,200);await resumed.arrayBuffer();
  assert.equal(charged.length,initial);assert.equal(f.listeners.size,1);await stream.body.cancel();
});

test('a trickling lease request body is disconnected at its total five-second deadline',{timeout:8000},async t=>{
  const f=await fixture(t),started=Date.now();
  const incoming=request(f.url+'/api/stream/lease',{method:'POST',headers:writeHeaders});
  incoming.on('error',()=>{});
  const closed=new Promise(resolve=>incoming.on('close',resolve));
  incoming.write('{');
  const timer=setInterval(()=>incoming.write(' '),100);
  t.after(()=>{clearInterval(timer);incoming.destroy();});
  await closed;clearInterval(timer);
  assert.ok(Date.now()-started<7000);assert.equal((await f.health()).streaming.connections,0);
});
