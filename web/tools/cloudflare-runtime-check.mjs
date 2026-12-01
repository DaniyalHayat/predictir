import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readdir,readFile,stat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {assistantContext} from '../lib/workspace/assistant-context.mjs';
import {verifyScriptNonces} from './verify-script-nonces.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),origin='https://cloudflare.example',backend='https://backend.example';
const digest=value=>createHash('sha256').update(value).digest('hex');
const fixtureTicker='KXAPPLICATION-WORKER-FIXTURE';
const fixtureLease='77f1f8b9-1234-4567-8abc-123456789abc';
const privateAssetPaths=['/lab.html','/research/execution-research-audit.pdf','/dashboard/evidence/index.json'];
const privateAssetAliases=['/lab','/lab/','/lab.html/','/research/execution-research-audit.pdf/','/dashboard/evidence/index.json/'];

async function outerAssetRequest(h,path,{method='GET',cookie:credential}={}){
  const url=new URL(path,await h.runtime.ready),headers={};
  if(credential)headers.Cookie=credential;
  return fetch(url,{method,headers,redirect:'manual'});
}

async function assertAnonymousAssetDenied(h,path,method){
  const nativeOrigin=(await h.runtime.ready).origin;
  for(let attempt=0;attempt<4;attempt++){
    const response=await outerAssetRequest(h,path,{method});
    assert.ok([301,302,307,308].includes(response.status),'Anonymous protected assets must pass the private gate: '+method+' '+path+' returned '+response.status);
    const target=new URL(response.headers.get('location'),response.url);await response.body?.cancel();
    assert.equal(target.origin,nativeOrigin,'An asset alias cannot redirect to another origin.');
    if(target.pathname==='/access')return;
    path=target.pathname+target.search;
  }
  assert.fail('A protected asset alias did not reach the private access gate.');
}

export async function prepareCloudflareRuntimeBundle(){
  await stat(join(root,'.open-next','worker.js'));
  const output=join(root,'.open-next','runtime-check');await mkdir(output,{recursive:true});
  const result=spawnSync(process.execPath,[join(root,'node_modules/wrangler/bin/wrangler.js'),'deploy','--dry-run','--outdir',output],
    {cwd:root,encoding:'utf8',env:{...process.env,WRANGLER_SEND_METRICS:'false',CI:'true'}});
  if(result.status!==0)throw new Error('Local Worker dry-run failed: '+String(result.stderr||result.stdout).slice(-3000));
  const files=await readdir(output),entry=files.find(name=>/^cloudflare-worker\.(?:js|mjs)$/.test(name));
  if(!entry)throw new Error('Local Worker dry-run did not produce its compiled entry point.');
  if(files.some(name=>name!==entry&&name!==entry+'.map'&&name!=='README.md'))throw new Error('The local smoke loader requires a single fully bundled Worker.');
  assert.doesNotMatch(await readFile(join(output,entry),'utf8'),/@huggingface\/transformers|onnxruntime_binding|onnxruntime-node|Xenova\/all-MiniLM/,
    'Native inference must remain behind the backend boundary.');
  return join(output,entry);
}

function researchFixtures(){
  const as_of=new Date().toISOString(),source='https://www.sec.gov/worker-fixture';
  const rules={primary:'YES requires approval of the named application before December 31, 2026.',
    close_time:'2026-12-31T23:59:00Z',settlement_sources:[{name:'Synthetic decision record',url:source}]};
  const research={ticker:fixtureTicker,title:'Synthetic application approval',as_of,rules,
    opinion:{side:'PASS',reason:'No independent model covers this synthetic outcome.'},
    forecast:{probability:null,reason:'No independent model covers this synthetic outcome.'},
    evidence:[],sources:[{label:'Synthetic decision record',url:source}]};
  const contract={ticker:fixtureTicker,market:{ticker:fixtureTicker,title:research.title,yes_sub_title:'Application approved by the deadline',close_time:rules.close_time},
    rules,book:{as_of},quotes:{yes_ask_usd:.42,no_ask_usd:.6},sources:research.sources};
  return {get_contract:contract,get_research:research,search_retained_evidence:{ticker:fixtureTicker,items:[]}};
}

