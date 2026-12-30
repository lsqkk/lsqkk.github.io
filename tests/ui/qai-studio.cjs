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
    await page.click('#qai-work-close');
    await page.click('#qai-team');
    await page.locator('.qai-studio a').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(api,0);
    await page.evaluate(()=>localStorage.setItem('quark_quota_session',JSON.stringify({
      token:btoa(JSON.stringify({sub:'1'.repeat(64)}))+'.mock',expiresAt:Date.now()+60000
    })));
    await page.click('#qai-team');
    await page.getByText('还没有后台任务').waitFor();
    await page.selectOption('[aria-label=协作方式]','learn');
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
    await page.click('#qai-browser');
    await page.fill('[aria-label=网页地址]','https://example.com');
    await page.locator('.qai-studio').getByText('打开',{exact:true}).click();
    await page.getByText('页面链接 · 1').click();
    await page.locator('.studio-reader details button').first().click();
    await page.getByText('第二页').waitFor();
    await page.getByText('后退',{exact:true}).click();
    await page.getByPlaceholder('在这个网站搜索').fill('abc');
    await page.locator('.qai-studio').getByText('搜索',{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('[aria-label=网页地址]').value.endsWith('/find?q=abc'));
    assert.equal(await page.evaluate(()=>window.leak),undefined);
    await shot('browser');
    await page.getByText('截取画面',{exact:true}).click();
    const canvas=page.locator('.shot-stage canvas');
    await canvas.waitFor();
    const box=await canvas.boundingBox();
    const width=await canvas.evaluate(c=>c.width);
    await page.mouse.move(box.x+10,box.y+10);await page.mouse.down();
    await page.mouse.move(box.x+box.width*.65,box.y+box.height*.65);await page.mouse.up();
    assert((await canvas.evaluate(c=>c.width))<width);
    await page.getByText('使用这张图').click();
    await page.locator('#attachment-strip img').waitFor();
    const test=await page.evaluate(async()=>{
      const {trial}=await import('/assets/js/qai-trial.mjs');
      return trial('<input id="amount"><button onclick="document.getElementById(\'result\').innerText=Number(document.getElementById(\'amount\').value)*3">算</button><p id="result"></p>',
        [{op:'fill',selector:'#amount',value:'7'},{op:'click',selector:'button'},{op:'expect',selector:'#result',value:'21'}],375);
    });
    assert.equal(test.steps.length,3);
    assert.ok(test.steps.every(s=>s.ok));
    assert.match(test.final.text,/21/);
    assert.deepEqual(errors,[]);
    console.log('PASS guest gate, team, preference adoption and rollback, browse/search/back, single-frame crop, UI trial');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
