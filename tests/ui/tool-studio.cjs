const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
let playwright;
try { playwright = require('playwright'); }
catch {
    const root = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], {
        encoding: 'utf8', shell: process.platform === 'win32'
    }).trim();
    playwright = createRequire(path.join(root, 'package.json'))('playwright');
}
const base = process.env.BASE_URL || 'http://127.0.0.1:4321';
const output = path.resolve(process.env.UI_SCREENSHOT_DIR || 'test-results/tool-studio');
const tools = ['pptremote', 'ref', 'pomodoro', 'random-wheel'];
const go = (page, tool, suffix = '') => page.goto(base + '/tool/' + tool + '/' + suffix, { waitUntil: 'domcontentloaded' });

function mockRemote() {
    if (!location.pathname.startsWith('/tool/pptremote')) return;
    const mock = window.remoteFixture = { packets: [], writes: [] };
    const snapshot = command => ({ val: () => command });
    window.firebaseConfig = { projectId: 'fixture' };
    window.firebase = { apps: [{}], database: () => ({
        ref: key => {
            mock.path = key;
            return {
                once: async () => snapshot(null),
                on: (name, listener) => {
                    mock.receive = command => listener(snapshot(command));
                    mock.receive({ action: 'next', timestamp: 100 });
                },
                off: () => { mock.receive = null; },
                set: async command => { mock.writes.push(command.action); }
            };
        }
    }) };
    window.WebSocket = class extends EventTarget {
        static OPEN = 1;
        static CLOSING = 2;
        readyState = 0;
        constructor(url) {
            super();
            mock.address = url;
            setTimeout(() => {
                if (this.readyState >= 2) return;
                this.readyState = 1;
                this.dispatchEvent(new Event('open'));
            }, 0);
        }
        send(packet) { mock.packets.push(JSON.parse(packet)); }
        close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
    };
}

