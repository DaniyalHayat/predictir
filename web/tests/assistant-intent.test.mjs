import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'esbuild';
import {assistantContext,assistantPayload} from '../lib/workspace/assistant-context.mjs';
import {retryAfterMilliseconds} from '../lib/transport.mjs';

const {code}=transformSync(await readFile(new URL('../ui/Assistant.tsx',import.meta.url),'utf8'),{loader:'tsx',format:'cjs',jsx:'automatic'});

async function panel(model,detail='full'){
  let cursor=0,tree;const values=[],effects=[],timers=new Map(),requests=[],cleanups=[];
  const hooks={useState:initial=>{const id=cursor++;if(!(id in values))values[id]=initial;return [values[id],value=>{values[id]=typeof value==='function'?value(values[id]):value;}];},
    useRef:initial=>{const id=cursor++;return values[id]??={current:initial};},useEffect:effect=>effects.push(effect)};
  const module={exports:{}},component=()=>null;
  runInNewContext(code,{module,exports:module.exports,TextEncoder,TextDecoder,AbortController,AbortSignal,DOMException,performance,
    window:{matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}})},
    setTimeout:callback=>{const id=timers.size+1;timers.set(id,callback);return id;},clearTimeout:id=>timers.delete(id),
    fetch:async(_path,options)=>{requests.push(JSON.parse(options.body));return new Response('Verified fixture explanation.',{headers:{'Content-Type':'text/plain','X-Research-Model':model}});},
    require(name){
      if(name==='react')return hooks;
      if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
      if(name==='next/dynamic')return {__esModule:true,default:()=>component};
      if(name==='lucide-react')return new Proxy({},{get:()=>component});
      if(name==='./api.mjs')return {cents:()=>'',dateLabel:()=>'',percent:()=>''};
      if(name==='./selection')return {contractTitle:market=>market.title};
      if(name==='./Modal')return {usePanelFocus(){}};
      if(name==='../lib/workspace/assistant-context.mjs')return {assistantPayload};
      if(name==='../lib/transport.mjs')return {retryAfterMilliseconds};
      if(name==='./AssistantAnswer')return {Answer:component};
      if(name.endsWith('.css'))return {};
      throw new Error('Unexpected assistant dependency: '+name);
    },
  });
  const props={market:{ticker:'FIXTURE-A',title:'Synthetic selected contract'},launch:assistantContext('analysis','FIXTURE-A',{detail}),onClose(){},generativeFollowUps:true};
  const render=()=>{cursor=0;tree=module.exports.default(props);};
  const walk=(predicate,value)=>{if(Array.isArray(value)){for(const row of value){const found=walk(predicate,row);if(found)return found;}}else if(value&&typeof value==='object'){if(predicate(value))return value;return walk(predicate,value.props?.children);}return null;};
  render();for(const effect of effects){const cleanup=effect();if(cleanup)cleanups.push(cleanup);}
  const automatic=[...timers.values()][0];assert.ok(automatic);await automatic();render();
  return {requests,find:predicate=>walk(predicate,tree),
    async ask(){this.find(node=>node.type==='textarea').props.onChange({target:{value:'Explain the specific deadline.'}});render();this.find(node=>node.type==='form').props.onSubmit({preventDefault(){}});for(let i=0;i<12;i++)await Promise.resolve();render();},
    close(){for(const cleanup of cleanups)cleanup();timers.clear();},
  };
}

test('the actual Summary and full Analysis Assistant ask for generated output and retain scope on a typed follow-up',async t=>{
  for(const detail of ['brief','full']){
    const app=await panel('google/gemini-2.5-flash-lite',detail);t.after(()=>app.close());
    assert.equal(app.requests[0].answer,'generated');assert.equal(app.requests[0].panel,'analysis');assert.equal(app.requests[0].detail,'full');
    await app.ask();assert.equal(app.requests.length,2);assert.equal(app.requests[1].answer,'generated');assert.equal(app.requests[1].ticker,'FIXTURE-A');assert.equal(app.requests[1].panel,'analysis');
    assert.ok(app.find(node=>node.type==='p'&&node.props?.children==='AI explanation · sourced research'));app.close();
  }
});

test('the actual Assistant distinguishes generated prose, deterministic output and AI evidence ranking using the server provenance',async t=>{
  for(const [mode,label] of [['azure-generated','AI explanation · sourced research'],['azure-deterministic','Verified source explanation'],['deterministic-research-readback','Verified source explanation'],['azure-foundry','Source explanation · AI-ranked evidence']]){
    const app=await panel(mode);t.after(()=>app.close());assert.ok(app.find(node=>node.type==='p'&&node.props?.children===label),mode);app.close();
  }
});
