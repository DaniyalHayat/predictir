import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'esbuild';
import '../public/dashboard/paper.js';
import * as paperState from '../ui/paper-state.mjs';
import {readVerifiedPaperLedger} from '../ui/paper-session.mjs';

const engine=globalThis.PredictirPaper;
const {code}=transformSync(await readFile(new URL('../ui/usePaperLedger.jsx',import.meta.url),'utf8'),{format:'cjs',loader:'jsx'});
const book={ticker:'LEDGER-UI-FIXTURE',as_of:new Date().toISOString(),raw:{orderbook_fp:{yes_dollars:[['.35','100']],no_dollars:[['.60','100']]}}};

function ledgerHook({sessionError=null,writeError=null,readError=null}={}){
  const initial=paperState.initializePaperAccount(engine.emptyLedger()),memory=new Map([[paperState.PAPER_STORAGE,JSON.stringify(initial)]]),states=[];
  let index=0,saves=0,checks=0;
  const module={exports:{}};
  runInNewContext(code,{module,exports:module.exports,Event,window:new EventTarget(),navigator:{},crypto:globalThis.crypto,
    localStorage:{getItem:key=>{if(readError)throw readError;return memory.get(key)??null;},setItem:(key,value)=>{if(writeError)throw writeError;memory.set(key,value);}},
    require(name){
      if(name==='react')return {useState(value){const id=index++;if(!(id in states))states[id]=id===0?engine:id===1?initial:typeof value==='function'?value():value;return [states[id],next=>{states[id]=typeof next==='function'?next(states[id]):next;}];},useRef:value=>({current:value}),useEffect(){}};
      if(name==='./paper-state.mjs')return paperState;
      if(name==='./paper-session.mjs')return {readVerifiedPaperLedger};
      if(name==='./useAccount.jsx')return {assertPaperSession(){checks++;if(sessionError)throw sessionError;},loadAccountSession:async()=>({kind:'guest'}),queueOwnerSave(){saves++;}};
      throw new Error('Unexpected ledger dependency: '+name);
    },
  });
  const render=()=>{index=0;return module.exports.default();};
  return {render,memory,get saves(){return saves;},get checks(){return checks;}};
}

test('a refused quote does not poison the paper account and the next valid trade persists',async()=>{
  const account=ledgerHook(),crossed={...book,raw:{orderbook_fp:{yes_dollars:[['.80','100']],no_dollars:[['.60','100']]}}};
  await assert.rejects(account.render().commit(current=>engine.applyOpen(current,engine.estimate(crossed,book.ticker,'yes','buy',1),{id:'rejected'})),/Crossed public book/);
  assert.equal(account.render().storageError,'');assert.equal(account.saves,0);
  await account.render().commit(current=>engine.applyOpen(current,engine.estimate(book,book.ticker,'yes','buy',1),{id:'accepted'}));
  const retained=engine.readLedger(account.memory.get(paperState.PAPER_STORAGE));
  assert.equal(retained.positions.length,1);assert.equal(retained.positions[0].id,'accepted');assert.equal(account.saves,1);assert.equal(account.checks,2);
});

test('session, retained-read and persistence failures still block successful execution and surface account recovery',async()=>{
  for(const options of [{sessionError:new Error('Session changed')},{readError:new Error('Stored ledger inaccessible')},{writeError:new Error('Storage quota exceeded')}]){
    const account=ledgerHook(options),before=account.memory.get(paperState.PAPER_STORAGE);
    await assert.rejects(account.render().commit(current=>engine.applyOpen(current,engine.estimate(book,book.ticker,'yes','buy',1),{id:'blocked'})));
    assert.match(account.render().storageError,/could not be saved/);assert.equal(account.saves,0);assert.equal(account.memory.get(paperState.PAPER_STORAGE),before);
  }
});
