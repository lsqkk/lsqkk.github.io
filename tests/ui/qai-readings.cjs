// In-process mailbox, isolated test accounts. No production requests or credentials.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const origin='https://lsqkk.github.io';
(async()=>{
  const {default:field}=await import('../../api/_qai-field.js');
  const browser=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  try{
    const open=async(owner,url)=>{
      const p=await browser.newPage();
      p.setDefaultTimeout(10000);
      await p.route('**/*',async r=>{
        const req=r.request(),u=new URL(req.url());
        if(u.searchParams.get('resourceRoute')==='qai-field'){
          assert.ok(req.headers().authorization);
          const body=req.postDataJSON();
          assert.doesNotMatch(JSON.stringify(body),/室温|labels|series/);
          let status=200,json;
          field({method:'POST',headers:{origin},body,fieldAccount:owner},{setHeader(){},status(n){status=n;return this},json(data){json=data}});
          return r.fulfill({status,json,headers:{'Access-Control-Allow-Origin':origin}});
        }
        if(u.origin!==origin)return r.abort();
        const file=path.resolve('dist','.'+u.pathname+(u.pathname.endsWith('/')?'index.html':''));
        if(!file.startsWith(path.resolve('dist')+path.sep))return r.abort();
        return r.fulfill({path:file,...(file.endsWith('.mjs')?{contentType:'text/javascript'}:{})}).catch(()=>r.abort());
      });
      if(owner==='guest')await p.addInitScript(()=>localStorage.setItem('quark_quota_session',JSON.stringify({token:'test-guest',expiresAt:Date.now()+120000})));
      await p.goto(url,{waitUntil:'domcontentloaded'});
      return p;
    };
    const page=await open('owner',origin+'/a/qai/');
    const start=async channel=>page.evaluate(async channel=>{
      const {hostField,readingPlan}=await import('/assets/js/qai-field.mjs');
      window.testResult=hostField(readingPlan({channel,question:'室温',unit:'°C',seconds:2,labels:channel==='number'?['甲','乙','丙']:['测试']}));
    },channel);
    await start('timer');
    await page.getByText('开始计时').click();
    await page.getByText('停止计时').click();
    await page.getByText('提交读数').click();
    assert.ok((await page.evaluate(()=>window.testResult)).answers[0].series[0][0]>=0);
    await start('sound');
    await page.getByText('采样 2 秒').click();
    await page.getByText('提交读数').click();
    assert.ok((await page.evaluate(()=>window.testResult)).answers[0].series[0].length>=15);
    await page.evaluate(()=>localStorage.setItem('quark_quota_session',JSON.stringify({token:'test-owner',expiresAt:Date.now()+120000})));
    await start('number');
    page.once('dialog',d=>d.accept());
    await page.getByText('改用已登录的手机扫码采集').click();
    const url=await page.locator('.field-dialog a').getAttribute('href');
    const guest=await open('guest',url);
    for(const [i,v] of ['-3','0','26.5'].entries())await guest.locator('.reading-item input').nth(i).fill(v);
    await guest.getByText('提交读数').click();
    await guest.getByText('已送回工作区').waitFor();
    await page.getByText('结束并使用数据').click();
    assert.deepEqual((await page.evaluate(()=>window.testResult)).answers[0].series,[[-3],[0],[26.5]]);
    console.log('PASS timer, synthetic microphone, encrypted numeric relay across two isolated browsers');
  }finally{await browser.close();}
})();
