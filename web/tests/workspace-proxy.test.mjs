import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {proxyBackend,STREAM_CONNECT_TIMEOUT_MS,STREAM_LIFETIME_MS} from '../lib/workspace/proxy.mjs';
import config from '../next.config.mjs';
function environment(t){const keys=['MARKET_BACKEND_URL','MARKET_EDGE_SECRET','VERCEL'],before=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  process.env.MARKET_BACKEND_URL='https://backend.example';process.env.MARKET_EDGE_SECRET='private-proxy-test-'.repeat(4);process.env.VERCEL='1';
  t.after(()=>{for(const key of keys)if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];});
}
const headers={Origin:'https://predictir.dev','x-vercel-ip-country':'US','x-vercel-forwarded-for':'198.51.100.8'};
test('stream lease renewal forwards one bounded JSON POST and its same-origin proof over actual HTTP',async t=>{
  environment(t);let observed;
  const server=createServer(async(request,response)=>{
    const chunks=[];for await(const chunk of request)chunks.push(chunk);
    observed={method:request.method,url:request.url,origin:request.headers.origin,site:request.headers['sec-fetch-site'],identity:request.headers['x-market-client-ip'],body:Buffer.concat(chunks).toString('utf8')};
    response.writeHead(200,{'Content-Type':'application/json'});response.end('{"renewed":true}');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const body=JSON.stringify({lease_id:'c375e624-cdb8-4016-9cd8-e0c14c625970'});
  const response=await proxyBackend(new Request('https://predictir.dev/api/stream/lease',{method:'POST',headers:{...headers,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json'},body}),['stream','lease'],{
    fetcher:(url,options)=>fetch('http://127.0.0.1:'+server.address().port+url.pathname,options),
  });
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{renewed:true});
  assert.deepEqual(observed,{method:'POST',url:'/api/stream/lease',origin:headers.Origin,site:'same-origin',identity:'198.51.100.8',body});
});

test('stream lease renewal rejects methods, queries, media types and unsafe browser origins before forwarding',async t=>{
  environment(t);let calls=0;const options={fetcher:async()=>{calls++;return Response.json({renewed:true});}};
  const request=(changes={})=>new Request(changes.url||'https://predictir.dev/api/stream/lease',{
    method:changes.method||'POST',headers:changes.headers||{...headers,'Content-Type':'application/json'},...(changes.method==='GET'?{}:{body:'{}'}),
  });
  for(const method of ['GET','PUT','OPTIONS'])assert.equal((await proxyBackend(request({method}),['stream','lease'],options)).status,405);
  assert.equal((await proxyBackend(request({url:'https://predictir.dev/api/stream/lease?lease_id=ignored'}),['stream','lease'],options)).status,400);
  assert.equal((await proxyBackend(request({headers:{...headers,'Content-Type':'text/plain'}}),['stream','lease'],options)).status,415);
  for(const incoming of [
    {'Content-Type':'application/json','x-vercel-ip-country':'US'},
    {...headers,Origin:'https://other.example','Content-Type':'application/json'},
    ...['cross-site','same-site','none'].map(site=>({...headers,'Content-Type':'application/json','Sec-Fetch-Site':site})),
  ])assert.equal((await proxyBackend(request({headers:incoming}),['stream','lease'],options)).status,403);
  assert.equal(calls,0);
});

test('stream lease renewal accepts an absent fetch-site header only with a verified matching origin',async t=>{
  environment(t);let calls=0;
  const response=await proxyBackend(new Request('https://predictir.dev/api/stream/lease',{method:'POST',headers:{...headers,'Content-Type':'application/json; charset=utf-8'},body:'{}'}),['stream','lease'],{
    fetcher:async(_url,options)=>{calls++;assert.equal(options.headers.Origin,headers.Origin);assert.equal(options.headers['Sec-Fetch-Site'],undefined);return Response.json({renewed:true});},
  });
  assert.equal(response.status,200);assert.equal(calls,1);
});

test('stream lease renewal rejects declared and chunked bodies above 256 bytes before forwarding',async t=>{
  environment(t);let calls=0,cancelled=false,pulls=0;const options={fetcher:async()=>{calls++;return Response.json({renewed:true});}};
  const declared=new Request('https://predictir.dev/api/stream/lease',{method:'POST',headers:{...headers,'Content-Type':'application/json','Content-Length':'257'},body:'{}'});
  assert.equal((await proxyBackend(declared,['stream','lease'],options)).status,413);
  const body=new ReadableStream({pull(controller){pulls++;controller.enqueue(new Uint8Array(128));},cancel(){cancelled=true;}});
  const chunked=new Request('https://predictir.dev/api/stream/lease',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body,duplex:'half'});
  assert.equal((await proxyBackend(chunked,['stream','lease'],options)).status,413);
  assert.equal(cancelled,true);assert.ok(pulls<=4);assert.equal(calls,0);
});

test('the proxy deadline cancels a trickling lease body without awaiting its cancellation hook',async t=>{
  environment(t);let forwarded=0,cancelled=0;
  const body=new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{'));},cancel(){cancelled++;return new Promise(()=>{});}});
  const incoming=new Request('https://predictir.dev/api/stream/lease',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body,duplex:'half'});
  const keepAlive=setTimeout(()=>{},1000);t.after(()=>clearTimeout(keepAlive));
  const response=await proxyBackend(incoming,['stream','lease'],{jsonTimeoutMs:25,fetcher:async()=>{forwarded++;return Response.json({renewed:true});}});
  assert.equal(response.status,503);assert.equal(cancelled,1);assert.equal(forwarded,0);
});

test('incoming lease reading and the upstream request share one deadline',async t=>{
  environment(t);let timer,forwarded=0;
  const body=new ReadableStream({start(controller){timer=setTimeout(()=>{controller.enqueue(new TextEncoder().encode('{}'));controller.close();},15);},cancel(){clearTimeout(timer);}});
  t.after(()=>clearTimeout(timer));
  const incoming=new Request('https://predictir.dev/api/stream/lease',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body,duplex:'half'});
  const keepAlive=setTimeout(()=>{},1000);t.after(()=>clearTimeout(keepAlive));
  const response=await proxyBackend(incoming,['stream','lease'],{jsonTimeoutMs:40,fetcher:async(_url,{signal})=>{
    forwarded++;
    signal.throwIfAborted();
    await new Promise((resolve,reject)=>{const timeout=setTimeout(resolve,30);signal.addEventListener('abort',()=>{clearTimeout(timeout);reject(signal.reason);},{once:true});});
    return Response.json({renewed:true});
  }});
  assert.equal(response.status,503);assert.equal(forwarded,1);
});

test('disconnecting while the proxy reads a lease body cancels it before forwarding',async t=>{
  environment(t);const controller=new AbortController();let cancelled=0,forwarded=0;
  const body=new ReadableStream({cancel(){cancelled++;}});
  const incoming=new Request('https://predictir.dev/api/stream/lease',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body,duplex:'half',signal:controller.signal});
  const response=proxyBackend(incoming,['stream','lease'],{fetcher:async()=>{forwarded++;return Response.json({renewed:true});}});
  controller.abort();assert.equal((await response).status,503);assert.equal(cancelled,1);assert.equal(forwarded,0);
});

