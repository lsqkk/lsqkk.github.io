const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const ws=createRequire(require.resolve('../../server/qai-live/controller.mjs'))('ws');
(async()=>{
  const {controller}=await import('../../server/qai-live/controller.mjs');
  const port=24000+Math.floor(Math.random()*15000);
  const browser=await chromium.launch({args:['--remote-debugging-port='+port]});
  try{
    const version=await (await fetch('http://127.0.0.1:'+port+'/json/version')).json();
    const url=process.argv[2]||'https://www.w3schools.com/howto/howto_js_filter_lists.asp';
    const session=await controller(new ws(version.webSocketDebuggerUrl),new URL(url).origin);
    async function doStep(action){
      const state=await session.step(action);
      console.log(state.rev,state.title,state.status,state.blocked,state.text.slice(-95));
      assert.ok(state.image.startsWith('data:image/jpeg;base64,/9j/'));
      return state;
    }
    let s=await doStep({action:'open',url});
    if(process.argv[2]){console.log(s.controls.slice(-12));return;}
    for(let i=0;i<4&&!s.controls.some(n=>n.editable&&/name/i.test(n.label));i++)s=await doStep({action:'scroll',dy:530});
    s=await doStep({action:'scroll',dy:300});
    assert.match(s.text,/Billy/);
    const ref=s.controls.find(n=>n.editable&&/name/i.test(n.label))?.ref;
    assert.ok(ref);
    const after=await doStep({action:'fill',ref,value:'Agnes'});
    assert.match(after.text,/Agnes/);
    assert.doesNotMatch(after.text,/Billy/);
    assert.notEqual(after.image,s.image);
    const stale=await doStep({action:'fill',ref,value:'Billy'});
    assert.match(stale.status,/未操作/);
    assert.ok(stale.controls.some(n=>n.value==='Agnes'));
    session.close();
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
