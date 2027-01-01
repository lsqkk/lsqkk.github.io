// Script only the model's decisions. Parent, children, browser, workspace and results run normally.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const origin='http://127.0.0.1:4321';
(async()=>{
  const browser=await chromium.launch();
  try{
    let lead=0,workers=0,seen=0,revised=false,read=false,generated=false;
    const page=await browser.newPage();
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
        read=true;
        return r.fulfill({json:{url:'https://example.com/',content:'<title>印刷</title><p>运费 8 元</p>'}});
      }
      if(!url.pathname.endsWith('/chat/completions'))return r.abort();
      const {messages,tools}=r.request().postDataJSON();
      const call=(name,args)=>({tool_calls:[{id:'act'+ ++seen,type:'function',function:{name,arguments:JSON.stringify(args)}}],content:''});
      let message;
      const prev=messages.at(-1);
      if(messages[0].content.includes('只完成分给你的工作')){
        workers++;
        assert.ok(!tools.some(t=>t.function.name==='read_file'));
        assert.ok(!tools.some(t=>['assign','generate_document','run_code'].includes(t.function.name)));
        const {you,feedback}=JSON.parse(messages[1].content);
        if(feedback){
          assert.match(feedback,/漏算运费/);
          revised=true;
          message={content:'总价 224 元'};
        }else if(you==='算价'){
          if(prev.role==='tool'){
            assert.match(prev.content,/216/);
            message={content:'216 元'};
          }else message=call('calculate_math',{expression:'20*12*0.9'});
        }else if(prev.role!=='tool')message=call('browser',{action:'open',url:'https://example.com/'});
        else if(messages.length===4){
          assert.match(prev.content,/运费 8/);
          message=call('contact',{name:'算价',message:'漏算运费 8 元'});
        }else message={content:'需加运费'};
      }else{
        lead++;
        if(lead===1){
          assert.ok(tools.some(t=>t.function.name==='assign'));
          message=call('assign',{tasks:[{name:'算价',scope:'web',goal:'算印刷费'},{name:'核对',scope:'web',goal:'检查运费'}]});
        }else if(lead===2){
          assert.match(prev.content,/总价 224 元/);
          message=call('generate_document',{filename:'quote.txt',content:'224 元'});
        }else{
          generated=prev.content.includes('quote.txt');
          message={content:'交付完成'};
        }
      }
      return r.fulfill({json:{choices:[{message:{role:'assistant',...message},finish_reason:message.tool_calls?'tool_calls':'stop'}]}});
    });
    await page.goto(origin+'/a/qai/',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#starter-grid .task-tile');
    await page.evaluate(()=>{
      localStorage.setItem('quark_llm_api_key','test-only');
      localStorage.setItem('quark_quota_session',JSON.stringify({token:btoa(JSON.stringify({sub:'1'.repeat(64)}))+'.mock',expiresAt:Date.now()+60000}));
    });
    await page.fill('#user-input','帮我核算印刷费和配送费，交付报价单');
    await page.click('#send-btn');
    await page.getByText('交付完成',{exact:true}).first().waitFor({timeout:12000}).catch(async e=>{console.log(errors,(await page.locator('body').innerText()).slice(-700));throw e;});
    assert.ok(revised&&read&&generated);
    assert.equal(workers,6);
    assert.equal(lead,3);
    assert.deepEqual(errors,[]);
    assert.ok(await page.locator('.crew-step').count()>=3);
    console.log('PASS two workers, browser, calculator, contact, revision, file delivery');
  }finally{await browser.close();}
})();
