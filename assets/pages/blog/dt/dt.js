(() => {
const entriesPerPage = 10;
const monthSelect = document.getElementById('dynamic-month');
const title = document.getElementById('dynamic-feed-title');
const status = document.getElementById('dynamic-status');
const pagination = document.getElementById('pagination-container');
let entries = [];

function escapeText(value) {
    return String(value).replace(/[&<>"']/g, character =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function readLocation() {
    const params = new URLSearchParams(location.search);
    const month = params.get('month') || '';
    return {
        month: [...monthSelect.options].some(option => option.value === month) ? month : '',
        page: Math.max(1, Number.parseInt(params.get('page'), 10) || 1)
    };
}

function showPage(month, page, navigate = false, focusFeed = false) {
    const filtered = month ? entries.filter(entry => entry.month === month) : entries;
    page = Math.min(page, Math.max(1, Math.ceil(filtered.length / entriesPerPage)));
    if (navigate) {
        const url = new URL(location.href);
        if (month) url.searchParams.set('month', month);
        else url.searchParams.delete('month');
        if (page > 1) url.searchParams.set('page', page);
        else url.searchParams.delete('page');
        if (url.href !== location.href) history.pushState(null, '', url);
    }
    monthSelect.value = month;
    title.textContent = month ? monthSelect.selectedOptions[0].dataset.label : '全部动态';
    const start = (page - 1) * entriesPerPage;
    status.textContent = filtered.length ? '共 ' + filtered.length + ' 条动态' : '暂无动态';
    renderDynamicEntries(filtered.slice(start, start + entriesPerPage), !month);
    window.QuarkPagination.render(pagination, {
        current: page,
        total: filtered.length,
        pageSize: entriesPerPage,
        panel: document.getElementById('dynamic-content'),
        onChange: nextPage => showPage(month, nextPage, true, true)
    });
    if (focusFeed) {
        title.focus({ preventScroll: true });
        title.scrollIntoView({ block: 'start' });
    }
}

async function loadDynamic() {
    try {
        const preloaded = window.__DT_PRELOADED__;
        const staticList = Array.isArray(preloaded) && preloaded.length ? preloaded : await fetch('/assets/data/dt.json').then(result => {
            if (!result.ok) throw new Error('动态数据暂不可用');
            return result.json();
        });
        const liveList = await fetch('__API_BASE__/api/db?path=cms_dynamics', { cache: 'no-store' })
            .then(r => (r.ok ? r.json() : null))
            .then(j => {
                const raw = j && j.data;
                return raw && typeof raw === 'object' ? Object.values(raw).filter(Boolean) : [];
            })
            .catch(() => []);
        const staticIds = new Set(staticList.map(x => String(x?.id || '')));
        const mergedMap = new Map();
        const dedupeKey = (item) => {
            const d = String(item.date || '').slice(0, 10);
            const t = String(item.title || '').trim();
            const c = String(item.content || '').trim();
            return d ? `${d}|${t}|${c}` : String(item.id || '');
        };
        for (const item of liveList) {
            if (!item || typeof item !== 'object') continue;
            const k = dedupeKey(item);
            if (!mergedMap.has(k)) mergedMap.set(k, { ...item, __isLive: !staticIds.has(String(item.id || '')) });
        }
        for (const item of staticList) {
            if (!item || typeof item !== 'object') continue;
            const k = dedupeKey(item);
            if (!mergedMap.has(k)) mergedMap.set(k, item);
        }
        const response = [...mergedMap.values()].sort((a, b) => {
            const da = String(a.date || '');
            const db = String(b.date || '');
            if (da !== db) return db.localeCompare(da);
            return Number(b.ts || 0) - Number(a.ts || 0);
        });
        entries = response.map(entry => ({
            ...entry,
            month: String(entry.date || '').match(/^\d{4}-\d{2}/)?.[0] || '',
            title: entry.title || '未命名动态',
            content: typeof entry.content === 'string' ? entry.content : (entry.lines || []).join('\n')
        }));

        // Support live dynamic detail view via /blog/dt/?id=<id>
        const targetId = new URLSearchParams(location.search).get('id');
        if (targetId) {
            const found = entries.find(e => String(e.id) === targetId);
            if (found) {
                renderSingleDynamicDetail(found);
                return;
            }
        }
        const counts = new Map();
        for (const { month } of entries) {
            if (month) counts.set(month, (counts.get(month) || 0) + 1);
        }
        for (const month of [...counts.keys()].sort().reverse()) {
            const [year, number] = month.split('-');
            const label = year + ' 年 ' + Number(number) + ' 月';
            const option = new Option(label + ' · ' + counts.get(month) + ' 条', month);
            option.dataset.label = label;
            monthSelect.add(option);
        }
        const restore = () => {
            const { month, page } = readLocation();
            showPage(month, page);
        };
        restore();
        monthSelect.addEventListener('change', () => showPage(monthSelect.value, 1, true));
        window.addEventListener('popstate', restore);
    } catch {
        status.textContent = '动态暂时无法加载。';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'dynamic-retry';
        retry.textContent = '重新加载';
        retry.addEventListener('click', () => location.reload());
        status.append(' ', retry);
        monthSelect.disabled = true;
    }
}

function renderDynamicEntries(entries, showMonths) {
    const container = document.getElementById('dynamic-content');
    if (!container) return;
    const emotionParser = new QQEmotionParser();
    if (window.DynamicGallery && typeof window.DynamicGallery.reset === 'function') {
        window.DynamicGallery.reset();
    }

    const months = new Map();
    for (const entry of entries) {
        if (!months.has(entry.month)) months.set(entry.month, []);
        months.get(entry.month).push(entry);
    }
    container.innerHTML = [...months].map(([month, items]) => {
        const [year, number] = month.split('-');
        const label = month ? `${year} 年 ${Number(number)} 月` : '日期未标注';
        const heading = showMonths ? `<h3 class="dynamic-month-title">${escapeText(label)}</h3>` : '';
        const titleTag = showMonths ? 'h4' : 'h3';
        return `<section class="dynamic-month-group${showMonths ? '' : ' dynamic-month-group--filtered'}">
            ${heading}
            <div class="dynamic-month-entries">${items.map((entry, index) => renderEntry(entry, titleTag, index)).join('')}</div>
        </section>`;
    }).join('');

    window.DynamicGallery?.initSkeletonImages(container);
    container.querySelectorAll('a[href*="user.qzone.qq.com"]').forEach(function (link) {
        link.addEventListener('click', function (e) {
            e.stopPropagation();
            e.preventDefault();
            window.open(this.href, '_blank', 'noopener');
        });
    });

    function renderEntry(entry, titleTag, index) {
        const contentText = entry.content || '';
        const entryImages = Array.isArray(entry.images) ? entry.images : [];
        const spread = contentText.length > 260 || (index === 0 && entryImages.length >= 3);
        const href = entry.__isLive
            ? `/blog/dt/?id=${encodeURIComponent(entry.id)}`
            : `/blog/dt/${encodeURIComponent(entry.id)}`;
        // 解析 QQ @提及: @{uin:12345,nick:某人,who:1} → Markdown 链接语法
        let parsedContent = contentText.replace(/@\{uin:(\d+),nick:([^,}]+)(?:,who:\d+)?\}/g, (_m, uin, nick) => {
            const safeNick = nick.replace(/\[/g, '\\[').replace(/\]/g, '\\]');
            return `[@${safeNick}](https://user.qzone.qq.com/${uin})`;
        });
        parsedContent = emotionParser.parse(parsedContent);
        const htmlContent = marked.parse(parsedContent, {
            breaks: true,
            gfm: true
        });

        return `
        <article class="dynamic-card${spread ? ' dynamic-card--spread' : ''}" data-dynamic-id="${escapeText(entry.id)}" data-dynamic-link="${href}">
            <div class="dynamic-entry-body">
                <header class="dynamic-entry-head">
                    ${entry.date ? `<time class="dynamic-date" datetime="${escapeText(entry.date)}">${escapeText(entry.date)}</time>` : ''}
                    <${titleTag} class="dynamic-title"><a href="${href}">${escapeText(entry.title)}</a></${titleTag}>
                </header>
                ${htmlContent.trim() ? `<div class="dynamic-content">${htmlContent}</div>` : ''}
                ${entryImages.length && window.DynamicGallery ? window.DynamicGallery.createGalleryHtml(entryImages, spread ? 4 : 2) : ''}
            </div>
            <div class="dynamic-entry-footer">
                <a href="${href}" class="dynamic-detail-link">查看详情 <span aria-hidden="true">›</span></a>
                <div class="dynamic-entry-stats">
                    <span>点赞 <span data-dynamic-like-count>0</span></span>
                    <span>评论 <span data-dynamic-comment-count>0</span></span>
                </div>
            </div>
        </article>
        `;
    }
}

loadDynamic();
})();

function renderSingleDynamicDetail(entry) {
    const container = document.getElementById('dynamic-content');
    const title = document.getElementById('dynamic-feed-title');
    const status = document.getElementById('dynamic-status');
    const pagination = document.getElementById('pagination-container');
    if (!container) return;
    if (pagination) pagination.innerHTML = '';
    if (title) title.textContent = entry.title || '动态详情';
    if (status) {
        status.innerHTML = `<a href="/blog/dt/" style="color:inherit;text-decoration:none;font-weight:600;">← 返回全部动态</a>${entry.date ? ` · ${String(entry.date).replace(/[<>]/g, '')}` : ''}`;
    }
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const emotionParser = typeof QQEmotionParser === 'function' ? new QQEmotionParser() : null;
    let parsed = String(entry.content || '').replace(/@\{uin:(\d+),nick:([^,}]+)(?:,who:\d+)?\}/g, (_m, uin, nick) =>
        `[@${nick.replace(/\[/g, '\\[').replace(/\]/g, '\\]')}](https://user.qzone.qq.com/${uin})`);
    if (emotionParser) parsed = emotionParser.parse(parsed);
    const bodyHtml = typeof marked === 'object' && marked.parse ? marked.parse(parsed, { breaks: true, gfm: true }) : `<p>${esc(parsed)}</p>`;
    const imgs = Array.isArray(entry.images) && entry.images.length
        ? `<div class="dynamic-images" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px;margin-top:16px;">${entry.images.map(u => `<img src="${esc(u)}" alt="" loading="lazy" style="width:100%;border-radius:10px;object-fit:cover;" />`).join('')}</div>`
        : '';
    container.innerHTML = `<article class="dynamic-detail-card" style="padding:24px;border-radius:16px;background:rgba(255,255,255,0.78);border:1px solid rgba(0,0,0,0.08);line-height:1.8;">
        <div class="dynamic-content">${bodyHtml}</div>
        ${imgs}
    </article>`;
    document.title = `${entry.title || '动态详情'} - 动态`;
}
