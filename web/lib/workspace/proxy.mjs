import {isCountryAllowed} from './geo.mjs';
import {privateAccessResponse,shareCookieForward,shareAccessEnabled,shareAccessKind,shareHeaderForBackend} from '../private-access.mjs';
import {traceContext,structuredLog} from '../runtime-observability.mjs';
import {azureMode,azureOrigin} from './azure-mode.mjs';
import {azureAccess} from './azure-access.mjs';
import {cloudflareAccess} from '../cloudflare/ingress.mjs';
const known=/^\/(?:session|account\/(?:login|logout|profile|portfolio)|health|book|market|markets|trades|history|brief|fees|resolve|stream(?:\/lease)?|portfolio\/stream|journal|paper\/size|export\.xlsx|workspace\/(?:catalog|markets|portfolio-books|context|history|graphql|research|execution-research|position-review|opinions|recommendations|search|sources|attribution|evidence(?:\/search)?)|intelligence(?:\/(?:catalog|series|candles|execution|forward(?:\/(?:start|checkpoint))?))?)$/;
export const STREAM_CONNECT_TIMEOUT_MS=5000,STREAM_LIFETIME_MS=750000;
export const STREAM_LEASE_MAX_BYTES=256;
export const JSON_TIMEOUT_MS=50000,UPSTREAM_MAX_BYTES=8*1024*1024;
function unavailableResponse(status=503,error='The data service is temporarily unavailable. Try again shortly.'){
  return Response.json({error,status:'unavailable'},{status,headers:{'Cache-Control':'no-store','Retry-After':'5','X-Content-Type-Options':'nosniff'}});
}
async function readUpstreamBody(result){
  if(!result.body)return null;
  if(Number(result.headers.get('content-length'))>UPSTREAM_MAX_BYTES){void result.body.cancel().catch(()=>{});throw new Error('Upstream response exceeds the limit');}
  const reader=result.body.getReader(),chunks=[];let size=0;
  try{
    while(true){
      const {value,done}=await reader.read();if(done)break;
      size+=value.byteLength;
      if(size>UPSTREAM_MAX_BYTES){void reader.cancel().catch(()=>{});throw new Error('Upstream response exceeds the limit');}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  return Buffer.concat(chunks,size);
}
export const AZURE_STREAM_CONNECT_TIMEOUT_MS=12000,AZURE_STREAM_LIFETIME_MS=210000;
export const HEADLINE_REPLAY_MAX_BYTES=1024,HEADLINE_REPLAY_TIMEOUT_MS=9000;
export function applicationOriginMatches(origin,url,{development=process.env.NODE_ENV==='development'}={}){
  try{const supplied=new URL(origin),own=new URL(url);
    if(supplied.username||supplied.password)return false;
    if(supplied.origin===own.origin)return true;
    const loopback=host=>['localhost','127.0.0.1','[::1]'].includes(host);
    return development&&loopback(supplied.hostname)&&loopback(own.hostname)&&supplied.protocol===own.protocol&&supplied.port===own.port;
  }catch{return false;}
}
export async function readProxyBody(request,maximum=20000,{signal=request.signal}={}){
  if(Number(request.headers.get('content-length')||0)>maximum)throw Object.assign(new RangeError('Request too large'),{status:413});
  const reader=request.body?.getReader(),chunks=[];let size=0;
  const cancel=()=>{void reader?.cancel().catch(()=>{});};
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    if(signal?.aborted)cancel();
    signal?.throwIfAborted();
    if(reader)while(true){
      const {value,done}=await reader.read();signal?.throwIfAborted();if(done)break;
      size+=value.byteLength;if(size>maximum){cancel();throw Object.assign(new RangeError('Request too large'),{status:413});}chunks.push(value);
    }
  }finally{signal?.removeEventListener('abort',cancel);reader?.releaseLock();}
  return Buffer.concat(chunks).toString('utf8');
}
function relayEventStream(body,{requestSignal,abortUpstream,lifetimeMs,onUnexpectedError}){
  const reader=body?.getReader();let controller,closed=false,timer,cleanup;
  const finish=(closeOutput=true)=>{
    if(closed)return cleanup;closed=true;clearTimeout(timer);requestSignal.removeEventListener('abort',aborted);
    if(closeOutput)controller.close();
    abortUpstream();cleanup=Promise.resolve(reader?.cancel()).catch(()=>{}).finally(()=>reader?.releaseLock());return cleanup;
  };
  const aborted=()=>{void finish();};
  return new ReadableStream({
    start(value){controller=value;timer=setTimeout(()=>{void finish();},lifetimeMs);requestSignal.addEventListener('abort',aborted,{once:true});if(requestSignal.aborted||!reader)void finish();},
    async pull(){
      if(closed)return;
      try{const next=await reader.read();if(closed)return;if(next.done)await finish();else controller.enqueue(next.value);}
      catch{if(!closed){try{onUnexpectedError();}catch{}await finish();}}
    },
    cancel(){return finish(false);}
  },{highWaterMark:1});
}
export async function proxyBackend(request,path,{fetcher=fetch,jsonTimeoutMs=JSON_TIMEOUT_MS,streamConnectTimeoutMs,streamLifetimeMs,countryLookup,
  onStreamError=values=>structuredLog('proxy.stream_error',values)}={}){
  const now=Date.now(),denied=privateAccessResponse(request,process.env,now);if(denied)return denied;
  const canary=shareAccessKind(request.headers.get('cookie'),process.env,now)==='canary';
  const edition=azureMode();
  const connectLimit=edition==='live'?AZURE_STREAM_CONNECT_TIMEOUT_MS:STREAM_CONNECT_TIMEOUT_MS;
  const lifetimeLimit=edition==='live'?AZURE_STREAM_LIFETIME_MS:STREAM_LIFETIME_MS;
  streamConnectTimeoutMs??=connectLimit;
  streamLifetimeMs??=lifetimeLimit;
  if(!process.env.MARKET_BACKEND_URL)return edition?Response.json({error:'Azure backend configuration unavailable'},{status:503}):null;
  if(!Array.isArray(path)||path.length>5||path.some(part=>typeof part!=='string'))return Response.json({error:'Unknown API route'},{status:404});
  const route='/'+path.join('/');
  const streamLease=route==='/stream/lease';
  const positionReview=route==='/workspace/position-review';
  const headlineReplay=route==='/workspace/graphql';
  const privateRoute=route==='/session'||route.startsWith('/account/');
  const replayRoute=route==='/workspace/replay';
  if(edition==='replay'&&(!['/health','/workspace/replay'].includes(route)||request.method!=='GET'))return Response.json({error:'This route is unavailable in the replay edition'},{status:404});
  if(streamLease&&request.method!=='POST')return Response.json({error:'Method not allowed'},{status:405,headers:{'Cache-Control':'no-store'}});
  if(!(known.test(route)||edition==='replay'&&replayRoute)||!['GET','POST','OPTIONS',...(route==='/account/portfolio'?['PUT']:[])].includes(request.method))return Response.json({error:'Unknown API route'},{status:404});
  if(streamLease&&new URL(request.url).search)return Response.json({error:'Stream lease parameters must use the request body.'},{status:400,headers:{'Cache-Control':'no-store'}});
  if(streamLease&&request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json')return Response.json({error:'Use application/json.'},{status:415,headers:{'Cache-Control':'no-store'}});
  if(headlineReplay&&request.method==='POST'&&request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json')
    return Response.json({errors:[{message:'Use application/json.'}]},{status:415,headers:{'Cache-Control':'no-store'}});
  if(privateRoute&&request.headers.get('sec-fetch-site')==='cross-site')return Response.json({error:'Open this action from the application.'},{status:403});
  const origin=request.headers.get('origin'),own=process.env.PREDICTIR_HOSTING==='cloudflare'?process.env.APP_ORIGIN:edition&&azureOrigin()||new URL(request.url).origin;
  if(origin&&!applicationOriginMatches(origin,own))return Response.json({error:'Use the application origin'},{status:403});
  if(streamLease&&(!origin||request.headers.has('sec-fetch-site')&&request.headers.get('sec-fetch-site')!=='same-origin'))return Response.json({error:'Open this action from the application.'},{status:403});
  if(positionReview&&(request.headers.get('sec-fetch-site')==='cross-site'||!origin&&request.headers.get('sec-fetch-site')!=='same-origin'))
    return Response.json({error:'Open this review from the application.'},{status:403});
  if(privateRoute&&['POST','PUT'].includes(request.method)&&!origin)return Response.json({error:'Use the application origin'},{status:403});
  const worker=process.env.PREDICTIR_HOSTING==='cloudflare'?cloudflareAccess(request.headers):null;
  if(worker&&worker.status!==200)return Response.json({error:'This service is unavailable in your region'},{status:worker.status});
  const country=worker?.country||request.headers.get('x-vercel-ip-country');
  if(process.env.VERCEL==='1'&&!isCountryAllowed(country))return Response.json({error:'This service is unavailable in your region'},{status:403});
  const access=edition==='live'&&route!=='/health'?await azureAccess(request.headers,countryLookup):null;
  if(access&&access.status!==200)return Response.json({error:access.status===403?'This service is unavailable in your region':'The regional access check is temporarily unavailable'},{status:access.status});
  let url;try{
    const address=new URL(process.env.MARKET_BACKEND_URL);
    if(address.username||address.password||address.protocol!=='https:'&&!['127.0.0.1','localhost'].includes(address.hostname))throw new Error('Invalid backend address');
    url=new URL('/api'+route+new URL(request.url).search,address);
  }catch{return Response.json({error:'Backend configuration unavailable'},{status:503});}
  const streaming=route==='/stream'||route==='/portfolio/stream',trace=traceContext(request.headers);
  if(streaming&&request.method!=='GET')return Response.json({error:'Method not allowed'},{status:405,headers:{'Cache-Control':'no-store'}});
  const headers={'x-market-edge-secret':process.env.MARKET_EDGE_SECRET||'','x-market-country':edition==='live'?access?.country||'':country||'US',
    'x-market-client-ip':worker?.ip||(edition==='live'?access?.ip||'local':request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()||'local'),Accept:streaming?'text/event-stream':'application/json',
    traceparent:trace.traceparent,tracestate:trace.tracestate};
  if(route==='/journal'&&request.headers.get('authorization'))headers.Authorization=request.headers.get('authorization');
  const cookies=shareHeaderForBackend(request.headers.get('cookie'),process.env,now);
  if(privateRoute&&!canary&&cookies)headers.Cookie=cookies;
  else if(shareAccessEnabled()){
    const cookie=shareCookieForward(cookies,{canary,guest:canary&&route==='/session'});
    if(cookie)headers.Cookie=cookie;
  }
  if(privateRoute&&!canary&&edition==='live'&&process.env.AZURE_OWNER_AUTH_ENABLED==='1'){
    const token=request.headers.get('x-ms-token-aad-id-token');
    if(token&&token.length<=8192)headers['x-ms-token-aad-id-token']=token;
  }
  if((privateRoute||streamLease)&&origin)headers.Origin=origin;
  if((privateRoute||streamLease)&&request.headers.get('sec-fetch-site'))headers['Sec-Fetch-Site']=request.headers.get('sec-fetch-site');
  let upstream,connectTimer;
  try{
    if(!Number.isSafeInteger(jsonTimeoutMs)||jsonTimeoutMs<1||jsonTimeoutMs>JSON_TIMEOUT_MS)throw new RangeError('Invalid data deadline');
    const timeout=Math.min(jsonTimeoutMs,streamLease?5000:positionReview?7600:headlineReplay?HEADLINE_REPLAY_TIMEOUT_MS+3000:JSON_TIMEOUT_MS);
    const operationSignal=streaming?request.signal:AbortSignal.any([request.signal,AbortSignal.timeout(timeout)]);
    let body;if(['POST','PUT'].includes(request.method)){body=await readProxyBody(request,streamLease?STREAM_LEASE_MAX_BYTES:route==='/account/portfolio'?1500000:positionReview?4000:headlineReplay?HEADLINE_REPLAY_MAX_BYTES:20000,{signal:operationSignal});headers['Content-Type']='application/json';}
    if(streaming){
      if(!Number.isInteger(streamConnectTimeoutMs)||streamConnectTimeoutMs<1||streamConnectTimeoutMs>connectLimit||!Number.isInteger(streamLifetimeMs)||streamLifetimeMs<1||streamLifetimeMs>lifetimeLimit)throw new RangeError('Invalid stream deadline');
      upstream=new AbortController();connectTimer=setTimeout(()=>upstream.abort(),streamConnectTimeoutMs);
    }
    const result=await fetcher(url,{method:request.method,headers,body,redirect:'error',cache:'no-store',signal:streaming?AbortSignal.any([operationSignal,upstream.signal]):operationSignal});
    const type=result.headers.get('content-type')||'';
    if(/text\/html/i.test(type)){
      upstream?.abort();void result.body?.cancel().catch(()=>{});
      return unavailableResponse(502,'The data service returned a web page instead of data. Try again shortly.');
    }
    const outputHeaders={'Cache-Control':'no-store','Content-Type':result.headers.get('content-type')||'application/json','X-Content-Type-Options':'nosniff',traceparent:trace.traceparent};
    if(result.headers.has('retry-after'))outputHeaders['Retry-After']=result.headers.get('retry-after');
    if(positionReview&&result.headers.has('server-timing'))outputHeaders['Server-Timing']=result.headers.get('server-timing');
    let outputBody;
    if(streaming&&result.ok){
      if(!result.body||!/^text\/event-stream\s*(?:;|$)/i.test(type)){
        upstream.abort();void result.body?.cancel().catch(()=>{});
        return unavailableResponse(502,'The data service did not return an event stream. Try again shortly.');
      }
      clearTimeout(connectTimer);
      outputHeaders['X-Accel-Buffering']='no';
      if(result.headers.get('x-stream-lease-ms')==='45000')outputHeaders['X-Stream-Lease-Ms']='45000';
      outputBody=relayEventStream(result.body,{requestSignal:request.signal,abortUpstream:()=>upstream.abort(),lifetimeMs:streamLifetimeMs,
        onUnexpectedError:()=>onStreamError({route,error_code:'UPSTREAM_STREAM_INTERRUPTED',trace_id:trace.traceId})});
    }else{
      outputBody=await readUpstreamBody(result);
      upstream?.abort();
      if(outputBody&&route!=='/export.xlsx'){
        if(!/application\/(?:[\w.+-]+\+)?json\b/i.test(type))return unavailableResponse(502,'The data service returned an unexpected response. Try again shortly.');
        try{JSON.parse(outputBody.toString('utf8'));}catch{return unavailableResponse(502,'The data service returned incomplete data. Try again shortly.');}
      }
    }
    const output=new Response(outputBody,{status:result.status,headers:outputHeaders});
    if(privateRoute){output.headers.set('Vary','Cookie');for(const cookie of result.headers.getSetCookie())output.headers.append('Set-Cookie',cookie);}
    return output;
  }catch(error){upstream?.abort();return error.status===413?Response.json({error:'Request too large'},{status:413,headers:{'Cache-Control':'no-store'}}):unavailableResponse();}
  finally{clearTimeout(connectTimer);}
}
