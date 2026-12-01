import {proxyBackend} from '../../../lib/workspace/proxy.mjs';
import * as local from './local-node.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 800;

async function dispatch(method,request,context){
  if(!context.privateRuntime){
    const {path}=await context.params;
    const proxied=await proxyBackend(request,path);
    if(proxied)return proxied;
  }
  return local[method](request,context);
}

export async function GET(request,context){return dispatch('GET',request,context);}
export async function POST(request,context){return dispatch('POST',request,context);}
export async function PUT(request,context){return dispatch('PUT',request,context);}
