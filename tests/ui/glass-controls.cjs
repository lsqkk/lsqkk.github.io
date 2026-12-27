const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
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

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
};

function startServer(dir) {
    return new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
            const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
            const pathname = decodeURIComponent(reqUrl.pathname);
            const candidates = [
                path.join(dir, pathname),
                path.join(dir, pathname, 'index.html'),
                pathname.endsWith('/') ? path.join(dir, pathname.slice(0, -1) + '.html') : path.join(dir, pathname + '.html'),
            ];
            for (const c of candidates) {
                if (fs.existsSync(c) && fs.statSync(c).isFile()) {
                    res.writeHead(200, { 'Content-Type': MIME[path.extname(c).toLowerCase()] || 'application/octet-stream' });
                    fs.createReadStream(c).pipe(res);
                    return;
                }
            }
            res.writeHead(404);
            res.end('Not found');
        });
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolve({ server, url: `http://127.0.0.1:${addr.port}` });
        });
    });
}

async function run() {
    let srv = null;
    let base = process.env.BASE_URL;
    if (!base) {
        srv = await startServer(path.join(process.cwd(), 'dist'));
        base = srv.url;
    }

    const browser = await playwright.chromium.launch();
    try {
        for (const theme of ['light', 'dark']) {
            for (const width of [1440, 390]) {
                const context = await browser.newContext({
                    viewport: { width, height: 844 },
                    colorScheme: theme,
                });
                await context.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
                const page = await context.newPage();

                // 1. Test QuarkDialog (alert / confirm / prompt + validation + Esc + focus restore + cursor safety)
                await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => Boolean(window.QuarkDialog && window.QuarkDialog.prompt));

                // Inject a focusable trigger button and test prompt lifecycle
                await page.evaluate(() => {
                    const btn = document.createElement('button');
                    btn.id = 'test-dialog-opener';
                    btn.textContent = '打开测试弹窗';
                    document.body.prepend(btn);
                    btn.focus();

                    // Simulate custom cursor enabled style
                    const st = document.createElement('style');
                    st.id = 'cursor-hide-style';
                    st.textContent = ':where(html:not(:has(dialog:modal, [popover]:popover-open))), :where(html:not(:has(dialog:modal, [popover]:popover-open))) * { cursor: none !important; }';
                    document.head.appendChild(st);
                });

                const promptPromise = page.evaluate(() => {
                    const opener = document.getElementById('test-dialog-opener');
                    window.__qdResult = 'PENDING';
                    window.QuarkDialog.prompt({
                        title: '重命名对话',
                        message: '请输入新的标题',
                        defaultValue: '旧标题',
                        required: true,
                        confirmLabel: '保存',
                    }, opener).then(v => { window.__qdResult = v; });
                    return true;
                });
                assert.equal(await promptPromise, true);

                const dialog = page.locator('#quark-system-dialog');
                await dialog.waitFor({ state: 'visible' });

                // Verify cursor is visible inside top-layer dialog when custom cursor is active
                const dialogCursor = await dialog.evaluate(el => getComputedStyle(el).cursor);
                assert.notEqual(dialogCursor, 'none', `Dialog cursor must be visible (${theme} ${width}px)`);

                // Verify validation blocks empty submit
                const input = dialog.locator('[data-qd-input]');
                await input.fill('   ');
                await dialog.locator('[data-qd-confirm]').click();
                assert.equal(await dialog.locator('[data-qd-error]').isVisible(), true, 'Validation error should show');
                assert.equal(await dialog.evaluate(el => el.open), true, 'Dialog should stay open on validation error');

                // Submit valid value with Enter
                await input.fill('新标题');
                await input.press('Enter');
                await dialog.waitFor({ state: 'hidden' });
                assert.equal(await page.evaluate(() => window.__qdResult), '新标题', 'Prompt should resolve entered text');

                // Esc cancels confirm and returns false
                await page.evaluate(() => {
                    window.__qcResult = 'PENDING';
                    window.QuarkDialog.confirm({ title: '删除确认', message: '确认删除？', danger: true }).then(v => { window.__qcResult = v; });
                });
                await dialog.waitFor({ state: 'visible' });
                await page.keyboard.press('Escape');
                await dialog.waitFor({ state: 'hidden' });
                assert.equal(await page.evaluate(() => window.__qcResult), false, 'Esc should cancel confirm');

                // 2. Test glass-tooltip
                await page.evaluate(() => {
                    const tipBtn = document.createElement('button');
                    tipBtn.id = 'test-tip-btn';
                    tipBtn.title = '测试玻璃提示';
                    tipBtn.textContent = '悬停我';
                    tipBtn.style.cssText = 'position:fixed;left:20px;top:80px;';
                    document.body.appendChild(tipBtn);
                });
                await page.waitForTimeout(120);
                const adopted = await page.evaluate(() => {
                    const b = document.getElementById('test-tip-btn');
                    return { title: b.getAttribute('title'), data: b.getAttribute('data-quark-tooltip') };
                });
                assert.equal(adopted.title, null, 'Native title should be removed');
                assert.equal(adopted.data, '测试玻璃提示', 'Tooltip text should be stored on data-quark-tooltip');

                await page.locator('#test-tip-btn').hover();
                const tip = page.locator('#quark-glass-tooltip');
                await tip.waitFor({ state: 'visible', timeout: 2000 });
                assert.equal(await tip.evaluate(el => getComputedStyle(el).pointerEvents), 'none', 'Tooltip must not block clicks');
                await page.keyboard.press('Escape');
                await tip.waitFor({ state: 'hidden' });

                // 3. Verify NO duplicate language selector in header
                if (width >= 1024) {
                    const langTriggers = await page.evaluate(() => {
                        return document.querySelectorAll('.header .language-picker .language-trigger').length;
                    });
                    const extraGlassLang = await page.evaluate(() => {
                        return document.querySelectorAll('.header .language-picker .glass-select-trigger').length;
                    });
                    assert.equal(langTriggers, 1, 'Header should have exactly 1 language trigger');
                    assert.equal(extraGlassLang, 0, 'Hidden #languageSelector must NOT be duplicated by glass-select');
                }

                // 4. Verify QuarkToast innovation
                await page.waitForFunction(() => Boolean(window.QuarkToast?.success));
                await page.evaluate(() => window.QuarkToast.success('已复制到剪贴板', 5000));
                const toast = page.locator('#quark-toast-stack .glass-toast.is-success');
                await toast.waitFor({ state: 'visible' });
                await toast.locator('.glass-toast-close').click();

                // 5. Verify glass-range innovation
                await page.evaluate(() => {
                    const r = document.createElement('input');
                    r.id = 'test-range';
                    r.type = 'range';
                    r.min = '0';
                    r.max = '100';
                    r.value = '65';
                    document.body.appendChild(r);
                });
                await page.waitForFunction(() => document.getElementById('test-range')?.dataset.glassRange === 'true');
                const pct = await page.evaluate(() => document.getElementById('test-range').style.getPropertyValue('--range-progress'));
                assert.equal(pct, '65.00%', 'Range should compute live --range-progress');

                // 6. Verify glass-tooltip keycap badge & Shadow DOM QuarkBot button
                if (width >= 1024) {
                    const botTitle = await page.evaluate(() => {
                        const host = document.querySelector('quark-bot-trigger');
                        const btn = host?.shadowRoot?.querySelector('button');
                        return btn ? { title: btn.getAttribute('title'), tooltip: btn.getAttribute('data-tooltip') || btn.getAttribute('data-quark-tooltip') } : null;
                    });
                    if (botTitle) {
                        assert.equal(botTitle.title, null, 'QuarkBot Shadow DOM button must not keep raw native title');
                        assert.equal(botTitle.tooltip, '找 QuarkBot 聊聊', 'QuarkBot button uses glass-tooltip data-tooltip');
                    }

                    const searchBtn = page.locator('.header [data-site-search-open]').first();
                    if (await searchBtn.count()) {
                        await page.waitForTimeout(150);
                        await searchBtn.hover();
                        await tip.waitFor({ state: 'visible', timeout: 2500 });
                        const hasKbd = await tip.locator('.glass-tooltip-kbd').count();
                        assert.equal(hasKbd, 1, 'Search tooltip should render shortcut <kbd> badge');
                        await page.keyboard.press('Escape');
                    }
                }

                // 7. Test glass-select on /a/quarkbot/ (must stay compact inline, NOT 100% stretched!)
                await page.goto(base + '/a/quarkbot/', { waitUntil: 'domcontentloaded' });
                await page.waitForSelector('.quark-bot-options select[data-glass-select-enhanced="true"]', { state: 'attached', timeout: 5000 });
                const trigger = page.locator('.quark-bot-options .glass-select-trigger:visible').first();
                const trigBox = await trigger.boundingBox();
                assert(trigBox && trigBox.width < 220, `QuarkBot mode select must stay compact (got ${trigBox?.width}px)`);
                await trigger.click();
                const menu = page.locator('.glass-select-menu:popover-open');
                await menu.waitFor({ state: 'visible' });

                const menuBounds = await menu.boundingBox();
                assert(menuBounds && menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= width + 2, `glass-select menu fits viewport (${width}px)`);

                await page.keyboard.press('Escape');
                await menu.waitFor({ state: 'hidden' });

                await context.close();
            }
        }
        console.log('glass-controls Playwright test PASSED (light/dark × 1440px/390px)');
    } finally {
        await browser.close();
        if (srv) srv.server.close();
    }
}

run().catch(err => {
    console.error(err);
    process.exitCode = 1;
});
