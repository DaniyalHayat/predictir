const installed=Symbol.for('predictir.cloudflare.fetch.guard.v1');

export function cloudflareFetch(fetcher){
  if(typeof fetcher!=='function')throw new TypeError('Cloudflare fetch is unavailable.');
  return async function guardedCloudflareFetch(input,init){
    const policy=init?.redirect===undefined?(typeof input==='object'?input?.redirect:undefined):init.redirect;
    const response=await fetcher(input,policy==='error'?{...init,redirect:'manual'}:init);
    if(policy==='error'&&response.status>=300&&response.status<400){
      try{void Promise.resolve(response.body?.cancel()).catch(()=>{});}catch{}
      throw new TypeError('Redirects are not allowed for this request.');
    }
    return response;
  };
}

export function installCloudflareFetchGuard(surface=globalThis){
  if(typeof surface.fetch!=='function')throw new TypeError('Cloudflare fetch is unavailable.');
  if(surface.fetch[installed])return surface.fetch;
  const guarded=cloudflareFetch(surface.fetch.bind(surface));
  Object.defineProperty(guarded,installed,{value:true});
  surface.fetch=guarded;
  return guarded;
}
