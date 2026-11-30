import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ContractResearchReading from '../ui/ContractResearchReading';

test('an uncovered contract still explains its exact outcome, deadline, official source and dated evidence',()=>{
  const output=renderToStaticMarkup(createElement(ContractResearchReading,{long:true,value:{ticker:'APPLICATION-FIXTURE',
    market:{ticker:'APPLICATION-FIXTURE',yes_sub_title:'Application approved by December 31',close_time:'2026-12-31T23:59:00Z'},
    forecast:{probability:null,reason:'No independent probability model covers this exact application.'},
    rules:{primary:'YES requires an approval order for the named application before the cutoff.',secondary:'A proposal or comment period alone is insufficient.',
      settlement_sources:[{name:'SEC order docket',url:'https://www.sec.gov/fixture'}]},
    drivers:[{name:'Formal order',detail:'Check whether the regulator has issued the final decision.'}]},
    evidence:{ticker:'APPLICATION-FIXTURE',items:[{title:'Application remains pending',url:'https://www.sec.gov/fixture-update',excerpt:'The docket records an open review.',published_at:'2026-11-30T12:00:00Z'}]}}));
  for(const text of ['Application approved by December 31','YES requires an approval order','proposal or comment period','No independent probability model','SEC order docket','Application remains pending','open review','Formal order'])assert.ok(output.includes(text),text);
  assert.match(output,/dateTime="2026-12-31T23:59:00Z"/);assert.match(output,/href="https:\/\/www.sec.gov\/fixture"/);
  assert.doesNotMatch(output,/0%|Model P\(YES\).*0/);
});

test('a supplied summary cannot hide the rule and foreign reporting or unsafe links cannot enter the reading',()=>{
  const output=renderToStaticMarkup(createElement(ContractResearchReading,{value:{ticker:'A',analysis:{summary:'A short supplied summary.'},forecast:{probability:null},
    rules:{primary:'The named observation must exceed the stated threshold.',settlement_sources:[{name:'Disguised host',url:'https://reader:password@evil.example/source'}]}},
    evidence:{ticker:'B',items:[{title:'Foreign evidence',url:'https://example.org/foreign'}]}}));
  assert.ok(output.includes('A short supplied summary.'));assert.ok(output.includes('named observation must exceed'));
  assert.doesNotMatch(output,/Foreign evidence|evil\.example|password|Disguised host/);
});

test('a stale estimate stays explicitly unverified while its contract rules remain readable',()=>{
  const output=renderToStaticMarkup(createElement(ContractResearchReading,{stale:true,value:{ticker:'A',analysis:{summary:'The current estimate is 75%.'},forecast:{probability:.75,model_name:'Synthetic model'},rules:{primary:'YES requires the named result.'}}}));
  assert.match(output,/being refreshed/);assert.match(output,/YES requires the named result/);assert.doesNotMatch(output,/75%/);
});

test('invalid or expired model inputs cannot become current analysis even when the caller has not marked them stale',()=>{
  for(const forecast of [
    {probability:-.1,source_as_of:new Date().toISOString()},
    {probability:1.1,source_as_of:new Date().toISOString()},
    {probability:.75,source_as_of:new Date(Date.now()-120000).toISOString(),max_source_age_seconds:60},
    {probability:.75,source_as_of:new Date().toISOString(),independent_forecast:false},
  ]){
    const output=renderToStaticMarkup(createElement(ContractResearchReading,{value:{ticker:'A',analysis:{summary:'The current estimate is 75%.'},forecast,rules:{primary:'Only the named result qualifies.'}}}));
    assert.match(output,/being refreshed/);assert.match(output,/Only the named result qualifies/);assert.doesNotMatch(output,/75%|How to interpret the estimate/);
  }
});
