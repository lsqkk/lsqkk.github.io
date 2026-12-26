const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
let playwright;try{playwright=require('playwright')}catch{const {execFileSync}=require('node:child_process');const root=execFileSync('npm.cmd',['root','-g'],{encoding:'utf8',shell:true}).trim();playwright=require(path.join(root,'playwright'))}
const base=process.env.BASE_URL||'http://127.0.0.1:4321';
(async()=>{const browser=await playwright.chromium.launch();let count=0;const check=(name,ok)=>{assert(ok,name);count++};try{
for(const theme of ['light','dark'])for(const width of [320,390,768,1440]){
const ctx=await browser.newContext({viewport:{width,height:900},colorScheme:theme,reducedMotion:'reduce'});
await ctx.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());const page=await ctx.newPage();
await page.goto(base+'/a/360/',{waitUntil:'domcontentloaded'});await page.waitForTimeout(300);
if(width<=768)await page.locator('#panelToggleBtn').click();
const rect=await page.locator('#leftPanel').boundingBox();check('360 panel fits '+width+' '+theme,rect&&rect.x>=15&&rect.x+rect.width<=width-15);
await page.locator('#collapseLeft').click();check('panel closes',!(await page.locator('#leftPanel').isVisible()));check('toggle state closes',await page.locator('#panelToggleBtn').getAttribute('aria-expanded')==='false');
await page.locator('#panelToggleBtn').click();check('panel reopens',await page.locator('#leftPanel').isVisible());check('toggle state opens',await page.locator('#panelToggleBtn').getAttribute('aria-expanded')==='true');
await page.locator('#mapToggleBtn').click();check('map expands',await page.locator('.map-card.expanded').count()===1);await page.locator('#mapToggleBtn').click();
if([390,1440].includes(width))await page.screenshot({path:path.resolve('test-results/ui-polish/360-'+width+'-'+theme+'.png')});
await page.goto(base+'/a/360/manage',{waitUntil:'domcontentloaded'});await page.waitForTimeout(150);check('manage fits '+width+' '+theme,await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));check('manage shares background',await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor===getComputedStyle(el).getPropertyValue('--page-bg').trim()||getComputedStyle(el).backgroundColor!=='rgba(0, 0, 0, 0)'));
if([390,1440].includes(width))await page.screenshot({path:path.resolve('test-results/ui-polish/360-manage-'+width+'-'+theme+'.png'),fullPage:true});await ctx.close();
}
// Check the map layout without depending on an external tile or script provider.
const mapContext = await browser.newContext();
await mapContext.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
const mapPage = await mapContext.newPage();
await mapPage.goto(base + '/a/map/', { waitUntil: 'domcontentloaded' });
const mapLayout = () => mapPage.evaluate(() => {
  const sidebar = document.querySelector('.map-sidebar').getBoundingClientRect();
  const content = ['.map-brand', '#search-form', '.map-tabs', '.map-pane-scroll']
    .map(selector => document.querySelector(selector).getBoundingClientRect());
  return { top: sidebar.top, bottom: sidebar.bottom, height: sidebar.height,
    contentFits: content.every(rect => rect.top >= sidebar.top && rect.bottom <= sidebar.bottom + 1),
    contentHeight: content.at(-1).height };
});
for (const [width, height] of [[1440, 820], [1000, 480], [999, 620], [390, 760], [390, 380]]) {
  await mapPage.setViewportSize({ width, height });
  const expanded = await mapLayout();
  check('map controls fit inside the expanded panel at ' + width + '×' + height,
    expanded.contentFits && expanded.contentHeight > 0 && expanded.bottom <= height);
  if (width >= 1000) {
    check('floating map workspace uses the viewport height', expanded.top === 14 && expanded.bottom === height - 26);
  }
  await mapPage.evaluate(() => {
    document.querySelector('#pane-explore').hidden = true;
    document.querySelector('#pane-directions').hidden = false;
  });
  check('changing map tabs keeps the workspace height stable', (await mapLayout()).height === expanded.height);
  await mapPage.evaluate(() => {
    document.querySelector('#workspace').hidden = true;
    document.querySelector('#map-app').classList.add('is-collapsed');
  });
  if (width >= 1000 || width <= 680) check('collapsed map workspace fits the launcher', (await mapLayout()).height < 112);
  await mapPage.evaluate(() => {
    document.querySelector('#workspace').hidden = false;
    document.querySelector('#map-app').classList.remove('is-collapsed');
    document.querySelector('#pane-directions').hidden = true;
    document.querySelector('#pane-explore').hidden = false;
  });
}
await mapContext.close();

// Use the real local translation engine with deterministic service responses.
const ctx=await browser.newContext({viewport:{width:1440,height:900}});let attempts=0;
await ctx.route('**/*',async r=>{const u=r.request().url();if(u.startsWith(base))return r.continue();if(u.includes('/translate.json')){attempts++;const d=new URLSearchParams(r.request().postData());const texts=JSON.parse(d.get('text'));return r.fulfill({contentType:'application/json',body:JSON.stringify(attempts===1?{result:0,info:'rate limit',from:d.get('from'),to:d.get('to')}:{result:1,info:'SUCCESS',from:d.get('from'),to:d.get('to'),text:texts.map((_,i)=>'Translated passage '+i)})})}return r.abort()});
const page=await ctx.newPage();await page.goto(base+'/posts/about?lan=en',{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.translate?.executeNumber>0,{},{timeout:40000});check('URL language retained',await page.locator('html').getAttribute('lang')==='en');check('actual article text replaced',await page.locator('.post-content').innerText().then(t=>t.includes('Translated passage')));check('throttled request retried',attempts>=2);check('code ignored by engine',await page.evaluate(()=>translate.ignore.tag.includes('code')));
await page.locator('.language-trigger:visible').click();await page.locator('[data-lang="chinese_simplified"]:visible').click();await page.waitForFunction(()=>document.documentElement.lang==='zh-CN'&&document.querySelector('.post-content')?.textContent.includes('我是蓝色奇夸克'));check('Chinese source restored',await page.locator('.post-content').innerText().then(t=>t.includes('我是蓝色奇夸克')));check('Chinese clears language parameter',!new URL(page.url()).searchParams.has('lan'));await ctx.close();
console.log('UI follow-up passed: '+count+' assertions');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
