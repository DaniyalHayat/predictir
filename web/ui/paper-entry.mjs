import {paperCapital} from './paper-capital.mjs';

export function paperEntryPreview({engine,ledger,bankroll,storageError,market,book,side,quantity,budget,coefficient,now=Date.now()}){
  const blocked=(reason,recovery=null)=>({reason,recovery,execution:null});
  if(storageError)return blocked('Your paper account could not be verified. Retry the paper account before recording a trade.','account');
  if(!engine||!ledger)return blocked('Your paper account and execution engine are still loading.','account');
  if(['closed','settled','finalized'].includes(market?.status)||Date.parse(market?.close_time)<=now)
    return blocked('This contract has closed. Choose an open contract for a new paper buy.');
  if(!['active','open'].includes(market?.status)||!Number.isFinite(Date.parse(market?.close_time)))
    return blocked('This contract is not confirmed open with a future close time. Choose another open contract.');
  let capital;
  try{capital=paperCapital(ledger,Number(bankroll));}
  catch{return blocked('Your saved paper cash could not be checked. Retry the paper account.','account');}
  if(capital.available<=0)return blocked('No uncommitted paper cash is available. Close a position or add paper money below.');
  if(!Number.isFinite(Number(quantity))||Number(quantity)<1||Number(quantity)>10000)
    return blocked('Enter between 1 and 10,000 paper contracts.');
  if(!Number.isFinite(Number(budget))||Number(budget)<=0)return blocked('Enter a positive maximum entry loss, including fees.');
  if(!book)return blocked('A live quote is not available yet. Refresh the paper quote to check current asks.','quote');
  try{
    const execution=engine.estimate(book,market.ticker,side,'buy',Number(quantity),{
      coefficient,slippage:2,budget:Math.min(Number(budget),capital.available),live:true,now,
    });
    if(!execution.filled)return blocked(execution.best===null
      ?'No '+side.toUpperCase()+' ask depth is available. Refresh quotes or choose the other side.'
      :'The budget and available cash cannot cover a fill including fees. Increase the budget or add paper money below.','quote');
    return {reason:'',recovery:null,execution};
  }catch(error){return blocked(error.message,'quote');}
}
