// Requires scripts/qai-preview.mjs. The remote target is public. No LLM credentials used.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const origin='http://127.0.0.1:4321';
(async()=>{
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(12000);
    let n=0;
    await page.route('**/*',async r=>{
      const url=new URL(r.request().url());
      if(url.origin===origin)return r.continue();
      if(!url.pathname.endsWith('/chat/completions'))return r.abort();
      const body=r.request().postDataJSON();
      assert.ok(!body.tools.some(t=>t.function.name==='assign'));
      assert.ok(!body.messages[0].content.includes('parallel-work'));
      const action=(args)=>({role:'assistant',content:'',tool_calls:[{id:'call'+n,type:'function',function:{name:'browser',arguments:JSON.stringify(args)}}]});
      const message=++n===1?action({action:'open',url:'https://docs.python.org/zh-cn/3/',save_screenshot:true}):n===2?action({action:'click',index:1}):{role:'assistant',content:'检查完成'};
      await r.fulfill({json:{choices:[{message,finish_reason:n<3?'tool_calls':'stop'}]}});
    });
    await page.goto(origin+'/a/qai/',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#starter-grid .task-tile');
    await page.evaluate(()=>localStorage.setItem('quark_llm_api_key','test-only'));
    await page.click('#settings-btn');
    await page.getByText('智能增强',{exact:true}).first().click();
    assert.equal(await page.isChecked('#crew-toggle'),true);
    await page.locator('#crew-toggle').evaluate(el=>el.click());
    await page.click('#save-settings');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('quark_llm_params')).multiAgent),false);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.fill('#user-input','找一下 Python 中文文档，看看里面第一条链接指向什么');
    await page.click('#send-btn');
    await page.getByText('检查完成',{exact:true}).first().waitFor({timeout:70000});
    assert.equal(await page.locator('.qai-capture img:visible').count(),2);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('#history-list').getByText(/找一下 Python/).first().click();
    await page.locator('.qai-capture img').first().waitFor();
    assert.equal(await page.locator('.qai-capture img').count(),2);
    const result=await page.evaluate(async()=>{
      const {sessions,navigatorSession}=await import('/assets/js/qai-browser.mjs');
      const c=new AbortController();
      const agent=sessions({seeds:[],signal:c.signal,anchor:document.querySelector('#user-input')});
      const ui=await agent.trial('<input type="number" id="q"><button onclick="document.querySelector(\'output\').textContent=Number(document.querySelector(\'input\').value)*12*.9+8">计算</button><output></output>',
        [{op:'fill',selector:'#q',value:20},{op:'click',selector:'button'},{op:'expect',selector:'output',value:'224'}],'报价');
      const move=navigatorSession();
      const home=await move({action:'open',save_screenshot:true,url:'https://docs.python.org/zh-cn/3/'});
      const target=home.views[0].targets.find(t=>t.href!==home.url&&t.href.startsWith('https://docs.python.org/'));
      const link=await move({action:'click',width:1280,x:target.x+target.w/2,y:target.y+target.h/2});
      return {ui,href:link.url,original:home.url};
    });
    assert.notEqual(result.href,result.original);
    assert.equal(result.ui.failed,false,JSON.stringify(result.ui));
    assert.deepEqual(result.ui.results.map(v=>v.width),[1024,375]);
    assert.deepEqual(errors,[]);
    const deny=await page.request.post(origin+'/__qai/view',{data:{url:'https://example.com/'}});
    assert.equal(deny.status(),403);
    console.log('PASS persisted off switch, autonomous public browsing by DOM and coordinates, isolated interactive quote at both widths, foreign request denied');
  }finally{await browser.close();}
})();
