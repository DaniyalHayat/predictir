import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {cloudflareAccess,cloudflareConfigured,cloudflareIngressRequest} from '../lib/cloudflare/ingress.mjs';
import {accessIngress} from '../lib/workspace/access-ingress.mjs';
import {proxyBackend} from '../lib/workspace/proxy.mjs';
import {assistantResponse} from '../lib/workspace/assistant.mjs';
import {assistantContext,assistantPayload} from '../lib/workspace/assistant-context.mjs';
import {issueShareCookie,redeemShareAccess} from '../lib/private-access.mjs';

const origin='https://cloudflare.example',token='s'.repeat(43);
const env={PREDICTIR_HOSTING:'cloudflare',APP_ORIGIN:origin,PREDICTIR_SHARE_ACCESS:'1',
  PREDICTIR_SHARE_TOKEN_HASH:createHash('sha256').update(token).digest('hex'),MARKET_EDGE_SECRET:'fixture-edge-secret-'.repeat(3),
  MARKET_BACKEND_URL:'https://backend.example',ASSISTANT_SERVICE_SECRET:'fixture-assistant-secret-'.repeat(3)};
function incoming(path,{country='US',ip='203.0.113.10',headers={},...init}={}){
  const request=new Request(origin+path,{...init,headers:{'CF-Connecting-IP':ip,...headers}});
  Object.defineProperty(request,'cf',{value:{country}});
  return cloudflareIngressRequest(request);
}
function withEnv(values,run){
  const previous=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  Object.assign(process.env,values);
  return Promise.resolve().then(run).finally(()=>{
    for(const [key,value]of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  });
}

test('the Worker requires its private gate and valid public service configuration',()=>{
  assert.equal(cloudflareConfigured(env),true);assert.equal(cloudflareConfigured({}),false);
  for(const values of [{PREDICTIR_HOSTING:undefined},{PREDICTIR_HOSTING:'vercel'},{PREDICTIR_SHARE_ACCESS:'0'},{PREDICTIR_SHARE_TOKEN_HASH:''},{MARKET_EDGE_SECRET:'short'},
    {APP_ORIGIN:'https://cloudflare.example/path'},{APP_ORIGIN:'http://cloudflare.example'},
    {MARKET_BACKEND_URL:'http://backend.example'},{MARKET_BACKEND_URL:'https://user:secret@backend.example'}])
    assert.equal(cloudflareConfigured({...env,...values}),false);
});

test('Worker ingress replaces supplied private and Vercel hints with actual request metadata',async()=>{
  const request=incoming('/api/health',{headers:{'x-predictir-cloudflare-country':'CA','x-predictir-cloudflare-ip':'198.51.100.2','x-vercel-ip-country':'CA','x-vercel-forwarded-for':'198.51.100.2'}});
  assert.deepEqual(cloudflareAccess(request.headers),{status:200,country:'US',ip:'203.0.113.10'});
  assert.equal(request.headers.has('x-vercel-ip-country'),false);
  assert.deepEqual(await accessIngress(request.headers,env),{status:200,country:'US',ip:'203.0.113.10'});
});

test('blocked, unknown, absent location and invalid IP fail closed despite forged trusted headers',()=>{
  for(const metadata of [{country:'RU'},{country:'XX'},{country:null},{ip:'not-an-ip'}]){
    const request=incoming('/api/health',{...metadata,headers:{'x-predictir-cloudflare-country':'US','x-predictir-cloudflare-ip':'203.0.113.10','x-vercel-ip-country':'US'}});
    assert.deepEqual(cloudflareAccess(request.headers),{status:403});
  }
});

test('the real backend proxy forwards the trusted Worker identity and preserves private access denial',async()=>withEnv(env,async()=>{
  let calls=0;
  const fetcher=async(url,options)=>{
    calls++;assert.equal(url.href,'https://backend.example/api/workspace/catalog');
    assert.equal(options.headers['x-market-country'],'US');assert.equal(options.headers['x-market-client-ip'],'203.0.113.10');
    assert.equal(options.headers['x-market-edge-secret'],env.MARKET_EDGE_SECRET);
    return Response.json({markets:[]});
  };
  const cookie=issueShareCookie(env).split(';',1)[0];
  const accepted=await proxyBackend(incoming('/api/workspace/catalog',{headers:{Cookie:cookie}}),['workspace','catalog'],{fetcher});
  assert.equal(accepted.status,200);assert.equal(calls,1);
  const denied=await proxyBackend(incoming('/api/workspace/catalog'),['workspace','catalog'],{fetcher});
  assert.equal(denied.status,401);
  const blocked=await proxyBackend(incoming('/api/workspace/catalog',{country:'RU',headers:{Cookie:cookie}}),['workspace','catalog'],{fetcher});
  assert.equal(blocked.status,403);assert.equal(calls,1);
}));

test('successful share redemption consumes no shared failure quota and invalid tokens use a credential-free admission request',async()=>{
  const calls=[];
  const fetcher=async(url,options)=>{
    calls.push({url:url.href,body:JSON.parse(options.body)});
    assert.equal(options.headers['X-Market-Country'],'US');assert.equal(options.headers['X-Market-Client-IP'],'203.0.113.10');
    return Response.json({allowed:true});
  };
  const request=value=>incoming('/api/access/redeem',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token:value})});
  assert.equal((await redeemShareAccess(request(token),{env,fetcher})).status,204);assert.equal(calls.length,0);
  assert.equal((await redeemShareAccess(request('invalid'),{env,fetcher})).status,401);
  assert.deepEqual(calls,[{url:'https://backend.example/api/internal/access-admission',body:{kind:'failed-share'}}]);
});

