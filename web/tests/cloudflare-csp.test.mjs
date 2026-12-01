import assert from 'node:assert/strict';
import test from 'node:test';
import {verifyScriptNonces} from '../tools/verify-script-nonces.mjs';

test('nonce verification reads mixed-case HTML tags and attributes with browser quoting semantics',()=>{
  const scripts=verifyScriptNonces('<SCRIPT NONCE="fixture" SRC="/_next/static/a.js?x=1&amp;y=2"></SCRIPT><sCrIpT nonce=fixture>window.ready=true;</sCrIpT>','fixture');
  assert.equal(scripts.length,2);assert.equal(scripts[0].src,'/_next/static/a.js?x=1&y=2');
});

test('an uppercase script without the page nonce cannot hide beside a valid lowercase script',()=>{
  assert.throws(()=>verifyScriptNonces('<script nonce="fixture"></script><SCRIPT>alert(1)</SCRIPT>','fixture'),/response CSP nonce/);
});

test('nonce-looking strings and unrelated attributes cannot satisfy the actual script nonce',()=>{
  for(const html of ['<script data-note=\'nonce="fixture"\'></script>','<script nonce="wrong" data-nonce="fixture"></script>'])
    assert.throws(()=>verifyScriptNonces(html,'fixture'),/response CSP nonce/);
});

test('comments do not create scripts and template content cannot conceal an unchecked script',()=>{
  const html='<!-- <SCRIPT>not markup</SCRIPT> --><script nonce="fixture"></script><template><SCRIPT nonce="fixture"></SCRIPT></template>';
  assert.equal(verifyScriptNonces(html,'fixture').length,2);
  assert.throws(()=>verifyScriptNonces('<!-- <script nonce="fixture"></script> -->','fixture'),/at least one script/);
  assert.throws(()=>verifyScriptNonces('<script nonce="fixture"></script><template><SCRIPT></SCRIPT></template>','fixture'),/response CSP nonce/);
});
