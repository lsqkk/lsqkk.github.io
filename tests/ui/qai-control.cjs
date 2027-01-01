// Script only the model's decisions. Parent, children, browser, workspace and results run normally.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const origin='http://127.0.0.1:4321';
(async()=>{
  const browser=await chromium.launch();
  try{
    let lead=0,seen=0;
    const page=await browser.newPage({viewport:{width:375,height:760}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async r=>{
      const url=new URL(r.request().url());
      if(url.origin===origin){
        const file=path.resolve('dist','.'+url.pathname+(url.pathname.endsWith('/')?'index.html':''));
        if(!file.startsWith(path.resolve('dist')+path.sep))return r.abort();
        return r.fulfill({path:file,...(file.endsWith('.mjs')?{contentType:'text/javascript'}:{})}).catch(()=>r.abort());
      }
      if(url.searchParams.get('resourceRoute')==='qai-fetch'){

        return r.fulfill({json:{url:'https://example.com/',content:'<title>印刷</title><p>运费 8 元</p>'}});
      }
      if(!url.pathname.endsWith('/chat/completions'))return r.abort();
      const {messages,tools}=r.request().postDataJSON();
      const call=(name,args)=>({tool_calls:[{id:'act'+ ++seen,type:'function',function:{name,arguments:JSON.stringify(args)}}],content:''});
      let message;
      lead++;
      if(lead===1){
        assert.ok(!tools.some(t=>['browser','run_code','generate_document','assign'].includes(t.function.name)));
        message=call('ask_user',{questions:[{question:'金额多少？'}]});
      }else if(lead===2){
        assert.match(messages.at(-1).content,/128/);
        message={content:'准备报价'};
      }else if(lead===3)message=call('generate_document',{filename:'never.txt',content:'128'});
      else if(lead===4){
        assert.match(messages.at(-1).content,/拒绝/);
        message=call('generate_document',{filename:'final.txt',content:'128'});
      }else message={content:'已交付'};
      return r.fulfill({json:{choices:[{message:{role:'assistant',...message},finish_reason:message.tool_calls?'tool_calls':'stop'}]}});
    });
    page.setDefaultTimeout(8000);
    await page.goto(origin+'/a/qai/',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#starter-grid .task-tile');
    await page.evaluate(()=>localStorage.setItem('quark_llm_api_key','test-only'));
    await page.getByRole('combobox',{name:'执行权限'}).click();
    await page.getByRole('option',{name:'先看计划'}).click();
    await page.fill('#user-input','报价单');
    await page.click('#send-btn');
    await page.fill('.qai-decision textarea','128');
    await page.click('.qai-decision footer button:last-child');
    await page.click('.qai-plan-run');
    await page.waitForSelector('.qai-decision footer button:first-child');
    const stop=await page.locator('#stop-btn').boundingBox();
    assert.ok(stop&&stop.x+stop.width<=375,JSON.stringify(stop));
    await page.click('.qai-decision footer button:first-child');
    await page.click('.qai-decision footer button:last-child');
    await page.getByText('已交付',{exact:true}).first().waitFor();
    await page.click('#qai-work-open');
    const panel=page.locator('#qai-work-panel');
    await panel.getByText(/撤销上次写入/).waitFor();
    assert.match(await panel.innerText(),/final.txt/);
    assert.doesNotMatch(await panel.innerText(),/never.txt/);
    page.on('dialog',d=>d.accept());
    await panel.getByText(/撤销上次写入/).click();
    await panel.getByText(/撤销上次写入/).waitFor({state:'detached'});
    assert.doesNotMatch(await panel.innerText(),/final.txt/);
    assert.deepEqual(errors,[]);
    console.log('PASS plan -> clarify -> reject -> approve -> undo');
  }finally{await browser.close()}
})();