test('the Worker keeps its configured HTTPS origin when the adapter uses an internal HTTP request URL',async()=>withEnv(env,async()=>{
  const headers=incoming('/api/stream/lease',{headers:{Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json',Cookie:issueShareCookie(env).split(';',1)[0]}}).headers;
  const request=new Request('http://cloudflare.example/api/stream/lease',{method:'POST',headers,body:JSON.stringify({lease_id:'synthetic-lease'})});
  let calls=0;
  const response=await proxyBackend(request,['stream','lease'],{fetcher:async(_url,options)=>{
    calls++;assert.equal(options.headers.Origin,origin);assert.equal(options.headers['Sec-Fetch-Site'],'same-origin');return Response.json({renewed:true});
  }});
  assert.equal(response.status,200);assert.equal(calls,1);
  headers.set('Origin','https://other.example');
  const rejected=await proxyBackend(new Request(request.url,{method:'POST',headers,body:'{}'}),['stream','lease'],{fetcher:async()=>{calls++;}});
  assert.equal(rejected.status,403);assert.equal(calls,1);
}));

test('shared failure quota exhaustion and outage remain visible to the visitor',async()=>{
  const request=()=>incoming('/api/access/redeem',{ip:'203.0.113.11',method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token:'invalid'})});
  const throttled=await redeemShareAccess(request(),{env,fetcher:async()=>Response.json({allowed:false},{status:429,headers:{'Retry-After':'37'}})});
  assert.equal(throttled.status,429);assert.equal(throttled.headers.get('retry-after'),'37');
  assert.equal((await redeemShareAccess(request(),{env,fetcher:async()=>{throw new Error('offline');}})).status,503);
});

test('a Worker cannot reserve a paid explanation with an unconfigured provider or missing trusted identity',async()=>{
  const launch=assistantContext('analysis','KXWORKER-FIXTURE',{detail:'full'});
  const body=JSON.stringify({...assistantPayload('KXWORKER-FIXTURE','validated',[{role:'user',content:launch.question}],launch),answer:'generated'});
  const headers={Origin:origin,'Content-Type':'application/json',Cookie:issueShareCookie(env).split(';',1)[0]};
  let calls=0;const fetcher=async()=>{calls++;throw new Error('must not call');};
  const publicRequest=incoming('/api/assistant',{method:'POST',headers,body});
  const response=await assistantResponse(new Request('http://cloudflare.example/api/assistant',{method:'POST',headers:publicRequest.headers,body}),{env,fetcher});
  assert.equal(response.status,503);assert.match(await response.text(),/not configured/);assert.equal(calls,0);
  const denied=await assistantResponse(incoming('/api/assistant',{country:'RU',method:'POST',headers,body}),{env,fetcher});
  assert.equal(denied.status,403);assert.equal(calls,0);
});
