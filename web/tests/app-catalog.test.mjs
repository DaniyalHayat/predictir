import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'esbuild';
import {DataResponseError} from '../lib/transport.mjs';

const source=await readFile(new URL('../ui/App.jsx',import.meta.url),'utf8');
const {code}=transformSync(source,{loader:'jsx',format:'cjs',jsx:'automatic'});
const selectionCode=transformSync(await readFile(new URL('../ui/selection.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs'}).code;
const selectionModule={exports:{}};
runInNewContext(selectionCode,{module:selectionModule,exports:selectionModule.exports});
const rows=[{ticker:'FIXTURE-A',title:'Synthetic first contract'},{ticker:'FIXTURE-B',title:'Synthetic second contract'}];
const limited=delay=>new DataResponseError('Predictir HTTP 429',{status:429,retryAfterMs:delay});

function workspace(readCatalog){
  let cursor=0,dirty=false,tree,time=1000000,nextTimer=0,effects=[];
  const slots=[],timers=new Map(),calls=[];
  const same=(left,right)=>Boolean(left&&right&&left.length===right.length&&left.every((value,index)=>Object.is(value,right[index])));
  const hooks={memo:fn=>fn,
    useState(initial){const id=cursor++;if(!slots[id])slots[id]={value:typeof initial==='function'?initial():initial};return [slots[id].value,value=>{const next=typeof value==='function'?value(slots[id].value):value;if(!Object.is(next,slots[id].value)){slots[id].value=next;dirty=true;}}];},
    useReducer(reducer,initial){const [value,set]=hooks.useState(initial);return [value,action=>set(current=>reducer(current,action))];},
    useRef(initial){const id=cursor++;return slots[id]??={current:initial};},
    useMemo(fn,deps){const id=cursor++;if(!slots[id]||!same(slots[id].deps,deps))slots[id]={deps,value:fn()};return slots[id].value;},
    useCallback(fn,deps){return hooks.useMemo(()=>fn,deps);},
    useEffect(fn,deps){const id=cursor++,previous=slots[id];if(!previous||!same(previous.deps,deps)){slots[id]={deps,cleanup:previous?.cleanup};effects.push(()=>{slots[id].cleanup?.();slots[id].cleanup=fn();});}},
  };
  const preferences={theme:'graphite',model:'validated',layout:'full',density:'comfortable'};
  const document=Object.assign(new EventTarget(),{hidden:false,documentElement:{dataset:{}},querySelector:()=>null});
  const window=Object.assign(new EventTarget(),{location:{search:'',href:'https://example.test/'},history:{state:null,pushState(){}}});
  const schedule=(fn,delay,interval)=>{const id=++nextTimer;timers.set(id,{fn,delay,interval,at:time+delay});return id;};
  class Clock extends Date{constructor(...args){super(...(args.length?args:[time]));}static now(){return time;}}
  const api=async(path,options={})=>{calls.push({path,options});if(path.startsWith('/api/workspace/markets?'))return readCatalog(path,options);if(path.startsWith('/api/workspace/context?'))return {market:rows.find(row=>path.endsWith(row.ticker))};return path.startsWith('/api/workspace/research')?{ticker:'FIXTURE-A'}:{};};
  const module={exports:{}},defaultExport=value=>({__esModule:true,default:value});
  runInNewContext(code,{module,exports:module.exports,window,document,URL,URLSearchParams,AbortController,AbortSignal,Date:Clock,Intl,
    localStorage:{getItem:()=>null,setItem(){}},requestAnimationFrame:()=>{},
    setInterval:(fn,delay)=>schedule(fn,delay,true),clearInterval:id=>timers.delete(id),
    setTimeout:(fn,delay)=>schedule(fn,delay,false),clearTimeout:id=>timers.delete(id),
    require(name){
      if(name==='react')return hooks;
      if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props}),Fragment:'fragment'};
      if(name==='next/dynamic')return defaultExport(()=>()=>null);
      if(name==='lucide-react')return new Proxy({},{get:(_target,key)=>String(key)});
      if(name==='./api.mjs')return {api,openEventStream:()=>({close(){},addEventListener(){}}),cents:()=>'',count:()=>'',dollars:()=>'',percent:()=>'',dateLabel:()=>''};
      if(name==='./selection')return selectionModule.exports;
      if(name==='./preferences')return {DEFAULT_PREFERENCES:preferences,appearance:()=>preferences};
      if(name==='./useAccount.jsx')return defaultExport(()=>({watchlist:[],status:'ready'}));
      if(name==='./usePaperLedger.jsx')return defaultExport(()=>({ledger:null}));
      if(name==='./usePositionReviews.jsx')return defaultExport(()=>({alerts:[]}));
      if(name==='./useOpinions.jsx')return defaultExport(()=>({}));
      if(name==='./screen-freshness')return {researchScreenOpinion:()=>null};
      if(name==='./contract-tabs')return {CONTRACT_TABS:[]};
      if(name==='./research-state')return {researchRefreshDelay:()=>60000};
      if(name==='./storage-migration.mjs')return {migratePredictirStorage(){}};
      return defaultExport(()=>null);
    },
  });
  const render=()=>{cursor=0;effects=[];dirty=false;tree=module.exports.default({});for(const effect of effects)effect();};
  const flush=async()=>{for(let count=0;count<12;count++){await Promise.resolve();if(dirty)render();}};
  function find(predicate,value=tree){
    const walk=node=>{if(Array.isArray(node)){for(const child of node){const found=walk(child);if(found)return found;}}else if(node&&typeof node==='object'){if(predicate(node))return node;return walk(node.props?.children);}return null;};
    return walk(value);
  }
  const text=value=>Array.isArray(value)?value.map(text).join(''):value&&typeof value==='object'?text(value.props?.children):value===null||value===undefined||value===false?'':String(value);
  render();
  return {calls,flush,find,text,document,
    catalogCalls:()=>calls.filter(call=>call.path.startsWith('/api/workspace/markets?')),
    alert:()=>find(node=>node.props?.role==='alert'),
    retry:()=>find(node=>node.type==='button'&&text(node)==='Try again'),
    async advance(milliseconds){const target=time+milliseconds;for(;;){const next=[...timers].filter(([,timer])=>timer.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;const [id,timer]=next;time=timer.at;if(timer.interval)timer.at+=timer.delay;else timers.delete(id);timer.fn();await flush();}time=target;await flush();},
    close(){for(const slot of slots)slot?.cleanup?.();timers.clear();},
  };
}

