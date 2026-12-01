import {executionCurve} from './execution-curve.mjs';
import {usableForecast} from './positions.mjs';
import {safePublicURL} from './source-ranking.mjs';

const rows=value=>Array.isArray(value)?value:[];
const clean=(value,max=240)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f\[\]<>]/g,' ').replace(/\s+/g,' ').trim().slice(0,max):'';
const fresh=(value,now,limit=90000)=>Number.isFinite(Date.parse(value))&&now-Date.parse(value)>=-5000&&now-Date.parse(value)<=limit;
const cents=value=>(value*100).toFixed(1).replace(/\.0$/,'')+'¢';
const percent=value=>(value*100).toFixed(1).replace(/\.0$/,'')+'%';
const bounded=value=>Number.isFinite(value)&&value>=0&&value<=1;

export function decisionQuestion(question){
  const value=String(question||'').replace(/[’‘]/g,"'").trim();
  if(/\bhow (?:do|can|to) (?:i |we )?(?:buy|sell|trade)\b/i.test(value))return null;
  if(!/^(?:buy|sell|hold|pass|wait|enter)[?!.]*$|\b(?:should(?:n't)?|would|do|can) (?:i|we|you|u)\b[^?\n]{0,150}\b(?:buy|sell|hold|enter|trade|wait|skip|pass)\b|\b(?:buy|sell|hold)\s+(?:or|now|this|it|yes|no|rn)\b|\b(?:worth (?:it|buying|entering)|good (?:buy|trade|entry)|recommend(?:ation|ations)?|which side|take (?:this|the trade)|what (?:should|would) (?:i|we|you|u) do)\b/i.test(value))return null;
  return /\b(?:sell|selling|hold|holding|exit|close (?:my|the) position)\b/i.test(value)?'position':'entry';
}

function currentBook(contract,ticker,now){
  if(contract?.ticker!==ticker||contract.market?.ticker!==ticker||contract.book?.status!=='available'||!fresh(contract.book.as_of,now))return null;
  const levels=name=>rows(contract.book[name]).filter(row=>bounded(row?.bid_price_usd_per_contract)&&Number.isFinite(row?.quantity_contracts)&&row.quantity_contracts>0)
    .map(row=>[String(row.bid_price_usd_per_contract),String(row.quantity_contracts)]);
  return {ticker,as_of:contract.book.as_of,raw:{orderbook_fp:{yes_dollars:levels('yes_bid_levels'),no_dollars:levels('no_bid_levels')}}};
}

function evidenceNote(research,now){
  const item=rows(research?.evidence).find(row=>row?.match_scope==='matched'&&clean(row.excerpt)&&clean(row.title)&&
    safePublicURL(row.url)&&fresh(row.retrieved_at,now,86400000)&&Number.isFinite(Date.parse(row.published_at))&&Date.parse(row.published_at)<=now+300000);
  if(!item)return '';
  const url=new URL(safePublicURL(item.url));
  if([...url.searchParams.keys()].some(key=>/token|secret|password|api.?key|signature/i.test(key)))return '';
  return 'The matched reporting I can point to is ['+clean(item.title,140)+']('+url.href.replaceAll('(','%28').replaceAll(')','%29')+') ('+
    new Date(item.published_at).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'America/New_York'})+'): “'+clean(item.excerpt,280)+'”';
}

export function decisionConversation({question,ticker,packets,now=Date.now()}){
  const intent=decisionQuestion(question);if(!intent)return null;
  const contract=packets.get('get_contract'),rawResearch=packets.get('get_research');
  const research=rawResearch?.ticker===ticker&&fresh(rawResearch.as_of,now)?rawResearch:null;
  const book=currentBook(contract,ticker,now),market=contract?.market;
  if(market?.ticker===ticker&&(!['active','open'].includes(market.status)||!(Date.parse(market.close_time)>now)))
    return 'I wouldn’t open a new trade here—the contract is no longer confirmed open. Check its current status before trying to enter.';
  if(!book)return 'I’d wait before making that call. I can’t verify a fresh, executable price for this contract right now, and the settlement rules alone don’t tell us whether it’s a good buy.';
  const coefficient=Number.isFinite(research?.fee_coefficient)&&research.fee_coefficient>=0&&research.fee_coefficient<=1?research.fee_coefficient:.07;
  const feeNote=research?.fee_coefficient===coefficient?'using the current fee assumption':'using the general taker-fee assumption';
  const forecast=usableForecast(research,now,ticker),independent=research?.forecast?.independent_forecast!==false;
  const partial=Boolean(research?.forecast?.outcomes)||/\b(?:tie|draw)\b[^.]{0,160}(?:\$0\.50|50 cents|half)/i.test(contract.rules?.primary||'');
  const buffer=research?.decision?.assumptions?.uncertainty_buffer;
  const margin=Number.isFinite(buffer)&&buffer>=0&&buffer<=.25?buffer:.02;
  const quotes=rows(['yes','no']).flatMap(side=>{
    try{
      const curve=executionCurve(book,ticker,side,intent==='position'?'sell':'buy',{now,coefficient,slippage:2});
      const fill=curve.quote(1);if(fill.filled!==1||fill.unfilled!==0||!bounded(fill.cash))return [];
      const probability=forecast.valid?(side==='yes'?forecast.probability:1-forecast.probability):null;
      const range=forecast.valid?(side==='yes'?forecast.interval:[1-forecast.interval[1],1-forecast.interval[0]]):null;
      const released=forecast.eligible&&independent&&!partial&&rows(research?.decision?.candidates).some(row=>typeof row?.side==='string'&&row.side.toLowerCase()===side&&row.eligible===true);
      return [{side:side.toUpperCase(),price:curve.best,cost:fill.cash,probability,range,released,edge:range?range[0]-fill.cash-margin:null}];
    }catch{return [];}
  });
  const explicitSide=String(question).match(/\b(?:buy|buying|sell|selling|hold|holding|take|pick)\s+(?:the\s+)?(YES|NO)\b|\b(YES|NO)\s+(?:side|contracts?|position)\b/i);
  const requested=(explicitSide?.[1]||explicitSide?.[2])?.toUpperCase();
  const best=[...quotes].filter(row=>row.released&&row.edge>0).sort((a,b)=>b.edge-a.edge)[0];
  const preferred=['YES','NO'].includes(research?.opinion?.side)?research.opinion.side:'YES';
  const selected=quotes.find(row=>row.side===(requested||best?.side||preferred));
  if(intent==='position'){
    if(!requested)return 'Are you holding YES or NO? That changes the answer. Tell me the side; I’ll compare its current sell price with what holding the contract is worth, rather than assume what you own.';
    if(!selected)return 'I’d check the '+requested+' bid before deciding to sell. I can’t verify enough current liquidity for even one contract, so the displayed ask isn’t a reliable exit price.';
    const proceeds='Selling one '+requested+' contract would currently return about '+cents(selected.cost)+' after the estimated fee, '+feeNote+'.';
    if(selected.released){
      if(selected.range[0]>selected.cost+margin)return 'I’d lean toward holding '+requested+' rather than selling at this bid. '+proceeds+'\n\nThe model values its payout around '+cents(selected.probability)+' per contract, with a range of '+selected.range.map(cents).join('–')+'. Even the low end is above the exit proceeds. That view changes if the evidence weakens or the bid improves; it doesn’t override your own loss limit.';
      if(selected.range[1]<selected.cost-margin)return 'I’d lean toward selling '+requested+' at this bid. '+proceeds+'\n\nThe model’s payout range is '+selected.range.map(cents).join('–')+' per contract, below those proceeds. The reason to exit is that comparison—not how much you originally paid.';
    }
    return 'I wouldn’t rush to sell just because of the displayed price. '+proceeds+'\n\nI don’t have a strong enough, current value estimate to say holding is better or worse. If this exceeds the loss you’re comfortable taking, reducing it is a separate risk decision.';
  }
  if(!selected)return 'I’d wait. I can’t verify an executable '+(requested||'YES')+' entry for even one contract, so I wouldn’t treat the displayed price as a fill you can actually get.';
  const cost='One '+selected.side+' contract is quoted at '+cents(selected.price)+', and buying one would cost about '+cents(selected.cost)+' including the estimated fee, '+feeNote+'.';
  const known=forecast.valid&&forecast.fresh&&independent&&!partial;
  const comparison=known?'The model puts '+selected.side+' around '+percent(selected.probability)+', with a '+selected.range.map(percent).join('–')+' range.':'';
  let answer;
  if(selected.released&&selected.edge>0){
    const ceiling=selected.range[0]-margin;
    answer='I’d consider '+selected.side+' at this price. '+cost+'\n\n'+comparison+' Even the low end clears the all-in cost plus a '+cents(margin)+' uncertainty buffer. I’d stop chasing it once the all-in cost rises above '+cents(ceiling)+' per contract, or if the underlying evidence changes.';
  }else if(requested&&best&&best.side!==requested){
    answer='I’d skip '+requested+' here and look at '+best.side+' instead. '+cost+'\n\n'+best.side+' has the stronger case: the model puts it around '+percent(best.probability)+', against about '+cents(best.cost)+' in all-in cost per contract. Its lower estimate of '+percent(best.range[0])+' still leaves room after the uncertainty buffer.';
  }else if(known&&selected.released){
    answer='I’d pass at this price. '+cost+'\n\n'+comparison+' The cautious end of that range doesn’t leave enough room after costs and the uncertainty buffer. I’d reconsider if the all-in price falls below '+cents(Math.max(0,selected.range[0]-margin))+' per contract, or fresh evidence improves the estimate.';
  }else if(known){
    answer='I’d wait before buying this one. '+cost+'\n\n'+comparison+' The estimate still needs a stronger track record or more complete inputs, so I wouldn’t trust the apparent edge enough to act on it yet.';
  }else{
    const hurdle=partial?'This contract can have a partial payout, so the key comparison is expected cash payout versus that entry cost.':
      'For a standard $1-or-$0 payout, that means '+selected.side+' needs to win more than '+percent(selected.cost)+' of the time just to break even at this fill.';
    answer='I’d wait rather than buy it here. '+cost+'\n\n'+hurdle+' I don’t have a supported estimate that clears that hurdle yet. That’s a reason to hold off on entry, not a prediction that '+selected.side+' will lose.';
  }
  const evidence=research&&evidenceNote(research,now);
  if(evidence)answer+='\n\n'+evidence;
  return answer;
}