(async () => {
    fs.mkdirSync(output, { recursive: true });
    const browser = await playwright.chromium.launch();
    try {
        for (const [width, theme] of [[320, 'light'], [390, 'dark'], [1440, 'light'], [1440, 'dark']]) {
            const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: 'reduce' });
            await context.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
            await context.addInitScript(mockRemote);
            const page = await context.newPage();
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            for (const tool of tools) {
                await go(page, tool);
                await page.locator('.studio-shell h1').waitFor();
                assert.equal(await page.locator('.studio-shell').getByRole('heading', { level: 1 }).count(), 1);
                const back = page.getByRole('link', { name: '工具箱', exact: true }).and(page.locator('.studio-back'));
                assert.equal(await back.getAttribute('href'), '/tool/');
                assert((await back.boundingBox()).height >= 44);
                await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
                await page.screenshot({ path: path.join(output, tool + '-' + width + '-' + theme + '.png') });
            }

            await go(page, 'pptremote');
            await page.getByRole('button', { name: '创建放映房间' }).click();
            await page.waitForFunction(() => window.remoteFixture.packets.length === 1);
            const code = await page.locator('#projector-code-display').innerText();
            assert.match(code, /^[A-Z]{3}$/);
            await page.evaluate(() => window.remoteFixture.receive({ action: 'prev', timestamp: 101 }));
            assert.deepEqual(await page.evaluate(() => window.remoteFixture.packets), [
                { type: 'CONNECT_ROOM', code }, { type: 'EXECUTE', action: 'prev', timestamp: 101 }
            ]);
            await page.getByRole('button', { name: '返回配对' }).click();
            assert.equal(await page.evaluate(() => window.remoteFixture.receive), null);
            await go(page, 'pptremote', '?room=' + code);
            assert.equal(await page.locator('#room-code-input-remote').inputValue(), code);
            await page.getByRole('button', { name: '打开遥控器' }).click();
            await page.getByRole('button', { name: '下一页' }).click();
            await page.keyboard.press('ArrowLeft');
            await page.getByRole('button', { name: '激光笔' }).click();
            assert.deepEqual(await page.evaluate(() => window.remoteFixture.writes), ['next', 'prev', 'pointer']);
            const endShow = page.getByRole('button', { name: '退出放映' });
            const remoteConfirm = page.getByRole('dialog', { name: '退出 PowerPoint 放映？' });
            await endShow.click();
            await remoteConfirm.waitFor();
            assert(await remoteConfirm.getByRole('button', { name: '继续放映' }).evaluate(button => button === document.activeElement));
            await page.keyboard.press('ArrowLeft');
            await page.keyboard.press('Escape');
            await remoteConfirm.waitFor({ state: 'hidden' });
            assert(await endShow.evaluate(button => button === document.activeElement));
            assert.deepEqual(await page.evaluate(() => window.remoteFixture.writes), ['next', 'prev', 'pointer']);
            await endShow.click();
            await remoteConfirm.getByRole('button', { name: '退出放映' }).click();
            await page.waitForFunction(() => window.remoteFixture.writes.at(-1) === 'endshow');
            await endShow.click();
            await remoteConfirm.waitFor();
            await page.locator('#remote-back').evaluate(button => button.click());
            await remoteConfirm.getByRole('button', { name: '退出放映' }).click();
            await remoteConfirm.waitFor({ state: 'hidden' });
            assert.deepEqual(await page.evaluate(() => window.remoteFixture.writes), ['next', 'prev', 'pointer', 'endshow']);
            await page.getByRole('button', { name: '打开遥控器' }).click();
            await page.getByRole('button', { name: '开始计时' }).click();
            await page.getByRole('button', { name: '暂停计时' }).waitFor();
            await page.screenshot({ path: path.join(output, 'remote-controller-' + width + '-' + theme + '.png') });

            await go(page, 'ref');
            for (const title of ['第一条', '第二条']) {
                await page.getByRole('button', { name: '填入示例' }).click();
                await page.locator('#monograph-title').fill(title);
                await page.getByRole('button', { name: '加入文献清单' }).click();
            }
            await page.getByRole('button', { name: '上移第 2 条文献' }).click();
            assert.match(await page.locator('#reference-output li').first().innerText(), /^\[1\].*第二条/);
            await page.getByRole('button', { name: '编辑第 2 条文献' }).click();
            await page.locator('#monograph-title').fill('修订版');
            await page.getByRole('button', { name: '保存修改' }).click();
            await page.reload();
            assert.match(await page.locator('#reference-output li').nth(1).innerText(), /^\[2\].*修订版/);
            await page.getByLabel('无序号').check();
            await page.locator('#ref-format').selectOption('md');
            const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '下载' }).click()]);
            assert.equal(download.suggestedFilename(), '参考文献.md');
            assert.match(fs.readFileSync(await download.path(), 'utf8'), /^- .*第二条/);
            const clear = page.getByRole('button', { name: '清空', exact: true });
            const refConfirm = page.getByRole('dialog', { name: '清空文献清单？' });
            await clear.click();
            await refConfirm.getByRole('button', { name: '保留清单' }).click();
            await refConfirm.waitFor({ state: 'hidden' });
            assert.equal(await page.locator('#reference-output li').count(), 2);
            await clear.click();
            await refConfirm.getByRole('button', { name: '清空清单' }).click();
            await page.waitForFunction(() => document.querySelector('#ref-count').textContent === '0 条');
            assert(await page.locator('#ref-type').evaluate(field => field === document.activeElement));

            await page.clock.install();
            await go(page, 'pomodoro');
            await page.locator('#focus-task').fill('论文校对');
            await page.locator('#focus-minutes').fill('1');
            await page.getByRole('button', { name: '设置', exact: true }).click();
            await page.getByRole('button', { name: '沉浸计时' }).click();
            assert.equal(await page.locator('#focus-current-task').innerText(), '论文校对');
            await page.getByRole('button', { name: '开始', exact: true }).click();
            const breakMode = page.getByRole('button', { name: '休息', exact: true });
            await breakMode.click();
            const focusConfirm = page.getByRole('dialog', { name: '结束当前计时？' });
            await focusConfirm.waitFor();
            await page.keyboard.press('Escape');
            await focusConfirm.waitFor({ state: 'hidden' });
            assert(await page.locator('body').getAttribute('data-focus-zen') !== null);
            assert.equal(await breakMode.getAttribute('aria-pressed'), 'false');
            await page.clock.fastForward(61000);
            await page.keyboard.press('Escape');
            assert.match(await page.locator('#focus-today').innerText(), /今日 1 轮 · 1 分钟/);
            assert.equal(await page.locator('#focus-week-bars meter').last().getAttribute('value'), '1');

            await go(page, 'random-wheel');
            await page.getByRole('button', { name: '新建' }).click();
            await page.locator('#new-wheel-name').fill('活动抽签');
            await page.getByRole('button', { name: '创建', exact: true }).click();
            for (const [label, weight] of [['甲', '1'], ['乙', '3']]) {
                await page.getByRole('button', { name: '添加', exact: false }).click();
                await page.locator('#option-text').fill(label);
                await page.locator('#option-weight').fill(weight);
                await page.locator('#save-option').click();
            }
            assert.deepEqual(await page.locator('.option-weight').allTextContents(), ['25%', '75%']);
            await page.locator('.current-wheel-info summary').click();
            await page.locator('#reserve-count').fill('1');
            await page.locator('#reserve-count').press('Tab');
            await page.reload();
            await page.locator('.current-wheel-info summary').click();
            assert.equal(await page.locator('#reserve-count').inputValue(), '1');
            await page.getByRole('button', { name: '现场抽取模式' }).click();
            assert.equal(await page.locator('.right-panel').isVisible(), false);
            await page.getByRole('button', { name: '开始抽取' }).click();
            await page.locator('#roster-panel').waitFor();
            assert.match(await page.locator('#draw-announcement').innerText(), /^[甲乙]$/);
            assert.match(await page.locator('#roster-reserve').innerText(), /[甲乙]/);
            await page.keyboard.press('Escape');
            assert.equal(await page.locator('.right-panel').isVisible(), true);
            await page.locator('.results-container summary').click();
            const clearResults = page.getByRole('button', { name: '清空结果' });
            await clearResults.click();
            const wheelConfirm = page.getByRole('dialog', { name: '清空抽取记录？' });
            const bounds = await wheelConfirm.boundingBox();
            assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
            if (width === 320 || (width === 1440 && theme === 'dark')) {
                await page.screenshot({ path: path.join(output, 'wheel-confirm-' + width + '-' + theme + '.png') });
            }
            await wheelConfirm.getByRole('button', { name: '清空记录' }).click();
            await page.getByText('暂无抽取结果').waitFor();
            assert.deepEqual(errors, [], width + 'px ' + theme + ' browser errors');
            console.log('PASS', width, theme);
            await context.close();
        }
    } finally { await browser.close(); }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
