const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch();
  try{
    const p=await browser.newPage();
    const leaks=[];
    await p.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin==='http://127.0.0.1:4321')return r.continue();
      if(u.hostname==='blocked.invalid')leaks.push(u.href);
      return r.abort();
    });
    await p.goto('http://127.0.0.1:4321/a/qai/',{waitUntil:'domcontentloaded'});
    const test=await p.evaluate(async()=>{
      const {capture}=await import('/assets/js/qai-visual.mjs');
      const source='<style>body{background:#0b2458;color:white}h1{font-size:48px}div{margin-top:220px} @media(max-width:500px){body{background:#126534}}</style><script>parent.bad=1</script><iframe src="https://blocked.invalid/frame"></iframe><h1 onclick="parent.bad=1">Hello Q-AI</h1><a href="/doc">Go to docs</a><img src="https://blocked.invalid/image"><p>Another paragraph</p><div style="background:url(https://blocked.invalid/style)">Test</div>';
      const {views}=await capture(source,'https://example.com/',async()=>{throw Error()});
      const colors=[];
      for(const v of views){
        const image=new Image();image.src=v.image;await image.decode();
        const c=document.createElement('canvas').getContext('2d');c.drawImage(image,0,0);
        colors.push([...c.getImageData(15,90,1,1).data]);
      }
      const blank=await capture('<div id="root"></div>','https://example.com/',()=>{}).then(()=>false,()=>true);
      return {colors,blank,links:views.map(v=>v.targets[0]?.href),bad:!!window.bad};
    });
    console.log(test);
    assert.ok(test.blank&&!test.bad&&test.colors[0][2]>test.colors[0][0]+40&&test.colors[1][1]>test.colors[1][0]+40);
    assert.deepEqual(test.links,['https://example.com/doc','https://example.com/doc']);
    assert.deepEqual(leaks,[]);
    for(const [i,url] of (process.argv.slice(2)).entries()){
      const page=await p.evaluate(async url=>{
        const {navigatorSession}=await import('/assets/js/qai-browser.mjs');
        const data=await navigatorSession({})({action:'open',url,save_screenshot:true});
        return {error:data.captureError,title:data.title,skipped:data.skipped,provider:data.views?.[0]?.provider,images:data.views?.map(x=>x.image)};
      },url);
      console.log(url,page.title,page.error,page.skipped);
      assert.ok(page.images?.length);
      for(const [j,src] of page.images.entries()){
        require('fs').writeFileSync(path.join(process.env.TEMP,'qai-visual-'+i+'-'+j+'.jpg'),Buffer.from(src.split(',')[1],'base64'));
      }
    }
  }finally{await browser.close()}
})();
