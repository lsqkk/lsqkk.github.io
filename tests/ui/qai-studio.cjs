const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const path=require('node:path');
const base='http://127.0.0.1:4321';
(async()=>{
  const browser=await chromium.launch({args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(6500);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const shot=async(name,locator=page)=>{if(process.env.QAI_INSPECT)await locator.screenshot({path:path.join(process.env.TEMP,'qai-'+name+'.png')});};
    const tasks=[];
    let api=0;
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===base){
        const file=path.resolve('dist','.'+url.pathname+(url.pathname.endsWith('/')?'index.html':''));
        if(!file.startsWith(path.resolve('dist')+path.sep))return route.abort();
        return route.fulfill({path:file,...(file.endsWith('.mjs')?{contentType:'text/javascript'}:{})}).catch(()=>route.abort());
      }
      if(url.pathname==='/api/qai-tasks'||url.searchParams.get('resourceRoute')==='qai-fetch'){
        api++;
        assert(req.headers().authorization);
        if(url.pathname==='/api/qai-tasks'){
          const data=req.postDataJSON();
          if(data.op==='start'){
            tasks.unshift({...data,id:'abc',state:'done',result:'周报先写风险',a:'一',b:'二',due:Date.now()});
            return route.fulfill({json:{id:'abc'}});
          }
          return route.fulfill({json:{tasks,task:tasks[0]}});
        }
        const target=url.searchParams.get('url');
        const content=target.endsWith('/b')?'<p>第二页</p>':'<title>Demo</title><a href="/b">下一页</a><a href="javascript:alert()">bad</a><form action="/find"><input name="q"></form><script>window.leak=1</script>';
        return route.fulfill({json:{content,url:target}});
      }
      return route.abort();
    });
    await page.goto(base+'/a/qai/',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#starter-grid .task-tile');
    await shot('welcome');
    await page.click('#qai-work-open');
    await page.locator('#work-panel .work-empty').waitFor();
    await shot('empty');

    await page.click('#qai-team');
    await page.locator('.qai-studio a').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(api,0);
    await page.evaluate(()=>localStorage.setItem('quark_quota_session',JSON.stringify({
      token:btoa(JSON.stringify({sub:'1'.repeat(64)}))+'.mock',expiresAt:Date.now()+60000
    })));
    await page.click('#qai-team');
    await page.getByText('还没有后台任务').waitFor();
    await page.selectOption('[aria-label=任务类型]','learn');
    await page.fill('[aria-label=任务内容]','这周的周报先写风险');
    await shot('team');
    await page.getByText('交给后台').click();
    const result=page.locator('.qai-studio details').first();
    await result.locator('summary').first().click();
    await result.locator('input').fill('周报');
    await result.getByText('采用这条习惯').click();
    const methods=()=>page.evaluate(async()=>(await import('/assets/js/qai-team.mjs')).activeMethods('生成周报'));
    assert.equal((await methods())[0].rule,'周报先写风险');
    await result.locator('textarea').fill('第二版');
    await result.getByText('采用这条习惯').click();
    await page.locator('.qai-studio summary').filter({hasText:'周报 · 启用'}).click();
    await page.getByText('还原上版').click();
    assert.equal((await methods())[0].rule,'周报先写风险');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#qai-browser').count(),0);
    const urls=await page.evaluate(async()=>{
      const {navigatorSession}=await import('/assets/js/qai-browser.mjs');
      const go=navigatorSession();
      const reject=()=>{throw Error('意外的手工确认')};
      const home=await go({action:'open',url:'https://example.com'},reject);
      const sub=await go({action:'click',index:1},reject);
      await go({action:'back'},reject);
      const result=await go({action:'search',query:'abc'},reject);
      return [home.links.length,sub.text,result.url];
    });
    assert.deepEqual(urls,[1,'第二页','https://example.com/find?q=abc']);
    assert.equal(await page.evaluate(()=>window.leak),undefined);
    const test=await page.evaluate(async()=>{
      const {trial}=await import('/assets/js/qai-trial.mjs');
      return trial('<input id="amount"><button onclick="document.getElementById(\'result\').innerText=Number(document.getElementById(\'amount\').value)*3">算</button><p id="result"></p>',
        [{op:'fill',selector:'#amount',value:'7'},{op:'click',selector:'button'},{op:'expect',selector:'#result',value:'21'}],375);
    });
    assert.equal(test.steps.length,3);
    assert.ok(test.steps.every(s=>s.ok));
    assert.match(test.final.text,/21/);
    assert.deepEqual(errors,[]);
    console.log('PASS guest gate, team, preference adoption and rollback, browse/search/back, no manual capture, UI trial');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
