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
        assert.equal(await details.evaluate(el => el.open && el.getAnimations({ subtree: true }).length === 0), true);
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

(async () => {
    const browser = await playwright.chromium.launch();
    try {
        await verifyMotion(browser);
        await verifyReducedMotion(browser, false);
        await verifyReducedMotion(browser, true);
        console.log('Interaction tests passed: desktop motion, touch, keyboard and both motion preferences');
    } finally {
        await browser.close();
    }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
