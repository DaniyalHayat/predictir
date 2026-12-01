import handler from './.open-next/worker.js';
import {cloudflareConfigured,cloudflareIngressRequest} from './lib/cloudflare/ingress.mjs';
import {installCloudflareFetchGuard} from './lib/cloudflare/fetch.mjs';

installCloudflareFetchGuard();

export default {
  fetch(request,env,context){
    if(!cloudflareConfigured(env))return Response.json({error:'Private deployment configuration is incomplete.'},{status:503,headers:{'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'}});
    return handler.fetch(cloudflareIngressRequest(request),env,context);
  },
};
