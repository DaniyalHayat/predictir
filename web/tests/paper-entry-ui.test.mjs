import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {buildSync} from 'esbuild';
import {randomUUID} from 'node:crypto';
import '../public/dashboard/paper.js';
import {PAPER_STORAGE,initializePaperAccount,updateStoredLedger} from '../ui/paper-state.mjs';
import {openPaperPosition} from '../tools/recruiter-check.mjs';

const engine=globalThis.PredictirPaper;
const {outputFiles}=buildSync({entryPoints:[fileURLToPath(new URL('../ui/Paper.jsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'cjs',jsx:'automatic',
  external:['react','react/jsx-runtime','lucide-react','../lib/paper/risk.ts','./api.mjs','./Journal.jsx','./usePaperLedger.jsx','./PaperCash.jsx','../app/components/analytics-policy.mjs','./paper-state.mjs']});
const now=Date.now();
const market={ticker:'PAPER-UI-FIXTURE',title:'Synthetic manual paper contract',category:'sports',status:'active',close_time:new Date(now+600000).toISOString()};
const book={ticker:market.ticker,as_of:new Date(now).toISOString(),raw:{orderbook_fp:{yes_dollars:[['.35','100']],no_dollars:[['.60','100']]}}};
const event=()=>({preventDefault(){}});

function panel({memory=new Map(),initialBook=book,selectedMarket=market,readBook=async()=>book,engineAvailable=true,storageError='',cashDecrease=0}={}){
  let tree,cursor=0,dirty=false,effects=[],ledger=initializePaperAccount(engine.readLedger(memory.get(PAPER_STORAGE))),currentEngine=engineAvailable?engine:null,recoveries=0;
  if(!memory.has(PAPER_STORAGE)){if(cashDecrease)ledger={...ledger,cash_movements:[{id:'fixture-cash-decrease',action:'decrease',amount:cashDecrease,occurred_at:new Date(now).toISOString()}]};memory.set(PAPER_STORAGE,JSON.stringify(ledger));}
  const slots=[],calls=[],storage={getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value)};
  const same=(a,b)=>Boolean(a&&b&&a.length===b.length&&a.every((value,index)=>Object.is(value,b[index])));
  const hooks={
    useState(initial){const id=cursor++;if(!slots[id])slots[id]={value:typeof initial==='function'?initial():initial};return [slots[id].value,value=>{slots[id].value=typeof value==='function'?value(slots[id].value):value;dirty=true;}];},
    useRef(value){const id=cursor++;return slots[id]??={current:value};},
    useMemo(fn){return fn();},useId:()=> 'paper-fixture',
    useEffect(fn,deps){const id=cursor++;if(!slots[id]||!same(slots[id].deps,deps)){const previous=slots[id];slots[id]={deps};effects.push(()=>{previous?.cleanup?.();slots[id].cleanup=fn();});}},
  };
  const hook=()=>({engine:currentEngine,ledger,bankroll:ledger.starting_balance,storageError,retrying:false,
    adjustCash:async()=>{},retry:async()=>{recoveries++;currentEngine=engine;storageError='';dirty=true;},
    commit:async updater=>{if(storageError)throw new Error('The paper account must be verified before saving.');ledger=updateStoredLedger(engine,storage,updater,ledger);dirty=true;return ledger;},
  });
  const module={exports:{}};
  runInNewContext(outputFiles[0].text,{module,exports:module.exports,Date,Intl,AbortController,AbortSignal,crypto:{randomUUID},
    require(name){
      if(name==='react')return hooks;
      if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props}),Fragment:'fragment'};
      if(name==='lucide-react')return {Download:()=>null};
      if(name==='../lib/paper/risk.ts')return {sizePaperPosition:()=>{throw new Error('Optional model sizing was not requested.');}};
      if(name==='./api.mjs')return {api:async(path,options)=>{calls.push({path,options});return readBook(path,options);},dollars:value=>Number.isFinite(value)?'$'+value.toFixed(2):'—',count:value=>String(value),exportJSON(){}};
      if(name==='./Journal.jsx')return {journalToken:()=> 'fixture'};
      if(name==='./usePaperLedger.jsx')return hook;
      if(name==='./PaperCash.jsx')return ()=>null;
      if(name==='../app/components/analytics-policy.mjs')return {emitAnalytics(){}};
      if(name==='./paper-state.mjs')return {attachEntryContext:value=>value};
      throw new Error('Unexpected Paper dependency: '+name);
    },
  });
  const render=()=>{cursor=0;effects=[];dirty=false;tree=module.exports.default({market:selectedMarket,book:initialBook,forecast:undefined,now,onPortfolio(){}});for(const effect of effects)effect();};
  const flush=async()=>{for(let attempt=0;attempt<12;attempt++){await Promise.resolve();if(dirty)render();}};
  const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props?.children):node===false||node==null?'':String(node);
  function descendants(value){if(Array.isArray(value))return value.flatMap(descendants);if(!value||typeof value!=='object')return [];return [value,...descendants(value.props?.children)];}
  const nodes=(value=tree)=>descendants(value);
  const find=predicate=>nodes().find(predicate);
  render();
  return {memory,calls,flush,text,nodes,find,get ledger(){return ledger;},get recoveries(){return recoveries;},
    form:()=>find(node=>node.type==='form'),button:label=>find(node=>node.type==='button'&&text(node)===label),
  };
}