export async function createCloudflareRuntimeHarness({prepare=true,scriptPath,configured=true,backendHandler,bindingOverrides={}}={}){
  if(!prepare&&!scriptPath)throw new Error('A compiled local Worker entry point is required when preparation is disabled.');
  const compiled=scriptPath||await prepareCloudflareRuntimeBundle();
  const [{unstable_getMiniflareWorkerOptions},{Miniflare,convertV4MiniflareOptions,Log,LogLevel}]=await Promise.all([import('wrangler'),import('miniflare')]);
  const options=unstable_getMiniflareWorkerOptions(join(root,'wrangler.jsonc'));
  if(options.externalWorkers.length)throw new Error('The local smoke check does not allow external Worker bindings.');
  const workerOptions={...options.workerOptions};delete workerOptions.modulesRules;
  const shareToken='s'.repeat(43),canaryToken='c'.repeat(43),ownerCode='o'.repeat(43),edgeSecret='synthetic-worker-edge-'.repeat(4),serviceSecret='synthetic-worker-assistant-'.repeat(4);
  const bindings={...options.workerOptions.bindings,...(configured?{PREDICTIR_HOSTING:'cloudflare',NODE_ENV:'production',APP_ORIGIN:origin,MARKET_BACKEND_URL:backend,
    PREDICTIR_SHARE_ACCESS:'1',PREDICTIR_SHARE_TOKEN_HASH:digest(shareToken),PREDICTIR_CANARY_TOKEN_HASH:digest(canaryToken),
    PREDICTIR_ACCESS_REQUESTS:'1',PREDICTIR_ACCESS_OWNER_HASH:digest(ownerCode),
    MARKET_EDGE_SECRET:edgeSecret,ASSISTANT_SERVICE_SECRET:serviceSecret}:{})};
  for(const [name,value]of Object.entries(bindingOverrides))if(value===null)delete bindings[name];else bindings[name]=value;
  const requests=[],networkAttempts=[],fixtures=researchFixtures();
  const outboundService=async request=>{
    const url=new URL(request.url);networkAttempts.push({backend:url.origin===backend,edgeAuthorized:request.headers.get('x-market-edge-secret')===edgeSecret,
      country:request.headers.get('x-market-country'),clientMatches:request.headers.get('x-market-client-ip')==='198.51.100.90'});
    assert.equal(url.origin,backend,'The smoke check blocked an external network request.');
    assert.equal(request.headers.get('x-market-edge-secret'),edgeSecret,'The backend requires its synthetic edge authorization.');
    assert.equal(request.headers.get('x-market-country'),'US');assert.equal(request.headers.get('x-market-client-ip'),'198.51.100.90');
    requests.push({path:url.pathname,method:request.method,origin:request.headers.get('origin')});
    if(backendHandler)return backendHandler(request,{fixtures,fixtureTicker,origin,bindings});
    if(url.pathname==='/api/internal/access-admission'){
      const value=await request.json();assert.ok(['failed-share','owner-sign-in'].includes(value.kind));assert.deepEqual(Object.keys(value),['kind']);
      requests.at(-1).admissionKind=value.kind;
      return Response.json({allowed:true});
    }
    if(url.pathname==='/api/internal/access-requests'){
      assert.deepEqual(await request.json(),{action:'list'});return Response.json({requests:[]});
    }
    if(url.pathname==='/api/workspace/catalog')return Response.json({categories:[],markets:[],as_of:new Date().toISOString(),fixture:true});
    if(url.pathname==='/api/session'){
      assert.equal(request.headers.get('origin'),origin);return Response.json({fixture:true});
    }
    if(url.pathname==='/api/stream/lease'){
      assert.equal(request.headers.get('origin'),origin);assert.equal(request.headers.get('sec-fetch-site'),'same-origin');
      assert.deepEqual(await request.json(),{lease_id:fixtureLease});return Response.json({renewed:true,fixture:true});
    }
    if(url.pathname==='/internal/assistant/read'){
      assert.equal(request.headers.get('authorization'),'Bearer '+serviceSecret);
      const input=await request.json();assert.equal(input.ticker,fixtureTicker);
      return Response.json({results:Object.entries(fixtures).map(([name,packet])=>({name,duration_ms:1,
        result:{content:[{type:'text',text:JSON.stringify(packet)}]}}))});
    }
    throw new Error('Unexpected local backend fixture route: '+url.pathname);
  };
  const runtime=new Miniflare(convertV4MiniflareOptions({...workerOptions,modules:true,scriptPath:compiled,
    bindings,outboundService,cf:false,log:new Log(LogLevel.ERROR)}));
  try{await runtime.ready;}catch(error){await runtime.dispose();throw error;}
  return {origin,fixtureTicker,shareToken,canaryToken,ownerCode,bindings,requests,networkAttempts,runtime,compiled,
    dispatchFetch:(input,init={})=>{
      const headers=new Headers(init.headers??(typeof input==='object'?input.headers:undefined));if(!headers.has('cf-connecting-ip'))headers.set('cf-connecting-ip','198.51.100.90');
      return runtime.dispatchFetch(input,{...init,redirect:'manual',headers,cf:{country:'US',...init.cf}});
    },dispose:()=>runtime.dispose()};
}

