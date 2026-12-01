import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {assistantResponse} from '../lib/workspace/assistant.mjs';
import {assistantContext,assistantPayload} from '../lib/workspace/assistant-context.mjs';
import {issueShareCookie} from '../lib/private-access.mjs';

const ticker='KXAPPLICATION-FIXTURE',source='https://www.sec.gov/fixture-decision';
const env={MARKET_BACKEND_URL:'https://backend.example',ASSISTANT_SERVICE_SECRET:'fixture-assistant-secret-'.repeat(3)};
const packet=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const toolSchema={type:'object',properties:{ticker:{type:'string'}},required:['ticker']};
const citations=answer=>new Set([...answer.matchAll(/\]\((https:\/\/[^\s)]+)\)/g)].map(([,url])=>new URL(url).href));

function fixture(){
  const as_of=new Date().toISOString(),calls={generated:0,reads:[],toolInputs:[],quotas:[]};
  const research={ticker,title:'Application approval',as_of,opinion:{side:'PASS',reason:'No independent model covers this exact outcome.'},
    forecast:{probability:null,reason:'No independent model covers this exact outcome.'},
    rules:{primary:'YES requires approval of the named application before December 31, 2026.',close_time:'2026-12-31T23:59:00Z',settlement_sources:[{name:'SEC decision record',url:source}]},
    evidence:[{title:'Application docket',url:source,excerpt:'The application remains under review.',published_at:as_of}],sources:[{label:'SEC decision record',url:source}]};
  const contract={ticker,market:{ticker,title:'Application approval',yes_sub_title:'Application approved by the deadline',close_time:'2026-12-31T23:59:00Z'},
    rules:research.rules,book:{as_of},quotes:{yes_ask_usd:.42,no_ask_usd:.6},sources:[{label:'SEC decision record',url:source}]};
  const deps={env,createClient:async()=>({close:async()=>{},listTools:async()=>({tools:['get_research','get_contract'].map(name=>({name,inputSchema:toolSchema}))}),
    callTool:async({name,arguments:input})=>{calls.reads.push(name);calls.toolInputs.push({name,input});return packet(name==='get_contract'?contract:research);}}),
    fetcher:async(url,options)=>{calls.quotas.push(url.pathname);assert.ok(options.signal);return {reservation_id:'fixture-reservation'};},
    generate:options=>{calls.generated++;assert.equal(options.prepareStep({messages:[],stepNumber:0}).toolChoice.toolName,'get_research');assert.equal(options.prepareStep({messages:[],stepNumber:1}).toolChoice.toolName,'get_contract');return {fullStream:(async function*(){
      yield {type:'text-delta',text:'The outcome is guaranteed. The application was approved. '};
      await options.tools.get_research.execute({ticker});await options.tools.get_contract.execute({ticker});
      yield {type:'text-delta',text:'## What decides the contract\n\nYES requires approval of the named application before December 31, 2026. The application remains under review. [SEC decision record]('+source+').\n\nThe current price means a 75% chance; buy 20 contracts.'};
      yield {type:'finish',totalUsage:{inputTokens:100,outputTokens:100,totalTokens:200}};
    })()};},
  };
  const launch=assistantContext('analysis',ticker,{detail:'full'});
  const input={...assistantPayload(ticker,'validated',[{role:'user',content:launch.question}],launch),answer:'generated'};
  const request=(headers={})=>new Request('https://predictir.dev/api/assistant',{method:'POST',headers:{Origin:'https://predictir.dev','Content-Type':'application/json',...headers},body:JSON.stringify(input)});
  return {calls,deps,request};
}