test('catalog rate limits show the remaining wait and gate manual, visibility and periodic reads until its deadline',async t=>{
  let attempts=0;
  const app=workspace(async()=>{if(++attempts===1)throw limited(60000);return {markets:rows};});t.after(()=>app.close());
  await app.flush();
  assert.match(app.text(app.alert()),/60 seconds/);assert.equal(app.retry().props.disabled,true);
  app.retry().props.onClick();app.document.dispatchEvent(new Event('visibilitychange'));await app.flush();
  assert.equal(app.catalogCalls().length,1);
  await app.advance(30000);assert.match(app.text(app.alert()),/30 seconds/);assert.equal(app.catalogCalls().length,1);
  const sources=app.find(node=>node.type==='button'&&node.props?.['aria-label']==='Data sources');sources.props.onClick();await app.flush();
  assert.ok(app.calls.some(call=>call.path==='/api/workspace/sources'));assert.ok(app.calls.some(call=>call.path==='/api/workspace/attribution'));
  await app.advance(29999);assert.equal(app.catalogCalls().length,1);
  app.retry().props.onClick();await app.flush();assert.equal(app.catalogCalls().length,1);
  await app.advance(1);assert.equal(app.catalogCalls().length,2);assert.equal(app.alert(),null);
  assert.ok(app.find(node=>node.props?.row?.ticker==='FIXTURE-A'));
});