function cookie(response){
  const value=response.headers.get('set-cookie');assert.ok(value);assert.match(value,/; Secure/);assert.match(value,/; HttpOnly/);
  return value.split(';',1)[0];
}

export async function checkCloudflareRuntime({scriptPath}={}){
  scriptPath??=await prepareCloudflareRuntimeBundle();
  const report={runtime:'compiled local workerd',data:'synthetic backend fixtures',hosted:false,paidProviderCalls:0};
  const missing=await createCloudflareRuntimeHarness({prepare:false,scriptPath,configured:false});
  try{
    assert.equal((await missing.dispatchFetch(origin+'/')).status,503);
    for(const path of [...privateAssetPaths,...privateAssetAliases])for(const method of ['GET','HEAD']){
      const response=await outerAssetRequest(missing,path,{method});
      assert.equal(response.status,503,'Incomplete configuration must close the native asset router: '+method+' '+path);
      await response.body?.cancel();
    }
    assert.equal(missing.requests.length,0);report.missingConfigurationClosed=true;report.missingConfigurationClosesOuterAssets=true;
  }
  finally{await missing.dispose();}
  for(const marker of [null,'vercel']){
    const wrongMode=await createCloudflareRuntimeHarness({prepare:false,scriptPath,bindingOverrides:{PREDICTIR_HOSTING:marker}});
    try{
      const response=await wrongMode.dispatchFetch(origin+'/');assert.equal(response.status,503);await response.body?.cancel();
      const asset=await outerAssetRequest(wrongMode,privateAssetPaths[2]);assert.equal(asset.status,503);await asset.body?.cancel();
      assert.equal(wrongMode.requests.length,0);assert.equal(wrongMode.networkAttempts.length,0);
    }finally{await wrongMode.dispose();}
  }
  report.hostingMarkerRequired=true;
  const h=await createCloudflareRuntimeHarness({prepare:false,scriptPath});
  try{
    const anonymous=await h.dispatchFetch(origin+'/');assert.equal(anonymous.status,307);assert.equal(new URL(anonymous.headers.get('location'),origin).pathname,'/access');
    const access=await h.dispatchFetch(origin+'/access'),accessHTML=await access.text();
    assert.equal(access.status,200);assert.match(accessHTML,/Predictir/);assert.match(access.headers.get('content-security-policy')||'',/nonce-/);
    report.anonymousGateAndAccessHTML=true;
    for(const path of [...privateAssetPaths,...privateAssetAliases])for(const method of ['GET','HEAD']){
      await assertAnonymousAssetDenied(h,path,method);
    }
    report.outerAssetRouterDeniesAnonymousFilesAndAliases=true;
    assert.equal((await h.dispatchFetch(origin+'/api/workspace/catalog',{headers:{Cookie:'__Host-predictir-share=malformed'}})).status,401);
    report.malformedCookieDenied=true;
    const redeem=token=>h.dispatchFetch(origin+'/api/access/redeem',{method:'POST',headers:{Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json'},body:JSON.stringify({token})});
    const shared=await redeem(h.shareToken);assert.equal(shared.status,204);const shareCookie=cookie(shared);
    assert.ok(shareCookie.startsWith('__Host-predictir-share='));assert.equal(h.requests.length,0);report.validShareRedeemed=true;
    for(const path of privateAssetPaths){
      const response=await outerAssetRequest(h,path,{cookie:shareCookie});assert.equal(response.status,200,path);
      assert.match(response.headers.get('cache-control')||'',/no-store/,'Private asset responses must not be cached: '+path);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()),await readFile(join(root,'public',path.slice(1))),path);
      const head=await outerAssetRequest(h,path,{method:'HEAD',cookie:shareCookie});assert.equal(head.status,200,path);
      assert.match(head.headers.get('cache-control')||'',/no-store/,path);
      assert.equal((await head.arrayBuffer()).byteLength,0);
    }
    report.authorizedOuterAssetsMatchExactFiles=true;
    const workspace=await h.dispatchFetch(origin+'/',{headers:{Cookie:shareCookie}}),html=await workspace.text();assert.equal(workspace.status,200);
    assert.match(html,/Predictir/);const policy=workspace.headers.get('content-security-policy')||'',nonce=/nonce-([^']+)/.exec(policy)?.[1];assert.ok(nonce);
    const scripts=verifyScriptNonces(html,nonce);
    assert.match(workspace.headers.get('cache-control')||'',/no-store/);
    const freshWorkspace=await h.dispatchFetch(origin+'/',{headers:{Cookie:shareCookie}}),freshHTML=await freshWorkspace.text();assert.equal(freshWorkspace.status,200);
    const freshNonce=/nonce-([^']+)/.exec(freshWorkspace.headers.get('content-security-policy')||'')?.[1];assert.ok(freshNonce);assert.notEqual(freshNonce,nonce);
    verifyScriptNonces(freshHTML,freshNonce);
    const asset=scripts.map(script=>script.src).find(src=>src?.includes('/_next/static/')&&new URL(src,origin).pathname.endsWith('.js'));assert.ok(asset);
    const assetResponse=await h.dispatchFetch(new URL(asset,origin),{headers:{Cookie:shareCookie}});assert.equal(assetResponse.status,200);assert.ok((await assetResponse.text()).length>100);
    report.workspaceHTMLAndStaticAsset=true;report.workspaceNonceMatchesScripts=true;report.workspaceNonceChangesBetweenRequests=true;
    const catalog=await h.dispatchFetch(origin+'/api/workspace/catalog',{headers:{Cookie:shareCookie}});assert.equal(catalog.status,200);assert.equal((await catalog.json()).fixture,true);
    report.authenticatedBackendHeaders=true;
    const session=await h.dispatchFetch(origin+'/api/session',{headers:{Cookie:shareCookie,Origin:origin}});assert.equal(session.status,200);assert.equal((await session.json()).fixture,true);
    const lease=await h.dispatchFetch(origin+'/api/stream/lease',{method:'POST',headers:{Cookie:shareCookie,Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json'},body:JSON.stringify({lease_id:fixtureLease})});
    assert.equal(lease.status,200);assert.equal((await lease.json()).renewed,true);report.sameOriginAccountAndLeaseForwarding=true;
    const before=h.requests.length;
    assert.equal((await h.dispatchFetch(origin+'/api/workspace/catalog',{headers:{Cookie:shareCookie},cf:{country:'RU'}})).status,403);
    assert.equal((await h.dispatchFetch(origin+'/api/workspace/catalog',{headers:{Cookie:shareCookie,'x-predictir-cloudflare-country':'US','x-vercel-ip-country':'US'},cf:{country:'XX'}})).status,403);
    assert.equal(h.requests.length,before);report.blockedAndUntrustedCountryDenied=true;
    const invalid=await redeem('invalid');assert.equal(invalid.status,401);assert.ok(h.requests.some(row=>row.path==='/api/internal/access-admission'));report.failedShareUsesSharedAdmission=true;
    const manage=(value,ownerCookie)=>h.dispatchFetch(origin+'/api/access/manage',{method:'POST',headers:{Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json',...(ownerCookie?{Cookie:ownerCookie}:{})},body:JSON.stringify(value)});
    const ownerSignedIn=await h.dispatchFetch(origin+'/api/access/manage/sign-in',{method:'POST',headers:{Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json'},body:JSON.stringify({code:h.ownerCode})});
    assert.equal(ownerSignedIn.status,204);const ownerCookie=cookie(ownerSignedIn);assert.ok(ownerCookie.startsWith('__Host-predictir-access-owner='));
    assert.equal(h.requests.filter(row=>row.admissionKind==='owner-sign-in').length,1);
    const ownerQueue=await manage({action:'list'},ownerCookie);assert.equal(ownerQueue.status,200);assert.deepEqual((await ownerQueue.json()).requests,[]);
    const ownerReload=await h.dispatchFetch(origin+'/access/manage',{headers:{Cookie:ownerCookie}});assert.equal(ownerReload.status,200);assert.match(await ownerReload.text(),/Access requests/);
    const ownerRechecked=await manage({action:'list'},ownerCookie);assert.equal(ownerRechecked.status,200);assert.deepEqual((await ownerRechecked.json()).requests,[]);
    const ownerSignedOut=await manage({action:'sign-out'},ownerCookie);assert.equal(ownerSignedOut.status,204);
    const ownerLogout=ownerSignedOut.headers.getSetCookie().find(value=>value.startsWith('__Host-predictir-access-owner-logout='))?.split(';',1)[0];assert.ok(ownerLogout);
    const beforeSignedOutQueue=h.requests.length;
    assert.equal((await manage({action:'list'},ownerLogout)).status,401);
    assert.equal((await manage({action:'list'},ownerCookie+'; '+ownerLogout)).status,401);assert.equal(h.requests.length,beforeSignedOutQueue);
    assert.equal(h.requests.filter(row=>row.admissionKind==='owner-sign-in').length,1);
    report.ownerSignedInOnce=true;report.ownerQueueEmptyAndSessionRecheckedAfterReload=true;report.ownerSignOutAndLateCookieDenyQueue=true;
    const canary=await redeem(h.canaryToken);assert.equal(canary.status,204);const canaryCookie=cookie(canary),context=assistantContext('analysis',h.fixtureTicker,{detail:'full'});
    const answer=await h.dispatchFetch(origin+'/api/assistant',{method:'POST',headers:{Cookie:canaryCookie,Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json'},
      body:JSON.stringify({ticker:h.fixtureTicker,model:'validated',panel:'analysis',detail:'full',answer:'generated',messages:[{role:'user',content:context.question}]})});
    assert.equal(answer.status,200);assert.equal(answer.headers.get('x-research-model'),'deterministic-contract-brief');assert.match(await answer.text(),/YES requires approval/);
    assert.equal(h.requests.filter(row=>row.path==='/internal/assistant/read').length,1);report.canaryDeterministicReadback=true;
    report.outboundRequests=h.requests.length;
  }finally{await h.dispose();}
  const redirected=await createCloudflareRuntimeHarness({prepare:false,scriptPath,backendHandler:async()=>Response.redirect('https://unexpected.example/blocked',302)});
  try{
    const redeemed=await redirected.dispatchFetch(origin+'/api/access/redeem',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token:redirected.shareToken})});
    assert.equal(redeemed.status,204);
    const rejected=await redirected.dispatchFetch(origin+'/api/workspace/catalog',{headers:{Cookie:cookie(redeemed)}});
    assert.equal(rejected.status,503);await rejected.arrayBuffer();
    assert.equal(redirected.requests.length,1);assert.equal(redirected.networkAttempts.length,1);
    assert.equal(redirected.networkAttempts[0].backend,true);report.upstreamRedirectRejectedWithoutFollow=true;
  }finally{await redirected.dispose();}
  return report;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{console.log(JSON.stringify(await checkCloudflareRuntime()));}
  catch(error){console.error(error instanceof Error?error.stack:'Local Worker runtime check failed.');process.exitCode=1;}
}