test('an already disconnected lease request cancels its unread body before forwarding',async t=>{
  environment(t);const controller=new AbortController();let cancelled=0,forwarded=0;controller.abort();
  const body=new ReadableStream({cancel(){cancelled++;}});
  const incoming=new Request('https://predictir.dev/api/stream/lease',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body,duplex:'half',signal:controller.signal});
  const response=await proxyBackend(incoming,['stream','lease'],{fetcher:async()=>{forwarded++;return Response.json({renewed:true});}});
  assert.equal(response.status,503);assert.equal(cancelled,1);assert.equal(forwarded,0);
});

test('SSE routes reject uploads before reading their bodies or forwarding requests',async t=>{
  environment(t);let forwarded=0;
  for(const path of [['stream'],['portfolio','stream']]){
    const incoming=new Request('https://predictir.dev/api/'+path.join('/'),{method:'POST',headers,body:new ReadableStream(),duplex:'half'});
    const response=await proxyBackend(incoming,path,{fetcher:async()=>{forwarded++;return Response.json({});}});
    assert.equal(response.status,405);assert.equal(incoming.bodyUsed,false);await incoming.body.cancel();
  }
  assert.equal(forwarded,0);
});

test('only successful SSE responses forward the exact acknowledged stream lease duration',async t=>{
  environment(t);
  for(const value of [undefined,'45000','44999','45000, 45000','untrusted']){
    const response=await proxyBackend(new Request('https://predictir.dev/api/stream?ticker=TEST',{headers}),['stream'],{fetcher:async()=>new Response('data: ready\n\n',{headers:{'Content-Type':'text/event-stream',...(value?{'X-Stream-Lease-Ms':value}:{})}})});
    assert.equal(response.status,200);assert.equal(response.headers.get('x-stream-lease-ms'),value==='45000'?'45000':null);await response.body.cancel();
  }
  for(const [path,status] of [[['health'],200],[['stream'],429]]){
    const response=await proxyBackend(new Request('https://predictir.dev/api/'+path.join('/'),{headers}),path,{fetcher:async()=>Response.json({status:'fixture'},{status,headers:{'X-Stream-Lease-Ms':'45000'}})});
    assert.equal(response.status,status);assert.equal(response.headers.get('x-stream-lease-ms'),null);
  }
});