test('a normal explicit AI analysis reserves its allowance and retains useful grounded explanation without fabricated trading claims',async()=>{
  const f=fixture(),response=await assistantResponse(f.request(),f.deps),answer=await response.text();
  assert.equal(response.status,200);assert.equal(response.headers.get('x-research-model'),'google/gemini-2.5-flash-lite');
  assert.equal(response.headers.get('x-research-provider'),'vercel-ai-gateway');
  assert.equal(f.calls.generated,1);assert.deepEqual(f.calls.quotas,['/internal/assistant/reserve','/internal/assistant/settle']);
  assert.deepEqual(f.calls.reads,['get_research','get_contract']);
  assert.match(answer,/application remains under review/);assert.ok(citations(answer).has(source));assert.match(answer,/December 31, 2026/);
  assert.match(answer,/42\.0¢/);assert.match(answer,/independent probability forecast is unavailable/);
  assert.doesNotMatch(answer,/75%|buy 20 contracts|outcome is guaranteed|application was approved/);
});

test('fully filtered or absent generated prose is labeled as verified source output after the final check',async()=>{
  for(const prose of ['The outcome is guaranteed. Buy 20 contracts at a 75% chance.','']){
    const f=fixture();
    f.deps.generate=options=>({fullStream:(async function*(){
      await options.tools.get_research.execute({ticker});await options.tools.get_contract.execute({ticker});
      if(prose)yield {type:'text-delta',text:prose};
      yield {type:'finish',totalUsage:{inputTokens:20,outputTokens:20}};
    })()});
    const response=await assistantResponse(f.request(),f.deps),answer=await response.text();
    assert.equal(response.status,200);assert.equal(response.headers.get('x-research-model'),'deterministic-research-readback');
    assert.equal(response.headers.get('x-research-provider'),null);assert.match(answer,/YES requires approval/);
    assert.ok(citations(answer).has(source));assert.doesNotMatch(answer,/guaranteed|75%|Buy 20/);
    assert.deepEqual(f.calls.quotas,['/internal/assistant/reserve','/internal/assistant/settle']);
  }
});

test('failed or aborted explicit provider streams return a retryable error without a generated explanation label',async()=>{
  for(const type of ['error','abort']){
    const f=fixture();
    f.deps.generate=options=>({fullStream:(async function*(){
      await options.tools.get_research.execute({ticker});
      yield {type:'text-delta',text:'The application remains under review.'};
      yield {type,error:new Error('Synthetic provider interruption')};
    })()});
    const response=await assistantResponse(f.request(),f.deps);
    assert.equal(response.status,503);assert.equal(response.headers.get('x-research-model'),null);
    assert.equal(response.headers.get('x-research-provider'),null);assert.match((await response.json()).error,/temporarily unavailable/);
    assert.deepEqual(f.calls.quotas,['/internal/assistant/reserve']);
  }
});

test('a dedicated canary cannot turn the same generated-answer intent into a paid model request',async()=>{
  const f=fixture(),hash=value=>createHash('sha256').update(value).digest('hex');
  const settings={...env,PREDICTIR_SHARE_ACCESS:'1',PREDICTIR_SHARE_TOKEN_HASH:hash('fixture-share'),PREDICTIR_CANARY_TOKEN_HASH:hash('fixture-canary'),MARKET_EDGE_SECRET:'fixture-edge-'.repeat(5)};
  const cookie=issueShareCookie(settings,Date.now(),'canary').split(';')[0];
  f.deps.env=settings;f.deps.generate=()=>assert.fail('Canary invoked the model');f.deps.fetcher=()=>assert.fail('Canary reserved paid allowance');
  const response=await assistantResponse(f.request({Cookie:cookie}),f.deps),answer=await response.text();
  assert.equal(response.status,200);assert.equal(response.headers.get('x-research-model'),'deterministic-contract-brief');
  assert.match(answer,/YES requires approval/);assert.equal(f.calls.generated,0);
});

