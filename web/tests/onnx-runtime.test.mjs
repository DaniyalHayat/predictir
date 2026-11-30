import test from 'node:test';
import assert from 'node:assert/strict';
import * as ort from 'onnxruntime-node';

test('bundled CPU runtime executes inference without optional provider downloads',async()=>{
  const model=Buffer.from('CAgSDHByZWRpY3Rpci1jaTpXChkKBWlucHV0EgZvdXRwdXQiCElkZW50aXR5Eg9jaS1jcHUtaWRlbnRpdHlaEwoFaW5wdXQSCgoICAESBAoCCANiFAoGb3V0cHV0EgoKCAgBEgQKAggDQgIQDQ==','base64');
  const session=await ort.InferenceSession.create(model,{executionProviders:['cpu']});
  try{
    const {output}=await session.run({input:new ort.Tensor('float32',Float32Array.from([1,-2,3.5]),[3])});
    assert.deepEqual(Array.from(output.data),[1,-2,3.5]);
    assert.deepEqual(output.dims,[3]);
  }finally{await session.release();}
});