test('proxy accepts only named public routes and prevents origin/country bypass before fetch',async t=>{
  environment(t);let calls=0;const options={fetcher:async()=>{calls++;return Response.json({ok:true});}};
  for(const path of [['portfolio','orders'],['..','mcp'],['workspace','secret'],['mcp']])assert.equal((await proxyBackend(new Request('https://predictir.dev/api/x',{headers}),path,options)).status,404);
  for(const country of ['CN','IN','RU',''])assert.equal((await proxyBackend(new Request('https://predictir.dev/api/book',{headers:{...headers,'x-vercel-ip-country':country}}),['book'],options)).status,403);
  assert.equal((await proxyBackend(new Request('https://predictir.dev/api/book',{headers:{...headers,Origin:'https://attacker.example'}}),['book'],options)).status,403);
  assert.equal(calls,0);
});
test('proxy supplies only trusted edge identity and forwards journal authorization selectively',async t=>{
  environment(t);const observed=[];const options={fetcher:async(url,init)=>{observed.push({url:String(url),init});return Response.json({ok:true});}};
  const incoming={...headers,Authorization:'Bearer private-journal','x-market-edge-secret':'attacker','x-market-country':'CN','x-market-client-ip':'1.1.1.1'};
  await proxyBackend(new Request('https://predictir.dev/api/book?ticker=TEST-YES',{headers:incoming}),['book'],options);
  assert.equal(observed[0].init.headers['x-market-country'],'US');assert.equal(observed[0].init.headers['x-market-client-ip'],'198.51.100.8');assert.equal(observed[0].init.headers['x-market-edge-secret'],process.env.MARKET_EDGE_SECRET);assert.equal(observed[0].init.headers.Authorization,undefined);assert.equal(observed[0].url,'https://backend.example/api/book?ticker=TEST-YES');
  await proxyBackend(new Request('https://predictir.dev/api/journal',{headers:incoming}),['journal'],options);assert.equal(observed[1].init.headers.Authorization,'Bearer private-journal');
});
test('chunked oversized proxy requests cancel reading before forwarding or allocating the remainder',async t=>{
  environment(t);let cancelled=false,calls=0,pulls=0;
  const body=new ReadableStream({pull(controller){pulls++;controller.enqueue(new Uint8Array(15000));},cancel(){cancelled=true;}});
  const request=new Request('https://predictir.dev/api/journal',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body,duplex:'half'});
  const response=await proxyBackend(request,['journal'],{fetcher:async()=>{calls++;return Response.json({ok:true});}});
  assert.equal(response.status,413);assert.equal(cancelled,true);assert.ok(pulls<=3);assert.equal(calls,0);
});
test('proxy converts HTML provider failures into JSON and never follows redirects',async t=>{
  environment(t);
  const response=await proxyBackend(new Request('https://predictir.dev/api/book',{headers}),['book'],{fetcher:async(url,init)=>{assert.equal(init.redirect,'error');return new Response('<!doctype html>proxy failure',{status:502,headers:{'Content-Type':'text/html'}});}});
  assert.equal(response.status,502);assert.match(response.headers.get('content-type'),/json/);assert.match((await response.json()).error,/web page/);
});
test('public response headers contain bounded source policy and no framing or evaluation in production',async()=>{
  const values=(await config.headers())[0].headers,byKey=Object.fromEntries(values.map(({key,value})=>[key,value]));
  assert.equal(byKey['X-Frame-Options'],'DENY');assert.equal(byKey['X-Content-Type-Options'],'nosniff');
  assert.match(byKey['Content-Security-Policy'],/frame-ancestors 'none'/);assert.match(byKey['Content-Security-Policy'],/https:\/\/www\.googletagmanager\.com/);
  if(process.env.NODE_ENV!=='development')assert.ok(!byKey['Content-Security-Policy'].includes("'unsafe-eval'"));
  assert.ok(!byKey['Content-Security-Policy'].includes('connect-src https:'));assert.match(byKey['Strict-Transport-Security'],/max-age=31536000/);
  assert.equal(byKey['Cross-Origin-Opener-Policy'],'same-origin');
  const scripts=byKey['Content-Security-Policy'].split('; ').find(value=>value.startsWith('script-src '));
  if(process.env.NODE_ENV!=='development')assert.ok(!scripts.includes("'unsafe-inline'"));
});

