import assert from 'node:assert/strict';
import test from 'node:test';
import {DataResponseError} from '../lib/transport.mjs';
import {readLinkedMarket} from '../ui/market-navigation.mjs';

const ticker='KX.CPI-26NOV-UP',market={ticker,title:'Synthetic linked-contract fixture'};
const limited=retryAfterMs=>new DataResponseError('Try again shortly.',{status:429,retryAfterMs});

test('a verified linked contract returns immediately and passes cancellation to the context read',async()=>{
  const controller=new AbortController();let calls=0;
  const result=await readLinkedMarket(ticker,{signal:controller.signal,read:async(path,options)=>{
    calls++;assert.equal(path,'/api/workspace/context?ticker='+ticker);assert.equal(options.signal,controller.signal);return {market};
  },wait:()=>assert.fail('Successful navigation must not wait'),onWait:()=>assert.fail('Successful navigation must not announce a retry')});
  assert.equal(result,market);assert.equal(calls,1);
});

test('invalid linked identities are rejected before any read',async()=>{
  for(const value of [null,undefined,42,'','.','..','A..B','A/B','A?B','A B','https://example.test','A'.repeat(141)]){
    await assert.rejects(readLinkedMarket(value,{read:()=>assert.fail('Invalid ticker reached the API')}),RangeError);
  }
});

test('absent and mismatched contract responses cannot become a selection or trigger retries',async()=>{
  for(const value of [null,{}, {market:null},{market:{ticker:'OTHER'}}]){
    let calls=0;
    await assert.rejects(readLinkedMarket(ticker,{read:async()=>{calls++;return value;},wait:()=>assert.fail('Identity errors must not retry')}),/verify the linked contract/);
    assert.equal(calls,1);
  }
});

test('a transient 429 waits the complete reported interval before retrying the exact contract',async()=>{
  let time=1000,calls=0;const events=[];
  const result=await readLinkedMarket(ticker,{now:()=>time,read:async()=>{
    events.push(['read',time]);if(++calls===1){time+=100;throw limited(1500);}return {market};
  },onWait:delay=>events.push(['notice',delay]),wait:async(delay,signal)=>{assert.equal(signal,undefined);events.push(['wait',delay]);time+=delay;}});
  assert.equal(result,market);assert.equal(calls,2);
  assert.deepEqual(events,[['read',1000],['notice',1500],['wait',1500],['read',2600]]);
});

test('two transient limits can recover on the third read without exceeding the delay budget',async()=>{
  let time=0,calls=0;const waits=[];
  const result=await readLinkedMarket(ticker,{now:()=>time,maxWaitMs:4000,read:async()=>{if(++calls<3)throw limited(calls===1?1500:2500);return {market};},wait:async delay=>{waits.push(delay);time+=delay;}});
  assert.equal(result,market);assert.equal(calls,3);assert.deepEqual(waits,[1500,2500]);
});

test('a suspended retry timer cannot issue another read after the elapsed budget expires',async()=>{
  const error=limited(1000);let time=0,calls=0,waits=0;
  await assert.rejects(readLinkedMarket(ticker,{now:()=>time,read:async()=>{if(++calls===1)throw error;return {market};},wait:async()=>{waits++;time+=90001;}}),caught=>caught===error&&caught instanceof DataResponseError);
  assert.equal(calls,1);assert.equal(waits,1);
});

test('caller cancellation takes precedence when a suspended retry resumes beyond its budget',async()=>{
  const controller=new AbortController(),reason=new Error('Navigation replaced');let time=0,calls=0;
  await assert.rejects(readLinkedMarket(ticker,{signal:controller.signal,now:()=>time,read:async()=>{calls++;throw limited(1000);},wait:async()=>{time+=90001;controller.abort(reason);}}),caught=>caught===reason);
  assert.equal(calls,1);
});

test('three unsuccessful reads preserve the last typed error and cannot make a fourth attempt',async()=>{
  const errors=[limited(1000),limited(1000),limited(1000)];let time=0,calls=0,waits=0;
  await assert.rejects(readLinkedMarket(ticker,{now:()=>time,read:async()=>{throw errors[calls++];},wait:async delay=>{waits++;time+=delay;}}),error=>error===errors[2]&&error instanceof DataResponseError);
  assert.equal(calls,3);assert.equal(waits,2);
});

