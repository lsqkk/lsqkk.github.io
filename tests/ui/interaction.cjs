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
        const shown = showcase.locator('[data-home-feature]:visible');
        const visited = new Set();
        const size = await panels.count();
        for (let index = 0; index < size; index++) {
            assert.equal(await shown.count(), 1);
            const current = await shown.getAttribute('data-home-feature');
            assert(!visited.has(current), 'Recommendations do not repeat within a round');
            visited.add(current);
            await showcase.locator('[data-feature-next]').click();
            assert.notEqual(await shown.getAttribute('data-home-feature'), current, 'Next changes the recommendation');
        }
        assert(size >= 12, 'The pool spans tools, games and experiments');
        await showcase.locator('summary').click();
        await showcase.locator('[data-decision-weight]').fill('90');
        assert.match(await showcase.locator('[data-decision-result]').textContent(), /高铁/);
        await showcase.locator('[data-showcase-mode="decision"]').press('ArrowRight');
        await showcase.locator('[data-point="8"]').click();
        assert.match(await showcase.locator('[data-game-result]').textContent(), /黑棋胜/);
        await showcase.locator('[data-showcase-mode="refraction"]').click();
        await showcase.locator('[data-incidence]').fill('60');
        assert.match(await showcase.locator('[data-refraction-result]').textContent(), /60° · 折射 41°/);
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

(async () => {
    const browser = await playwright.chromium.launch();
    try {
        await verifyMotion(browser);
        await verifyReducedMotion(browser, false);
        await verifyReducedMotion(browser, true);
        await verifyHomepageModules(browser);
        await verifyPostFilters(browser);
        console.log('Interaction tests passed: motion, touch, keyboard, homepage recommendations and article filters');
    } finally {
        await browser.close();
    }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
