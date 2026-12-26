const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createRequire}=require('node:module'),{execFileSync}=require('node:child_process');
let chromium;
try{({chromium}=require('playwright'));}catch{const root=execFileSync(process.platform==='win32'?'npm.cmd':'npm',['root','-g'],{encoding:'utf8',shell:process.platform==='win32'}).trim();({chromium}=createRequire(path.join(root,'package.json'))('playwright'));}

const base = process.env.BASE_URL || 'http://127.0.0.1:4321';
(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => console.error(error.message));
    await page.addInitScript(() => {
      localStorage.qb_user = JSON.stringify({login: 'demo', nickname: '本地昵称'});
      localStorage.quark_login_type = 'local';
      localStorage['quark.reading-position.v1'] = JSON.stringify({
        '/posts/2026/2635': {title: '窗外的世界', time: Date.now(), fraction: 0.42}
      });
      localStorage['quark.pocket.v1'] = JSON.stringify({version: 1, pins: ['/tool/decision'], recent: []});
    });
    let release;
    let gate = new Promise(resolve => { release = resolve; });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/avatar.png') {
        return route.fulfill({contentType:'image/svg+xml', body:'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="40" fill="teal"/></svg>'});
      }
      if (url.pathname.endsWith('/api/db')) {
        await gate;
        const key = url.searchParams.get('path');
        const login = key?.includes('other') ? 'other' : 'demo';
        const profile = {login, loginType: 'local', nickname: '远程' + login,
          privacy: {showRecentPage: false}, avatarUrl: '/avatar.png',
          backgroundImage: login === 'other' ? '/avatar.png' : '/missing-cover.png'};
        const data = key?.startsWith('qb_users/') || key?.endsWith('/profile') ? profile : key?.endsWith('/events') ?
          [{title:'文章',path:'/posts/2026/2637',ts:Date.now()},
            {title:'重复',path:'/posts/2026/2637',ts:1},{title:'无效',path:'javascript:void(0)',ts:2}] : null;
        return route.fulfill({json:{data}});
      }
      if (url.origin !== base || url.pathname.includes('/api/') || url.pathname === '/missing-cover.png') return route.abort();
      return route.continue();
    });
    await page.goto(base + '/space/');
    const text = selector => page.locator(selector).innerText();
    assert.equal(await text('#spaceNickname'), '本地昵称');
    assert.match(await text('#mineReading'), /42%/);
    assert.equal(await page.locator('#mineReading a').getAttribute('href'), '/posts/2026/2635?resume=1');
    assert.equal(await page.locator('.pocket-item').count(), 1);
    release();
    await page.locator('#mineRecent a').first().waitFor();
    assert.equal(await text('#spaceNickname'), '远程demo');
    assert.equal(await page.locator('#mineRecent a').count(), 1);
    assert.equal(await page.locator('#spaceBannerBg').isVisible(), false);
    for (const width of [1280, 320, 390, 768]) {
      await page.setViewportSize({width, height: 960});
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'overflow ' + width);
      if (process.env.SPACE_CAPTURE) await page.screenshot({path:'test-results/space-' + width + '.png'});
    }
    await page.click('#mineMore');
    await page.locator('#spaceRecentList').waitFor();
    gate = new Promise(resolve => { release = resolve; });
    await page.reload();
    assert.equal(await text('#spaceNickname'), '远程demo');
    await page.locator('#spaceAvatar.loaded').waitFor();
    release();
    await page.goto(base + '/space/?user=qb_other');
    await page.locator('#spaceBannerBg.has-image').waitFor();
    await page.getByText('远程other', {exact:true}).first().waitFor();
    assert.equal(await page.locator('#mySpace').isVisible(), false);
    assert.equal(await page.locator('.pocket-item').count(), 0);
    assert.equal(await page.locator('#spaceTabs-tab-recent').isVisible(), false);
    console.log('My space checks passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
