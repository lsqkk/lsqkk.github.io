// Test the actual signed production request path with no preview host, no
// localhost exception, no model credentials and no deployed API changes.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const path=require('node:path');
const crypto=require('node:crypto');
(async()=>{
  process.env.FIREBASE_SERVICE_ACCOUNT=crypto.randomBytes(32).toString('hex');
  const {issueQuotaSession}=await import('../../api/_quota-session.js');
  const {default:resources}=await import('../../api/resources.js');
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();
    const origin='https://lsqkk.github.io';
    let count=0;
    await page.route('**/*',async route=>{
      const req=route.request(), url=new URL(req.url());
      if(url.origin===origin){
        if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><main></main>'});
        if(!/^\/assets\/js\/[\w-]+\.mjs$/.test(url.pathname))return route.abort();
        return route.fulfill({path:path.resolve('dist','.'+url.pathname),contentType:'application/javascript'});
      }
      if(url.origin!=='https://api.130923.xyz'||url.pathname!=='/api/resources')return route.abort();
      assert.ok(req.headers().authorization);
      count++;
      const input={query:Object.fromEntries(url.searchParams),method:'GET',headers:req.headers()};
      const output={headers:{},status(n){this.code=n;return this},setHeader(k,v){this.headers[k]=v},end(){},json(value){this.value=value}};
      await resources(input,output);
      return route.fulfill({status:output.code,headers:output.headers,json:output.value});
    });
    await page.goto(origin);
    const result=await page.evaluate(async session=>{
      const {navigatorSession,localView}=await import('/assets/js/qai-browser.mjs');
      const {saveQuotaSession}=await import('/assets/js/quota-session.mjs');
      const move=navigatorSession(),url='https://docs.python.org/zh-cn/3/';
      const loggedOut=await move({action:'open',url}).then(()=>'',e=>e.message);
      saveQuotaSession(session);
      const first=await move({action:'open',url});
      const lazy=!first.views;
      const page=await move({action:'read',save_screenshot:true});
      const sizes=page.views?.map(v=>[v.width,v.image.length]);
      saveQuotaSession(null);
      const expired=await move({action:'read'}).then(()=>'',e=>e.message);
      return {localView,loggedOut,expired,lazy,sizes};
    },issueQuotaSession('isolated-test'));
    console.log(result,count);
    assert.match(result.loggedOut,/登录/);assert.match(result.expired,/登录/);
    assert.equal(result.localView,false);assert.equal(result.lazy,true);
    assert.deepEqual(result.sizes?.map(x=>x[0]),[1280,390]);
    assert.ok(result.sizes.every(x=>x[1]>5000)&&count>1&&count<=9);
  }finally{await browser.close()}
})();
