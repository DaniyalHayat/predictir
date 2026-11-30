import {api} from './api.mjs';

function waitForRetry(milliseconds,signal){
  return new Promise((resolve,reject)=>{
    signal?.throwIfAborted();
    const finish=()=>{signal?.removeEventListener('abort',abort);resolve();};
    const abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason);};
    const timer=setTimeout(finish,Math.ceil(milliseconds));
    signal?.addEventListener('abort',abort,{once:true});
  });
}

export async function readLinkedMarket(ticker,{read=api,signal,onWait,wait=waitForRetry,now=Date.now,maxWaitMs=90000}={}){
  if(typeof ticker!=='string'||!/^[A-Za-z0-9_.-]{1,140}$/.test(ticker)||ticker==='.'||ticker.includes('..'))throw new RangeError('Choose a valid linked contract.');
  if(!Number.isFinite(maxWaitMs)||maxWaitMs<0)throw new RangeError('Choose a finite, nonnegative linked-contract retry budget.');
  const started=now();
  for(let attempt=1;;attempt++){
    signal?.throwIfAborted();
    try{
      const value=await read('/api/workspace/context?ticker='+encodeURIComponent(ticker),{signal});
      signal?.throwIfAborted();
      if(value?.market?.ticker!==ticker)throw new Error('Could not verify the linked contract.');
      return value.market;
    }catch(error){
      signal?.throwIfAborted();
      const delay=error?.retryAfterMs,remaining=maxWaitMs-Math.max(0,now()-started);
      if(attempt>=3||error?.status!==429||!Number.isFinite(delay)||delay<=0||delay>remaining)throw error;
      onWait?.(delay);
      await wait(delay,signal);
      signal?.throwIfAborted();
      if(now()-started>maxWaitMs)throw error;
    }
  }
}
