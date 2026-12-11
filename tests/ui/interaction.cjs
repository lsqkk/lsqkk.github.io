const assert = require('node:assert/strict');
const path = require('node:path');
let playwright;
try {
    playwright = require('playwright');
} catch {
    const { execFileSync } = require('node:child_process');
    const windows = process.platform === 'win32';
    const root = execFileSync(windows ? 'npm.cmd' : 'npm', ['root', '-g'], {
        encoding: 'utf8', shell: windows
    }).trim();
    playwright = require(path.join(root, 'playwright'));
}

const base = process.env.BASE_URL || 'http://127.0.0.1:4321';

async function contextFor(browser, options) {
    const context = await browser.newContext(options);
    await context.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
    return context;
}

async function verifyFloatingDialogLayout(browser) {
    for (const width of [390, 1080]) {
        const context = await contextFor(browser, { viewport: { width, height: 780 } });
        try {
            const page = await context.newPage();
            await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
            const trigger = page.locator('[data-site-search-open]');
            await trigger.waitFor();
            const layout = () => page.evaluate(() => ({
                clientWidth: document.documentElement.clientWidth,
                contentLeft: document.querySelector('.main-layout').getBoundingClientRect().left,
            }));
            const original = await layout();
            await trigger.click();
            const search = page.locator('.quick-search');
            await search.locator('input').fill('文游');
            await search.locator('.search-result-title').first().waitFor();
            assert.deepEqual(await layout(), original, 'Opening search keeps the scrollbar and content position');

            // The modal backdrop can scroll the page without making underlying controls interactive.
            const scrollStart = await page.evaluate(() => scrollY);
            await page.mouse.move(3, 380);
            await page.mouse.wheel(0, 230);
            await page.waitForFunction(start => scrollY > start, scrollStart);
            assert.equal(await search.evaluate(dialog => dialog.open), true);

            const checkExit = async dialog => {
                const widths = await dialog.evaluate(async el => {
                    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
                    const children = [...el.children].filter(child => child.offsetWidth > 1);
                    const measure = () => children.map(child => child.offsetWidth);
                    const before = measure();
                    el.close();
                    const frames = [];
                    for (let index = 0; index < 8 && getComputedStyle(el).display !== 'none'; index++) {
                        frames.push(measure());
                        await new Promise(requestAnimationFrame);
                    }
                    return { before, frames };
                });
                assert(widths.frames.length > 0, 'Sampled visible exit frames');
                for (const frame of widths.frames) assert.deepEqual(frame, widths.before, 'Exit preserves child widths');
                await dialog.waitFor({ state: 'hidden' });
            };

            await checkExit(search);
            assert.deepEqual(await layout(), original, 'Closing search keeps the scrollbar and content position');

            await page.locator('[data-feature-browse]').click();
            const recommendations = page.locator('[data-feature-browser]');
            assert.deepEqual(await layout(), original, 'Opening the recommendations keeps the page width');
            await checkExit(recommendations);
        } finally {
            await context.close();
        }
    }
}

async function verifyGlassSurfaces(browser) {
    const context = await contextFor(browser, {
        colorScheme: 'dark', viewport: { width: 390, height: 844 }, reducedMotion: 'reduce'
    });
    try {
        const page = await context.newPage();
        await page.goto(base + '/posts/2026/2604/', { waitUntil: 'domcontentloaded' });
        const header = page.locator('.header.nav-dark');
        await header.waitFor();
        const finish = (element, pseudo) => {
            const { backgroundColor, backdropFilter } = getComputedStyle(element, pseudo);
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            context.fillStyle = backgroundColor;
            context.fillRect(0, 0, 1, 1);
            return { alpha: context.getImageData(0, 0, 1, 1).data[3], backdropFilter };
        };
        assert.equal((await header.evaluate(finish)).alpha, 0, 'Dark theme leaves the blur layer exposed');
        const bar = await header.evaluate(finish, '::before');
        assert(bar.alpha > 175 && bar.alpha < 210, 'The dark bar keeps its translucent tint');
        assert.match(bar.backdropFilter, /blur/);

        await page.locator('.hamburger-menu').click();
        const menu = page.locator('.mobile-nav-menu');
        await menu.waitFor();
        const menuSurface = await menu.evaluate(finish);
        assert(menuSurface.alpha > bar.alpha && menuSurface.alpha < 255, 'The menu has a denser translucent surface');
        assert.match(menuSurface.backdropFilter, /blur/);
        await page.locator('.hamburger-menu').click();

        await page.getByRole('button', { name: '打开目录' }).click();
        const drawer = page.locator('.post-sidebar-group.active');
        assert.match((await drawer.evaluate(finish)).backdropFilter, /blur/);
        const session = await context.newCDPSession(page);
        await session.send('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }]
        });
        await page.waitForFunction(() => {
            const bar = document.querySelector('.header');
            const drawer = document.querySelector('.post-sidebar-group.active');
            return getComputedStyle(bar, '::before').backdropFilter === 'none' &&
                getComputedStyle(drawer).backdropFilter === 'none';
        });
        assert.deepEqual(await header.evaluate(finish, '::before'), { alpha: 255, backdropFilter: 'none' });
        assert.deepEqual(await drawer.evaluate(finish), { alpha: 255, backdropFilter: 'none' });
    } finally {
        await context.close();
    }
}

