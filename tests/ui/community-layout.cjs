const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let playwright;
try {
    playwright = require('playwright');
} catch {
    const { execFileSync } = require('node:child_process');
    const windows = process.platform === 'win32';
    const modules = execFileSync(windows ? 'npm.cmd' : 'npm', ['root', '-g'], {
        encoding: 'utf8', shell: windows
    }).trim();
    playwright = require(path.join(modules, 'playwright'));
}

const base = process.env.BASE_URL || 'http://127.0.0.1:4321';
const out = path.resolve(process.env.UI_SCREENSHOT_DIR || 'test-results/community-layout');
fs.mkdirSync(out, { recursive: true });

const message = (nickname, text, order, details = {}) => ({
    nickname, text, timestamp: Date.UTC(2026, 10, order), avatarType: 'color', ...details
});
const messages = {
    one: message('来访者一', '在动态里看到了西安，很喜欢那几张照片。', 7),
    two: message('来访者二', '能加一个按日期查找的入口吗？', 6, { category: 'idea' }),
    thread: message('来访者三', '我试着用手机上的阅读工作台做了个清单。保存之后，电脑上还有办法继续看吗？', 5, {
        replies: { first: message('站主', '可以使用页面里的导出功能，把清单备份到本地。', 6) }
    }),
    list: message('来访者四', '整理了几个功能使用中的小问题：\n\n- 照片加载\n- 列表分页\n- 主题切换', 4, {
        category: 'issue', isMarkdown: true
    }),
    three: message('来访者五', '新首页在小屏上看起来很舒服。', 3),
    four: message('来访者六', '留个脚印。', 2),
};

async function guestbookFixture(page) {
    await page.route(base + '/assets/js/firebase-ready.js', route => route.fulfill({
        contentType: 'application/javascript',
        body: `(() => {
            const rows = ${JSON.stringify(messages)};
            const snapshot = { forEach(callback) {
                Object.entries(rows).forEach(([key, value]) => callback({ key, val: () => ({ ...value }) }));
            } };
            let onValue;
            const ref = {
                once: async () => snapshot,
                on(event, callback) { onValue = callback; queueMicrotask(() => callback(snapshot)); return callback; },
                off() { onValue = undefined; },
                push() {
                    return { key: 'posted', async set(message) {
                        rows.posted = message;
                        onValue?.(snapshot);
                    } };
                }
            };
            window.QuarkFirebaseReady = { ensureDatabase: async () => ({ ref: () => ref }) };
        })();`
    }));
}

async function open(page, route) {
    const response = await page.goto(base + route, { waitUntil: 'domcontentloaded' });
    assert(response.ok(), route);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No initial horizontal overflow on ' + route);
}

async function capture(page, name, selector) {
    const target = page.locator(selector);
    await target.screenshot({ path: path.join(out, name + '.png') });
}