test('hosted canary opens the actual paper panel by its tab and waits for its current heading',async()=>{
  const app=panel();await app.flush();let opened=false;
  await openPaperPosition({getByRole(role,options){
    assert.equal(options.exact,true);
    if(role==='tab')return {click:async()=>{assert.equal(options.name,'Paper position');opened=true;}};
    assert.equal(role,'heading');
    return {waitFor:async({timeout})=>{
      assert.equal(opened,true);assert.ok(timeout>0);
      assert.ok(app.find(node=>/^h[1-6]$/.test(node.type)&&app.text(node)===options.name),`No actual Paper heading matched ${options.name}`);
    }};
  }});
});

test('manual controls come first and record, reload and close a real paper fill without any model forecast',async()=>{
  const app=panel();await app.flush();
  assert.ok(app.form(),'Manual paper trading must be an explicit form.');
  const buy=app.button('Record paper buy');assert.equal(buy.props.type,'submit');assert.equal(buy.props.disabled,false);
  const optional=app.find(node=>node.type==='details'&&app.text(node).includes('Optional probability and sizing'));
  assert.ok(optional);assert.ok(!optional.props.open);assert.ok(app.nodes().indexOf(buy)<app.nodes().indexOf(optional));
  assert.ok(app.find(node=>node.type==='input'&&node.props.name==='budget'));
  await app.form().props.onSubmit(event());await app.flush();
  assert.equal(app.calls.length,1);assert.equal(app.calls[0].path,'/api/book?ticker=PAPER-UI-FIXTURE&contracts=10');
  assert.equal(app.ledger.positions.length,1);assert.equal(app.ledger.positions[0].remaining_quantity,10);assert.equal(app.ledger.positions[0].remaining_basis,4.17);
  assert.equal(app.ledger.positions[0].entry_probability,undefined);
  const reloaded=panel({memory:app.memory});await reloaded.flush();
  assert.equal(reloaded.ledger.positions[0].remaining_quantity,10);
  await reloaded.button('Close at bids').props.onClick();await reloaded.flush();
  assert.equal(reloaded.ledger.positions[0].remaining_quantity,0);assert.equal(reloaded.ledger.positions[0].remaining_basis,0);assert.equal(reloaded.ledger.positions[0].realized_pnl,-.83);
  assert.deepEqual(reloaded.ledger.trades.map(row=>row.action),['buy','sell']);
  const closed=panel({memory:app.memory});assert.equal(closed.ledger.trades.length,2);assert.equal(closed.ledger.positions[0].remaining_quantity,0);
});

test('missing quote blocks a fill with an explained recovery that can refresh and enable the manual trade',async()=>{
  const app=panel({initialBook:null});await app.flush();
  const buy=app.button('Record paper buy');assert.equal(buy.props.disabled,true);
  const reason=app.find(node=>node.props?.id===buy.props['aria-describedby']);assert.match(app.text(reason),/quote|depth/i);
  assert.ok(app.button('Refresh paper quote'));
  await app.button('Refresh paper quote').props.onClick();await app.flush();
  assert.equal(app.button('Record paper buy').props.disabled,false);assert.equal(app.ledger.positions.length,0);
  await app.form().props.onSubmit(event());await app.flush();assert.equal(app.ledger.positions.length,1);assert.equal(app.calls.length,2);
});

test('a valid refreshed quote recovers from a future-dated parent book and permits a real paper buy',async()=>{
  const tolerated=panel({initialBook:{...book,as_of:new Date(now+5000).toISOString()}});await tolerated.flush();
  assert.equal(tolerated.button('Record paper buy').props.disabled,false);
  const future={...book,as_of:new Date(now+60000).toISOString()},app=panel({initialBook:future});await app.flush();
  assert.equal(app.button('Record paper buy').props.disabled,true);
  const reason=app.find(node=>node.props?.id===app.button('Record paper buy').props['aria-describedby']);
  assert.match(app.text(reason),/future|refresh|90 seconds/i);
  await app.button('Refresh paper quote').props.onClick();await app.flush();
  assert.equal(app.button('Record paper buy').props.disabled,false);
  await app.form().props.onSubmit(event());await app.flush();
  assert.equal(app.ledger.positions.length,1);assert.equal(app.ledger.positions[0].remaining_quantity,10);
  assert.equal(app.ledger.positions[0].quote_as_of,book.as_of);assert.equal(app.recoveries,0);assert.equal(app.calls.length,2);
});

