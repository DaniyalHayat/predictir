const number=value=>(typeof value==='number'||typeof value==='string'&&value.trim()!=='')&&Number.isFinite(Number(value))?Number(value):null;

export function observedYesAsk(book,ticker,now=Date.now()){
  if(typeof ticker!=='string'||book?.ticker!==ticker)return null;
  const age=now-Date.parse(book.as_of);
  if(!Number.isFinite(age)||age < -5000||age>=90000)return null;
  const levels=book.raw?.orderbook_fp?.no_dollars;
  if(!Array.isArray(levels))return null;
  let best=null;
  for(const level of levels){
    if(!Array.isArray(level)||level.length!==2)continue;
    const price=number(level[0]),quantity=number(level[1]);
    if(price!==null&&price>=0&&price<=1&&quantity!==null&&quantity>0&&(best===null||price>best))best=price;
  }
  return best===null?null:1-best;
}
