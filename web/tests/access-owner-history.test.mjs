import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'esbuild';

const source=await readFile(new URL('../app/access/manage/OwnerAccess.tsx',import.meta.url),'utf8');
const {code}=transformSync(source,{loader:'tsx',format:'cjs',jsx:'automatic'});

function ownerPage(){
  const effects=[],cleanups=[];
  const page={style:{visibility:''}};
  const document=Object.assign(new EventTarget(),{visibilityState:'visible',documentElement:page});
  let reloads=0;
  const window=Object.assign(new EventTarget(),{location:{search:'',reload(){reloads++;}}});
  const hooks={useState:value=>[value,()=>{}],useRef:value=>({current:value}),useEffect:effect=>effects.push(effect)};
  const module={exports:{}};
  runInNewContext(code,{
    module,exports:module.exports,window,document,navigator:{},URLSearchParams,AbortSignal,
    sessionStorage:{getItem:()=>null},fetch:async()=>new Response(null,{status:401}),
    require(name){
      if(name==='react')return hooks;
      if(name==='react/jsx-runtime')return {jsx:()=>null,jsxs:()=>null};
      if(name==='./ApprovalBanner')return {default:()=>null};
      if(name==='./owner.module.css')return {default:{}};
      throw new Error('Unexpected owner-page dependency: '+name);
    },
  });
  module.exports.default({});
  for(const effect of effects){const cleanup=effect();if(cleanup)cleanups.push(cleanup);}
  return {
    page,get reloads(){return reloads;},
    fire(type,persisted){window.dispatchEvent(Object.assign(new Event(type),{persisted}));},
    cleanup(){for(const cleanup of cleanups)cleanup();},
  };
}

test('a cached owner queue is hidden before saving its history snapshot and reloads on restoration',()=>{
  const owner=ownerPage();
  owner.fire('pagehide',true);
  assert.equal(owner.page.style.visibility,'hidden');
  owner.fire('pageshow',true);
  assert.equal(owner.page.style.visibility,'hidden');
  assert.equal(owner.reloads,1);
  owner.cleanup();
  assert.equal(owner.page.style.visibility,'');
});

test('ordinary owner navigation stays visible and unmount removes history listeners',()=>{
  const owner=ownerPage();
  owner.fire('pagehide',false);
  owner.fire('pageshow',false);
  assert.equal(owner.page.style.visibility,'');
  assert.equal(owner.reloads,0);
  owner.cleanup();
  owner.fire('pagehide',true);
  owner.fire('pageshow',true);
  assert.equal(owner.page.style.visibility,'');
  assert.equal(owner.reloads,0);
});
