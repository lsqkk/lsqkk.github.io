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
    let n=0,sideCalls=0,delayed=false;
    const bodies=[];
    const call=(name,args)=>({id:'step'+n,type:'function',function:{name,arguments:JSON.stringify(args)}});
    await page.route('**/*',async route=>{
      const url=route.request().url();
      if (url.startsWith(base) || url.includes('resourceRoute=qai-') || url.includes('/pyodide/')) return route.continue();
      if (!url.includes('chat/completions')) return route.abort();
      const body=route.request().postDataJSON();
      assert.equal(body.max_tokens,undefined);
      if (body.messages[0]?.content.includes('独立旁问')) {
        assert(!body.tools);
        assert(body.messages[1].content.includes('success-7'));
        assert(!body.messages[1].content.includes('导出 CSV'));
        assert(body.messages[1].content.includes('alpha\\tbeta'));
        sideCalls++;
        return route.fulfill({json:{choices:[{message:{role:'assistant',content:'side-answer-'+sideCalls},finish_reason:'stop'}]}});
      }
      bodies.push(body);
      n++;
      if(n===8) {
        delayed=true;
        await new Promise(resolve=>setTimeout(resolve,1500));
      }
      console.log('round',n);
      const steps={
        8:call('generate_document',{filename:'should-not-write.txt',content:'outdated'}),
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
      await page.waitForSelector('#starter-grid .task-tile');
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
      await page.waitForSelector('#starter-grid .task-tile');
      assert.equal(await page.locator('#starter-grid [data-lab]').count(),0);
      await page.click('[data-agent-mode=chat]');
      assert.equal(await page.textContent('#greeting-title'),'想聊点什么？');
      const first=await page.textContent('#starter-grid');
      await page.click('#rotate-starters');
      assert.notEqual(first,await page.textContent('#starter-grid'));
      await page.fill('#user-input','draft text');
      await page.locator('#starter-grid .task-tile').first().click();
      assert((await page.inputValue('#user-input')).includes('draft text'));
      await page.click('[data-agent-mode=work]');
      assert.equal(await page.textContent('#greeting-title'),'今天要做什么？');
      await page.click('#rotate-starters');
      assert.equal(await page.locator('#starter-grid [data-lab]').count(),1);
      await send('create','success-4');
      await page.reload({waitUntil:'domcontentloaded'});
      await page.locator('.history-item').first().click();
      await send('continue','success-7');
      await page.click('#qai-work-open');
      await page.locator('#work-panel summary').filter({hasText:/example\.txt\s*v2/}).click();
      await page.getByText('123',{exact:true}).first().waitFor();
      await page.locator('.work-tab-btn').filter({hasText:'复算'}).click();
      await page.locator('#work-panel .work-body summary').first().click();
      await page.locator('#work-panel input[type=file]').first().setInputFiles({name:'other.txt',mimeType:'text/plain',buffer:Buffer.from('19')});
      await page.getByText('换数据重新计算').click();
      await page.getByText('本次输出（节选）').click();
      await page.getByText('38',{exact:true}).waitFor();
      assert.equal(n,7);
      if(process.env.QAI_INSPECT) await page.locator('#qai-work-panel').screenshot({path:path.join(process.env.TEMP,'qai-run.png')});
      await page.getByText('存为技能草稿').click();
      await page.click('#test-skill-btn');
      await page.getByText(/路由检查 100 分/).waitFor();
      await page.click('#close-skills');
      await page.click('#qai-work-open');
      await page.locator('.work-tab-btn').filter({hasText:'记录'}).click();
      await page.getByText('保存当前状态',{exact:true}).click();
      await page.getByText('恢复快照',{exact:true}).waitFor({state:'attached'});
      await page.locator('.work-tab-btn').filter({hasText:'文件'}).click();
      await page.getByText('摘录网页选段').click();
      await page.fill('.work-clip input','https://example.com/path?secret=private');
      await page.fill('.work-clip textarea','Sales: 42');
      await page.getByText('保存到证据').click();
      await page.locator('.work-tab-btn').filter({hasText:'证据'}).click();
      assert.equal(await page.locator('.work-link').first().getAttribute('href'),'https://example.com/path');
      await page.locator('.work-tab-btn').filter({hasText:'记录'}).click();
      await page.locator('.work-audit summary').first().click();
      page.once('dialog',d=>d.accept());
      await page.getByText('恢复快照',{exact:true}).click();
      await page.locator('.work-file-name').first().waitFor();
      assert.equal(await page.locator('.work-file-name').count(),1);
      const probes=await page.evaluate(async()=>{
        const {executeInBrowserSandbox:run}=await import('/assets/js/qai-sandbox.mjs');
        const a=await run({code:'for(let i=0;i<60;i++) fs.writeFile("tmp/"+i,"x");console.log(fs.readdirSync("tmp").length);outputFile("test.txt","test")',artifacts:'none'});
        const b=await run({code:'fs.writeFile("a","x".repeat(1000000));fs.appendFileSync("a","!");fs.writeFile("b","x");fs.rm("b");outputFile("out.txt",fs.readFile("a"));console.log(JSON.parse(fs.readFile(".capabilities.json")).text_file_limit)',artifacts:'explicit'});
        const {createQaiAgentTools}=await import('/assets/js/qai-tools.mjs');
        const tools=createQaiAgentTools({workspaceId:'probe'});
        const call=async(name,args)=>(await tools.find(t=>t.definition.function.name===name).run(args)).result;
        const doc=await call('generate_document',{filename:'test.html',content:'<p>Safe</p><script>window.fail=true</script>'});
        const parsed=await call('html_parse',{file_id:doc.data.file_id,selector:'p'});
        const layout=await call('render_preview',{code:'<div style="width:600px">wide</div><script>window.parent.fail=true</script>'});
        return [layout.data.views.map(v=>!!v.overflow.length),a.data.stdout.trim(),a.data.raw_artifacts.length,b.data.stdout.trim(),b.data.raw_artifacts.length,b.data.raw_artifacts[0]?.content.length,parsed.data.rows[0],!!window.fail];
      });
      assert.deepEqual(probes,[[true,false],'60',0,'4000000',1,1000001,'Safe',false]);
      console.log('PASS snapshot / clip / restore / sandbox policies / HTML');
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
      const last=page.locator('#chat-history .bot-msg .markdown-content').last();
      await last.evaluate(el=>{
        const range=document.createRange();
        const control=document.createElement('button');
        control.textContent='导出 CSV';
        const table=document.createElement('table');
        table.innerHTML='<tr>\n<td>alpha</td>\n<td>beta</td>\n</tr>';
        el.prepend(control,table);
        range.selectNodeContents(el);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
      });
      await page.locator('.excerpt-menu button').first().click();
      await page.fill('#side-form textarea','private question');
      await page.click('#side-form button');
      await page.getByText('side-answer-1',{exact:true}).waitFor();
      await page.click('#side-close');
      await page.reload({waitUntil:'domcontentloaded'});
      await page.locator('.history-item').first().click();
      await page.getByRole('button',{name:'旁问 (1)',exact:true}).click();
      await page.getByText('side-answer-1',{exact:true}).waitFor();
      await page.click('#side-close');
      await page.fill('#user-input','please write');
      await page.click('#send-btn');
      await page.waitForTimeout(250);
      assert(delayed);
      await page.fill('#user-input','不要写文件，给一句话');
      await page.click('#qai-supplement');
      await page.getByText('success-9',{exact:true}).waitFor();
      const messages=JSON.stringify(bodies.at(-1).messages);
      assert(messages.includes('不要写文件'));
      assert(!messages.includes('private question') && !messages.includes('side-answer-1'));
      assert.equal(await page.locator('#chat-history').getByText('should-not-write.txt').count(),0);
      await page.getByRole('button',{name:'旁问 (1)',exact:true}).click();
      if (process.env.QAI_SHOT) await page.screenshot({path:'qai-side.png'});
      await page.getByText('引用到主对话').click();
      assert.match(await page.inputValue('#user-input'),/side-answer-1/);
      await page.click('#side-close');
      await page.locator('#chat-history').evaluate(el=>{el.scrollTop=0;});
      await page.click('#jump-latest');
      assert(await page.locator('#chat-history').evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<2));
      console.log('PASS rotation / side thread isolation / live steering');
      await page.fill('#user-input','');
      await page.click('#new-chat-btn');
      await page.click('#open-labs');
      await page.click('#lab-list [data-lab=teach]');
      if (process.env.QAI_SHOT) await page.screenshot({path:'qai-teach.png'});
      await page.getByText('用 10 条示例试试').click();
      await page.getByRole('button',{name:'退款相关',exact:true}).click();
      await page.getByRole('button',{name:'技术故障',exact:true}).click();
      await page.getByText('把统计填入对话框').click();
      const prompt=await page.inputValue('#user-input');
      assert.match(prompt,/manually_labeled/);
      assert(!prompt.includes('付款两次'));
      console.log('PASS teach');
      if(process.env.QAI_LIVE) {
        if(!process.env.QAI_TEST_SESSION) throw Error('Live tests need a test account QAI_TEST_SESSION');
        await page.evaluate(session=>localStorage.setItem('quark_quota_session',session),process.env.QAI_TEST_SESSION);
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
          await page.click('#open-labs');
          await page.click('#lab-list [data-lab='+mode+']');
          await page.getByText('生成二维码和链接').click();
          const url=await page.locator('.field-dialog a').getAttribute('href');
          const guest=await browser.newPage({viewport:{width:390,height:840}});
          await serveDist(guest);
          await guest.addInitScript(({session,origin})=>{
            if(location.origin===origin)localStorage.setItem('quark_quota_session',session);
          },{session:process.env.QAI_TEST_SESSION,origin:base});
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
          await page.getByRole('button',{name:'结束并使用数据'}).click();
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