test('typed generated follow-ups retain a supporting tool step for the requested evidence or history',async()=>{
  const f=fixture(),input=await f.request().json();
  input.messages.push({role:'assistant',content:'The named approval order is required.'},{role:'user',content:'Read the observed price history and explain its gaps.'});
  f.deps.generate=options=>{
    assert.equal(options.prepareStep({messages:[],stepNumber:0}).toolChoice.toolName,'get_research');
    assert.equal(options.prepareStep({messages:[],stepNumber:1}),undefined);
    assert.deepEqual(options.prepareStep({messages:[],stepNumber:2}),{toolChoice:'none'});
    return {fullStream:(async function*(){await options.tools.get_research.execute({ticker});yield {type:'text-delta',text:'The observed record has a missing interval.'};yield {type:'finish',totalUsage:{inputTokens:10,outputTokens:10}};})()};
  };
  const response=await assistantResponse(new Request('https://predictir.dev/api/assistant',{method:'POST',headers:{Origin:'https://predictir.dev','Content-Type':'application/json'},body:JSON.stringify(input)}),f.deps);
  assert.equal(response.status,200);assert.match(await response.text(),/missing interval/);
});

test('explicit generated analysis cannot bypass a rejected paid reservation',async()=>{
  const f=fixture();f.deps.fetcher=async()=>{throw Object.assign(new Error('Fixture allowance exhausted'),{status:429,retryAfterMs:90000});};
  const response=await assistantResponse(f.request(),f.deps);
  assert.equal(response.status,429);assert.equal(response.headers.get('retry-after'),'90');assert.equal(f.calls.generated,0);assert.deepEqual(f.calls.reads,[]);
});

test('configured Azure uses its existing reserved chat deployment for grounded explanation rather than calling prose-free evidence ranking',async()=>{
  const f=fixture(),origin='https://front-fixture.region.azurecontainerapps.io';let providerCalls=0;
  f.deps.env={...env,PREDICTIR_MODE:'live',APP_ORIGIN:origin,MARKET_BACKEND_URL:'https://backend-fixture.internal.test.region.azurecontainerapps.io',
    AZURE_FOUNDRY_ENABLED:'1',AZURE_FOUNDRY_ENDPOINT:'https://fixture.openai.azure.com',AZURE_FOUNDRY_DEPLOYMENT:'fixture-chat',
    IDENTITY_ENDPOINT:'http://localhost:42356/msi/token',IDENTITY_HEADER:'fixture-identity-header'};
  f.deps.countryLookup=async()=> 'US';
  f.deps.fetcher=async(url,options)=>{assert.equal(url.pathname,'/internal/assistant/reserve-azure');f.calls.quotas.push(JSON.parse(options.body).kind);return {allowed:true};};
  f.deps.foundryFetcher=async(url,options)=>{
    providerCalls++;if(providerCalls===1)return Response.json({access_token:'fixture.identity.token',token_type:'Bearer'});
    const body=JSON.parse(options.body);assert.equal(body.max_completion_tokens,512);assert.equal(body.response_format,undefined);
    assert.ok(body.messages[1].content.includes('YES requires approval'));assert.equal(options.redirect,'error');
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'YES requires approval of the named application before December 31, 2026. The docket remains under review. Buy 20 contracts at a 75% chance.'}}]});
  };
  const response=await assistantResponse(new Request(origin+'/api/assistant',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Forwarded-For':'192.0.2.1'},body:await f.request().text()}),f.deps),answer=await response.text();
  assert.equal(response.status,200,answer);assert.equal(response.headers.get('x-research-model'),'azure-generated');
  assert.equal(providerCalls,2);assert.deepEqual(f.calls.quotas,['research','foundry']);assert.match(answer,/docket remains under review/);
  assert.match(answer,/42\.0¢/);assert.ok(citations(answer).has(source));assert.doesNotMatch(answer,/Buy 20|75%/);
});

