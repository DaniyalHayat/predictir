import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseMarket, paperEntryFailure, readQuote, safeDiagnosticText, verifyAnswer, waitForActualCatalog } from '../tools/recruiter-check.mjs';

test('failure diagnostics redact access links, contacts and long credentials', () => {
  const token = 'a'.repeat(64);
  const text = safeDiagnosticText(`Paused https://example.invalid/access#${token} owner@example.invalid ${token}`);
  assert.equal(text, 'Paused [URL] [EMAIL] [TOKEN]');
  assert.ok(safeDiagnosticText('notice '.repeat(100)).length <= 240);
});

test('paper refusal diagnostics retain the underlying quote failure after the generic save notice', () => {
  const error = paperEntryFailure(['The paper update could not be saved. No successful paper execution is assumed.', 'No valid ask depth was filled. No paper position was opened.']);
  assert.match(error.message, /quote or depth validation/);
  assert.match(error.message, /No valid ask depth was filled/);
  assert.doesNotMatch(error.message, /guest ledger/);
});

test('paper refusal diagnostics separate closed contracts from actual session guards', () => {
  const generic = 'The paper update could not be saved. No successful paper execution is assumed.';
  assert.match(paperEntryFailure([generic, 'The contract is not confirmed open before its trading close']).message, /closed contract/);
  const account = paperEntryFailure([generic, 'Your guest session ended. A fresh paper account is loading.']);
  assert.match(account.message, /paper account or ledger/);
  assert.match(account.message, /Your guest session ended/);
});

test('paper refusal diagnostics bound every visible message and redact private details', () => {
  const token = 'a'.repeat(64);
  const error = paperEntryFailure([`Save failed https://example.invalid/access#${token} owner@example.invalid ${token}`, ...Array(10).fill('notice '.repeat(100))]);
  assert.doesNotMatch(error.message, /example\.invalid|a{64}/);
  assert.match(error.message, /\[URL\].*\[EMAIL\].*\[TOKEN\]/);
  assert.ok(error.message.length <= 1024);
});

test('catalog fixture uses an already available actual snapshot without issuing another retry', async () => {
  const catalog = {category:'weather',markets:[{ticker:'SYNTHETIC-TEST-ROW'}]};
  const result = await waitForActualCatalog({read:async()=>({catalog}),retry:()=>assert.fail('Available catalog was retried'),wait:()=>assert.fail('Available catalog waited')});
  assert.equal(result,catalog);
});

test('catalog fixture respects a disabled retry throughout the server wait before requesting recovery', async () => {
  const catalog = {category:'weather',markets:[{ticker:'SYNTHETIC-TEST-ROW'}]};
  let time=0,recovered=false;const retries=[];
  const result = await waitForActualCatalog({now:()=>time,read:async()=>({catalog:recovered?catalog:null,retryEnabled:time>=60000}),retry:async()=>{retries.push(time);recovered=true;},wait:async delay=>{time+=delay;}});
  assert.equal(result,catalog);assert.deepEqual(retries,[60000]);
});

test('catalog fixture cannot turn an empty or unavailable catalog into a successful precondition', async () => {
  let time=0,retries=0;
  await assert.rejects(waitForActualCatalog({now:()=>time,timeoutMs:1000,read:async()=>({catalog:{markets:[]},retryEnabled:true}),retry:async()=>{retries++;},wait:async delay=>{time+=delay;}}),/catalog did not become available/);
  assert.equal(time,1000);assert.equal(retries,2);
});

test('catalog fixture times out without clicking an unavailable retry or retrying before a long deadline', async () => {
  let time=0;
  await assert.rejects(waitForActualCatalog({now:()=>time,timeoutMs:125000,read:async()=>({retryEnabled:time>=180000}),retry:()=>assert.fail('Retry happened before the server deadline'),wait:async delay=>{time+=delay;}}),/catalog did not become available/);
  assert.equal(time,125000);
});

const row = (ticker, yes = '48.50¢', no = '52¢') => ({ ticker, yes, no });

test('picks a different contract with two valid sides and a noncrossed quote', () => {
  const candidates = [
    row('CURRENT'),
    row('ONE-SIDED', '—', '52¢'),
    row('CROSSED', '40¢', '45¢'),
    row('INVALID"SELECTOR'),
    row('NEXT'),
    row('ALTERNATE')
  ];
  assert.equal(chooseMarket(candidates, 'CURRENT'), 'NEXT');
  assert.equal(chooseMarket(candidates, 'CURRENT', new Set(['NEXT'])), 'ALTERNATE');
  assert.equal(chooseMarket(candidates.slice(0, 4), 'CURRENT'), undefined);
  assert.equal(chooseMarket([candidates[0]], 'CURRENT'), 'CURRENT');
});

test('keeps the selected-contract evidence check strict and reports safe failure reasons', () => {
  const selection = { ticker: 'NEXT', title: 'Selected market' };
  const rule = 'Primary settlement rule: The named player wins the specified match in regulation.';
  assert.doesNotThrow(() => verifyAnswer('Selected market (NEXT)\n'+rule, selection));
  assert.throws(() => verifyAnswer('Unrelated market\n'+rule, selection), /did not identify/);
  assert.throws(() => verifyAnswer('Selected market (NEXT)\nThe research did not load.', selection), /unavailable research/);
  assert.throws(() => verifyAnswer('Selected market (NEXT)\nPlease review the market carefully.', selection), /lacked priced evidence/);
});

function quotePage({ ticker = 'NEXT', yes = '48.50¢', no = '52¢', age = '3s since observation',
  status = 'Live stream', live = true, paused = false, controls = true } = {}) {
  const nodes = {
    '[data-testid="selected-ticker"]': { textContent: ticker },
    '.quote-strip .yes-price': { textContent: yes },
    '.quote-strip .no-price': { textContent: no },
    '.quote-strip .stream-state': controls && {
      textContent: status + age,
      getAttribute: () => String(paused),
      querySelector: selector => selector === 'small' ? { textContent: age } : live ? {} : null
    }
  };
  return { querySelector: selector => nodes[selector] || null };
}

test('observes a fresh selected-contract quote from the live feed or REST fallback', () => {
  const options = { ticker: 'NEXT', maximum: 90 };
  assert.deepEqual(readQuote(options, quotePage()), { age: 3 });
  assert.deepEqual(readQuote(options, quotePage({ status: 'REST snapshot', age: '89s since observation' })), { age: 89 });
});

test('returns bounded diagnostic reasons without contract text', () => {
  const options = { ticker: 'NEXT', maximum: 90 };
  const cases = [
    [{ ticker: 'ANOTHER-CONTRACT' }, 'selected contract changed'],
    [{ controls: false }, 'quote controls absent'],
    [{ status: 'Closed' }, 'contract closed'],
    [{ paused: true }, 'quote paused'],
    [{ age: 'Waiting for quote' }, 'no current observation'],
    [{ age: '90s since observation' }, 'observation exceeded freshness limit'],
    [{ yes: '—' }, 'no executable YES ask'],
    [{ no: '—' }, 'no executable NO ask'],
    [{ no: '41¢' }, 'quote crossed'],
    [{ live: false }, 'quote marked delayed']
  ];
  for (const [state, reason] of cases) {
    assert.equal(readQuote(options, quotePage(state)), false, reason);
    assert.equal(readQuote({ ...options, diagnose: true }, quotePage(state)), reason);
  }
});
