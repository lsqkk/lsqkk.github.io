const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
let playwright;
try { playwright=require('playwright'); } catch {
  const root=execFileSync(process.platform==='win32'?'npm.cmd':'npm',['root','-g'],{encoding:'utf8',shell:process.platform==='win32'}).trim();
  playwright=createRequire(path.join(root,'package.json'))('playwright');
}
const base=process.env.BASE_URL || 'http://127.0.0.1:4321';
const out=path.resolve(process.env.UI_SCREENSHOT_DIR || 'test-results/ui-polish');
fs.mkdirSync(out,{recursive:true});
let passed=0;
const check=(name,value)=>{assert(value,name); passed++;};
const routes=['/','/posts/','/posts/about','/posts/2026/2615','/search?q=高考','/tool/','/games/','/a/','/blog/','/blog/dt/','/blog/log/','/blog/friends/','/blog/lyb/','/login/','/settings/','/tool/ref/','/tool/ocr/','/tool/typeflow/','/tool/audio2txt/','/tool/image-emoji/','/tool/calculator/','/tool/pomodoro/','/tool/markdown/','/a/oj/','/404'];
(async()=>{
  const browser=await playwright.chromium.launch();
  try {
    const zoomContext=await browser.newContext({viewport:{width:1024,height:800},deviceScaleFactor:1.25,colorScheme:'dark',reducedMotion:'reduce'});
    await zoomContext.route('**/*',route=>route.request().url().startsWith(base) ? route.continue() : route.abort());
    const home=await zoomContext.newPage();
    await home.goto(base+'/',{waitUntil:'domcontentloaded'});
    for (const width of [620,621,940,941,1024,1120,1121]) {
      await home.setViewportSize({width,height:800});
      const layout=await home.evaluate(()=>{
        const main=document.querySelector('.main-content').getBoundingClientRect();
        const rail=document.querySelector('.sidebar-index').getBoundingClientRect();
        const panels=[...document.querySelectorAll('.sidebar-index > .sidebar-panel')].map(panel=>panel.getBoundingClientRect());
        const stats=[...document.querySelectorAll('.home-repo-stats > div')];
        return {
          beside:rail.left>=main.right,
          firstRowIsFullWidth:panels.every(panel=>Math.abs(panel.width-rail.width)<1),
          firstTwoShareRow:Math.abs(panels[0].top-panels[1].top)<1,
          statsFit:stats.every(item=>{
            const label=item.querySelector('dt').getBoundingClientRect();
            const cell=item.getBoundingClientRect();
            return label.left>=cell.left-1&&label.right<=cell.right+1;
          })
        };
      });
      check(`homepage rail placement at ${width}px`,layout.beside===(width>940));
      check(`homepage rail columns at ${width}px`,width>620&&width<=940 ? layout.firstTwoShareRow : layout.firstRowIsFullWidth);
      check(`homepage repository metrics fit at ${width}px`,layout.statsFit);
      if(width===1024) await home.screenshot({path:path.join(out,'home-125-percent.png')});
    }
    await zoomContext.close();

    // Block external services only in the geometry matrix: no network-dependent content claims.
    if (!process.env.UI_SKIP_MATRIX) for(const theme of ['light','dark']) {
      await Promise.all([320,390,768,1100,1440].map(async width=>{
        const ctx=await browser.newContext({viewport:{width,height:900},colorScheme:theme,reducedMotion:'reduce'});
        await ctx.route('**/*',route=>route.request().url().startsWith(base)||route.request().url().startsWith('data:') ? route.continue() : route.abort());
        const page=await ctx.newPage();
        for(const route of routes) {
          await page.goto(base+route,{waitUntil:'domcontentloaded'});
          await page.waitForTimeout(140);
          const geometry=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));
          check(`${route} fits ${width}px ${theme}`,geometry.scroll<=geometry.width+1);
          if(route==='/') {
            const result=await page.locator('.main-layout').evaluate(el=>({left:el.getBoundingClientRect().left+parseFloat(getComputedStyle(el).paddingLeft),rows:[...document.querySelectorAll('.index-log-item')].map(row=>{const badge=row.querySelector('.index-log-tag').getBoundingClientRect();const text=row.querySelector('.index-log-detail').getBoundingClientRect();return Math.abs(badge.top-text.top)<10 && badge.width<80;})}));
            check(`home has breathing room ${width} ${theme}`,result.left>=21);
            check(`update type stays beside description ${width} ${theme}`,result.rows.every(Boolean));
          }
          if(route==='/posts/about') {
            check(`hero title has no plate ${width} ${theme}`,await page.locator('.post-hero-title').evaluate(el=>getComputedStyle(el).backgroundColor==='rgba(0, 0, 0, 0)'));
          }
          if(route==='/posts/2026/2615') {
            const rect=await page.locator('.post-content').boundingBox();
            check(`article gutter ${width} ${theme}`,rect.x>=21 && rect.x+rect.width<=width-21);
            check(`article has no gray wrapper ${width} ${theme}`,await page.locator('.post-main-column > .morenpost').evaluate(el=>getComputedStyle(el).backgroundColor==='rgba(0, 0, 0, 0)'));
            if(width>1100) {
              const side=await page.locator('.post-sidebar-group').boundingBox();
              check(`TOC has own column ${width} ${theme}`,side.x>=rect.x+rect.width+25&&side.x+side.width<=width-21);
            }
          }
          if([390,1440].includes(width)&&['/','/posts/2026/2615','/posts/about','/tool/','/search?q=高考','/blog/dt/','/settings/','/tool/markdown/'].includes(route)) {
            await page.screenshot({path:path.join(out,route.replace(/[^a-z0-9]/gi,'_')+`-${width}-${theme}.png`)});
          }
        }
        await ctx.close();
      }));
      console.log('Geometry passed: '+theme);
    }

    const ctx=await browser.newContext({viewport:{width:390,height:844},colorScheme:'dark',reducedMotion:'reduce'});
    await ctx.route('**/*',route=>route.request().url().startsWith(base) ? route.continue() : route.abort());
    const page=await ctx.newPage(); const errors=[]; page.on('pageerror',err=>errors.push(err.message));
    await page.goto(base+'/posts/2026/2615');
    await page.waitForSelector('.post-content');
    check('article progress and chapter ruler removed',await page.locator('.reading-percent,.chapter-ruler,.reading-seam').count()===0);
    check('hidden back-to-top is removed from tab order',await page.locator('.back-to-top').getAttribute('tabindex')==='-1');
    await page.locator('.sidebar-toggle').click();
    check('drawer opens with opaque surface',await page.locator('.post-sidebar-group').evaluate(el=>el.classList.contains('active')&&getComputedStyle(el).backgroundColor!=='rgba(0, 0, 0, 0)'));
    check('drawer receives focus',await page.locator('.post-sidebar-close').evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Shift+Tab');
    check('drawer traps reverse tab',await page.locator('.post-sidebar-group').evaluate(el=>el.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    check('Escape closes drawer and restores focus',await page.locator('.sidebar-toggle').evaluate(el=>el===document.activeElement&&el.getAttribute('aria-expanded')==='false'));
    await page.locator('.sidebar-toggle').click();
    await page.locator('.toc-item a').nth(1).click();
    check('choosing a heading closes drawer',await page.locator('.sidebar-toggle').getAttribute('aria-expanded')==='false');
    await page.locator('.sidebar-toggle').click();
    await page.setViewportSize({width:1440,height:900});
    await page.waitForTimeout(150);
    check('resizing releases scroll lock',await page.evaluate(()=>!document.body.classList.contains('sidebar-open')));
    const before=await page.locator('.post-content').boundingBox();
    await page.locator('.reading-measure').click();
    const after=await page.locator('.post-content').boundingBox();
    check('reading measure shortens lines',after.width<before.width-40);
    await page.locator('.reading-measure').click();
    check('reading measure restores lines',Math.abs((await page.locator('.post-content').boundingBox()).width-before.width)<2);
    await page.evaluate(()=>window.scrollTo(0,700)); await page.waitForTimeout(150);
    check('desktop back-to-top text fits',await page.locator('.back-to-top').evaluate(el=>el.scrollWidth<=el.clientWidth&&el.clientWidth>80));
    await page.locator('.back-to-top').click();
    check('reduced motion back-to-top is immediate',await page.evaluate(()=>scrollY===0));
    await page.evaluate(()=>{
      const pre=document.createElement('pre'),code=document.createElement('code');code.textContent='long_column '.repeat(200);pre.append(code);document.querySelector('.post-content').append(pre);
    });
    await page.waitForTimeout(150);
    const overflow=page.locator('.post-content pre').last();
    check('overflow is keyboard focusable',await overflow.getAttribute('tabindex')==='0');
    check('overflow gets directional guidance',await overflow.evaluate(el=>!el.nextElementSibling.hidden&&el.nextElementSibling.textContent.includes('向右')));
    await overflow.evaluate(el=>el.scrollLeft=el.scrollWidth);await page.waitForTimeout(100);
    check('overflow cue responds at far edge',await overflow.evaluate(el=>el.nextElementSibling.textContent.includes('右端')));

    // A stored signed-in profile exercises the actual avatar renderer without contacting auth.
    await page.evaluate(()=>{localStorage.setItem('github_user',JSON.stringify({login:'ui-review',name:'UI Review',avatar_url:location.origin+'/assets/img/touxiang.png'}));localStorage.setItem('nickname','UI Review');});
    await page.setViewportSize({width:390,height:844}); await page.goto(base+'/');
    await page.waitForSelector('.header-user .nav-user-trigger');
    check('avatar has circular transparent hit target',await page.locator('.header-user .user-pill').evaluate(el=>{const s=getComputedStyle(el);return parseFloat(s.borderTopWidth)===0&&s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.borderRadius==='50%'&&el.clientWidth>=44;}));
    await page.locator('.header-user .nav-user-trigger').click();
    await page.locator('.nav-user-menu').waitFor({state:'visible'});
    check('avatar tap opens menu',await page.locator('.nav-user-menu').isVisible());
    await page.keyboard.press('Escape');
    check('avatar menu closes with Escape',await page.locator('.header-user .nav-user-trigger').getAttribute('aria-expanded')==='false');
    await page.locator('#hamburgerMenu').click();
    await page.keyboard.press('Escape');
    check('mobile nav Escape restores focus',await page.locator('#hamburgerMenu').evaluate(el=>document.activeElement===el&&el.getAttribute('aria-expanded')==='false'));

    // A large image on a narrow screen must not expand the viewer's toolbar.
    await page.route('https://*.photo.store.qq.com/**', route => route.fulfill({
      path:'assets/img/logo_blue.png',contentType:'image/png'
    }));
    await page.goto(base+'/blog/dt/',{waitUntil:'domcontentloaded'});
    const galleryTrigger=page.locator('.gallery-item').first();
    await galleryTrigger.click();
    await page.locator('.gallery-modal .current-image').waitFor();
    const gallery=page.getByRole('dialog',{name:'图片预览'});
    check('gallery controls stay inside the narrow viewer',await gallery.evaluate(dialog=>{
      const frame=dialog.getBoundingClientRect();
      return ['[data-gallery-close]','[data-gallery-next]','.current-image'].every(selector=>{
        const rect=dialog.querySelector(selector).getBoundingClientRect();
        return rect.left>=frame.left&&rect.right<=frame.right;
      });
    }));
    await page.getByRole('button',{name:'下一张',exact:true}).click();
    check('narrow viewer can advance',await gallery.locator('.gallery-counter').innerText().then(text=>text.startsWith('2 /')));
    await page.keyboard.press('Escape');
    await gallery.waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement===document.querySelector('.gallery-item'));
    check('gallery restores focus to its trigger',await galleryTrigger.evaluate(trigger=>trigger===document.activeElement));

    await page.goto(base+'/settings/#ai');
    await page.locator('.settings-connection[open]').waitFor();
    check('AI settings deep link expands connection fields',await page.locator('#aiBase').isVisible());
    await page.locator('#settingTheme').selectOption('light');
    await page.waitForFunction(()=>document.documentElement.dataset.siteResolvedTheme==='light');
    check('settings apply before account sync',await page.locator('#settingsStatus').innerText().then(text=>text.includes('已在本机生效')));
    await page.locator('#settingTheme').selectOption('system');

    await page.goto(base+'/tool/markdown/');
    const source=page.locator('#markdown-input');
    check('narrow editor starts with an empty draft and an editing view',await source.inputValue()===''&&await page.locator('#workspace').getAttribute('data-view')==='edit');
    await page.locator('#sidebarToggle').click();
    await page.locator('#newNoteName').fill('Review note');
    await page.locator('#addNoteBtn').click();
    check('creating a mobile note returns focus to the editor',await source.evaluate(el=>document.activeElement===el)&&!await page.locator('#sidebar').isVisible());
    const noteText='# Review heading\n\n- [x] Done\n- [ ] Next';
    await source.fill(noteText);
    await page.locator('button[data-view="preview"]').click();
    check('preview shows the edited document',await page.locator('#preview h1').innerText()==='Review heading');
    check('preview retains both task states as static markers',await page.locator('#preview .md-task-state').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')).join(',')==='已完成,未完成')&&!await page.locator('#preview input').count());
    await page.locator('#workspace-file-menu summary').click();
    await page.locator('#clear-btn').click();
    await page.locator('#document-action-dialog').waitFor();
    await page.keyboard.press('Escape');
    check('canceling a document action retains text',await source.inputValue()===noteText);
    await page.locator('#workspace-file-menu summary').click();
    await page.locator('#clear-btn').click();
    await page.locator('#document-action-confirm').click();
    await page.waitForFunction(()=>document.querySelector('#markdown-input').value==='');
    check('confirming clear updates the preview',await page.locator('#preview').innerText()==='');
    await page.locator('#sidebarToggle').click();
    await page.locator('.edit-note').click();
    await page.locator('#document-action-name').fill('Renamed note');
    await page.locator('#document-action-name').press('Enter');
    await page.waitForFunction(()=>document.querySelector('#workspace-document').textContent==='Renamed note');
    check('renamed local note is retained',await page.locator('.note-name').innerText()==='Renamed note');

    await page.goto(base+'/posts/OrangePi/4');
    const copyCode=page.locator('.post-code-toolbar [data-code-action="copy"]').first();
    await copyCode.waitFor();
    check('code controls work without CDN highlighter',await copyCode.isVisible());
    check('code tokens keep monospace typography',await page.locator('pre code span').first().evaluate(el=>getComputedStyle(el).fontFamily.includes('monospace')));
    check('code tokens keep a distinct syntax color',await page.locator('pre code span[style]').first().evaluate(el=>getComputedStyle(el).color!==getComputedStyle(el.closest('pre')).color));
    await ctx.grantPermissions(['clipboard-read','clipboard-write']);
    await copyCode.click();
    await page.waitForTimeout(100);
    check('code copy works without CDN highlighter',await copyCode.innerText()==='已复制');
    await page.screenshot({path:path.join(out,'code-mobile-dark.png')});
    check('new reading and navigation workflows have no uncaught errors',errors.length===0);
    await ctx.close();
    console.log(`UI polish passed: ${passed} assertions. Screenshots: ${out}`);
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