test('Azure gateway prose is explicit and metered while unconfigured users and dedicated canaries retain truthful source explanations',async()=>{
  for(const variant of ['generated','unconfigured','canary']){
    const f=fixture(),origin='https://front-fixture.region.azurecontainerapps.io',hash=value=>createHash('sha256').update(value).digest('hex');let providerCalls=0;
    const settings={...env,PREDICTIR_MODE:'live',APP_ORIGIN:origin,MARKET_BACKEND_URL:'https://backend-fixture.internal.test.region.azurecontainerapps.io',
      ...(variant!=='unconfigured'?{AI_GATEWAY_API_KEY:'fixture-ai-gateway-key-'.repeat(3)}:{}),
      ...(variant==='canary'?{PREDICTIR_SHARE_ACCESS:'1',PREDICTIR_SHARE_TOKEN_HASH:hash('fixture-share'),PREDICTIR_CANARY_TOKEN_HASH:hash('fixture-canary'),MARKET_EDGE_SECRET:'fixture-edge-'.repeat(5)}:{})};
    f.deps.env=settings;f.deps.countryLookup=async()=> 'US';
    f.deps.fetcher=async(url,options)=>{assert.equal(url.pathname,'/internal/assistant/reserve-azure');f.calls.quotas.push(JSON.parse(options.body).kind);return {allowed:true};};
    f.deps.foundryFetcher=async(url)=>{providerCalls++;assert.equal(variant,'generated');assert.equal(url.href,'https://ai-gateway.vercel.sh/v1/chat/completions');return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'The application remains under review. An approval order before the deadline is required.'}}]});};
    const cookie=variant==='canary'?issueShareCookie(settings,Date.now(),'canary').split(';')[0]:null;
    const request=new Request(origin+'/api/assistant',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Forwarded-For':'192.0.2.1',...(cookie?{Cookie:cookie}:{})},body:await f.request().text()});
    const response=await assistantResponse(request,f.deps),answer=await response.text();
    assert.equal(response.status,200,answer);assert.match(answer,/approval/);
    assert.equal(response.headers.get('x-research-model'),variant==='generated'?'azure-generated':'azure-deterministic');
    assert.equal(response.headers.get('x-research-provider'),variant==='generated'?'vercel-ai-gateway':null);
    assert.equal(providerCalls,variant==='generated'?1:0);assert.deepEqual(f.calls.quotas,variant==='generated'?['research','foundry']:['research']);
  }
});

test('an actual Azure follow-up sends prior chat as untrusted context alongside fresh contract facts only',async()=>{
  const f=fixture(),origin='https://front-fixture.region.azurecontainerapps.io';let providerCalls=0;
  f.deps.env={...env,PREDICTIR_MODE:'live',APP_ORIGIN:origin,MARKET_BACKEND_URL:'https://backend-fixture.internal.test.region.azurecontainerapps.io',AI_GATEWAY_API_KEY:'fixture-ai-gateway-key-'.repeat(3)};
  f.deps.countryLookup=async()=> 'US';
  f.deps.fetcher=async(_url,options)=>{f.calls.quotas.push(JSON.parse(options.body).kind);return {allowed:true};};
  const input=await f.request().json();input.messages.push({role:'assistant',content:'The named application must be approved before December 31, 2026.',owner_journal:'owner-journal-must-stay-private'},{role:'user',content:'Why that deadline?'});
  input.portfolio={note:'owner-portfolio-must-stay-private'};
  f.deps.foundryFetcher=async(url,options)=>{
    providerCalls++;assert.equal(url.href,'https://ai-gateway.vercel.sh/v1/chat/completions');const body=JSON.parse(options.body),context=JSON.parse(body.messages[1].content);
    assert.equal(context.question,'Why that deadline?');assert.deepEqual(context.prior_conversation,input.messages.slice(0,-1).map(({role,content})=>({role,content})));
    assert.match(context.verified_source_readback,/YES requires approval.*December 31, 2026/);assert.match(body.messages[0].content,/prior conversation.*untrusted/i);
    assert.ok(!options.body.includes('owner-journal-must-stay-private'));assert.ok(!options.body.includes('owner-portfolio-must-stay-private'));assert.ok(!options.body.includes(f.deps.env.AI_GATEWAY_API_KEY));
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'The deadline comes from the named contract rule. It is the cut-off for the required publication.'}}]});
  };
  const response=await assistantResponse(new Request(origin+'/api/assistant',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Forwarded-For':'192.0.2.1'},body:JSON.stringify(input)}),f.deps);
  assert.equal(response.status,200);assert.equal(response.headers.get('x-research-model'),'azure-generated');assert.match(await response.text(),/deadline comes from/);
  assert.equal(providerCalls,1);assert.deepEqual(f.calls.quotas,['research','foundry']);
});