async function verifyMotion(browser) {
    const context = await contextFor(browser, { viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
        localStorage.setItem('github_user', JSON.stringify({ login: 'interaction-test', name: 'UI Test' }));
    });
    try {
        const page = await context.newPage();
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        const lead = page.locator('.home-story-lead');
        assert.equal(await lead.evaluate(el => [el, el.closest('.home-stories')].every(surface =>
            getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(surface).borderTopWidth === '0px')), true);
        const supporting = page.locator('.home-story').nth(1);
        const leadCover = lead.locator('.home-story-media');
        const supportingCover = supporting.locator('.home-story-media');
        const leadFrame = await leadCover.boundingBox();
        const supportFrame = await supportingCover.boundingBox();
        assert(leadFrame.width > supportFrame.width * 1.7 && leadFrame.height > supportFrame.height * 1.7,
            'The desktop lead has a substantially larger image than a supporting article');
        assert(supportFrame.x >= leadFrame.x + leadFrame.width, 'Supporting cards sit next to the lead on desktop');
        assert.equal(await leadCover.evaluate(el => {
            el.scrollIntoView({ block: 'center', behavior: 'instant' });
            const frame = el.getBoundingClientRect();
            return document.elementFromPoint(frame.x + frame.width / 2, frame.y + frame.height / 2)?.closest('a') ===
                el.parentElement.querySelector('h3 a');
        }), true, 'Clicking the photo opens the story');
        await page.evaluate(() => scrollTo(0, 0));
        const profile = page.locator('.nav-user-trigger');
        await profile.press('ArrowDown');
        assert.equal(await profile.getAttribute('aria-expanded'), 'true');
        assert.equal(await page.locator('.nav-user-actions a').first().evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('End');
        assert.equal(await page.locator('[data-action="logout"]').evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('Escape');
        assert.equal(await profile.evaluate(el => el === document.activeElement), true);
        assert.equal(await page.locator('.nav-user-menu').evaluate(el => el.inert), true);

        // A second hover immediately supersedes the first menu during its exit.
        const nav = page.locator('.nav-hover-item > a');
        await nav.nth(0).hover();
        await page.locator('.nav-hover-body:not([data-dropdown-closing])').waitFor();
        await nav.nth(1).hover();
        assert.equal(await page.locator('.nav-hover-body:not([data-dropdown-closing])').count(), 1);
        await page.waitForFunction(() => document.querySelectorAll('.nav-hover-body').length === 1);

        const notice = page.locator('[data-quark-notice-open]:visible').first();
        await notice.click();
        const inbox = page.locator('.quark-inbox');
        await inbox.waitFor({ state: 'visible' });
        await inbox.evaluate(async el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
        const closing = await inbox.evaluate(el => {
            el.close();
            return el.getAnimations().some(animation => animation.transitionProperty === 'opacity');
        });
        assert.equal(closing, true, 'The inbox fades out after the native close');
        assert.equal(await notice.evaluate(el => el === document.activeElement), true);

        await page.goto(base + '/a/share/', { waitUntil: 'domcontentloaded' });
        const modes = page.locator('.share-modes');
        const first = modes.getByRole('button').first();
        await first.press('End');
        assert.equal(await modes.getByRole('button').last().getAttribute('aria-pressed'), 'true');
        await modes.getByRole('button').last().press('ArrowRight');
        assert.equal(await first.getAttribute('aria-pressed'), 'true');
        await first.press('ArrowRight');
        assert.equal(await modes.getByRole('button').nth(1).getAttribute('aria-pressed'), 'true');
        assert.equal(await modes.evaluate(el => getComputedStyle(el, '::before').getPropertyValue('--segment-index').trim()), '1');

        await first.hover();
        await page.mouse.down();
        try {
            await page.waitForFunction(() => getComputedStyle(document.querySelector('.share-modes button')).scale === '0.975');
        } finally {
            await page.mouse.up();
        }

        await page.goto(base + '/settings/', { waitUntil: 'domcontentloaded' });
        const details = page.locator('details[data-disclosure-motion]').first();
        const summary = details.locator('summary');
        await summary.press('Enter');
        assert.equal(await details.evaluate(el => el.open), true);
        await page.waitForFunction(() => {
            const el = document.querySelector('details[data-disclosure-motion]');
            return parseFloat(getComputedStyle(el, '::details-content').blockSize) > 30;
        });
        assert.equal(await details.evaluate(el => {
            el.querySelector('summary').click();
            return !el.open && parseFloat(getComputedStyle(el, '::details-content').blockSize) > 0;
        }), true, 'Disclosure content collapses continuously');
        await summary.press('Space');
        assert.equal(await details.evaluate(el => el.open), true);

        await page.goto(base + '/blog/dt/', { waitUntil: 'domcontentloaded' });
        const next = page.getByRole('button', { name: '下一页' });
        await next.waitFor();
        const offset = await next.evaluate(el => {
            el.click();
            return document.querySelector('#dynamic-content').getAnimations()[0]?.effect.getKeyframes()[0].translate;
        });
        assert.equal(parseFloat(offset), 12);
        assert.equal(await page.locator('#dynamic-feed-title').evaluate(el => el === document.activeElement), true);
        const back = await page.getByRole('button', { name: '上一页' }).evaluate(el => {
            el.click();
            return document.querySelector('#dynamic-content').getAnimations()[0]?.effect.getKeyframes()[0].translate;
        });
        assert.equal(parseFloat(back), -12);
    } finally {
        await context.close();
    }
}

async function verifyReducedMotion(browser, settings) {
    const context = await contextFor(browser, {
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
        reducedMotion: settings ? 'no-preference' : 'reduce', colorScheme: 'dark'
    });
    if (settings) await context.addInitScript(() => localStorage.setItem('quark_site_preferences', '{"motion":"reduce"}'));
    try {
        const page = await context.newPage();
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        const lead = await page.locator('.home-story-lead').boundingBox();
        const supporting = await page.locator('.home-story').nth(1).boundingBox();
        assert(lead.width > supporting.width * 1.8 && supporting.y >= lead.y + lead.height,
            'The mobile lead spans the article area above the supporting cards');
        await page.goto(base + '/settings/', { waitUntil: 'domcontentloaded' });
        const details = page.locator('details[data-disclosure-motion]').first();
        await details.locator('summary').tap();
        assert.equal(await details.evaluate(el => el.open && el.getAnimations({ subtree: true })
            .every(animation => animation.effect.getComputedTiming().duration <= 1)), true);
        await page.goto(base + '/a/share/', { waitUntil: 'domcontentloaded' });
        const lastMode = page.locator('.share-modes button').last();
        await lastMode.tap();
        assert.equal(await lastMode.getAttribute('aria-pressed'), 'true');
        assert(await lastMode.evaluate(el => parseFloat(getComputedStyle(el.parentElement, '::before').transitionDuration) <= .001));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally {
        await context.close();
    }
}

async function verifyHomepageModules(browser) {
    const context = await contextFor(browser, { viewport: { width: 1440, height: 900 } });
    try {
        const page = await context.newPage();
        await page.goto(base + '/', { waitUntil: 'load' });
        const toast = page.locator('[data-home-module-toast]');
        const undo = toast.locator('[data-home-module-undo]');
        const workbench = page.locator('[data-home-module="homeWorkbench"]');
        await workbench.locator('[data-home-module-close]').click();
        assert.equal(await workbench.isVisible(), false);
        await toast.waitFor({ state:'visible' });
        await toast.waitFor({ state:'hidden', timeout:8000 });

        const source = page.locator('[data-home-module="homeRepository"]');
        const sourceClose = source.locator('[data-home-module-close]');
        await sourceClose.press('Enter');
        assert(await undo.evaluate(button => button === document.activeElement));
        await undo.press('Enter');
        assert(await sourceClose.evaluate(button => button === document.activeElement));

        await page.reload({ waitUntil:'load' });
        assert.equal(await workbench.isVisible(), false);
        await page.goto(base + '/settings/#module-homeWorkbench', { waitUntil:'load' });
        const switchControl = page.locator('[data-preference="homeWorkbench"]');
        assert.equal(await switchControl.isChecked(), false);
        await switchControl.check();
        await page.goto(base + '/', { waitUntil:'load' });
        await workbench.waitFor();

        const showcase = page.locator('[data-home-module="homeShowcase"]');
        const panels = showcase.locator('[data-home-feature]');
        const shown = showcase.locator('[data-home-feature]:not([inert]):visible');
        const visited = new Set();
        const shortcuts = showcase.locator('[data-feature-shortcuts] a');
        const shortcutIds = await shortcuts.evaluateAll(links => links.map(link => link.dataset.featureShortcut));
        const categories = await shortcuts.evaluateAll(links => links.map(link => link.dataset.shortcutCategory));
        assert.equal(new Set(categories).size, 3);
        const size = (await panels.count()) - shortcutIds.length;
        for (let index = 0; index < size; index++) {
            assert.equal(await shown.count(), 1);
            const current = await shown.getAttribute('data-home-feature');
            assert(!shortcutIds.includes(current), 'The spotlight stays distinct from the three shortcuts');
            assert(!visited.has(current), 'Recommendations do not repeat within a round');
            visited.add(current);
            await showcase.locator('[data-feature-next]').click();
            assert.notEqual(await shown.getAttribute('data-home-feature'), current, 'Next changes the recommendation');
        }
        assert(size >= 30, 'The pool spans tools, writing, learning, games and experiments');
        const browse = showcase.locator('[data-feature-browse]');
        const browserDialog = showcase.getByRole('dialog', { name:'浏览推荐' });
        await browse.click();
        assert.equal(await browserDialog.getByRole('link').count(), size + await showcase.locator('.showcase-shortcuts a').count());
        const games = browserDialog.getByRole('button', { name:'游戏', exact:true });
        await games.click();
        assert.equal(await games.getAttribute('aria-pressed'), 'true');
        assert.equal(await browserDialog.locator('[data-feature-group]:visible').count(), 1);
        assert(await browserDialog.getByRole('link', { name:'五子棋' }).isVisible());
        await page.keyboard.press('Escape');
        await browserDialog.waitFor({ state:'hidden' });
        assert(await browse.evaluate(button => button === document.activeElement));
        await showcase.locator('summary').click();
        await showcase.locator('[data-decision-weight]').fill('90');
        assert.match(await showcase.locator('[data-decision-result]').textContent(), /高铁/);
        await showcase.locator('[data-showcase-mode="decision"]').press('ArrowRight');
        await showcase.locator('[data-point="8"]').click();
        assert.match(await showcase.locator('[data-game-result]').textContent(), /黑棋胜/);
        await showcase.locator('[data-showcase-mode="refraction"]').click();
        await showcase.locator('[data-incidence]').fill('60');
        assert.match(await showcase.locator('[data-refraction-result]').textContent(), /60° · 折射 41°/);
        await page.reload({ waitUntil:'load' });
        await browse.waitFor();
        const newShortcutIds = await shortcuts.evaluateAll(links => links.map(link => link.dataset.featureShortcut));
        assert.equal(newShortcutIds.length, 3);
        assert(newShortcutIds.every(id => !shortcutIds.includes(id)), 'A refresh rotates the shortcuts');
        const firstFeature = shown;
        while (await firstFeature.getAttribute('target') === '_blank') {
            await showcase.locator('[data-feature-next]').click();
        }
        const target = await firstFeature.getAttribute('href');
        assert.equal(await firstFeature.evaluate(link => link.tagName), 'A');
        const box = await firstFeature.boundingBox();
        await firstFeature.click({ position:{ x:box.width - 5, y:5 } });
        await page.waitForURL(url => url.pathname.replace(/\/(?:index)?\/?$/, '') === target.replace(/\/$/, ''));
    } finally {
        await context.close();
    }
}

async function verifyPostFilters(browser) {
    const context = await contextFor(browser, { viewport: { width: 1100, height: 690 }, reducedMotion: 'no-preference' });
    try {
        const page = await context.newPage();
        await page.goto(base + '/posts/', { waitUntil: 'load' });
        const desk = page.locator('.posts-index-rail .desk-home');
        const before = await desk.boundingBox();
        const toggle = page.locator('[data-target="tagFilterWrap"]');
        const fold = page.locator('#tagFilterWrap');
        await toggle.click();
        await fold.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
        assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
        assert.equal(await fold.getAttribute('inert'), null);
        assert.equal((await desk.boundingBox()).width, before.width, 'Expanding tags does not narrow the reading desk');
        assert.equal(await desk.evaluate(el => getComputedStyle(el.closest('.posts-index-rail')).overflowY), 'visible');
        const closing = await toggle.evaluate(button => {
            const panel = document.getElementById(button.dataset.target);
            button.click();
            panel.getBoundingClientRect();
            return panel.inert && panel.getAnimations().some(animation => animation.transitionProperty === 'grid-template-rows');
        });
        assert.equal(closing, true);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await toggle.click();
        assert.equal(await fold.evaluate(el => el.getAnimations().length), 0);
    } finally {
        await context.close();
    }
}

async function verifySharedControls(browser) {
    const context = await contextFor(browser, { reducedMotion: 'reduce' });
    try {
        const page = await context.newPage();
        await page.goto(base + '/login/');
        const account = page.getByRole('tablist', { name: '站内账号' });
        const modes = page.getByRole('tablist', { name: '登录方式' });
        const login = account.getByRole('tab', { name: '登录' });
        const email = modes.getByRole('tab', { name: '邮箱验证码' });
        await modes.getByRole('tab', { name: '账号密码' }).press('End');
        assert.equal(await email.getAttribute('aria-selected'), 'true');
        assert.equal(await login.getAttribute('aria-selected'), 'true', 'Nested tabs keep the outer selection');
        await login.press('ArrowLeft');
        const register = account.getByRole('tab', { name: '注册' });
        assert.equal(await register.evaluate(el => el.tabIndex === 0 && el === document.activeElement), true);
        await page.getByRole('tabpanel', { name: '注册' }).waitFor();
        await register.press('Home');
        await page.getByRole('tabpanel', { name: '邮箱验证码' }).waitFor();

        await page.goto(base + '/space/');
        const space = page.getByRole('tablist', { name: '用户主页内容' });
        await space.getByRole('tab', { name: '概况' }).press('End');
        assert.equal(await space.getByRole('tab', { name: '随心贴' }).getAttribute('aria-selected'), 'true',
            'End skips the hidden recent activity tab');
        await space.getByRole('tab', { name: '站内发言' }).click();
        await page.getByRole('tab', { name: '留言板' }).press('ArrowRight');
        const comments = page.getByRole('tabpanel', { name: '动态评论' });
        assert.equal(await comments.evaluate(el => !el.hidden && getComputedStyle(el).display === 'block'), true);

        await page.goto(base + '/a/qai/');
        await page.locator('#settings-btn').click();
        const settings = page.getByRole('tablist', { name: 'Q-AI 设置' });
        await settings.getByRole('tab', { name: '连接' }).press('End');
        await page.getByRole('tabpanel', { name: '关于' }).waitFor();

        await page.goto(base + '/posts/rss/');
        await page.evaluate(() => {
            Object.defineProperty(navigator, 'clipboard', { value: {
                writeText: async () => { throw new Error('clipboard permission denied'); }
            } });
            window.copiedFeed = '';
            document.execCommand = command => {
                if (command !== 'copy') return false;
                const field = document.activeElement;
                window.copyField = field;
                window.copiedFeed = field.value.slice(field.selectionStart, field.selectionEnd);
                return true;
            };
        });
        const summary = page.locator('.feed-option').first();
        const full = page.locator('.feed-option').last();
        const button = summary.getByRole('button', { name: '复制地址' });
        await button.press('Enter');
        await summary.getByText('地址已复制').waitFor();
        assert.equal(await page.evaluate(() => window.copiedFeed), await summary.locator('input').inputValue());
        assert.equal(await button.evaluate(el => el === document.activeElement), true);
        assert.equal(await page.evaluate(() => window.copyField.isConnected), false);

        await page.evaluate(() => { document.execCommand = () => false; });
        await full.getByRole('button', { name: '复制地址' }).click();
        await full.getByText('已选中地址，可以手动复制。').waitFor();
        assert.equal(await full.locator('input').evaluate(el => el === document.activeElement &&
            el.selectionStart === 0 && el.selectionEnd === el.value.length), true);
    } finally {
        await context.close();
    }
}

(async () => {
    const browser = await playwright.chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
    try {
        await verifySharedControls(browser);
        await verifyGlassSurfaces(browser);
        await verifyFloatingDialogLayout(browser);
        await verifyMotion(browser);
        await verifyReducedMotion(browser, false);
        await verifyReducedMotion(browser, true);
        await verifyHomepageModules(browser);
        await verifyPostFilters(browser);
        console.log('Interaction tests passed: tabs, clipboard, motion, touch, keyboard, homepage recommendations and article filters');
    } finally {
        await browser.close();
    }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