test('cold starts time out before success headers and return safe retry guidance without replaying writes',async t=>{
  environment(t);let writes=0;
  const server=createServer((request,response)=>{
    if(request.url==='/body'){response.writeHead(200,{'Content-Type':'application/json'});response.write('{"pending":');}
    if(request.method==='POST')writes++;
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  for(const path of ['/headers','/body']){
    const response=await proxyBackend(new Request('https://predictir.dev/api/journal',{method:'POST',headers,body:'{}'}),['journal'],{jsonTimeoutMs:100,
      fetcher:(url,init)=>fetch('http://127.0.0.1:'+server.address().port+path,init)});
    assert.equal(response.status,503);assert.equal(response.headers.get('retry-after'),'5');
    assert.equal(response.headers.get('cache-control'),'no-store');assert.equal((await response.json()).status,'unavailable');
  }
  assert.equal(writes,2);
});

test('malformed and oversized upstream JSON is rejected before a successful response is exposed',async t=>{
  environment(t);
  for(const body of ['{"unfinished":','<!doctype html>unexpected']){
    const response=await proxyBackend(new Request('https://predictir.dev/api/book',{headers}),['book'],{fetcher:async()=>new Response(body,{headers:{'Content-Type':'application/json'}})});
    assert.equal(response.status,502);assert.equal((await response.json()).status,'unavailable');
  }
  let cancelled=false;
  const body=new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(1024*1024));},cancel(){cancelled=true;}});
  const response=await proxyBackend(new Request('https://predictir.dev/api/book',{headers}),['book'],{fetcher:async()=>new Response(body,{headers:{'Content-Type':'application/json'}})});
  assert.equal(response.status,503);assert.equal(cancelled,true);
});

