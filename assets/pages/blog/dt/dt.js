(() => {
const entriesPerPage = 10;
const photosPerPage = 24;
const monthSelect = document.getElementById('dynamic-month');
const searchInput = document.getElementById('dynamic-search');
const filterChips = document.getElementById('dynamic-filter-chips');
const headerControls = document.getElementById('dynamic-header-controls');
const controlsWrap = document.getElementById('dynamic-controls-wrap');
const memoryBar = document.getElementById('dynamic-memory-bar');
const randomBtn = document.getElementById('dynamic-random-btn');
const title = document.getElementById('dynamic-feed-title');
const status = document.getElementById('dynamic-status');
const pagination = document.getElementById('pagination-container');

let entries = [];
let state = {
    month: '',
    q: '',
    filter: 'all',
    view: 'feed',
    page: 1
};

function escapeText(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function getEntryHref(entry) {
    return entry.__isLive
        ? `/blog/dt/?id=${encodeURIComponent(entry.id)}`
        : `/blog/dt/${encodeURIComponent(entry.id)}`;
}

function getSavedIds() {
    if (window.QuarkDynamicInteractions && window.QuarkDynamicInteractions.bookmarks) {
        return new Set(window.QuarkDynamicInteractions.bookmarks.list());
    }
    try {
        const raw = JSON.parse(localStorage.getItem('quark_dynamic_bookmarks') || '[]');
        return new Set(Array.isArray(raw) ? raw.map(String) : []);
    } catch {
        return new Set();
    }
}

function updateSavedCountBadge() {
    const badge = document.querySelector('[data-saved-count]');
    if (badge) badge.textContent = String(getSavedIds().size);
}

function readLocation() {
    const params = new URLSearchParams(location.search);
    const month = params.get('month') || '';
    const filter = params.get('filter') || 'all';
    const view = params.get('view') === 'photos' ? 'photos' : 'feed';
    const validFilters = ['all', 'photos', 'text', 'mentions', 'saved'];
    return {
        month: [...monthSelect.options].some((option) => option.value === month) ? month : '',
        q: (params.get('q') || '').trim(),
        filter: validFilters.includes(filter) ? filter : 'all',
        view,
        page: Math.max(1, Number.parseInt(params.get('page'), 10) || 1)
    };
}

function getFilteredEntries() {
    const savedIds = state.filter === 'saved' ? getSavedIds() : null;
    const query = state.q.toLowerCase();
    return entries.filter((entry) => {
        if (state.month && entry.month !== state.month) return false;
        if (state.filter === 'photos' && (!Array.isArray(entry.images) || entry.images.length === 0)) return false;
        if (state.filter === 'text' && (entry.content || '').trim().length < 60) return false;
        if (state.filter === 'mentions') {
            const hasM = window.DynamicFormat ? window.DynamicFormat.hasMention(entry) : /@\{uin:\d+,nick:/.test(`${entry.title}\n${entry.content}`);
            if (!hasM) return false;
        }
        if (state.filter === 'saved' && savedIds && !savedIds.has(String(entry.id))) return false;
        if (query) {
            const haystack = `${entry.plainTitle} ${entry.content} ${entry.date}`.toLowerCase();
            if (!haystack.includes(query)) return false;
        }
        return true;
    });
}

function syncToolbarUi() {
    monthSelect.value = state.month;
    if (searchInput && searchInput.value !== state.q) {
        searchInput.value = state.q;
    }
    if (filterChips) {
        filterChips.querySelectorAll('[data-dynamic-filter]').forEach((btn) => {
            const active = btn.dataset.dynamicFilter === state.filter;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
    }
    document.querySelectorAll('[data-dynamic-view]').forEach((btn) => {
        const active = btn.dataset.dynamicView === state.view;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
    });
    updateSavedCountBadge();
}

function pushStateUrl() {
    const url = new URL(location.href);
    url.searchParams.delete('id');
    if (state.month) url.searchParams.set('month', state.month);
    else url.searchParams.delete('month');
    if (state.q) url.searchParams.set('q', state.q);
    else url.searchParams.delete('q');
    if (state.filter && state.filter !== 'all') url.searchParams.set('filter', state.filter);
    else url.searchParams.delete('filter');
    if (state.view === 'photos') url.searchParams.set('view', 'photos');
    else url.searchParams.delete('view');
    if (state.page > 1) url.searchParams.set('page', String(state.page));
    else url.searchParams.delete('page');
    if (url.href !== location.href) history.pushState(null, '', url);
}

function renderMemoryCapsule() {
    if (!memoryBar || !entries.length) return;
    const now = new Date();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth() + 1;
    const curDay = now.getDate();

    let best = null;
    let bestDiffDays = 999;

    for (const entry of entries) {
        const m = String(entry.date || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (!m) continue;
        const y = Number(m[1]);
        const mo = Number(m[2]);
        const d = Number(m[3]);
        if (y >= curYear) continue;
        const sameYearRef = new Date(curYear, mo - 1, d);
        const todayRef = new Date(curYear, curMonth - 1, curDay);
        const diffDays = Math.abs(Math.round((sameYearRef.getTime() - todayRef.getTime()) / 86400000));
        if (diffDays <= 4 && diffDays < bestDiffDays) {
            bestDiffDays = diffDays;
            best = { entry, yearsAgo: curYear - y, exact: diffDays === 0 };
        }
    }

    if (!best) {
        memoryBar.hidden = true;
        return;
    }

    const { entry, yearsAgo, exact } = best;
    const href = getEntryHref(entry);
    const thumb = Array.isArray(entry.images) && entry.images[0] ? entry.images[0] : '';
    const label = exact ? `${yearsAgo} 年前的今天` : `${yearsAgo} 年前的这几天`;

    memoryBar.innerHTML = `
        <div class="dynamic-memory-inner">
            ${thumb ? `<img class="dynamic-memory-thumb" src="${escapeText(thumb)}" alt="" loading="lazy" />` : ''}
            <div class="dynamic-memory-copy">
                <span class="dynamic-memory-tag">${escapeText(label)} · ${escapeText(entry.date)}</span>
                <a class="dynamic-memory-link" href="${href}">${escapeText(entry.plainTitle)}</a>
            </div>
            <button type="button" class="dynamic-memory-close" aria-label="收起那年今日" title="收起">×</button>
        </div>
    `;
    memoryBar.hidden = false;
    const closeBtn = memoryBar.querySelector('.dynamic-memory-close');
    if (closeBtn) {
        closeBtn.addEventListener('click', () => {
            memoryBar.hidden = true;
        });
    }
}

function showView(nextState, navigate = false, focusFeed = false) {
    state = { ...state, ...nextState };
    const filtered = getFilteredEntries();
    syncToolbarUi();

    const monthLabel = state.month && monthSelect.selectedOptions[0]
        ? monthSelect.selectedOptions[0].dataset.label
        : '全部动态';
    title.textContent = state.view === 'photos'
        ? (state.month ? `${monthLabel} · 光影墙` : '光影墙')
        : monthLabel;

    if (state.view === 'photos') {
        const photos = [];
        for (const entry of filtered) {
            if (!Array.isArray(entry.images) || !entry.images.length) continue;
            const href = getEntryHref(entry);
            entry.images.forEach((src, imgIdx) => {
                photos.push({
                    src,
                    entryId: entry.id,
                    title: entry.plainTitle,
                    date: entry.date || '',
                    href,
                    imgIdx
                });
            });
        }
        const totalPages = Math.max(1, Math.ceil(photos.length / photosPerPage));
        state.page = Math.min(Math.max(1, state.page), totalPages);
        if (navigate) pushStateUrl();

        const start = (state.page - 1) * photosPerPage;
        status.textContent = photos.length
            ? `共 ${photos.length} 张光影瞬间（来自 ${filtered.filter((e) => e.images && e.images.length).length} 条动态）`
            : '当前筛选下暂无图片';
        renderPhotoWall(photos.slice(start, start + photosPerPage));
        window.QuarkPagination.render(pagination, {
            current: state.page,
            total: photos.length,
            pageSize: photosPerPage,
            panel: document.getElementById('dynamic-content'),
            onChange: (nextPage) => showView({ page: nextPage }, true, true)
        });
    } else {
        const totalPages = Math.max(1, Math.ceil(filtered.length / entriesPerPage));
        state.page = Math.min(Math.max(1, state.page), totalPages);
        if (navigate) pushStateUrl();

        const start = (state.page - 1) * entriesPerPage;
        status.textContent = filtered.length
            ? `共 ${filtered.length} 条动态${state.q ? `（匹配 “${state.q}”）` : ''}`
            : (state.filter === 'saved' ? '还没有收藏任何动态，点击卡片上的收藏按钮即可加入。' : '没有找到符合条件的动态。');
        renderDynamicEntries(filtered.slice(start, start + entriesPerPage), !state.month && !state.q && state.filter === 'all');
        window.QuarkPagination.render(pagination, {
            current: state.page,
            total: filtered.length,
            pageSize: entriesPerPage,
            panel: document.getElementById('dynamic-content'),
            onChange: (nextPage) => showView({ page: nextPage }, true, true)
        });
    }

    if (focusFeed) {
        title.focus({ preventScroll: true });
        title.scrollIntoView({ block: 'start' });
    }
}

function renderPhotoWall(photos) {
    const container = document.getElementById('dynamic-content');
    if (!container) return;
    if (window.DynamicGallery && typeof window.DynamicGallery.reset === 'function') {
        window.DynamicGallery.reset();
    }
    if (!photos.length) {
        container.innerHTML = '<div class="dynamic-empty-state">暂无可展示的照片，试试切换其他筛选条件。</div>';
        return;
    }

    const galleryId = window.DynamicGallery && typeof window.DynamicGallery.registerImages === 'function'
        ? window.DynamicGallery.registerImages(photos.map((p) => p.src))
        : '';

    container.innerHTML = `
        <div class="dynamic-photo-wall">
            ${photos.map((item, idx) => `
                <figure class="dynamic-photo-tile">
                    <button
                        type="button"
                        class="dynamic-photo-trigger"
                        aria-label="预览图片：${escapeText(item.title)}"
                        ${galleryId ? `onclick="DynamicGallery.open('${galleryId}', ${idx}, this)"` : ''}
                    >
                        <img src="${escapeText(item.src)}" alt="${escapeText(item.title)}" loading="lazy" onload="this.closest('.dynamic-photo-tile')?.classList.add('is-loaded')" />
                    </button>
                    <figcaption class="dynamic-photo-caption">
                        <a class="dynamic-photo-link" href="${item.href}" title="${escapeText(item.title)}">
                            <span class="dynamic-photo-title">${escapeText(item.title)}</span>
                            ${item.date ? `<span class="dynamic-photo-date">${escapeText(item.date)}</span>` : ''}
                        </a>
                    </figcaption>
                </figure>
            `).join('')}
        </div>
    `;
}

async function loadDynamic() {
    try {
        const preloaded = window.__DT_PRELOADED__;
        const staticList = Array.isArray(preloaded) && preloaded.length ? preloaded : await fetch('/assets/data/dt.json').then((result) => {
            if (!result.ok) throw new Error('动态数据暂不可用');
            return result.json();
        });
        const liveList = await fetch('__API_BASE__/api/db?path=cms_dynamics', { cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null))
            .then((j) => {
                const raw = j && j.data;
                return raw && typeof raw === 'object' ? Object.values(raw).filter(Boolean) : [];
            })
            .catch(() => []);
        const staticIds = new Set(staticList.map((x) => String(x?.id || '')));
        const normalizeText = (item) => {
            const t = String(item?.title || '').trim();
            const c = String(item?.content || '').trim();
            const isGeneric = !t || t === '今日更新' || /^动态\s+\d{4}-\d{2}-\d{2}$/.test(t);
            let full = '';
            if (isGeneric) full = c;
            else if (!c) full = t;
            else if (c.startsWith(t.replace(/[…\.]+$/, ''))) full = c;
            else full = `${t}\n${c}`;
            return full.replace(/\s+/g, ' ').trim();
        };
        const firstImgKey = (item) => {
            if (!Array.isArray(item?.images) || !item.images.length) return '';
            return String(item.images[0] || '').split('&phash=')[0].trim();
        };
        const mergedList = [];
        const seenIds = new Set();
        const seenTextKeys = new Set();
        const seenImgKeys = new Set();
        const tryAdd = (item, isLive) => {
            if (!item || typeof item !== 'object') return;
            const id = String(item.id || '');
            const d = String(item.date || '').slice(0, 10);
            const norm = normalizeText(item);
            const img = firstImgKey(item);
            const textKey = d && norm ? `${d}|${norm}` : '';
            const imgKey = d && img ? `${d}|${img}` : '';
            if (id && seenIds.has(id)) return;
            if (textKey && seenTextKeys.has(textKey)) return;
            if (imgKey && seenImgKeys.has(imgKey)) return;
            if (id) seenIds.add(id);
            if (textKey) seenTextKeys.add(textKey);
            if (imgKey) seenImgKeys.add(imgKey);
            mergedList.push(isLive ? { ...item, __isLive: !staticIds.has(id) } : item);
        };
        // 优先保留 staticList（含旧日期 ID，保护已有点赞与评论），再补充新增的 liveList
        for (const item of staticList) tryAdd(item, false);
        for (const item of liveList) tryAdd(item, true);
        const response = mergedList.sort((a, b) => {
            const da = String(a.date || '');
            const db = String(b.date || '');
            if (da !== db) return db.localeCompare(da);
            return Number(b.ts || 0) - Number(a.ts || 0);
        });
        const fmt = window.DynamicFormat;
        entries = response.map((entry) => {
            const content = typeof entry.content === 'string' ? entry.content : (entry.lines || []).join('\n');
            const rawTitle = entry.title || '未命名动态';
            return {
                ...entry,
                month: String(entry.date || '').match(/^\d{4}-\d{2}/)?.[0] || '',
                title: rawTitle,
                plainTitle: fmt ? fmt.formatTitlePlain(rawTitle, content) : rawTitle,
                content
            };
        });

        // Support live dynamic detail view via /blog/dt/?id=<id>
        const targetId = new URLSearchParams(location.search).get('id');
        if (targetId) {
            const idx = entries.findIndex((e) => String(e.id) === targetId);
            if (idx >= 0) {
                renderSingleDynamicDetail(entries[idx], idx > 0 ? entries[idx - 1] : null, idx < entries.length - 1 ? entries[idx + 1] : null);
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

        renderMemoryCapsule();

        const restore = () => {
            showView(readLocation(), false, false);
        };
        restore();

        monthSelect.addEventListener('change', () => showView({ month: monthSelect.value, page: 1 }, true));

        let searchTimer = 0;
        if (searchInput) {
            searchInput.addEventListener('input', () => {
                window.clearTimeout(searchTimer);
                searchTimer = window.setTimeout(() => {
                    showView({ q: searchInput.value.trim(), page: 1 }, true);
                }, 180);
            });
        }

        if (filterChips) {
            filterChips.addEventListener('click', (event) => {
                const target = event.target;
                if (!(target instanceof Element)) return;
                const btn = target.closest('[data-dynamic-filter]');
                if (!(btn instanceof HTMLButtonElement)) return;
                const nextFilter = btn.dataset.dynamicFilter || 'all';
                showView({ filter: nextFilter, page: 1 }, true);
            });
        }

        document.querySelectorAll('[data-dynamic-view]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const nextView = btn.dataset.dynamicView === 'photos' ? 'photos' : 'feed';
                if (nextView === state.view) return;
                showView({ view: nextView, page: 1 }, true);
            });
        });

        if (randomBtn) {
            randomBtn.addEventListener('click', () => {
                if (!entries.length) return;
                const pick = entries[Math.floor(Math.random() * entries.length)];
                window.location.href = getEntryHref(pick);
            });
        }

        window.addEventListener('quark-dynamic-bookmarks-changed', () => {
            updateSavedCountBadge();
            if (state.filter === 'saved') {
                showView({ page: state.page }, false, false);
            }
        });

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

function renderDynamicEntries(list, showMonths) {
    const container = document.getElementById('dynamic-content');
    if (!container) return;
    const emotionParser = typeof QQEmotionParser === 'function' ? new QQEmotionParser() : null;
    const fmt = window.DynamicFormat;
    if (window.DynamicGallery && typeof window.DynamicGallery.reset === 'function') {
        window.DynamicGallery.reset();
    }

    if (!list.length) {
        container.innerHTML = '<div class="dynamic-empty-state">没有匹配的动态，试试清空关键词或切换筛选条件。</div>';
        return;
    }

    const months = new Map();
    for (const entry of list) {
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
    if (fmt && typeof fmt.bindMentionLinks === 'function') {
        fmt.bindMentionLinks(container);
    }
    if (window.QuarkDynamicInteractions && typeof window.QuarkDynamicInteractions.refreshList === 'function') {
        window.QuarkDynamicInteractions.refreshList();
    }

    function renderEntry(entry, titleTag, index) {
        const contentText = entry.content || '';
        const entryImages = Array.isArray(entry.images) ? entry.images : [];
        const spread = contentText.length > 260 || (index === 0 && entryImages.length >= 3);
        const href = getEntryHref(entry);
        const titleHtml = fmt
            ? fmt.formatTitleHtml(entry.title, contentText, { interactive: false, emotionParser })
            : escapeText(entry.title);
        const htmlContent = fmt
            ? fmt.formatContentHtml(contentText, { emotionParser })
            : (window.marked ? window.marked.parse(contentText, { breaks: true, gfm: true }) : escapeText(contentText));

        return `
        <article class="dynamic-card${spread ? ' dynamic-card--spread' : ''}" data-dynamic-id="${escapeText(entry.id)}" data-dynamic-link="${href}">
            <div class="dynamic-entry-body">
                <header class="dynamic-entry-head">
                    ${entry.date ? `<time class="dynamic-date" datetime="${escapeText(entry.date)}">${escapeText(entry.date)}</time>` : ''}
                    <${titleTag} class="dynamic-title"><a href="${href}">${titleHtml}</a></${titleTag}>
                </header>
                ${htmlContent.trim() ? `<div class="dynamic-content">${htmlContent}</div>` : ''}
                ${entryImages.length && window.DynamicGallery ? window.DynamicGallery.createGalleryHtml(entryImages, spread ? 4 : 2) : ''}
            </div>
            <div class="dynamic-entry-footer">
                <a href="${href}" class="dynamic-detail-link">查看详情 <span aria-hidden="true">›</span></a>
                <div class="dynamic-entry-stats">
                    <button type="button" class="dynamic-card-mini-btn" data-dynamic-like-btn aria-pressed="false" title="点赞">
                        <svg class="interface-icon" width="14" height="14" aria-hidden="true"><use href="/assets/img/interface-icons.svg#like"></use></svg>
                        <span data-dynamic-like-count>0</span>
                    </button>
                    <button type="button" class="dynamic-card-mini-btn" data-dynamic-bookmark-btn aria-pressed="false" title="收藏">
                        <svg class="interface-icon" width="14" height="14" aria-hidden="true"><use href="/assets/img/interface-icons.svg#bookmark"></use></svg>
                        <span data-bookmark-label>收藏</span>
                    </button>
                    <span class="dynamic-card-comment-stat">评论 <span data-dynamic-comment-count>0</span></span>
                </div>
            </div>
        </article>
        `;
    }
}

function renderSingleDynamicDetail(entry, prevEntry, nextEntry) {
    const container = document.getElementById('dynamic-content');
    if (!container) return;

    if (headerControls) headerControls.hidden = true;
    if (controlsWrap) controlsWrap.hidden = true;
    if (memoryBar) memoryBar.hidden = true;
    if (status) status.hidden = true;
    if (pagination) pagination.hidden = true;

    const mainContainer = document.querySelector('.dynamic-container');
    if (mainContainer) mainContainer.classList.add('dynamic-detail-container');

    const fmt = window.DynamicFormat;
    const emotionParser = typeof QQEmotionParser === 'function' ? new QQEmotionParser() : null;
    const content = String(entry.content || '');
    const plainTitle = fmt ? fmt.formatTitlePlain(entry.title || '动态详情', content) : (entry.title || '动态详情');
    const titleHtml = fmt
        ? fmt.formatTitleHtml(entry.title || '动态详情', content, { interactive: true, emotionParser })
        : escapeText(plainTitle);
    const bodyHtml = fmt
        ? fmt.formatContentHtml(content, { emotionParser })
        : (window.marked ? window.marked.parse(content, { breaks: true, gfm: true }) : `<p>${escapeText(content)}</p>`);
    const images = Array.isArray(entry.images) ? entry.images : [];
    const galleryHtml = images.length && window.DynamicGallery
        ? window.DynamicGallery.createGalleryHtml(images)
        : '';

    const pagerHtml = (prevEntry || nextEntry) ? `
        <nav class="dynamic-detail-pager" aria-label="相邻动态">
            ${prevEntry ? `
                <a class="dynamic-pager-link dynamic-pager-link--prev" data-pager-prev href="${getEntryHref(prevEntry)}">
                    <span class="dynamic-pager-dir">← 较新一条</span>
                    <span class="dynamic-pager-title">${escapeText(prevEntry.plainTitle || prevEntry.title)}</span>
                    ${prevEntry.date ? `<span class="dynamic-pager-date">${escapeText(prevEntry.date)}</span>` : ''}
                </a>
            ` : '<span class="dynamic-pager-placeholder" aria-hidden="true"></span>'}
            ${nextEntry ? `
                <a class="dynamic-pager-link dynamic-pager-link--next" data-pager-next href="${getEntryHref(nextEntry)}">
                    <span class="dynamic-pager-dir">较早一条 →</span>
                    <span class="dynamic-pager-title">${escapeText(nextEntry.plainTitle || nextEntry.title)}</span>
                    ${nextEntry.date ? `<span class="dynamic-pager-date">${escapeText(nextEntry.date)}</span>` : ''}
                </a>
            ` : '<span class="dynamic-pager-placeholder" aria-hidden="true"></span>'}
        </nav>
    ` : '';

    container.innerHTML = `
        <nav class="dynamic-detail-breadcrumb" aria-label="返回动态"><a href="/blog/dt/">返回动态</a></nav>
        <article class="dynamic-card dynamic-detail-card" data-dynamic-id="${escapeText(entry.id)}">
            <h1 class="dynamic-title" id="dynamic-detail-title">${titleHtml}</h1>
            <div class="dynamic-detail-meta">
                ${entry.date ? `<span class="dynamic-date"><i class="fa-regular fa-calendar"></i>${escapeText(entry.date)}</span>` : ''}
                ${images.length > 0 ? `<span>${images.length} 张图片</span>` : ''}
                <span>评论 <span data-dynamic-comment-count>0</span></span>
            </div>
            <div class="dynamic-content" id="dynamic-detail-content">${bodyHtml}${galleryHtml}</div>
            <div class="dynamic-detail-actions-bar">
                <div class="dynamic-detail-primary-actions">
                    <button class="dynamic-action-btn" type="button" data-dynamic-like-btn aria-pressed="false">
                        <svg class="interface-icon" width="16" height="16" aria-hidden="true"><use href="/assets/img/interface-icons.svg#like"></use></svg>
                        点赞 <span data-dynamic-like-count>0</span>
                    </button>
                    <div class="dynamic-reactions" data-dynamic-reactions aria-label="快捷情绪回应"></div>
                </div>
                <div class="dynamic-detail-secondary-actions">
                    <button class="dynamic-action-btn" type="button" data-dynamic-bookmark-btn aria-pressed="false">
                        <svg class="interface-icon" width="16" height="16" aria-hidden="true"><use href="/assets/img/interface-icons.svg#bookmark"></use></svg>
                        <span data-bookmark-label>收藏</span>
                    </button>
                    <button class="dynamic-action-btn" type="button" data-dynamic-share-btn>
                        <svg class="interface-icon" width="16" height="16" aria-hidden="true"><use href="/assets/img/interface-icons.svg#share"></use></svg>
                        <span data-share-label>分享</span>
                    </button>
                </div>
            </div>
        </article>
        ${pagerHtml}
        <section class="dynamic-comments-panel" data-dynamic-comments-panel>
            <div class="dynamic-comments-header">
                <h3>评论 <span class="dynamic-comments-total" data-dynamic-comments-total></span></h3>
            </div>
            <div class="dynamic-comment-form">
                <div class="dynamic-comment-identity" data-dynamic-comment-identity>
                    <div class="dynamic-guest-identity" data-dynamic-guest-identity>
                        <span class="dynamic-comment-avatar dynamic-identity-avatar" data-dynamic-identity-avatar aria-hidden="true">访</span>
                        <input type="text" class="dynamic-nickname-input" data-dynamic-comment-nickname placeholder="输入昵称（可选）" maxlength="24" aria-label="评论昵称" />
                        <a class="dynamic-login-hint" href="/a/account/">登录账号</a>
                    </div>
                    <div class="dynamic-logged-identity" data-dynamic-logged-identity hidden></div>
                </div>
                <div class="dynamic-reply-state" data-dynamic-reply-state></div>
                <textarea data-dynamic-comment-text placeholder="写下你的想法，支持 Ctrl + Enter 快捷发送…" maxlength="600" aria-label="评论内容"></textarea>
                <div class="dynamic-comment-toolbar">
                    <div class="dynamic-emoji-bar" role="group" aria-label="快捷表情">
                        <button type="button" class="dynamic-emoji-btn" data-insert-emoji="👍" aria-label="插入点赞表情">👍</button>
                        <button type="button" class="dynamic-emoji-btn" data-insert-emoji="❤️" aria-label="插入爱心表情">❤️</button>
                        <button type="button" class="dynamic-emoji-btn" data-insert-emoji="😂" aria-label="插入大笑表情">😂</button>
                        <button type="button" class="dynamic-emoji-btn" data-insert-emoji="🔥" aria-label="插入火热表情">🔥</button>
                        <button type="button" class="dynamic-emoji-btn" data-insert-emoji="🎉" aria-label="插入庆祝表情">🎉</button>
                        <button type="button" class="dynamic-emoji-btn" data-insert-emoji="👏" aria-label="插入鼓掌表情">👏</button>
                    </div>
                    <div class="dynamic-comment-submit-wrap">
                        <span class="dynamic-char-count" data-dynamic-char-count>0 / 600</span>
                        <button type="button" class="dynamic-submit-btn" data-dynamic-comment-submit>发布评论</button>
                    </div>
                </div>
            </div>
            <div class="dynamic-comment-list" data-dynamic-comment-list>
                <div class="dynamic-comment-empty">还没有评论，欢迎第一条留言。</div>
            </div>
            <div class="dynamic-comment-pagination" data-dynamic-comment-pagination></div>
        </section>
    `;

    document.title = `${plainTitle} - 动态`;
    window.DynamicGallery?.initSkeletonImages(container);
    if (fmt && typeof fmt.bindMentionLinks === 'function') {
        fmt.bindMentionLinks(container);
    }
    if (window.QuarkDynamicInteractions && typeof window.QuarkDynamicInteractions.initDetail === 'function') {
        window.QuarkDynamicInteractions.initDetail();
    }
}

loadDynamic();
})();
