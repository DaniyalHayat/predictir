import assert from 'node:assert/strict';
import test from 'node:test';
import {generateAzureExplanation} from '../lib/workspace/azure-assistant.mjs';

const env={PREDICTIR_MODE:'live',AI_GATEWAY_API_KEY:'fixture-gateway-key-'.repeat(3)};
const response=(content='The named decision must be published by the deadline.',finish_reason='stop')=>Response.json({choices:[{finish_reason,message:{role:'assistant',content}}]});
const facts='YES requires the named decision by December 31. [Official record](https://official.example/record). No independent estimate is available.';

test('Azure gateway generation reserves before its sole fixed-endpoint provider request and keeps the key out of the body',async()=>{
  const calls=[];
  const result=await generateAzureExplanation({question:'What settles YES?',facts,authorize:async options=>{calls.push('reserve');assert.equal(options.maxCompletionTokens,512);assert.ok(options.inputBytes<=16000);return true;}},{env,fetcher:async(url,options)=>{
    calls.push('provider');assert.equal(url.href,'https://ai-gateway.vercel.sh/v1/chat/completions');assert.equal(options.headers.Authorization,'Bearer '+env.AI_GATEWAY_API_KEY);assert.equal(options.redirect,'error');
    const body=JSON.parse(options.body);assert.equal(body.model,'google/gemini-2.5-flash-lite');assert.equal(body.max_tokens,512);assert.equal(body.max_completion_tokens,undefined);assert.ok(body.messages[1].content.includes(facts));assert.ok(!options.body.includes(env.AI_GATEWAY_API_KEY));return response();
  }});
  assert.deepEqual(calls,['reserve','provider']);assert.equal(result.provider,'vercel-ai-gateway');assert.match(result.text,/named decision/);
});

test('unconfigured, replay, malformed-key and oversized requests make no authorization or provider call',async()=>{
  for(const [config,input] of [[{},facts],[{...env,PREDICTIR_MODE:'replay'},facts],[{...env,AI_GATEWAY_API_KEY:'bad\r\nkey'},facts],[env,'x'.repeat(20000)]]){
    assert.equal(await generateAzureExplanation({question:'Fixture',facts:input,authorize:()=>assert.fail('Unavailable configuration spent allowance')},{env:config,fetcher:()=>assert.fail('Unavailable configuration contacted provider')}),null);
  }
});

test('a denied reservation or cancelled request prevents all gateway network work',async()=>{
  assert.equal(await generateAzureExplanation({question:'Fixture',facts,authorize:async()=>false},{env,fetcher:()=>assert.fail('Denied reservation contacted provider')}),null);
  const controller=new AbortController();controller.abort();
  assert.equal(await generateAzureExplanation({question:'Fixture',facts,signal:controller.signal,authorize:()=>assert.fail('Cancelled request spent allowance')},{env,fetcher:()=>assert.fail('Cancelled request contacted provider')}),null);
});

test('provider failure, refusal and truncated completions cannot be relabelled as generated research',async()=>{
  for(const fetcher of [async()=>Response.json({error:'Fixture failure'},{status:429}),async()=>response('Partial answer','length'),async()=>Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'',refusal:'No answer'}}]})]){
    assert.equal(await generateAzureExplanation({question:'Fixture',facts,authorize:async()=>true},{env,fetcher}),null);
  }
});