test('verification assets bypass app routing and retain both approved Google ownership markers',async()=>{
  assert.equal(config.rewrites,undefined);
  const redirects=await config.redirects();assert.ok(!redirects.some(row=>row.source.includes('google')||row.source.includes(':path')));
  assert.equal((await readFile(new URL('../public/google7653305cfae6f81b.html',import.meta.url),'utf8')).trim(),'google-site-verification: google7653305cfae6f81b.html');
  const head=(await readFile(new URL('../public/lab.html',import.meta.url),'utf8')).split('</head>')[0];
  assert.ok(head.includes('<meta name="google-site-verification" content="google7653305cfae6f81b" />'));
  assert.ok(head.includes('<meta name="google-site-verification" content="FCoPfWp2NwEtKCMJq_AW6Cx2itHdrAZcG9PkS0PdpFQ" />'));
  assert.match(head,/<meta name="description" content="Independent.*Not affiliated with, endorsed by, or operated by the exchange/);
});

test('SSE rotation fits the paid Fluid route duration with room for the separate connect deadline',async()=>{
  const route=await readFile(new URL('../app/api/[...path]/route.js',import.meta.url),'utf8'),duration=Number(route.match(/export const maxDuration = (\d+)/)?.[1]);
  assert.equal(duration,800);assert.equal(STREAM_LIFETIME_MS,750000);assert.equal(STREAM_CONNECT_TIMEOUT_MS,5000);
  assert.ok(STREAM_LIFETIME_MS+STREAM_CONNECT_TIMEOUT_MS<duration*1000);
});

test('SSE rotation ends actual upstream HTTP streams cleanly instead of piping a timed-out body',async t=>{
  environment(t);const errors=[],closed=[];let allClosed;
  const released=new Promise(resolve=>{allClosed=resolve;});
  const server=createServer((request,response)=>{
    response.writeHead(200,{'Content-Type':'text/event-stream'});response.write('data: {"kind":"heartbeat"}\n\n');
    response.on('close',()=>{closed.push(request.url);if(closed.length===2)allClosed();});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  for(const path of [['stream'],['portfolio','stream']]){
    let signal;
    const response=await proxyBackend(new Request('https://predictir.dev/api/'+path.join('/'),{headers}),path,{streamLifetimeMs:50,streamConnectTimeoutMs:1000,onStreamError:error=>errors.push(error),
      fetcher:(url,init)=>{signal=init.signal;return fetch(`http://127.0.0.1:${server.address().port}/`+path.join('/'),init);}});
    assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/event-stream/);assert.equal(response.headers.get('x-accel-buffering'),'no');
    assert.equal(await response.text(),'data: {"kind":"heartbeat"}\n\n');assert.equal(signal.aborted,true);
  }
  let deadline;try{await Promise.race([released,new Promise((resolve,reject)=>{deadline=setTimeout(()=>reject(new Error('Upstream sockets were not released')),1000);})]);}finally{clearTimeout(deadline);}
  assert.deepEqual(errors,[]);
  assert.deepEqual(closed.sort(),['/portfolio/stream','/stream']);
});

test('request abort and downstream cancellation release SSE readers without logging expected disconnects',async t=>{
  environment(t);
  for(const reason of ['request','consumer']){
    const abort=new AbortController(),errors=[];let cancelled=0,signal;
    const source=new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('data: first\n\n'));},cancel(){cancelled++;}});
    const response=await proxyBackend(new Request('https://predictir.dev/api/stream',{headers,signal:abort.signal}),['stream'],{onStreamError:error=>errors.push(error),
      fetcher:async(url,init)=>{signal=init.signal;return new Response(source,{headers:{'Content-Type':'text/event-stream'}});}});
    const reader=response.body.getReader();assert.equal(new TextDecoder().decode((await reader.read()).value),'data: first\n\n');
    if(reason==='request'){const pending=reader.read();abort.abort();assert.equal((await pending).done,true);}else await reader.cancel();
    await new Promise(resolve=>setImmediate(resolve));assert.equal(signal.aborted,true);assert.equal(cancelled,1);assert.equal(source.locked,false);assert.deepEqual(errors,[]);
  }
});