async function checkLayout(browser, width, colorScheme) {
    const desktop = width > 700;
    const context = await browser.newContext({ viewport: { width, height: 920 }, colorScheme, reducedMotion: 'reduce' });
    await context.route('**/*', route => {
        const request = route.request();
        if (request.url().startsWith(base)) return route.continue();
        if (request.resourceType() === 'image') {
            if (process.env.UI_REAL_COVERS) return route.continue();
            return route.fulfill({ path: 'assets/img/post-cover-fallback.jpg', contentType: 'image/jpeg' });
        }
        return route.abort();
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
        await open(page, '/');
        const lead = page.locator('.home-dispatch-lead');
        const firstStory = await lead.boundingBox();
        const nextStory = await page.locator('#dynamic-entries .dynamic-card').nth(1).boundingBox();
        assert(desktop ? nextStory.x >= firstStory.x + firstStory.width : nextStory.y >= firstStory.y + firstStory.height);
        const tiles = lead.locator('.gallery-item');
        if (await tiles.count()) {
            const total = await lead.locator('[data-gallery-images]').evaluate(el => JSON.parse(el.dataset.galleryImages).length);
            assert.equal(await tiles.count(), Math.min(total, 3));
            await tiles.last().click();
            const gallery = page.getByRole('dialog', { name: '图片预览' });
            assert((await gallery.locator('.gallery-counter').innerText()).startsWith(`${Math.min(total, 3)} / ${total}`));
            await page.keyboard.press('Escape');
            await gallery.waitFor({ state: 'hidden' });
            await page.evaluate(() => document.activeElement?.blur());
        }
        await capture(page, `home-${width}`, '.home-dispatches');

        await open(page, '/blog/dt/');
        assert((await page.locator('.dynamic-month-title').count()) > 1);
        const month = page.locator('#dynamic-month');
        const monthValue = await month.locator('option').nth(1).getAttribute('value');
        await month.selectOption(monthValue);
        assert.equal(new URL(page.url()).searchParams.get('month'), monthValue);
        assert.equal(await page.locator('.dynamic-month-group').count(), 1);
        assert(await page.locator('.dynamic-month-entries time').evaluateAll((dates, selected) =>
            dates.every(date => date.dateTime.startsWith(selected)), monthValue));
        await page.goBack();
        assert.equal(await month.inputValue(), '');
        await capture(page, `dynamics-${width}`, '.dynamic-month-group:first-child');

        await guestbookFixture(page);
        await open(page, '/blog/lyb/');
        const previews = page.locator('.lyb-preview-row');
        await previews.first().waitFor();
        assert.equal(await previews.count(), 6);
        const first = await previews.first().boundingBox();
        const second = await previews.nth(1).boundingBox();
        assert(second.y >= first.y + first.height, 'The conversation index uses compact rows');
        const detail = page.locator('#threadPanel');
        if (desktop) {
            assert((await detail.boundingBox()).x > first.x + first.width);
            assert(await page.locator('#message-one').isVisible());
        } else assert.equal(await detail.isVisible(), false);
        await page.locator('[data-thread-id="thread"]').click();
        assert.equal(await page.locator('#threadContent > article').count(), 1);
        assert.match(await detail.locator('.replies').innerText(), /导出功能/);
        assert.equal(await page.locator('[data-thread-id="thread"]').getAttribute('aria-current'), 'true');
        await capture(page, `guestbook-${width}`, '.lyb-shell');
        if (!desktop) {
            assert.equal(await previews.first().isVisible(), false);
            await page.getByRole('button', { name: /返回留言/ }).click();
            assert(await page.locator('[data-thread-id="thread"]').evaluate(el => el === document.activeElement));
        }
        const search = page.getByRole('searchbox', { name: '搜索留言' });
        assert(await search.evaluate(input => input.getBoundingClientRect().left >
            input.previousElementSibling.getBoundingClientRect().right), 'The search icon has its own space beside the input');
        await search.fill('西安');
        await page.waitForFunction(() => document.querySelectorAll('.lyb-preview-row').length === 1);
        await previews.first().click();
        const match = page.locator('#message-one');
        await match.getByRole('button', { name: '回复', exact: true }).click();
        assert(await match.getByRole('textbox', { name: '回复内容' }).evaluate(input => input === document.activeElement));
        await match.getByRole('button', { name: '取消' }).click();
        await match.getByRole('button', { name: '收藏', exact: true }).click();
        assert.equal(await match.getByRole('button', { name: '已收藏' }).getAttribute('aria-pressed'), 'true');
        if (!desktop) await page.getByRole('button', { name: /返回留言/ }).click();
        await search.fill('');
        await page.locator('[data-board-scope="saved"]').click();
        assert.equal(await previews.count(), 1);
        await page.locator('[data-board-scope="all"]').click();
        await page.locator('#categoryFilter').selectOption('idea');
        assert.equal(await previews.first().getAttribute('data-thread-id'), 'two');
        await page.locator('#categoryFilter').selectOption('');
        await page.locator('#openComposer').click();
        await page.locator('#nickname').fill('试用者');
        await page.locator('#messageContent').fill('来自新留言界面的测试');
        await page.locator('#publishMessage').click();
        await page.locator('[data-thread-id="posted"]').waitFor();
        assert.match(await page.locator('#publishStatus').innerText(), /留言已发布/);

        await page.unroute(base + '/assets/js/firebase-ready.js');
        await open(page, '/posts/2026/2631');
        const tags = page.locator('.article-tags');
        assert.match(await tags.locator('summary').innerText(), /^标签/);
        await tags.locator('summary').click();
        const tagLink = tags.locator('li a').first();
        await tagLink.hover();
        assert.match(await tagLink.getAttribute('href'), /[?]tag=/);
        assert(await page.locator('.article-classification :is(a,summary,ul)').evaluateAll(elements =>
            elements.every(element => {
                const style = getComputedStyle(element);
                return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]
                    .every(width => width === '0px') && style.boxShadow === 'none' && style.backgroundColor === 'rgba(0, 0, 0, 0)';
            })), 'Article tags and columns stay flat, including hovered links');

        await open(page, '/blog/daily/');
        const shelf = page.locator('details[open] .archive-shelf').first();
        assert.equal(await shelf.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), desktop ? 3 : 1);
        const readButton = shelf.locator('[data-archive-read]').first();
        await readButton.click();
        assert.equal(await readButton.getAttribute('aria-pressed'), 'true');
        await capture(page, `archive-${width}`, '.feature-archive');

        await open(page, '/blog/log/');
        const dated = page.locator('.update-card:has(time)').first();
        const columns = await dated.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
        assert.equal(columns, desktop ? 2 : 1);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
    }
}

(async () => {
    const browser = await playwright.chromium.launch();
    try {
        await checkLayout(browser, 1440, 'light');
        await checkLayout(browser, 390, 'dark');
        console.log('Community layouts passed at 1440px light and 390px dark');
    } finally {
        await browser.close();
    }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
