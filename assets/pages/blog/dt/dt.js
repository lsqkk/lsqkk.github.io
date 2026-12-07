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
    renderDynamicEntries(filtered.slice(start, start + entriesPerPage));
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
        const response = Array.isArray(preloaded) && preloaded.length ? preloaded : await fetch('/assets/data/dt.json').then(result => {
            if (!result.ok) throw new Error('动态数据暂不可用');
            return result.json();
        });
        entries = response.map(entry => ({
            ...entry,
            month: String(entry.date || '').match(/^\d{4}-\d{2}/)?.[0] || '',
            title: entry.title || '未命名动态',
            content: typeof entry.content === 'string' ? entry.content : (entry.lines || []).join('\n')
        }));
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

function renderDynamicEntries(entries) {
    const container = document.getElementById('dynamic-content');
    if (!container) return;
    const emotionParser = new QQEmotionParser();
    if (window.DynamicGallery && typeof window.DynamicGallery.reset === 'function') {
        window.DynamicGallery.reset();
    }

    container.innerHTML = entries.map((entry) => {
        let contentText = entry.content || '';
        const entryImages = Array.isArray(entry.images) ? entry.images : [];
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
        <article class="dynamic-card" data-dynamic-id="${escapeText(entry.id)}" data-dynamic-link="/blog/dt/${encodeURIComponent(entry.id)}">
            <header class="dynamic-entry-head">
                <h3 class="dynamic-title"><a href="/blog/dt/${encodeURIComponent(entry.id)}">${escapeText(entry.title)}</a></h3>
                ${entry.date ? `<time class="dynamic-date">${escapeText(entry.date)}</time>` : ''}
            </header>
            <div class="dynamic-content">
                ${htmlContent}
            </div>
            ${entryImages.length > 0 && window.DynamicGallery
                ? window.DynamicGallery.createGalleryHtml(entryImages, 4)
                : ''}
            <div class="dynamic-entry-footer">
                <a href="/blog/dt/${encodeURIComponent(entry.id)}" class="dynamic-detail-link">查看详情 <span aria-hidden="true">›</span></a>
                <div class="dynamic-entry-stats">
                    <span>点赞 <span data-dynamic-like-count>0</span></span>
                    <span>评论 <span data-dynamic-comment-count>0</span></span>
                </div>
            </div>
        </article>
        `;
    }).join('');

    // Initialize skeleton loading for dynamically added images
    window.DynamicGallery?.initSkeletonImages(container);
    // 让 @mention 链接在新窗口打开，阻止冒泡到父卡片
    container.querySelectorAll('a[href*="user.qzone.qq.com"]').forEach(function (link) {
        link.addEventListener('click', function (e) {
            e.stopPropagation();
            e.preventDefault();
            window.open(this.href, '_blank', 'noopener');
        });
    });
}

loadDynamic();
})();
