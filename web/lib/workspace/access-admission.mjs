import {isIP} from 'node:net';
import {isCountryAllowed} from './geo.mjs';

export const ACCESS_ADMISSION_INTERNAL_PATH='/api/internal/access-admission';
export const validAccessAdmissionKind=kind=>kind==='owner-sign-in'||kind==='failed-share';

export function configuredCloudflareOrigin(value=process.env.CLOUDFLARE_APP_ORIGIN){
  if(value==null||value==='')return null;
  try{
    const parsed=new URL(value);
    if(parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&parsed.origin===value)return value;
  }catch{}
  throw new RangeError('Cloudflare application origin must be an exact HTTPS origin');
}

export async function sharedAccessAdmission(kind,regional,{env=process.env,fetcher=fetch,signal}={}){
  const unavailable={allowed:false,status:503};
  if(!validAccessAdmissionKind(kind)||regional?.status!==200||!isIP(regional.ip||'')||!isCountryAllowed(regional.country)||
    typeof env.MARKET_EDGE_SECRET!=='string'||env.MARKET_EDGE_SECRET.length<32||signal?.aborted)return unavailable;
  let url;
  try{
    const backend=new URL(env.MARKET_BACKEND_URL);
    if(backend.username||backend.password||backend.protocol!=='https:'&&
      !(env.NODE_ENV!=='production'&&backend.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(backend.hostname)))return unavailable;
    url=new URL(ACCESS_ADMISSION_INTERNAL_PATH,backend);
  }catch{return unavailable;}
  const deadline=AbortSignal.timeout(5000),operationSignal=signal?AbortSignal.any([signal,deadline]):deadline;
  try{
    const response=await fetcher(url,{method:'POST',cache:'no-store',redirect:'error',signal:operationSignal,
      headers:{'Content-Type':'application/json','X-Market-Edge-Secret':env.MARKET_EDGE_SECRET,
        'X-Market-Country':regional.country,'X-Market-Client-IP':regional.ip},body:JSON.stringify({kind})});
    if(![200,429].includes(response.status)||response.headers.get('content-type')?.split(';',1)[0].toLowerCase()!=='application/json'||
      Number(response.headers.get('content-length'))>256){void response.body?.cancel().catch(()=>{});return unavailable;}
    const reader=response.body?.getReader(),parts=[];let size=0;
    const cancel=()=>{void reader?.cancel().catch(()=>{});};
    operationSignal.addEventListener('abort',cancel,{once:true});
    try{
      operationSignal.throwIfAborted();
      if(reader)while(true){
        const {value,done}=await reader.read();operationSignal.throwIfAborted();if(done)break;
        size+=value.byteLength;if(size>256){cancel();return unavailable;}parts.push(value);
      }
    }finally{operationSignal.removeEventListener('abort',cancel);reader?.releaseLock();}
    const value=JSON.parse(Buffer.concat(parts,size).toString('utf8'));
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==1||
      value.allowed!==(response.status===200))return unavailable;
    if(value.allowed)return {allowed:true,status:200};
    const retry=Number(response.headers.get('retry-after'));
    return {allowed:false,status:429,retryAfterSeconds:Number.isSafeInteger(retry)&&retry>=1&&retry<=60?retry:60};
  }catch{return unavailable;}
}
