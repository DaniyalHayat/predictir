import assert from 'node:assert/strict';
import test from 'node:test';
import {cloudflareFetch,installCloudflareFetchGuard} from '../lib/cloudflare/fetch.mjs';

test('Cloudflare guarded fetch maps error to manual and preserves the request options',async()=>{
  const controller=new AbortController(),headers={Authorization:'Bearer synthetic-fixture'},body='{"kind":"fixture"}';let observed;
  const input=new URL('https://backend.example/api/fixture'),options={method:'POST',headers,body,cache:'no-store',signal:controller.signal,redirect:'error'};
  const fetcher=cloudflareFetch(async(url,init)=>{observed={url,init};return new Response('ok');});
  assert.equal(await (await fetcher(input,options)).text(),'ok');assert.equal(observed.url,input);
  assert.deepEqual(observed.init,{...options,redirect:'manual'});assert.equal(observed.init.signal,controller.signal);
  assert.equal(options.redirect,'error');
});

test('every rejected redirect cancels its body without following its location',async()=>{
  for(const status of [300,301,302,303,304,307,308,399]){
    let calls=0,cancelled=0;
    const fetcher=cloudflareFetch(async(_url,init)=>{calls++;assert.equal(init.redirect,'manual');return {status,body:{cancel:async()=>{cancelled++;}}};});
    await assert.rejects(()=>fetcher('https://backend.example',{redirect:'error'}),TypeError);
    assert.equal(calls,1);assert.equal(cancelled,1);
  }
});

test('a Request redirect policy is honored while an explicit init policy takes precedence',async()=>{
  const request=new Request('https://backend.example',{redirect:'error'}),seen=[];
  const fetcher=cloudflareFetch(async(input,init)=>{assert.equal(input,request);seen.push(init);return new Response(null,{status:302});});
  await assert.rejects(()=>fetcher(request),TypeError);
  const manual={redirect:'manual'};assert.equal((await fetcher(request,manual)).status,302);assert.equal(seen[1],manual);
  const follow={redirect:'follow'};assert.equal((await fetcher(request,follow)).status,302);assert.equal(seen[2],follow);
  assert.equal(seen[0].redirect,'manual');
});

test('ordinary fetch policies and network or cancellation errors retain their behavior',async()=>{
  const plain=cloudflareFetch(async(_input,init)=>{assert.equal(init,undefined);return new Response('ok');});
  assert.equal(await (await plain('https://backend.example')).text(),'ok');
  const reason=new DOMException('Fixture cancellation','AbortError'),controller=new AbortController();controller.abort(reason);
  const failed=cloudflareFetch(async(_input,init)=>{assert.equal(init.signal,controller.signal);throw reason;});
  await assert.rejects(()=>failed('https://backend.example',{redirect:'error',signal:controller.signal}),error=>error===reason);
  const networkFailure=new TypeError('Synthetic network failure');
  await assert.rejects(()=>cloudflareFetch(async()=>{throw networkFailure;})('https://backend.example',{redirect:'error'}),error=>error===networkFailure);
});

test('installing the guard is idempotent and retains the fetch receiver',async()=>{
  let calls=0;
  const surface={fetch:async function(_input,init){assert.equal(this,surface);calls++;assert.equal(init.redirect,'manual');return new Response('ok');}};
  const first=installCloudflareFetchGuard(surface),second=installCloudflareFetchGuard(surface);
  assert.equal(first,second);assert.equal(surface.fetch,first);
  assert.equal(await (await surface.fetch('https://backend.example',{redirect:'error'})).text(),'ok');assert.equal(calls,1);
  assert.throws(()=>installCloudflareFetchGuard({}),TypeError);
});
