import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createMarketServer} from '../cloud/server.mjs';
import {makeAccountHandler} from '../lib/workspace/account.mjs';

const origin='https://third.example',edgeSecret='fixture-third-origin-'.repeat(4);
async function fixture(t,cloudflareAppOrigin){
  const server=createMarketServer({production:true,shareAccess:false,edgeSecret,serviceSecret:edgeSecret,cloudflareAppOrigin,
    storageEnabled:()=>false,logger:()=>{},mcp:async(_request,response)=>{response.writeHead(200,{'Content-Type':'application/json'});response.end('{"ok":true}');}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  return 'http://127.0.0.1:'+server.address().port;
}
test('third frontend origin is opt-in and preserves canonical origin access',async t=>{
  const unconfigured=await fixture(t,undefined),configured=await fixture(t,origin);
  for(const base of [unconfigured,configured]){
    const headers={Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/json','X-Market-Edge-Secret':edgeSecret,
      'X-Market-Country':'US','X-Market-Client-IP':'198.51.100.89'};
    const accepted=base===configured;
    assert.equal((await fetch(base+'/api/stream/lease',{method:'POST',headers,body:JSON.stringify({lease_id:randomUUID()})})).status,accepted?404:403);
    assert.equal((await fetch(base+'/api/session',{headers})).status,accepted?200:403);
    assert.equal((await fetch(base+'/mcp',{method:'POST',headers:{...headers,Authorization:'Bearer '+edgeSecret,'X-Market-Ticker':'TEST-A'},body:'{}'})).status,accepted?200:403);
    for(const canonical of ['https://predictir.dev','https://www.predictir.dev'])
      assert.equal((await fetch(base+'/api/health',{headers:{Origin:canonical}})).status,200);
    assert.equal((await fetch(base+'/api/health',{headers:{Origin:'https://other.example'}})).status,403);
  }
});
test('third origin configuration must be an exact HTTPS origin',()=>{
  for(const cloudflareAppOrigin of ['http://third.example','https://third.example/','https://third.example/path','https://third.example?x=1',
    'https://third.example#fragment','https://user:password@third.example','not-a-url'])
    {
      assert.throws(()=>createMarketServer({cloudflareAppOrigin}),/Cloudflare application origin/);
      assert.throws(()=>makeAccountHandler({env:{CLOUDFLARE_APP_ORIGIN:cloudflareAppOrigin}}),/Cloudflare application origin/);
    }
});
test('standalone account handler allows only its explicit third origin alongside canonical origins',async()=>{
  for(const configured of [false,true]){
    const handler=makeAccountHandler({secret:edgeSecret,secure:true,env:configured?{CLOUDFLARE_APP_ORIGIN:origin}:{}});
    for(const incoming of [origin,'https://other.example','https://predictir.dev','https://www.predictir.dev']){
      const result=await handler(new Request(origin+'/api/session',{headers:{Origin:incoming}}),'session');
      assert.equal(result.status,incoming===origin&&!configured||incoming==='https://other.example'?403:200);
    }
  }
});
