// npm ci --prefix server/qai-live
import test from 'node:test';
import assert from 'node:assert/strict';
import live from '../server/qai-live/gateway.mjs';
import {validate} from '../server/qai-live/controller.mjs';

test('entry points reject private, parameterized and sensitive locations',()=>{
  const open=url=>validate({action:'open',url});
  assert.ok(open('https://www.unitconverters.net/length-converter.html'));
  for(const url of ['http://example.org','https://127.0.0.1','https://169.254.169.254','https://[::1]','https://x.local','https://x@y.example.org','https://x.example.org:3333','https://example.org/payMent','https://example.org/%61uth','https://example.org/?q=1','https://example.org/#a'])
    assert.equal(open(url),false,url);
});
test('only fixed commands, short public inputs and versioned controls',()=>{
  const ref='1-5';
  assert.ok(validate({action:'select',ref,value:'mile [mi, mi(Int)]'}));
  assert.ok(validate({action:'fill',ref,value:'13.1'}));
  for(const a of [{action:'click',ref:'5'},{action:'evaluate'},{action:'click',ref,selector:'#submit'},
    {action:'scroll',dy:5000},{action:'fill',ref,value:'18888888888'},{action:'fill',ref,value:'a@example.org'}])
    assert.equal(validate(a),false);
});
test('capability probe and interaction require signed login and trusted origin',async()=>{
  for(const method of ['GET','POST']){
    for(const [origin,expected] of [['https://130923.xyz',401],['https://example.org',403]]){
      const res={setHeader(){},status(n){this.code=n;return this},json(){}};
      await live({method,headers:{origin,'x-real-ip':'192.0.2.1'}},res);
      assert.equal(res.code,expected);
    }
  }
});
