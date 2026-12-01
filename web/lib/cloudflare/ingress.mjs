import {isIP} from 'node:net';
import {isCountryAllowed} from '../workspace/geo.mjs';

const COUNTRY='x-predictir-cloudflare-country',IP='x-predictir-cloudflare-ip';
const validCountry=value=>isCountryAllowed(value)&&value!=='XX';

export function cloudflareConfigured(env){
  try{
    const origin=new URL(env.APP_ORIGIN),backend=new URL(env.MARKET_BACKEND_URL);
    return env.PREDICTIR_HOSTING==='cloudflare'&&env.PREDICTIR_SHARE_ACCESS==='1'&&/^[a-f0-9]{64}$/.test(env.PREDICTIR_SHARE_TOKEN_HASH||'')&&
      typeof env.MARKET_EDGE_SECRET==='string'&&env.MARKET_EDGE_SECRET.length>=32&&
      origin.protocol==='https:'&&origin.origin===env.APP_ORIGIN&&!origin.username&&!origin.password&&
      backend.protocol==='https:'&&!backend.username&&!backend.password;
  }catch{return false;}
}

export function cloudflareIngressRequest(request){
  const headers=new Headers(request.headers);
  headers.delete(COUNTRY);headers.delete(IP);
  for(const name of [...headers.keys()])if(name.startsWith('x-vercel-'))headers.delete(name);
  const country=request.cf?.country,ip=request.headers.get('cf-connecting-ip');
  if(validCountry(country)&&isIP(ip||'')){
    headers.set(COUNTRY,country);headers.set(IP,ip);
  }
  return new Request(request,{headers});
}

export function cloudflareAccess(headers){
  const country=headers.get(COUNTRY),ip=headers.get(IP);
  return validCountry(country)&&isIP(ip||'')?{status:200,country,ip}:{status:403};
}
