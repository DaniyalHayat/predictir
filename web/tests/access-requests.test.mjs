import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {handleAccessRequest,hasAccessOwnerSession} from '../lib/access-requests.mjs';
import {publicAccessPath,SHARE_COOKIE,SHARE_COOKIE_SECONDS,shareCookieAuthorized} from '../lib/private-access.mjs';
import {BROWSER_IDLE_SECONDS,BROWSER_MAX_SECONDS} from '../lib/browser-session.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const ownerCode=randomBytes(32).toString('base64url');
const origin='https://predictir.dev';
const env={
  PREDICTIR_SHARE_ACCESS:'1',
  PREDICTIR_ACCESS_REQUESTS:'1',
  PREDICTIR_SHARE_TOKEN_HASH:hash('existing-share-fixture'),
  PREDICTIR_ACCESS_OWNER_HASH:hash(ownerCode),
  MARKET_EDGE_SECRET:'edge-fixture-key-for-tests-only-1234567',
  MARKET_BACKEND_URL:'https://backend.example.test',
};
const cookiePair=(headers,name)=>headers.getSetCookie().find(value=>value.startsWith(name+'='))?.split(';',1)[0];

function call(operation,body,{cookie='',from=origin,options={},query=''}={}){
  return handleAccessRequest(new Request(origin+'/api/access/'+operation+query,{method:'POST',
    headers:{Origin:from,Cookie:cookie,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),
    operation,{env, ...options});
}

test('only the originating browser can enter after an authenticated owner approves',async()=>{
  const pending=new Map();
  const now=Date.parse('2026-11-11T12:00:00Z');
  const sessionExpiresAt=now/1000+SHARE_COOKIE_SECONDS;
  let forwarded=0;
  const options={now,fetcher:async(url,init)=>{
    forwarded++;
    assert.equal(url.href,'https://backend.example.test/api/internal/access-requests');
    assert.equal(init.redirect,'error');
    assert.equal(init.headers['x-market-edge-secret'],env.MARKET_EDGE_SECRET);
    assert.ok(!('cookie' in init.headers));
    const data=JSON.parse(init.body);
    if(data.action==='request'){
      assert.match(data.receiptHash,/^[a-f0-9]{64}$/);
      assert.match(data.ipHash,/^[a-f0-9]{64}$/);
      pending.set(data.receiptHash,{id:'00000000-0000-4000-8000-000000000001',name:data.name,email:data.email,status:'pending'});
      return Response.json({status:'pending'},{status:202});
    }
    if(data.action==='status'){
      const status=pending.get(data.receiptHash)?.status||'missing';
      return Response.json(status==='approved'?{status,sessionExpiresAt}:{status});
    }
    if(data.action==='list')return Response.json({requests:[...pending.values()]});
    if(data.action==='decide'){
      const match=[...pending.values()].find(row=>row.id===data.id);
      match.status=data.decision;
      return Response.json({status:match.status});
    }
    assert.fail('unexpected access action');
  }};
  const visitor=await call('request',{name:' Example Visitor ',email:'Visitor@Example.test'},{options});
  const receipt=cookiePair(visitor.headers,'__Host-predictir-access-receipt');
  assert.equal(visitor.status,202);
  assert.match(visitor.headers.get('set-cookie'),/Secure; HttpOnly; SameSite=Strict/);
  assert.deepEqual(await visitor.json(),{status:'pending'});
  const before=await call('request/status',undefined,{cookie:receipt,options});
  assert.deepEqual(await before.json(),{status:'pending'});
  assert.deepEqual(before.headers.getSetCookie(),[]);
  const unauthenticated=await call('manage',{action:'list'},{cookie:receipt,options});
  assert.equal(unauthenticated.status,401);
  assert.equal(forwarded,2);

  const signedIn=await call('manage/sign-in',{code:ownerCode},{options});
  const owner=cookiePair(signedIn.headers,'__Host-predictir-access-owner');
  assert.equal(signedIn.status,204);
  assert.ok(!owner.includes(ownerCode));
  const list=await call('manage',{action:'list'},{cookie:owner,options});
  assert.equal(list.headers.get('cache-control'),'private, no-store');
  const {requests}=await list.json();
  assert.equal(requests[0].name,'Example Visitor');
  assert.equal(requests[0].email,'visitor@example.test');
  assert.equal((await call('manage',{action:'decide',id:requests[0].id,decision:'approved'},{cookie:owner,options})).status,200);
  const differentBrowser=await call('request/status',undefined,{options});
  assert.deepEqual(await differentBrowser.json(),{status:'missing'});
  assert.deepEqual(differentBrowser.headers.getSetCookie(),[]);
  const forgedReceipt=await call('request/status',undefined,{cookie:receipt+'x',options});
  assert.deepEqual(await forgedReceipt.json(),{status:'missing'});
  const entry=await call('request/status',undefined,{cookie:receipt,options});
  assert.equal(entry.status,204);
  const share=cookiePair(entry.headers,SHARE_COOKIE);
  assert.equal(shareCookieAuthorized(share,env,now),true);
  assert.match(entry.headers.getSetCookie()[1],/Max-Age=0/);

  const retry=await call('request/status',undefined,{cookie:receipt,options:{...options,now:now+60_000}});
  assert.equal(retry.status,204);
  assert.equal(cookiePair(retry.headers,SHARE_COOKIE),share);
  assert.ok(retry.headers.getSetCookie()[0].endsWith('Max-Age='+(BROWSER_IDLE_SECONDS-60)));
  assert.equal(shareCookieAuthorized(share,env,sessionExpiresAt*1000),true);
  const returning=await call('request/status',undefined,{cookie:share,options:{...options,now:sessionExpiresAt*1000}});
  assert.equal(returning.status,204);
  assert.deepEqual(returning.headers.getSetCookie(),[]);
  const expired=await call('request/status',undefined,{cookie:receipt,options:{...options,now:sessionExpiresAt*1000}});
  assert.equal(expired.status,503);
  assert.equal(cookiePair(expired.headers,SHARE_COOKIE),undefined);
  const missingExpiry=await call('request/status',undefined,{cookie:receipt,options:{now,fetcher:async()=>Response.json({status:'approved'})}});
  assert.equal(missingExpiry.status,503);
  assert.equal(cookiePair(missingExpiry.headers,SHARE_COOKIE),undefined);
  assert.equal(forwarded,7);
});

test('owner activity renews the same browser within a fixed ceiling and code changes reject it',async()=>{
  const name='__Host-predictir-access-owner',day=86400*1000;
  const start=Date.parse('2026-11-11T12:00:00Z'),fetcher=async()=>Response.json({requests:[]});
  const list=(cookie,now,config=env)=>call('manage',{action:'list'},{cookie,options:{now,fetcher,env:config}});
  const signed=await call('manage/sign-in',{code:ownerCode},{options:{now:start,fetcher}});
  let owner=cookiePair(signed.headers,name);
  assert.match(signed.headers.getSetCookie()[0],/HttpOnly; SameSite=Strict; Max-Age=2592000$/);
  assert.equal(hasAccessOwnerSession(new Headers({Cookie:owner}),env,start),true);
  assert.equal(hasAccessOwnerSession(new Headers({Cookie:owner+'x'}),env,start),false);
  assert.equal(hasAccessOwnerSession(new Headers({Cookie:owner}),env,start+30*day),false);
  assert.equal((await list('',start)).status,401);
  assert.equal((await list(owner+'x',start)).status,401);
  assert.deepEqual((await list(owner,start+1000)).headers.getSetCookie(),[]);
  assert.equal((await list(owner,start+BROWSER_IDLE_SECONDS*1000)).status,401);
  const passive=await call('manage',{action:'list',background:true},{cookie:owner,options:{now:start+20*day,fetcher}});
  assert.equal(passive.status,200);
  assert.deepEqual(passive.headers.getSetCookie(),[]);
  const decision=await call('manage',{action:'decide',id:'00000000-0000-4000-8000-000000000001',decision:'approved'},
    {cookie:owner,options:{now:start+20*day,fetcher:async()=>Response.json({status:'approved'})}});
  assert.equal(decision.status,200);
  owner=cookiePair(decision.headers,name);
  assert.ok(owner);
  for(const days of [40,60,80,100,120,140,160,179]){
    const next=await list(owner,start+days*day);
    assert.equal(next.status,200);
    owner=cookiePair(next.headers,name)||owner;
  }
  assert.equal((await list(owner,start+BROWSER_MAX_SECONDS*1000-1000)).status,200);
  assert.equal((await list(owner,start+BROWSER_MAX_SECONDS*1000)).status,401);
  assert.equal((await list(owner,start+179*day,{...env,PREDICTIR_ACCESS_OWNER_HASH:hash('replacement')})).status,401);
  assert.equal((await list(owner,start+179*day,{...env,MARKET_EDGE_SECRET:'replacement-signing-key-for-fixture-only'})).status,401);
});

test('a valid earlier owner session migrates without asking for the owner code again',async()=>{
  const name='__Host-predictir-access-owner',now=Date.parse('2026-11-11T12:00:00Z');
  const expiry=String(now/1000+14*86400);
  const mac=createHmac('sha256',env.MARKET_EDGE_SECRET)
    .update('predictir.access.owner\0'+expiry+'.'+env.PREDICTIR_ACCESS_OWNER_HASH).digest('base64url');
  const list=await call('manage',{action:'list'},{cookie:name+'='+expiry+'.'+mac,options:{now,
    fetcher:async()=>Response.json({requests:[]})}});
  assert.equal(list.status,200);
  const renewed=cookiePair(list.headers,name);
  assert.match(renewed,/=2\./);
  const signedOut=await call('manage',{action:'sign-out'},{cookie:renewed,options:{now}});
  assert.equal(signedOut.status,204);
  assert.match(signedOut.headers.getSetCookie()[0],/Max-Age=0$/);
});

test('a late renewal cannot restore a signed-out owner session in another tab',async()=>{
  const name='__Host-predictir-access-owner',now=Date.parse('2026-11-11T12:00:00Z');
  const options={now,fetcher:async()=>Response.json({requests:[]})};
  const signedIn=await call('manage/sign-in',{code:ownerCode},{options});
  const original=cookiePair(signedIn.headers,name),later={...options,now:now+2*86400000};
  const refreshed=await call('manage',{action:'list'},{cookie:original,options:later});
  const signedOut=await call('manage',{action:'sign-out'},{cookie:original,options:later});
  const marker=cookiePair(signedOut.headers,name+'-logout');
  assert.equal(signedOut.status,204);
  assert.equal((await call('manage',{action:'list'},{cookie:cookiePair(refreshed.headers,name)+'; '+marker,options:later})).status,401);
  const again=await call('manage/sign-in',{code:ownerCode},{cookie:marker,options:later});
  assert.equal((await call('manage',{action:'list'},{cookie:cookiePair(again.headers,name)+'; '+marker,options:later})).status,200);
});

test('a change to the share verifier invalidates the old receipt before any storage access',async()=>{
  const now=Date.parse('2026-11-11T12:00:00Z');
  const visitor={name:'Example Visitor',email:'visitor@example.test'};
  const receiptName='__Host-predictir-access-receipt';
  let receiptHash;
  const requestOptions={now,fetcher:async(url,init)=>{
    receiptHash=JSON.parse(init.body).receiptHash;
    return Response.json({status:'pending'},{status:202});
  }};
  const initial=await call('request',visitor,{options:requestOptions});
  assert.equal(initial.status,202);
  const priorReceipt=cookiePair(initial.headers,receiptName);

  const rotated={...env,PREDICTIR_SHARE_TOKEN_HASH:hash('rotated-share-fixture')};
  let forwarded=0;
  const statusOptions={env:rotated,now,fetcher:async(url,init)=>{
    forwarded++;
    assert.equal(JSON.parse(init.body).receiptHash,receiptHash);
    return Response.json({status:'approved',sessionExpiresAt:now/1000+SHARE_COOKIE_SECONDS});
  }};
  const rejected=await call('request/status',undefined,{cookie:priorReceipt,options:statusOptions});
  assert.deepEqual(await rejected.json(),{status:'missing'});
  assert.equal(forwarded,0);
  assert.equal(cookiePair(rejected.headers,receiptName),receiptName+'=');
  assert.match(rejected.headers.getSetCookie()[0],/Max-Age=0$/);
  assert.equal(cookiePair(rejected.headers,SHARE_COOKIE),undefined);

  const current=await call('request',visitor,{cookie:priorReceipt,options:{...requestOptions,env:rotated}});
  assert.equal(current.status,202);
  const currentReceipt=cookiePair(current.headers,receiptName);
  assert.notEqual(currentReceipt,priorReceipt);
  const accepted=await call('request/status',undefined,{cookie:currentReceipt,options:statusOptions});
  assert.equal(accepted.status,204);
  assert.equal(forwarded,1);
  assert.equal(shareCookieAuthorized(cookiePair(accepted.headers,SHARE_COOKIE),rotated,now),true);
});

test('a receipt with no stored request is cleared without issuing a new one',async()=>{
  const receiptName='__Host-predictir-access-receipt';
  const options={fetcher:async(url,init)=>{
    const action=JSON.parse(init.body).action;
    return action==='request'
      ? Response.json({status:'pending'},{status:202})
      : Response.json({status:'missing'});
  }};
  const created=await call('request',{name:'Example Visitor',email:'visitor@example.test'},{options});
  const receipt=cookiePair(created.headers,receiptName);
  const status=await call('request/status',undefined,{cookie:receipt,options});
  assert.deepEqual(await status.json(),{status:'missing'});
  assert.equal(cookiePair(status.headers,receiptName),receiptName+'=');
  assert.match(status.headers.getSetCookie()[0],/Max-Age=0$/);
});

test('requests are closed when disabled and reject cross-site or oversized input without reaching storage',async()=>{
  const fetcher=async()=>assert.fail('must not reach storage');
  const options={fetcher};
  assert.equal((await call('request',{name:'A',email:'a@example.test'},{from:'https://other.test',options})).status,403);
  assert.equal((await call('request',{name:'A',email:'a@example.test'},{query:'?token=bad',options})).status,403);
  assert.equal((await call('request',{name:'x'.repeat(1200),email:'a@example.test'},{options})).status,413);
  assert.equal((await call('request',{name:'A',email:'invalid'},{options})).status,400);
  assert.equal((await call('manage/sign-in',{code:'wrong'},{options})).status,401);
  assert.equal((await call('request',{},{options:{fetcher,env:{...env,PREDICTIR_ACCESS_REQUESTS:'0'}}})).status,404);
  assert.equal(publicAccessPath('/api/access/request'),true);
  assert.equal(publicAccessPath('/api/internal/access-requests'),false);
  assert.equal(publicAccessPath('/api/access/manage/other'),false);
});

test('owner sign-in admission blocks exhausted trusted IPs before checking any more codes',async()=>{
  const start=Date.parse('2026-11-11T12:10:00Z');
  const options={env:{...env,VERCEL:'1'},fetcher:async()=>assert.fail('owner sign-in must not reach storage')};
  const signIn=(code,{ip='192.0.2.91',now=start,forwarded='192.0.2.99'}={})=>handleAccessRequest(
    new Request(origin+'/api/access/manage/sign-in',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',
      'X-Vercel-IP-Country':'US','X-Vercel-Forwarded-For':ip,'X-Forwarded-For':forwarded},body:JSON.stringify({code})}),
    'manage/sign-in',{...options,now});
  for(let attempt=0;attempt<10;attempt++){
    assert.equal((await signIn(attempt%2?'wrong':'x'.repeat(43),{forwarded:'192.0.2.'+attempt})).status,401);
  }
  const limited=await signIn('wrong');
  assert.equal(limited.status,429);
  assert.equal(limited.headers.get('retry-after'),'60');
  assert.equal(limited.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(limited.headers.getSetCookie(),[]);
  assert.doesNotMatch(await limited.text(),/wrong|192\.0\.2/);
  const owner=await signIn(ownerCode);
  assert.equal(owner.status,429);
  assert.deepEqual(owner.headers.getSetCookie(),[]);
  const spoofed=await signIn(ownerCode,{forwarded:'198.51.100.1'});
  assert.equal(spoofed.status,429);
  assert.deepEqual(spoofed.headers.getSetCookie(),[]);
  const unread=new Request(origin+'/api/access/manage/sign-in',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',
    'X-Vercel-IP-Country':'US','X-Vercel-Forwarded-For':'192.0.2.91'},body:JSON.stringify({code:ownerCode})});
  assert.equal((await handleAccessRequest(unread,'manage/sign-in',{...options,now:start})).status,429);
  assert.equal(unread.bodyUsed,false);
  const otherIP=await signIn(ownerCode,{ip:'192.0.2.92'});
  assert.equal(otherIP.status,204);
  assert.equal(hasAccessOwnerSession(new Headers({Cookie:cookiePair(otherIP.headers,'__Host-predictir-access-owner')}),options.env,start),true);
  const reset=await signIn(ownerCode,{now:start+60000});
  assert.equal(reset.status,204);
  assert.equal(hasAccessOwnerSession(new Headers({Cookie:cookiePair(reset.headers,'__Host-predictir-access-owner')}),options.env,start+60000),true);
});

test('owner sign-in admission caps total attempts across trusted IPs before verifying a valid code',async()=>{
  const start=Date.parse('2026-11-11T12:20:00Z');
  const options={env:{...env,VERCEL:'1'},fetcher:async()=>assert.fail('owner sign-in must not reach storage')};
  const signIn=(code,ip,now=start)=>handleAccessRequest(
    new Request(origin+'/api/access/manage/sign-in',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',
      'X-Vercel-IP-Country':'US','X-Vercel-Forwarded-For':ip},body:JSON.stringify({code})}),
    'manage/sign-in',{...options,now});
  for(let ip=1;ip<=30;ip++){
    for(let attempt=0;attempt<10;attempt++)assert.equal((await signIn('x'.repeat(43),'198.51.100.'+ip)).status,401);
  }
  const capped=await signIn(ownerCode,'198.51.100.31');
  assert.equal(capped.status,429);
  assert.equal(capped.headers.get('retry-after'),'60');
  assert.deepEqual(capped.headers.getSetCookie(),[]);
  assert.equal((await signIn(ownerCode,'198.51.100.31',start+60000)).status,204);
});
