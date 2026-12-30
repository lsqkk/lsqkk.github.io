const assert = require('node:assert/strict');
const {chromium}=require('playwright');
const path=require('node:path');
async function serveDist(page) {
  if (!process.env.QAI_DIST) return;
  await page.route(base+'/**',async route=>{
    const name=decodeURIComponent(new URL(route.request().url()).pathname);
    const file=path.resolve('dist','.'+name+(name.endsWith('/')?'index.html':''));
    if (!file.startsWith(path.resolve('dist')+path.sep)) return route.abort();
    await route.fulfill({path:file,...(file.endsWith('.mjs')?{contentType:'text/javascript'}:{})}).catch(()=>route.abort());
  });
}
const base=process.env.BASE_URL || 'http://127.0.0.1:4321';
(async()=>{
  const browser=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  try {
    const page=await browser.newPage();
    page.setDefaultTimeout(18000);
    page.on('pageerror',e=>console.log('page error',e.message));
    let n=0;
    const call=(name,args)=>({id:'step'+n,type:'function',function:{name,arguments:JSON.stringify(args)}});
    await page.route('**/*',async route=>{
      const url=route.request().url();
      if (url.startsWith(base) || url.includes('resourceRoute=qai-') || url.includes('/pyodide/')) return route.continue();
      if (!url.includes('chat/completions')) return route.abort();
      const body=route.request().postDataJSON();
      assert.equal(body.max_tokens,undefined);
      n++;
      console.log('round',n);
      const steps={
        1:call('generate_document',{filename:'example.txt',content:'12'}),
        2:call('run_code',{language:'js',code:'console.log(Number(fs.readFileSync("example.txt"))*2)'}),
        3:call('add_session_todo',{text:'复核结果'}),
        5:call('list_files',{}),
        6:call('generate_document',{filename:'example.txt',content:'3',append:true})
      };
      if (n===6) assert.match(body.messages.at(-1).content,/example.txt/);
      const message=steps[n]?{role:'assistant',tool_calls:[steps[n]],content:''}:{role:'assistant',content:'success-'+n};
      await route.fulfill({json:{choices:[{message,finish_reason:steps[n]?'tool_calls':'stop'}]}});
    });
    await serveDist(page);
    if(process.env.QAI_SHOT) await page.setViewportSize({width:390,height:844});
    await page.goto(base+'/a/qai/',{waitUntil:'domcontentloaded'});
    if (process.env.QAI_SHOT) {
      await page.waitForSelector('[data-lab=blind]');
      await page.waitForTimeout(600);
      await page.screenshot({path:'qai-mobile.png'});
      await page.setViewportSize({width:1366,height:800});
      await page.reload({waitUntil:'domcontentloaded'});
      await page.waitForTimeout(350);
      await page.screenshot({path:'qai-desktop.png'});
    }
    await page.evaluate(()=>localStorage.setItem('quark_llm_api_key','test-only'));
    const send=async(text,expected)=>{
      await page.fill('#user-input',text);
      await page.click('#send-btn');
      await page.getByText(expected,{exact:true}).first().waitFor();
    };
    try {
      await send('create','success-4');
      await page.reload({waitUntil:'domcontentloaded'});
      await page.locator('.history-item').first().click();
      await send('continue','success-7');
      await page.click('#qai-work-open');
      await page.locator('#work-panel summary').filter({hasText:'example.txt · v2'}).click();
      await page.getByText('123',{exact:true}).first().waitFor();
      await page.getByText('换数据复算 1').click();
      await page.locator('#work-panel summary').first().click();
      await page.locator('#work-panel input[type=file]').first().setInputFiles({name:'other.txt',mimeType:'text/plain',buffer:Buffer.from('19')});
      await page.getByText('本地复算 · 0 Token').click();
      await page.getByText('38',{exact:true}).waitFor();
      assert.equal(n,7);
      const checks=await page.evaluate(async()=>{
        const {openWorkspace,discardWorkspace,hydrateCards}=await import('/assets/js/qai-workspace.mjs');
        const chat=JSON.parse(localStorage.deepseekChats)[0];
        const hydrated=await hydrateCards(chat);
        const original=await openWorkspace(chat.workspaceId);
        const forkId=crypto.randomUUID();
        await original.fork(forkId);
        const fork=await openWorkspace(forkId),stale=await openWorkspace(forkId);
        fork.vfs.upsert({filename:'example.txt',content:'branch'});
        await fork.commit();
        let collision=false;
        stale.vfs.upsert({filename:'example.txt',content:'stale'});
        try { await stale.commit(); } catch {collision=true;}
        const copy=(await openWorkspace(forkId)).vfs.get('example.txt').content;
        await discardWorkspace(forkId);
        const empty=(await openWorkspace(forkId)).vfs.list().length;
        return [original.vfs.get('example.txt').content,copy,collision,empty,hydrated.messages[1].deliverables[0].content];
      });
      assert.deepEqual(checks,['123','branch',true,0,'12']);
      console.log('PASS reload / append / replay / export / fork / conflict / deletion');
      await page.keyboard.press('Escape');
      await page.click('#new-chat-btn');
      await page.click('[data-lab=teach]');
      await page.getByText('载入示例').click();
      await page.getByText('开始教').click();
      await page.getByRole('button',{name:'退款相关',exact:true}).click();
      await page.getByRole('button',{name:'技术故障',exact:true}).click();
      await page.getByText('仅交回类别与计数').click();
      const prompt=await page.inputValue('#user-input');
      assert.match(prompt,/manually_labeled/);
      assert(!prompt.includes('付款两次'));
      console.log('PASS teach');
      if(process.env.QAI_LIVE) {
        const test=await page.evaluate(async()=>{
          const {createQaiAgentTools}=await import('/assets/js/qai-tools.mjs');
          const tools=createQaiAgentTools({workspaceId:'test'});
          const fetcher=tools.find(t=>t.definition.function.name==='fetch_url');
          const out=await fetcher.run({url:'https://api.github.com/zen',mode:'raw',save_to_workspace:true,filename:'zen.txt'});
          return out.result;
        });
        console.log('fetch',test.ok,test.error || test.data.filename);
        assert(test.ok);
        await page.click('#new-chat-btn');
        for(const mode of ['blind','sound']) {
          await page.click('[data-lab='+mode+']');
          await page.getByText('创建扫码入口').click();
          const url=await page.locator('.field-dialog a').getAttribute('href');
          const guest=await browser.newPage({viewport:{width:390,height:840}});
          await serveDist(guest);
          await guest.goto(url,{waitUntil:'domcontentloaded'});
          if(mode==='blind'){
            await guest.getByText('开始盲测').click();
            await guest.locator('#field button').first().click();
          } else {
            await guest.getByText('启用麦克风并采样').click();
            await guest.getByText('启用麦克风并采样').last().click();
            await guest.getByText('提交两组读数').click();
          }
          await guest.getByText('已送回工作区').waitFor();
          await page.getByText('结束并使用数据').click();
          await page.getByText('下载现场数据').waitFor();
          console.log('PASS live',mode);
          await page.keyboard.press('Escape');
          await guest.close();
        }
        if (process.env.QAI_SQL) {
          const result=await page.evaluate(async()=>{
            const {executeInBrowserSandbox}=await import('/assets/js/qai-sandbox.mjs');
            return executeInBrowserSandbox({language:'python',code:"import sqlite3\nprint(sqlite3.connect(':memory:').execute('select 3+4').fetchone()[0])"});
          });
          console.log('SQL',result.data?.stdout,result.error);
          assert.equal(result.data?.stdout.trim(),'7');
        }
      }
    } catch(e) {
      console.log((await page.locator('body').innerText()).slice(-900));
      throw e;
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