test('each unsafe account, market or book condition explains why manual entry is unavailable',async()=>{
  const cases=[
    [{engineAvailable:false},/paper.*(loading|ready)|engine/i],
    [{storageError:'Your paper account could not be loaded.'},/account.*(loaded|verified|retry)/i],
    [{cashDecrease:20000},/no uncommitted paper cash/i],
    [{selectedMarket:{...market,status:'closed'}},/closed|not open/i],
    [{selectedMarket:{...market,close_time:null}},/confirmed open|close time/i],
    [{initialBook:{...book,ticker:'OTHER'}},/exact contract|matching/i],
    [{initialBook:{...book,as_of:new Date(now-91000).toISOString()}},/90 seconds|refresh|stale/i],
    [{initialBook:{...book,raw:{orderbook_fp:{yes_dollars:[['.9','2']],no_dollars:[['.5','2']]}}}},/crossed/i],
    [{initialBook:{...book,raw:{orderbook_fp:{yes_dollars:[['.35','100']],no_dollars:[]}}}},/asks|depth/i],
  ];
  for(const [options,expected] of cases){const app=panel(options);await app.flush();const buy=app.button('Record paper buy');assert.equal(buy.props.disabled,true,JSON.stringify(options));const reason=app.find(node=>node.props?.id===buy.props['aria-describedby']);assert.match(app.text(reason),expected);assert.equal(app.calls.length,0);}
});

test('a fresh response for a different contract cannot record a trade despite an eligible preview',async()=>{
  const app=panel({readBook:async()=>({...book,ticker:'OTHER'})});await app.flush();
  assert.equal(app.button('Record paper buy').props.disabled,false);
  await app.form().props.onSubmit(event());await app.flush();assert.equal(app.ledger.positions.length,0);
  assert.match(app.text(app.find(node=>node.props?.role==='alert')),/exact contract|matching/i);
});

test('a rejected fresh quote can recover and fill without retrying the paper account',async()=>{
  let reads=0;
  const crossed={...book,raw:{orderbook_fp:{yes_dollars:[['.9','2']],no_dollars:[['.5','2']]}}};
  const app=panel({readBook:async()=>++reads===1?crossed:book});await app.flush();
  assert.equal(app.button('Record paper buy').props.disabled,false);
  await app.form().props.onSubmit(event());await app.flush();
  assert.equal(app.ledger.positions.length,0);assert.equal(app.button('Record paper buy').props.disabled,true);
  assert.match(app.text(app.find(node=>node.props?.role==='alert')),/crossed/i);
  assert.ok(app.button('Refresh paper quote'));assert.equal(app.recoveries,0);
  await app.button('Refresh paper quote').props.onClick();await app.flush();
  assert.equal(app.button('Record paper buy').props.disabled,false);
  await app.form().props.onSubmit(event());await app.flush();
  assert.equal(app.ledger.positions.length,1);assert.equal(app.ledger.positions[0].remaining_quantity,10);
  assert.equal(app.calls.length,3);assert.equal(app.recoveries,0);
});

test('cash is rechecked against the retained account after the fresh quote returns',async()=>{
  const pending=Promise.withResolvers(),app=panel({readBook:()=>pending.promise});await app.flush();
  const recording=app.form().props.onSubmit(event());
  const current=JSON.parse(app.memory.get(PAPER_STORAGE));
  app.memory.set(PAPER_STORAGE,JSON.stringify({...current,cash_movements:[{id:'other-tab-cash',action:'decrease',amount:20000,occurred_at:new Date().toISOString()}]}));
  pending.resolve(book);await recording;await app.flush();
  assert.equal(JSON.parse(app.memory.get(PAPER_STORAGE)).positions.length,0);assert.match(app.text(app.find(node=>node.props?.role==='alert')),/uncommitted.*cash/i);
});

test('a contract closing while the fresh quote is pending cannot receive a paper entry',async()=>{
  const pending=Promise.withResolvers(),selectedMarket={...market},app=panel({selectedMarket,readBook:()=>pending.promise});await app.flush();
  const recording=app.form().props.onSubmit(event());selectedMarket.close_time=new Date(Date.now()-1).toISOString();
  pending.resolve(book);await recording;await app.flush();
  assert.equal(app.ledger.positions.length,0);assert.match(app.text(app.find(node=>node.props?.role==='alert')),/closed before/i);
});

test('submitting twice while quotes are pending records only one paper fill',async()=>{
  const pending=Promise.withResolvers(),app=panel({readBook:()=>pending.promise});await app.flush();
  const recording=app.form().props.onSubmit(event());await app.form().props.onSubmit(event());
  assert.equal(app.calls.length,1);pending.resolve(book);await recording;await app.flush();
  assert.equal(app.ledger.positions.length,1);assert.equal(app.ledger.trades.length,1);
});
