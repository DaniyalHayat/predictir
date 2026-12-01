import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {createCloudflareRuntimeHarness} from './cloudflare-runtime-check.mjs';

if(!process.env.PREDICTIR_PLAYWRIGHT_DIR)throw new Error('Set PREDICTIR_PLAYWRIGHT_DIR to the isolated browser tooling directory.');
const require=createRequire(resolve(process.env.PREDICTIR_PLAYWRIGHT_DIR,'package.json'));
const {chromium}=require('playwright');
const time=()=>new Date().toISOString();
const rows=['A','B'].map(label=>({ticker:'KXSYNTHETIC-WORKER-'+label,title:'Synthetic Worker contract '+label,yes_sub_title:'Named application approved',category:'science',series:'KXSYNTHETIC',
  status:'active',close_time:new Date(Date.now()+30*86400000).toISOString(),expected_expiration_time:new Date(Date.now()+31*86400000).toISOString(),
  rules_primary:'YES requires approval of the named application before the specified deadline.',yes_bid:.4,yes_ask:.42,no_ask:.6,volume_24h:100,quote_as_of:time()}));
const book=ticker=>({ticker,as_of:time(),metrics:{book_ask:.42,book_bid:.4},raw:{orderbook_fp:{yes_dollars:[['0.40','100']],no_dollars:[['0.58','100']]}}});
let bridgeFailures=0;
const h=await createCloudflareRuntimeHarness({backendHandler:async(request,{fixtures})=>{
  const url=new URL(request.url),ticker=url.searchParams.get('ticker')||rows[0].ticker,market=rows.find(row=>row.ticker===ticker)||rows[0];
  if(url.pathname==='/api/session')return Response.json({kind:'guest',guest:{id:'synthetic-worker-guest',created_at:time(),last_active_at:time(),expires_at:new Date(Date.now()+21600000).toISOString()},login_configured:false});
  if(url.pathname==='/api/workspace/markets')return Response.json({markets:rows,as_of:time(),category:url.searchParams.get('category'),scope:'Synthetic local Worker runtime fixture.'});
  if(url.pathname==='/api/resolve')return Response.json({contracts:rows.map(row=>({ticker:row.ticker,subtitle:row.title}))});
  if(url.pathname==='/api/workspace/context')return Response.json({market,fees:{coefficient:.07,as_of:time()}});
  if(url.pathname==='/api/book')return Response.json(book(ticker));
  if(url.pathname==='/api/workspace/history')return Response.json({ticker,rows:[]});
  if(url.pathname==='/api/workspace/research')return Response.json({...fixtures.get_research,ticker,market,title:market.title,as_of:time(),view_model:'validated',
    rules:{...fixtures.get_research.rules,primary:market.rules_primary,close_time:market.close_time},drivers:[],errors:[],news:{articles:[]}});
  if(url.pathname==='/api/workspace/opinions')return Response.json({opinions:rows.map(row=>({ticker:row.ticker,side:'PASS',reason:'Synthetic fixture has no independent model.'}))});
  if(url.pathname==='/api/stream')return new Response('data: '+JSON.stringify(book(ticker))+'\n\n',{headers:{'Content-Type':'text/event-stream'}});
  throw new Error('Unexpected synthetic browser backend path '+url.pathname);
}});
let browser,context,page;
const errors=[],policyErrors=[];
const report={runtime:'compiled local workerd with actual browser UI',data:'synthetic local backend fixtures',hosted:false,paidProviderCalls:0};
try{
browser=await chromium.launch({headless:true,...(process.env.PREDICTIR_CANARY_BROWSER?{channel:process.env.PREDICTIR_CANARY_BROWSER}:{})});
context=await browser.newContext({viewport:{width:1440,height:1000}});page=await context.newPage();
page.on('pageerror',error=>errors.push(error.name));
page.on('console',message=>{if(message.type()==='error'&&/Content Security Policy|Refused to/.test(message.text()))policyErrors.push(message.text().slice(0,120));});
await context.route(h.origin+'/**',async route=>{
  try{
    const request=route.request(),response=await h.dispatchFetch(request.url(),{method:request.method(),headers:request.headers(),...(request.postDataBuffer()?{body:request.postDataBuffer()}:{})});
    await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
  }catch{bridgeFailures++;await route.abort();}
});
  assert.equal((await h.dispatchFetch(h.origin+'/')).status,307);report.anonymousAccessGate=true;
  await page.goto(h.origin+'/access#'+h.shareToken,{waitUntil:'domcontentloaded'});
  await page.locator('.market-row').first().waitFor({timeout:20000});assert.equal(await page.locator('.market-row').count(),2);report.privateRedemptionAndWorkspace=true;
  await page.locator('.market-row .market-select').first().click();
  await page.getByRole('tab',{name:'Rules & sources',exact:true}).click();
  await page.getByText(rows[0].rules_primary,{exact:true}).waitFor();report.contractRules=true;
  await page.getByText('YES ask',{exact:true}).locator('..').getByText('42¢',{exact:true}).waitFor();
  await page.getByText('NO ask',{exact:true}).locator('..').getByText('60¢',{exact:true}).waitFor();report.matchingQuotes=true;
  await page.getByRole('tab',{name:'Paper position',exact:true}).click();
  await page.getByLabel('Paper contracts',{exact:true}).fill('1');
  await page.waitForFunction(()=>{const node=[...document.querySelectorAll('button')].find(button=>button.textContent==='Record paper buy');return node&&!node.disabled;});
  await page.getByRole('button',{name:'Record paper buy',exact:true}).click();await page.getByText(/Recorded 1 paper contracts/).waitFor();report.paperBuy=true;
  await page.reload({waitUntil:'domcontentloaded'});await page.locator('.market-row').first().waitFor();await page.getByRole('tab',{name:'Paper position',exact:true}).click();
  await page.getByRole('button',{name:'Close at bids',exact:true}).first().waitFor();report.paperReload=true;
  await page.getByRole('button',{name:'Close at bids',exact:true}).first().click();await page.getByText(/Paper close recorded for 1 contracts/).waitFor();report.paperClose=true;
  const before=page.url();await page.locator('.market-row .market-select').nth(1).click();assert.notEqual(page.url(),before);
  await page.goBack();await page.waitForURL('**/*market=KXSYNTHETIC-WORKER-A');await page.locator('[data-market-ticker="KXSYNTHETIC-WORKER-A"].selected').waitFor();report.sameDocumentHistory=true;
  await page.goto(h.origin+'/lab.html',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof document.getElementById('lookup')?.onsubmit==='function',{},{timeout:5000});
  await page.getByLabel('Exchange market URL or exact contract ticker',{exact:true}).fill(rows[0].ticker);
  await page.getByRole('button',{name:'Find contract',exact:true}).click();
  await page.locator('#contracts option').filter({hasText:rows[0].ticker}).waitFor({state:'attached'});
  await page.locator('#contracts').selectOption(rows[0].ticker);assert.equal(await page.locator('#contracts').inputValue(),rows[0].ticker);
  assert.equal(await page.locator('#contracts option').count(),2);assert.equal(await page.locator('#watch').isEnabled(),true);report.staticWorkbenchModuleAndLookup=true;
  report.runtimeErrors=errors.length;report.policyErrors=policyErrors.length;report.bridgeFailures=bridgeFailures;
  assert.equal(errors.length,0);assert.equal(policyErrors.length,0);assert.equal(bridgeFailures,0);
  console.log(JSON.stringify(report));
}catch(error){console.error(JSON.stringify({error:error.message,report,errors,policyErrors,bridgeFailures}));process.exitCode=1;}
finally{await context?.close();await browser?.close();await h.dispose();}
