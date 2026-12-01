import {contentSecurityPolicy} from './lib/security-policy.mjs';
import {fileURLToPath} from 'node:url';
const policy=contentSecurityPolicy({development:process.env.NODE_ENV==='development'});
export default {output:'standalone',poweredByHeader:false,
  ...(process.env.PREDICTIR_HOSTING==='cloudflare'?{webpack(config){
    config.resolve.alias={...config.resolve.alias,
      [fileURLToPath(new URL('./app/api/[...path]/local-node.mjs',import.meta.url))]:fileURLToPath(new URL('./lib/cloudflare/no-local-api.mjs',import.meta.url))};
    return config;
  }}:{}),
  experimental:{cpus:1,...(process.env.PREDICTIR_SEPARATE_TYPECHECK==='1'?{webpackMemoryOptimizations:true}:{})},
  typescript:{ignoreBuildErrors:process.env.PREDICTIR_SEPARATE_TYPECHECK==='1'},
  async redirects(){return ['/dashboard','/dashboard/index.html'].map(source=>({source,destination:'/',permanent:false}));},
  async headers(){return [{source:'/:path*',headers:[
  ...(process.env.PREDICTIR_HOSTING==='cloudflare'?[]:[{key:'Content-Security-Policy',value:policy}]),{key:'X-Content-Type-Options',value:'nosniff'},
  {key:'Referrer-Policy',value:'no-referrer'},{key:'X-Frame-Options',value:'DENY'},
  {key:'X-Robots-Tag',value:'noindex, nofollow, noarchive, nosnippet, noimageindex'},
  {key:'Strict-Transport-Security',value:'max-age=31536000; includeSubDomains'},
  {key:'Cross-Origin-Opener-Policy',value:'same-origin'},
  {key:'Permissions-Policy',value:'camera=(), microphone=(), geolocation=()'}]}];}};
