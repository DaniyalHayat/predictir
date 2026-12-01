'use client';
import {useEffect,useId,useMemo,useRef,useState} from 'react';
import {Download} from 'lucide-react';
import {sizePaperPosition} from '../lib/paper/risk.ts';
import {api,dollars,count,exportJSON} from './api.mjs';
import {journalToken} from './Journal.jsx';
import {paperCapital} from './paper-capital.mjs';
import usePaperLedger from './usePaperLedger.jsx';
import PaperCash from './PaperCash.jsx';
import {emitAnalytics} from '../app/components/analytics-policy.mjs';
import {attachEntryContext} from './paper-state.mjs';
import {paperEntryPreview} from './paper-entry.mjs';
export default function Paper({market,book,forecast,fees,now=Date.now(),preset,onPortfolio,assistantAction}) {
  const {engine,ledger,bankroll,adjustCash,commit,storageError,retry,retrying}=usePaperLedger();
  const [budget,setBudget]=useState(25),
    [low,setLow]=useState(''),[point,setPoint]=useState(''),[high,setHigh]=useState(''),[side,setSide]=useState('yes'),[quantity,setQuantity]=useState(10),
    [message,setMessage]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[scenarioSource,setScenarioSource]=useState('subjective'),
    [scenarioModel,setScenarioModel]=useState(null),[scenarioAsOf,setScenarioAsOf]=useState(null),[refreshedBook,setRefreshedBook]=useState(null),[refreshing,setRefreshing]=useState(false);
  const formId=useId(),quoteRequest=useRef(null);
  const acting=useRef(false),verifiedFee=Number.isFinite(fees?.coefficient)&&fees.coefficient>=0&&fees.coefficient<=1;
  const coefficient=verifiedFee?fees.coefficient:.07;
  const closed=['closed','settled','finalized'].includes(market.status)||Date.parse(market.close_time)<=now;
  const canEnter=['active','open'].includes(market.status)&&Number.isFinite(Date.parse(market.close_time))&&Date.parse(market.close_time)>now;
  const entered=[low,point,high].map(value=>value===''?NaN:Number(value)/100);
  const validForecast=entered.every(Number.isFinite)&&0<=entered[0]&&entered[0]<=entered[1]&&entered[1]<=entered[2]&&entered[2]<=1;
  const capital=useMemo(()=>{try{return paperCapital(ledger,Number(bankroll));}catch{return null;}},[ledger,bankroll]);
  const currentBook=[refreshedBook,book].filter(value=>value?.ticker===market.ticker&&Number.isFinite(Date.parse(value.as_of))&&Date.parse(value.as_of)<=now+5000)
    .sort((left,right)=>Date.parse(right.as_of)-Date.parse(left.as_of))[0]||book;
  const entry=useMemo(()=>paperEntryPreview({engine,ledger,bankroll,storageError,market,book:currentBook,side,quantity,budget,coefficient,now}),
    [engine,ledger,bankroll,storageError,market,currentBook,side,quantity,budget,coefficient,now]);
  useEffect(()=>()=>quoteRequest.current?.abort(),[]);
  useEffect(()=>{if(preset?.ticker!==market.ticker)return;if(['yes','no'].includes(preset.side))setSide(preset.side);if(preset.quantity>0)setQuantity(preset.quantity);if(preset.budget>0)setBudget(preset.budget);
    if(Number.isFinite(preset.probability)&&Array.isArray(preset.interval)){setLow((preset.interval[0]*100).toFixed(2));setPoint((preset.probability*100).toFixed(2));setHigh((preset.interval[1]*100).toFixed(2));setScenarioSource(preset.source||'model_scenario');setScenarioModel(preset.model);setScenarioAsOf(preset.as_of);}},[preset,market.ticker]);
  const sizing=useMemo(()=>{
    if(!currentBook||[low,point,high].some(v=>v===''))return null;
    if(closed)return {error:'This contract has closed. A new paper entry cannot be recorded.'};
    if(!canEnter)return {error:'The contract must be confirmed open with a future close time.'};
    if(!capital||capital.available<=0)return {error:'No uncommitted simulated cash is available for another entry.'};
    const a=Number(low)/100,b=Number(high)/100,p=Number(point)/100;if(!Number.isFinite(p)||p<a||p>b)return {error:'The probability must be inside the range'};
    try{return sizePaperPosition({ticker:market.ticker,quoteTicker:currentBook.ticker,asOf:currentBook.as_of,bankroll:capital.available,budget:Math.min(Number(budget),capital.available),
      probabilityLow:side==='yes'?a:1-b,probabilityHigh:side==='yes'?b:1-a,riskFraction:.99,feeCoefficient:coefficient,
      levels:(currentBook.raw?.orderbook_fp?.[side==='yes'?'no_dollars':'yes_dollars']||[]).map(([p,q])=>({price:1-Number(p),quantity:Number(q)}))},now);}
    catch(e){return {error:e.message};}
  },[currentBook,low,point,high,capital,budget,side,market.ticker,coefficient,closed,canEnter,now]);
  async function refreshQuote(){
    if(quoteRequest.current||acting.current)return;
    const controller=new AbortController();quoteRequest.current=controller;setRefreshing(true);setError('');setMessage('');
    try{const fresh=await api('/api/book?ticker='+encodeURIComponent(market.ticker)+'&contracts='+quantity,{signal:controller.signal,timeoutMs:15000});
      if(controller.signal.aborted)return;
      engine.checkedBook(fresh,market.ticker,{live:true});setRefreshedBook(fresh);}
    catch(error){if(!controller.signal.aborted)setError(error.message);}
    finally{if(quoteRequest.current===controller){quoteRequest.current=null;setRefreshing(false);}}
  }
  async function open(event) {
    event.preventDefault();
    if(acting.current||refreshing)return;
    if(entry.reason){setError(entry.reason);return;}
    acting.current=true;
    setError('');setMessage('');setBusy(true);
    try{if(!['active','open'].includes(market.status)||!Number.isFinite(Date.parse(market.close_time))||Date.parse(market.close_time)<=Date.now())throw new Error('The contract is not confirmed open before its trading close');
      const fresh=await api('/api/book?ticker='+encodeURIComponent(market.ticker)+'&contracts='+quantity);
      setRefreshedBook(fresh);
      let execution;
      await commit((current,startingBalance)=>{const available=paperCapital(current,startingBalance).available;
        if(!['active','open'].includes(market.status)||Date.parse(market.close_time)<=Date.now())throw new Error('The contract closed before the paper buy could be recorded.');
        if(available<=0)throw new Error('No uncommitted simulated cash remains');
        if(current.positions.length>=1000)throw new Error('This paper ledger reached its retained-history limit. Export it before starting a new ledger.');
        execution=engine.estimate(fresh,market.ticker,side,'buy',Number(quantity),{coefficient,slippage:2,budget:Math.min(Number(budget),available),live:true});
        if(execution.cash>available+1e-8)throw new Error('The simulated purchase exceeds available cash');
        const id=crypto.randomUUID(),next=engine.applyOpen(current,execution,{id,title:market.title,vertical:market.category});
        return validForecast?attachEntryContext(next,id,{probability:entered[1],interval:[entered[0],entered[2]],source:scenarioSource,
          model:scenarioSource==='subjective'?null:scenarioModel,as_of:scenarioSource==='subjective'?null:scenarioAsOf}):next;});
      setMessage(`Recorded ${count(execution.filled)} paper contracts for ${dollars(execution.cash)}, including fees. Track this paper position in Portfolio.`);
      emitAnalytics('paper_entry',{ticker:market.ticker});
    }catch(e){setError(e.message);}finally{acting.current=false;setBusy(false);}
  }
  async function close(position) {
    if(acting.current)return;acting.current=true;
    setBusy(true);setError('');setMessage('');
    try{const fresh=await api('/api/book?ticker='+encodeURIComponent(position.ticker)+'&contracts='+position.remaining_quantity);
      let execution;await commit(current=>{const actual=current.positions.find(row=>row.id===position.id);if(!actual?.remaining_quantity)throw new Error('This paper position is already closed.');
        execution=engine.estimate(fresh,actual.ticker,actual.side,'sell',actual.remaining_quantity,{coefficient:actual.entry_assumptions?.coefficient??.07,slippage:2,live:true});return engine.applyClose(current,actual.id,execution,{id:crypto.randomUUID()});});
      setMessage(`Paper close recorded for ${count(execution.filled)} contracts at observed bids.`);
      emitAnalytics('paper_close',{ticker:position.ticker});
    }catch(e){setError(e.message);}finally{acting.current=false;setBusy(false);}
  }
  async function freeze() {
    if(acting.current)return;acting.current=true;
    setBusy(true);setError('');setMessage('');
    try{await api('/api/journal',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+journalToken()},
      body:JSON.stringify({ticker:market.ticker,probability:Number(point)/100,probability_low:Number(low)/100,probability_high:Number(high)/100})});setMessage('Forecast registered. It will be scored after the exchange reports a binary settlement.');}
    catch(e){setError(e.message);}finally{acting.current=false;setBusy(false);}
  }
  return <div className="paper-panel"><div className="section-title"><h3 id={formId+'-heading'}>Paper trade</h3><div className="contract-links">{assistantAction}<button type="button" className="text-button" onClick={onPortfolio}>View portfolio</button></div></div>
    <p className="muted" id={formId+'-help'}>Trade with paper money. A forecast is optional.</p>
    <form className="paper-entry-form" aria-labelledby={formId+'-heading'} aria-describedby={formId+'-help'} onSubmit={open}>
      <div className="segmented" role="group" aria-label="Paper buy side"><button type="button" aria-pressed={side==='yes'} onClick={()=>setSide('yes')}>YES</button><button type="button" aria-pressed={side==='no'} onClick={()=>setSide('no')}>NO</button></div>
      <div className="field-grid">
        <label htmlFor={formId+'-quantity'}>Paper contracts<input id={formId+'-quantity'} name="quantity" type="number" inputMode="decimal" min="1" max="10000" step="0.01" required value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
        <label htmlFor={formId+'-budget'}>Maximum entry loss, $<input id={formId+'-budget'} name="budget" type="number" inputMode="decimal" min="0.01" step="0.01" required value={budget} aria-describedby={formId+'-cost-help'} onChange={e=>setBudget(e.target.value)}/></label>
      </div>
      <p className="footnote" id={formId+'-cost-help'}>Cash: {dollars(capital?.available)} available · Entry loss includes fees.</p>
      <div className="toolbar"><button type="submit" className="primary" disabled={Boolean(entry.reason)||busy||refreshing} aria-describedby={entry.reason?formId+'-entry-status':formId+'-cost-help'}>{busy?'Checking…':'Record paper buy'}</button>
        {entry.recovery==='quote'&&<button type="button" className="secondary" disabled={busy||refreshing} onClick={refreshQuote}>{refreshing?'Refreshing…':'Refresh paper quote'}</button>}
        {entry.recovery==='account'&&<button type="button" className="secondary" disabled={busy||retrying} onClick={retry}>{retrying?'Reconnecting…':'Retry paper account'}</button>}
      </div>
      {entry.reason&&<p className="notice" id={formId+'-entry-status'}>{entry.reason}</p>}
      {entry.execution&&<p className="footnote"><strong>Estimated {count(entry.execution.filled)} {side.toUpperCase()} contracts · {dollars(entry.execution.cash)} total.</strong> {entry.execution.unfilled>0?count(entry.execution.unfilled)+' requested contracts have no fill within the budget and observed depth.':'Quotes are checked again before recording.'}</p>}
    </form>
    {message&&<p className="notice success" role="status">{message}<button type="button" className="text-button" onClick={onPortfolio}>View performance</button></p>}{error&&<p className="notice error" role="alert">{error}</p>}
    <PaperCash compact capital={capital} ledger={ledger} onAdjust={adjustCash}/>
    {capital?.shortfall>0&&<p className="notice">The retained ledger exceeds its starting balance by {dollars(capital.shortfall)}. New entries are blocked.</p>}
    {storageError&&<p className="notice error" role="alert">{storageError}</p>}
    <details>
      <summary>Optional probability and sizing</summary>
      <p className="muted">Use a probability range to explore a size or register a forecast. These fields are not required for a manual paper buy.</p>
      {forecast?.experimental&&<p className="notice experimental-note">Experimental model scenario selected. Its promotion gate remains separate from this manual paper setup.</p>}
      <div className="field-grid three"><label htmlFor={formId+'-low'}>Lower P(YES), %<input id={formId+'-low'} type="number" min="0" max="100" value={low} onChange={e=>{setLow(e.target.value);setScenarioSource('subjective');}}/></label><label htmlFor={formId+'-point'}>Your P(YES), %<input id={formId+'-point'} type="number" min="0" max="100" value={point} onChange={e=>{setPoint(e.target.value);setScenarioSource('subjective');}}/></label><label htmlFor={formId+'-high'}>Upper P(YES), %<input id={formId+'-high'} type="number" min="0" max="100" value={high} onChange={e=>{setHigh(e.target.value);setScenarioSource('subjective');}}/></label></div>
      {forecast?.outcomes&&<p className="footnote">This contract can pay 50¢ on a tie. See Analysis for the three-outcome comparison. The optional probability fields here model a binary payoff.</p>}
      {!forecast?.outcomes&&Number.isFinite(forecast?.probability)&&Array.isArray(forecast.interval)&&forecast.interval.length===2&&<button type="button" className="text-button" onClick={()=>{setPoint((forecast.probability*100).toFixed(2));setLow((forecast.interval[0]*100).toFixed(2));setHigh((forecast.interval[1]*100).toFixed(2));setScenarioSource(forecast.experimental?'experimental_model':'model_scenario');setScenarioModel(forecast.model_name);setScenarioAsOf(forecast.source_as_of);}}>Use the model as a scenario</button>}
      {validForecast&&<p className="model-caption">Scenario source: {scenarioSource==='subjective'?'your entered probability':scenarioModel||'selected model'}{scenarioSource==='experimental_model'?' · experimental':''}.</p>}
      {sizing&&!sizing.error&&<div className="sizing-result"><strong>{sizing.contracts?`${sizing.contracts} ${side.toUpperCase()} contracts`:'No position under this range'}</strong><span>{dollars(sizing.cost)} maximum modeled loss · worst-case log-growth criterion</span></div>}
      {sizing?.error&&<p className="notice">{sizing.error}</p>}
      {sizing?.contracts>0&&<button type="button" className="secondary" onClick={()=>setQuantity(sizing.contracts)}>Use calculated size</button>}
      <button type="button" className="secondary" disabled={!validForecast||busy||!canEnter} onClick={freeze}>Register forecast</button>
    </details>
    <p className="footnote">Fee coefficient {coefficient.toFixed(4)}{verifiedFee?' from series metadata':' is a general assumption'}. Entry is limited to observed asks within 2¢. Available cash includes recorded closes, settlement and fees.</p>
    <details open={Boolean(ledger?.positions.some(position=>position.remaining_quantity>0))}>
      <summary>Paper ledger and journal{ledger?.positions.length?' · '+ledger.positions.length+' positions':''}</summary>
      <div className="toolbar"><button type="button" className="text-button" disabled={!ledger} onClick={()=>exportJSON(ledger,'predictir-paper-ledger.json')}><Download size={14}/>Export ledger</button></div>
      {ledger?.positions.length?<div className="table-scroll"><table><thead><tr><th scope="col">Position</th><th scope="col">Open contracts</th><th scope="col">Open basis</th><th scope="col">Realized P/L</th><th scope="col">Action</th></tr></thead><tbody>{ledger.positions.map(p=><tr key={p.id}><td><strong>{p.side.toUpperCase()}</strong><small>{p.title||p.ticker}</small></td><td>{count(p.remaining_quantity)}</td><td>{dollars(p.remaining_basis)}</td><td>{dollars(p.realized_pnl)}</td><td>{p.remaining_quantity>0&&<button type="button" className="text-button" disabled={busy||refreshing||!engine||Boolean(storageError)} onClick={()=>close(p)}>Close at bids</button>}</td></tr>)}</tbody></table></div>:<p className="empty">No paper positions yet.</p>}
    </details>
  </div>;
}
