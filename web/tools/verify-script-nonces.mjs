import assert from 'node:assert/strict';
import {parse} from 'parse5';

export function verifyScriptNonces(html,nonce){
  assert.ok(typeof nonce==='string'&&nonce.length>0,'The response CSP nonce is required.');
  const scripts=[];
  function visit(node){
    if(node.tagName==='script')scripts.push(Object.fromEntries(node.attrs.map(({name,value})=>[name,value])));
    for(const child of node.childNodes||[])visit(child);
    if(node.content)visit(node.content);
  }
  visit(parse(html));
  assert.ok(scripts.length>0,'The workspace must render at least one script.');
  for(const script of scripts)assert.equal(script.nonce,nonce,'Each workspace script must carry the response CSP nonce.');
  return scripts;
}