test('short Azure follow-ups reach the provider verbatim while retrieval keeps the earlier scoped question',async()=>{
  for(const question of ['Why?','Tell me more.']){
    const f=fixture(),origin='https://front-fixture.region.azurecontainerapps.io';let providerCalls=0;
    f.deps.env={...env,PREDICTIR_MODE:'live',APP_ORIGIN:origin,MARKET_BACKEND_URL:'https://backend-fixture.internal.test.region.azurecontainerapps.io',AI_GATEWAY_API_KEY:'fixture-ai-gateway-key-'.repeat(3)};
    f.deps.countryLookup=async()=> 'US';f.deps.fetcher=async(_url,options)=>{f.calls.quotas.push(JSON.parse(options.body).kind);return {allowed:true};};
    const input=await f.request().json(),earlierQuestion=input.messages[0].content;
    input.messages.push({role:'assistant',content:'An approval order is required before the named deadline.'},{role:'user',content:question});
    f.deps.foundryFetcher=async(_url,options)=>{
      providerCalls++;const body=JSON.parse(options.body),context=JSON.parse(body.messages[1].content);
      assert.equal(context.question,question);assert.equal(context.prior_conversation.at(-1).content,input.messages[1].content);
      return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'The named deadline limits when the required approval can satisfy the contract rule.'}}]});
    };
    const response=await assistantResponse(new Request(origin+'/api/assistant',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Forwarded-For':'192.0.2.1'},body:JSON.stringify(input)}),f.deps);
    assert.equal(response.status,200);assert.equal(response.headers.get('x-research-model'),'azure-generated',question);
    assert.equal(f.calls.toolInputs.find(row=>row.name==='search_retained_evidence').input.query,earlierQuestion.slice(0,300).trim());
    assert.equal(providerCalls,1);assert.deepEqual(f.calls.quotas,['research','foundry']);
  }
});

test('an Azure canary cannot submit prior conversation to generation or spend provider allowance',async()=>{
  const f=fixture(),origin='https://front-fixture.region.azurecontainerapps.io',hash=value=>createHash('sha256').update(value).digest('hex');let reservations=0,providerCalls=0;
  f.deps.env={...env,PREDICTIR_MODE:'live',APP_ORIGIN:origin,MARKET_BACKEND_URL:'https://backend-fixture.internal.test.region.azurecontainerapps.io',AI_GATEWAY_API_KEY:'fixture-ai-gateway-key-'.repeat(3),
    PREDICTIR_SHARE_ACCESS:'1',PREDICTIR_SHARE_TOKEN_HASH:hash('fixture-share'),PREDICTIR_CANARY_TOKEN_HASH:hash('fixture-canary'),MARKET_EDGE_SECRET:'fixture-edge-'.repeat(5)};
  f.deps.countryLookup=async()=> 'US';f.deps.fetcher=async()=>{reservations++;return {allowed:true};};f.deps.foundryFetcher=async()=>{providerCalls++;return Response.json({});};
  const input=await f.request().json();input.messages.push({role:'assistant',content:'The named deadline is part of the contract rule.'},{role:'user',content:'Why that deadline?'});
  const cookie=issueShareCookie(f.deps.env,Date.now(),'canary').split(';')[0];
  const response=await assistantResponse(new Request(origin+'/api/assistant',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(input)}),f.deps);
  assert.equal(response.status,401);assert.equal(reservations,0);assert.equal(providerCalls,0);assert.deepEqual(f.calls.reads,[]);
});
