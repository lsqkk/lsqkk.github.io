import { findSite } from './site-search-index.mjs';
import { searchResult, starterQueries } from './search-results.mjs';

const form = document.getElementById('siteSearchForm');
const input = /** @type {HTMLInputElement} */ (document.getElementById('siteSearchInput'));
const fulltext = /** @type {HTMLInputElement} */ (document.getElementById('siteSearchFulltext'));
const results = document.getElementById('siteSearchResults');
const status = document.getElementById('siteSearchStatus');
const bing = /** @type {HTMLAnchorElement} */ (document.getElementById('bingSearchLink'));
const more = document.getElementById('siteSearchMore');
const filters = document.getElementById('siteSearchFilters');
const filterButtons = Array.from(filters.querySelectorAll('button'));
const localize = (href) => typeof window.buildLocalizedUrl === 'function' ? window.buildLocalizedUrl(href) : href;
const pageSize = 24;
const resultIcons = { 文章: 'book', 工具: 'tool', 游戏: 'game', 实验室: 'lab', 动态: 'image' };
let searchId = 0;
let foundResults = [];
let matches = [];
let shown = 0;

function resultCategory(item) {
    if (item.type === '文章') return 'articles';
    if (item.type === '动态') return 'dynamic';
    return 'pages';
}

function showCategory(category) {
    for (const button of filterButtons) {
        button.setAttribute('aria-pressed', String(button.dataset.resultType === category));
    }
    matches = category === 'all' ? foundResults : foundResults.filter((item) => resultCategory(item) === category);
    shown = 0;
    results.replaceChildren();
    results.classList.toggle('search-result-grid', matches.length > 1);
    status.textContent = `找到 ${matches.length} 条结果`;
    showNext();
}

function showNext(focus = false) {
    const rows = matches.slice(shown, shown + pageSize).map(item => {
        const row = searchResult(item, { localize });
        const icon = resultIcons[item.type] || 'grid';
        row.insertAdjacentHTML('afterbegin', `<span class="search-row-icon"><svg class="interface-icon" width="18" height="18" aria-hidden="true"><use href="/assets/img/interface-icons.svg#${icon}"></use></svg></span>`);
        return row;
    });
    results.append(...rows);
    shown += rows.length;
    more.hidden = shown >= matches.length;
    if (focus) rows[0]?.querySelector('a')?.focus();
}

more.addEventListener('click', () => showNext(true));
for (const button of filterButtons) button.addEventListener('click', () => showCategory(button.dataset.resultType));

function suggestions(terms) {
    for (const term of terms) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'search-tag';
        button.textContent = term;
        button.onclick = () => { input.value = term; input.focus(); void search(); };
        results.append(button);
    }
}

async function search() {
    const id = ++searchId;
    const query = input.value.trim();
    const url = new URL(location.href);
    url.searchParams.delete('search');
    if (query) url.searchParams.set('q', query); else url.searchParams.delete('q');
    if (fulltext.checked) url.searchParams.set('full', '1'); else url.searchParams.delete('full');
    history.replaceState(history.state, '', url);
    bing.href = 'https://cn.bing.com/search?q=' + encodeURIComponent(query + ' site:' + bing.dataset.site);
    results.replaceChildren();
    results.classList.remove('search-result-grid');
    filters.hidden = true;
    foundResults = [];
    matches = [];
    shown = 0;
    more.hidden = true;
    if (!query) {
        status.textContent = '输入文章标题、工具名称，或试试下面的任务。';
        suggestions(starterQueries);
        return;
    }
    status.textContent = '正在加载站点索引…';
    try {
        const found = await findSite(query, { includeFulltext: fulltext.checked });
        if (id !== searchId) return;
        if (!found.length) {
            status.textContent = fulltext.checked ? '未找到相关结果，可以换一个说法。' : '未找到相关结果，可以换一个说法或打开全文搜索。';
            suggestions(starterQueries);
            return;
        }
        foundResults = found;
        const categories = /** @type {Set<string>} */ (new Set(found.map(resultCategory)));
        for (const button of filterButtons.slice(1)) button.disabled = !categories.has(button.dataset.resultType);
        filters.hidden = categories.size < 2;
        showCategory('all');
    } catch (error) {
        if (id !== searchId) return;
        status.textContent = error.message + '。';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'search-tag';
        retry.textContent = '重试';
        retry.onclick = search;
        results.replaceChildren(retry);
    }
}

const params = new URLSearchParams(location.search);
input.value = params.get('q') || params.get('search') || '';
fulltext.checked = params.get('full') === '1';
form.addEventListener('submit', (event) => { event.preventDefault(); void search(); });
fulltext.addEventListener('change', search);
void search();
