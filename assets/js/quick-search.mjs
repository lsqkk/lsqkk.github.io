import { findSite, loadSearchIndex, siteRouteKey } from './site-search-index.mjs';
import { searchResult, starterQueries } from './search-results.mjs';
import { readPocket } from './pocket-store.mjs';
import { recentReading } from './reading-position.mjs';

const icon = (name) => `<svg class="interface-icon" width="20" height="20" aria-hidden="true"><use href="/assets/img/interface-icons.svg#${name}"></use></svg>`;
const resultIcons = { posts: 'book', desk: 'book', tool: 'tool', games: 'game', a: 'lab', blog: 'grid' };

export async function mountQuickSearch(localize) {
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = '/assets/css/quick-search.css';
    await new Promise((resolve, reject) => {
        style.addEventListener('load', resolve, { once: true });
        style.addEventListener('error', reject, { once: true });
        document.head.append(style);
    });
    let dialog, input, clear, results, status, all, source, sequence = 0;
    let active = -1;
    const searchUrl = (query) => localize('/search/' + (query ? '?q=' + encodeURIComponent(query) : ''));
    const getLinks = () => [...results.querySelectorAll('.search-result-title')];

    function select(index) {
        const links = getLinks();
        active = links.length ? (index + links.length) % links.length : -1;
        links.forEach((link, i) => link.classList.toggle('is-selected', i === active));
        links[active]?.scrollIntoView({ block: 'nearest' });
    }

    async function update() {
        const id = ++sequence;
        const query = input.value.trim();
        clear.hidden = !input.value;
        all.href = searchUrl(query);
        active = -1;
        results.inert = true;
        if (!results.hasChildNodes()) status.textContent = query ? '正在搜索…' : '常用入口';
        try {
            let entries;
            if (query) {
                entries = (await findSite(query)).slice(0, 7);
            } else {
                const index = await loadSearchIndex();
                const byPath = new Map(index.map((entry) => [siteRouteKey(entry.href), entry]));
                let pocket;
                try { pocket = readPocket(localStorage, new Set(byPath.keys())); } catch {}
                const pins = pocket?.pins || [];
                const recent = (pocket?.recent || []).filter((path) => !pins.includes(path));
                entries = [...pins.map((path) => ({ ...byPath.get(path), type: '收藏' })),
                    ...recent.map((path) => ({ ...byPath.get(path), type: '最近打开' }))].slice(0, 6);
                const reading = recentReading();
                if (reading) entries.unshift({ ...reading, type: '继续读' });
                if (!entries.length) entries = ['/tool', '/desk', '/games'].map((path) => byPath.get(path)).filter(Boolean);
            }
            if (id !== sequence || !dialog.open) return;
            results.inert = false;
            results.parentElement.scrollTop = 0;
            status.textContent = query ? (entries.length ? '匹配结果' : '未找到相关结果，试试下面的关键词。') : '常用入口';
            results.replaceChildren(...entries.map((entry) => {
                const row = searchResult(entry, { compact: true, localize });
                const group = siteRouteKey(entry.href).split('/')[1];
                const glyph = entry.type === '收藏' ? 'bookmark' : entry.type === '游戏' ? 'game' : resultIcons[group] || 'search';
                row.insertAdjacentHTML('afterbegin', `<span class="quick-result-icon">${icon(glyph)}</span>`);
                return row;
            }));
            if (!entries.length) {
                for (const term of starterQueries) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'quick-search-example';
                    button.textContent = term;
                    button.onclick = () => { input.value = term; input.focus(); void update(); };
                    results.append(button);
                }
            }
        } catch {
            if (id !== sequence || !dialog.open) return;
            results.inert = false;
            status.textContent = '站点索引暂时无法加载。';
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'quick-search-example';
            retry.textContent = '重试';
            retry.onclick = () => void update();
            results.replaceChildren(retry);
        }
    }

    function open(trigger, anchor) {
        if (!dialog) {
            dialog = document.createElement('dialog');
            dialog.className = 'quick-search glass-surface glass-popover';
            dialog.setAttribute('aria-labelledby', 'quick-search-title');
            dialog.innerHTML = `<header>
                <h2 class="quick-search-sr" id="quick-search-title">搜索奇夸克</h2>
                ${icon('search')}
                <input type="search" placeholder="搜索文章、工具和页面" aria-label="搜索站内" autocomplete="off" maxlength="120" autofocus>
                <button type="button" data-clear hidden aria-label="清空搜索">清空</button>
                <button type="button" data-close aria-label="关闭搜索" title="关闭搜索 (Esc)">${icon('close')}</button>
                </header>
                <div class="quick-search-body">
                    <p class="quick-search-status" role="status"></p>
                    <div class="quick-search-results"></div>
                </div>
                <footer><span aria-hidden="true"><kbd>↑</kbd> <kbd>↓</kbd> 选择 <kbd>↵</kbd> 打开</span><a data-all>完整搜索</a></footer>`;
            document.body.append(dialog);
            input = dialog.querySelector('input');
            clear = dialog.querySelector('[data-clear]');
            results = dialog.querySelector('.quick-search-results');
            status = dialog.querySelector('[role="status"]');
            all = dialog.querySelector('[data-all]');
            clear.onclick = () => { input.value = ''; input.focus(); void update(); };
            dialog.querySelector('[data-close]').onclick = () => dialog.close();
            dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
            dialog.addEventListener('close', () => {
                if (!dialog.open && source?.isConnected) source.focus({ preventScroll: true });
            });
            dialog.addEventListener('keydown', (event) => {
                if (event.key !== 'Escape' || event.isComposing) return;
                event.preventDefault();
                dialog.close();
            });
            input.addEventListener('input', update);
            input.addEventListener('keydown', (event) => {
                if (event.isComposing) return;
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    if (results.inert) return;
                    select(active < 0 && event.key === 'ArrowUp' ? getLinks().length - 1 : active + (event.key === 'ArrowDown' ? 1 : -1));
                }
                if (event.key === 'Enter') {
                    event.preventDefault();
                    const selected = results.inert ? all : getLinks()[active < 0 ? 0 : active] || all;
                    selected.click();
                }
            });
        }
        if (dialog.open) return;
        source = trigger;
        input.value = '';
        results.replaceChildren();
        const rect = anchor.getBoundingClientRect();
        const offset = rect.width && rect.bottom > 0 ? rect.left + rect.width / 2 - innerWidth / 2 : 0;
        dialog.style.setProperty('--search-origin', `clamp(20%, calc(50% + ${offset}px), 86%)`);
        dialog.showModal();
        void update();
    }

    return open;
}