test('a server delay longer than the remaining budget is neither shortened nor retried',async()=>{
  for(const delay of [90001,86400000]){
    const error=limited(delay);let calls=0;
    await assert.rejects(readLinkedMarket(ticker,{read:async()=>{calls++;throw error;},wait:()=>assert.fail('A long server delay must not be shortened'),onWait:()=>assert.fail('An ineligible retry must not announce a wait')}),caught=>caught===error);
    assert.equal(calls,1);
  }
});

test('time spent reading and prior waits both reduce the remaining retry deadline',async()=>{
  let time=0,calls=0;const error=limited(45000),waits=[];
  await assert.rejects(readLinkedMarket(ticker,{now:()=>time,read:async()=>{calls++;time+=1000;throw error;},wait:async delay=>{waits.push(delay);time+=delay;}}),caught=>caught===error);
  assert.equal(calls,2);assert.deepEqual(waits,[45000]);
});

test('other failures and missing or invalid rate-limit intervals preserve their original error without retry',async()=>{
  const errors=[new TypeError('Programming fixture'),new Error('Read fixture'),...([400,401,403,404,500,503].map(status=>new DataResponseError('HTTP fixture',{status,retryAfterMs:1000}))),...([0,-1,NaN,Infinity,undefined,'1000'].map(limited))];
  for(const error of errors){
    let calls=0;
    await assert.rejects(readLinkedMarket(ticker,{read:async()=>{calls++;throw error;},wait:()=>assert.fail('Ineligible failure retried')}),caught=>caught===error);
    assert.equal(calls,1);
  }
});

test('an already cancelled navigation performs no read and preserves the cancellation reason',async()=>{
  const controller=new AbortController(),reason=new Error('Navigation replaced');controller.abort(reason);
  await assert.rejects(readLinkedMarket(ticker,{signal:controller.signal,read:()=>assert.fail('Cancelled navigation read the API')}),error=>error===reason);
});

test('cancellation prevents a successful late read from restoring an abandoned selection',async()=>{
  const controller=new AbortController(),reason=new Error('Selection changed');
  await assert.rejects(readLinkedMarket(ticker,{signal:controller.signal,read:async()=>{controller.abort(reason);return {market};}}),error=>error===reason);
});

test('cancelling the default retry wait removes its listener and prevents another read',async()=>{
  const controller=new AbortController(),signal=controller.signal,reason=new Error('Navigation replaced');let calls=0,added=0,removed=0;
  const add=signal.addEventListener.bind(signal),remove=signal.removeEventListener.bind(signal);
  signal.addEventListener=(...args)=>{added++;return add(...args);};signal.removeEventListener=(...args)=>{removed++;return remove(...args);};
  await assert.rejects(readLinkedMarket(ticker,{signal,read:async()=>{calls++;throw limited(60000);},onWait:()=>queueMicrotask(()=>controller.abort(reason))}),error=>error===reason);
  assert.equal(calls,1);assert.equal(added,1);assert.equal(removed,1);
});

test('a completed default retry wait removes its cancellation listener before returning the market',async()=>{
  const controller=new AbortController(),signal=controller.signal;let calls=0,added=0,removed=0;
  const add=signal.addEventListener.bind(signal),remove=signal.removeEventListener.bind(signal);
  signal.addEventListener=(...args)=>{added++;return add(...args);};signal.removeEventListener=(...args)=>{removed++;return remove(...args);};
  assert.equal(await readLinkedMarket(ticker,{signal,read:async()=>{if(++calls===1)throw limited(5);return {market};}}),market);
  assert.equal(calls,2);assert.equal(added,1);assert.equal(removed,1);
});

test('an interrupted injected wait preserves its error and does not retry the read',async()=>{
  const reason=new Error('Wait interrupted');let calls=0;
  await assert.rejects(readLinkedMarket(ticker,{read:async()=>{calls++;throw limited(1000);},wait:async()=>{throw reason;}}),error=>error===reason);
  assert.equal(calls,1);
});

test('invalid retry budgets fail before reading while a zero budget still allows an immediate success',async()=>{
  for(const maxWaitMs of [-1,Infinity,NaN,'90000'])await assert.rejects(readLinkedMarket(ticker,{maxWaitMs,read:()=>assert.fail('Invalid budget reached the API')}),RangeError);
  assert.equal(await readLinkedMarket(ticker,{maxWaitMs:0,read:async()=>({market})}),market);
});