test('unexpected SSE read failures retain a safe diagnostic and close the public stream normally',async t=>{
  environment(t);let control,signal;const errors=[];
  const source=new ReadableStream({start(controller){control=controller;controller.enqueue(new TextEncoder().encode('data: first\n\n'));}});
  const response=await proxyBackend(new Request('https://predictir.dev/api/stream',{headers}),['stream'],{onStreamError:error=>errors.push(error),
    fetcher:async(url,init)=>{signal=init.signal;return new Response(source,{headers:{'Content-Type':'text/event-stream'}});}});
  const reader=response.body.getReader();await reader.read();control.error(new Error('PRIVATE_UPSTREAM_DETAIL'));
  assert.equal((await reader.read()).done,true);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(signal.aborted,true);assert.equal(source.locked,false);assert.equal(errors.length,1);assert.equal(errors[0].error_code,'UPSTREAM_STREAM_INTERRUPTED');assert.equal(errors[0].route,'/stream');
  assert.ok(!JSON.stringify(errors).includes('PRIVATE_UPSTREAM_DETAIL'));
});

test('SSE connection timeouts finish before headers and non-SSE errors retain their status',async t=>{
  environment(t);let signal;
  const failed=await proxyBackend(new Request('https://predictir.dev/api/stream',{headers}),['stream'],{streamConnectTimeoutMs:10,fetcher:async(url,init)=>{
    signal=init.signal;return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));}});
  assert.equal(failed.status,503);assert.equal(signal.aborted,true);assert.match((await failed.json()).error,/temporarily unavailable/);
  const denied=await proxyBackend(new Request('https://predictir.dev/api/stream',{headers}),['stream'],{fetcher:async()=>Response.json({error:'Stream capacity reached'},{status:429,headers:{'Retry-After':'15'}})});
  assert.equal(denied.status,429);assert.equal(denied.headers.get('retry-after'),'15');assert.deepEqual(await denied.json(),{error:'Stream capacity reached'});
});

test('both stream routes preserve HTML gateway errors when abort rejects body cleanup',async t=>{
  environment(t);
  for(const path of [['stream'],['portfolio','stream']]){
    const response=await proxyBackend(new Request('https://predictir.dev/api/'+path.join('/'),{headers}),path,{fetcher:async (url,{signal})=>{
      const body=new ReadableStream({start(controller){
        signal.addEventListener('abort',()=>controller.error(signal.reason),{once:true});
      }});
      return new Response(body,{headers:{'Content-Type':'text/html'}});
    }});
    assert.equal(response.status,502);
    assert.equal(response.headers.get('retry-after'),'5');
    assert.match((await response.json()).error,/web page/);
  }
});

test('stream handshakes reject non-SSE success and bound invalid or stalled error bodies',async t=>{
  environment(t);
  const request=new Request('https://predictir.dev/api/stream',{headers});
  const call=fetcher=>proxyBackend(request,['stream'],{fetcher,streamConnectTimeoutMs:50});
  const unexpected=await call(async()=>Response.json({ok:true}));
  assert.equal(unexpected.status,502);
  assert.match((await unexpected.json()).error,/event stream/);
  const oversized=await call(async()=>new Response('too large',{status:503,
    headers:{'Content-Type':'application/json','Content-Length':String(9*1024*1024)}}));
  assert.equal(oversized.status,503);
  assert.equal(oversized.headers.get('retry-after'),'5');
  const unexpectedType=await call(async()=>new Response('unexpected',{status:503,headers:{'Content-Type':'text/event-stream'}}));
  assert.equal(unexpectedType.status,502);
  const stalled=await call(async (url,{signal})=>new Response(new ReadableStream({start(controller){
    signal.addEventListener('abort',()=>controller.error(signal.reason),{once:true});
    controller.enqueue(new TextEncoder().encode('{"pending":'));
  }}),{status:429,headers:{'Content-Type':'application/json','Retry-After':'15'}}));
  assert.equal(stalled.status,503);
  assert.equal(stalled.headers.get('retry-after'),'5');
  assert.equal((await stalled.json()).status,'unavailable');
});