test('catalog limits without a valid wait retain an immediate manual recovery instead of inventing a pause',async t=>{
  for(const delay of [0,-1,NaN,Infinity,undefined,'1000']){
    let attempts=0;const app=workspace(async()=>{if(++attempts===1)throw limited(delay);return {markets:rows};});t.after(()=>app.close());
    await app.flush();assert.doesNotMatch(app.text(app.alert()),/seconds/);assert.ok(!app.retry().props.disabled);
    app.retry().props.onClick();await app.flush();assert.equal(app.catalogCalls().length,2);assert.equal(app.alert(),null);app.close();
  }
});

test('changing category cannot bypass a reported catalog wait',async t=>{
  let attempts=0;const app=workspace(async()=>{if(++attempts===1)throw limited(60000);return {markets:rows};});t.after(()=>app.close());
  await app.flush();app.find(node=>node.type==='button'&&node.props?.['aria-label']==='Sports').props.onClick();await app.flush();
  assert.equal(app.catalogCalls().length,1);assert.match(app.text(app.alert()),/60 seconds/);
  await app.advance(60000);assert.equal(app.catalogCalls().length,2);assert.equal(app.catalogCalls()[1].path,'/api/workspace/markets?category=sports');assert.equal(app.alert(),null);
});

test('a periodic catalog limit retains real rows while all catalog refresh controls honor its new deadline',async t=>{
  let attempts=0;const app=workspace(async()=>{if(++attempts===2)throw limited(90000);return {markets:rows};});t.after(()=>app.close());
  await app.flush();await app.advance(30000);
  assert.equal(app.catalogCalls().length,2);assert.match(app.text(app.alert()),/90 seconds/);
  assert.ok(app.find(node=>node.props?.row?.ticker==='FIXTURE-A'));
  app.find(node=>node.type==='button'&&node.props?.['aria-label']==='Shuffle markets').props.onClick();
  app.document.dispatchEvent(new Event('visibilitychange'));await app.flush();assert.equal(app.catalogCalls().length,2);
  await app.advance(89999);assert.equal(app.catalogCalls().length,2);
  await app.advance(1);assert.equal(app.catalogCalls().length,3);assert.equal(app.alert(),null);
});

test('a cancelled category response cannot add a stale rate-limit pause to the replacement catalog',async t=>{
  const pending=Promise.withResolvers();
  const app=workspace(path=>path.endsWith('discover')?pending.promise:Promise.resolve({markets:rows}));t.after(()=>app.close());
  await app.flush();app.find(node=>node.type==='button'&&node.props?.['aria-label']==='Sports').props.onClick();await app.flush();
  assert.equal(app.catalogCalls()[0].options.signal.aborted,true);
  pending.reject(limited(60000));await app.flush();assert.equal(app.alert(),null);
  assert.ok(app.find(node=>node.props?.row?.ticker==='FIXTURE-A'));
});

test('a manual refresh abandoned by explicit contract selection cannot add a late catalog pause',async t=>{
  const pending=Promise.withResolvers();let attempts=0;
  const app=workspace(()=>++attempts===1?Promise.resolve({markets:rows}):pending.promise);t.after(()=>app.close());
  await app.flush();app.find(node=>node.type==='button'&&node.props?.['aria-label']==='Shuffle markets').props.onClick();await app.flush();
  assert.equal(app.catalogCalls().length,2);
  app.find(node=>node.props?.row?.ticker==='FIXTURE-B').props.onSelect(rows[1]);await app.flush();
  pending.reject(limited(60000));await app.flush();assert.equal(app.alert(),null);
  assert.equal(app.find(node=>node.type==='button'&&node.props?.['aria-label']==='Shuffle markets').props.disabled,false);
});