test('the SSE relay reads only bounded demand when the downstream consumer is paused',async t=>{
  environment(t);let pulls=0,cancelled=0;
  const source=new ReadableStream({pull(controller){pulls++;controller.enqueue(new Uint8Array([10]));},cancel(){cancelled++;}},{highWaterMark:0});
  const response=await proxyBackend(new Request('https://predictir.dev/api/stream',{headers}),['stream'],{fetcher:async()=>new Response(source,{headers:{'Content-Type':'text/event-stream'}})});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(pulls,1);
  const reader=response.body.getReader();await reader.read();await new Promise(resolve=>setImmediate(resolve));assert.equal(pulls,2);
  await reader.cancel();assert.equal(cancelled,1);assert.equal(source.locked,false);
});

test('JSON body failures become retryable unavailable responses before committing success headers',async t=>{
  environment(t);
  const response=await proxyBackend(new Request('https://predictir.dev/api/book',{headers}),['book'],{fetcher:async()=>new Response(new ReadableStream({start(controller){controller.error(new Error('PRIVATE_COLD_START_DETAIL'));}}),{headers:{'Content-Type':'application/json'}})});
  assert.equal(response.status,503);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('retry-after'),'5');
  const data=await response.json();assert.equal(data.status,'unavailable');assert.match(data.error,/temporarily unavailable/);assert.ok(!JSON.stringify(data).includes('PRIVATE_COLD_START_DETAIL'));
});

test('cold starts timing out before headers or during the JSON body return safe retry guidance',async t=>{
  environment(t);
  const server=createServer((request,response)=>{
    if(request.url==='/body'){response.writeHead(200,{'Content-Type':'application/json'});response.write('{"pending":');}
    // Simulate a container that accepts TCP but does not finish starting.
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  for(const path of ['/headers','/body']){
    const response=await proxyBackend(new Request('https://predictir.dev/api/book',{headers}),['book'],{jsonTimeoutMs:100,
      fetcher:(url,init)=>fetch(`http://127.0.0.1:${server.address().port}`+path,init)});
    assert.equal(response.status,503);assert.equal(response.headers.get('retry-after'),'5');assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal((await response.json()).status,'unavailable');
  }
});

test('proxy preserves backend warmup status and retry-after without replaying writes',async t=>{
  environment(t);let calls=0;
  const response=await proxyBackend(new Request('https://predictir.dev/api/journal',{method:'POST',headers,body:'{}'}),['journal'],{fetcher:async()=>{
    calls++;return Response.json({error:'Warming up'},{status:503,headers:{'Retry-After':'12'}});
  }});
  assert.equal(calls,1);assert.equal(response.status,503);assert.equal(response.headers.get('retry-after'),'12');assert.deepEqual(await response.json(),{error:'Warming up'});
});

test('verification assets remain public and security headers apply before filesystem routing',async()=>{
  assert.equal(config.rewrites,undefined);
  const redirects=await config.redirects();assert.ok(!redirects.some(row=>row.source.includes('google')||row.source.includes(':path')));
  const rules=await config.headers(),all=rules.find(row=>row.source==='/:path*');
  const headers=Object.fromEntries(all.headers.map(({key,value})=>[key,value]));
  assert.equal(headers['X-Content-Type-Options'],'nosniff');assert.equal(headers['X-Frame-Options'],'DENY');assert.equal(headers['Referrer-Policy'],'no-referrer');
  assert.equal((await readFile(new URL('../public/google7653305cfae6f81b.html',import.meta.url),'utf8')).trim(),'google-site-verification: google7653305cfae6f81b.html');
  const lab=await readFile(new URL('../public/lab.html',import.meta.url),'utf8'),head=lab.split('</head>')[0];
  assert.ok(head.includes('<meta name="google-site-verification" content="google7653305cfae6f81b" />'));
  assert.match(head,/<meta name="description" content="Independent.*Not affiliated with, endorsed by, or operated by Kalshi\./);
});
