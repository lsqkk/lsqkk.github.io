const postsPerPage = 10;
const visibleTagLimit = 12;
const labelOrder = new Intl.Collator('zh-CN');
const filters = {
    tag: { field: 'tags', buttons: new Map(), value: '' },
    column: { field: 'columns', buttons: new Map(), value: '' }
};
let allPosts = [];
let currentPage = 1;
let resultCount = 0;
let searchTerm = '';
let showAllTags = false;
let view = 'board';

function countValues(posts, field) {
    const counts = new Map();
    for (const post of posts) {
        for (const value of new Set(post[field] || [])) {
            counts.set(value, (counts.get(value) || 0) + 1);
        }
    }
    return counts;
}

function canonicalTag(value) {
    const aliases = window.__POST_TAG_ALIASES__ || {};
    return Object.hasOwn(aliases, value) ? aliases[value] : value;
}

function setPanelOpen(button, open) {
    button.setAttribute('aria-expanded', String(open));
    button.closest('.posts-fold-panel').classList.toggle('open', open);
    document.getElementById(button.dataset.target).inert = !open;
}

function initFilter(key, drawer, wide) {
    const filter = filters[key];
    const container = document.getElementById(key + 'Filter');
    const counts = countValues(allPosts, filter.field);
    const options = [...counts.keys()].sort((a, b) =>
        (key === 'tag' ? counts.get(b) - counts.get(a) : 0) || labelOrder.compare(a, b)
    );
    document.getElementById(key + 'Count').textContent = options.length;
    for (const [index, value] of ['', ...options].entries()) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tag-btn';
        button.dataset[key] = value;
        const label = document.createElement('span');
        label.textContent = value || (key === 'tag' ? '全部主题' : '全部专栏');
        const count = document.createElement('span');
        count.className = 'posts-option-count';
        count.setAttribute('aria-hidden', 'true');
        button.append(label, count);
        filter.buttons.set(value, { button, count, index });
        container.append(button);
        button.addEventListener('click', () => {
            filter.value = value;
            applyFilters();
            if (!wide.matches) {
                drawer.open = false;
                drawer.querySelector('summary').focus();
            }
        });
    }
}

function updateFilter(key, eligiblePosts) {
    const filter = filters[key];
    const counts = countValues(eligiblePosts, filter.field);
    for (const [value, { button, count }] of filter.buttons) {
        const selected = value === filter.value;
        const total = value ? counts.get(value) || 0 : eligiblePosts.length;
        button.classList.toggle('active', selected);
        button.classList.toggle('no-matches', total === 0);
        button.setAttribute('aria-pressed', String(selected));
        button.setAttribute('aria-label', (value || button.firstElementChild.textContent) + '，' + total + ' 篇文章');
        count.textContent = total;
        if (key !== 'tag') button.hidden = false;
    }
}

function updateMoreTags() {
    const more = document.getElementById('postsMoreTags');
    const query = document.getElementById('postsTagSearch').value.trim().toLowerCase();
    let visibleCount = 0;
    for (const [value, { button, index }] of filters.tag.buttons) {
        button.hidden = query ? !value.toLowerCase().includes(query) :
            !showAllTags && index > visibleTagLimit && value !== filters.tag.value;
        if (!button.hidden) visibleCount++;
    }
    const tagCount = filters.tag.buttons.size - 1;
    more.hidden = Boolean(query) || tagCount <= visibleTagLimit;
    more.textContent = showAllTags ? '收起标签' : '全部 ' + tagCount + ' 个标签';
    more.setAttribute('aria-expanded', String(showAllTags));
    document.getElementById('postsTagEmpty').hidden = visibleCount > 0;
}

function matchesSearch(post, query) {
    if (!query) return true;
    return [post.title, post.description, ...(post.tags || []), ...(post.columns || [])]
        .some(text => text?.toLowerCase().includes(query));
}

function matchesFilter(post, { field, value }) {
    return !value || (post[field] || []).includes(value);
}

function renderResults() {
    const query = canonicalTag(searchTerm.replace(/^#/, '')).toLowerCase() || searchTerm.toLowerCase();
    const searched = allPosts.filter(post => matchesSearch(post, query));
    const { tag, column } = filters;
    const byTag = searched.filter(post => matchesFilter(post, tag));
    const byColumn = searched.filter(post => matchesFilter(post, column));
    const results = byColumn.filter(post => matchesFilter(post, tag));
    resultCount = results.length;

    updateFilter('tag', byColumn);
    updateFilter('column', byTag);
    updateMoreTags();

    const context = [searchTerm && '“' + searchTerm + '”', tag.value, column.value].filter(Boolean);
    const status = document.getElementById('postsListStatus');
    status.textContent = [...context, '共 ' + resultCount + ' 篇文章'].join(' · ');
    document.getElementById('postsResetFilters').hidden = !context.length;

    const columnLink = document.getElementById('postsColumnLink');
    columnLink.hidden = !column.value || !column.buttons.has(column.value);
    columnLink.href = columnLink.hidden ? '/posts/' : '/posts/' + encodeURIComponent(column.value) + '/';
    const activeFilters = document.getElementById('postsActiveFilters');
    const selected = Number(Boolean(tag.value)) + Number(Boolean(column.value));
    activeFilters.hidden = !selected;
    activeFilters.textContent = '已选 ' + selected + ' 项';

    const container = document.getElementById('posts');
    const start = (currentPage - 1) * postsPerPage;
    renderPostRows(container, results.slice(start, start + postsPerPage));
    if (!resultCount) {
        const empty = document.createElement('p');
        empty.className = 'posts-empty';
        empty.textContent = '没有符合条件的文章。试试换个关键词，或清除部分筛选。';
        container.append(empty);
    }
    renderPagination();
}

function applyFilters() {
    currentPage = 1;
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries({ tag: filters.tag.value, columns: filters.column.value, search: searchTerm })) {
        if (value) url.searchParams.set(key, value);
        else url.searchParams.delete(key);
    }
    if (url.href !== window.location.href) history.replaceState(null, '', url);
    renderResults();
}

function searchBlog() {
    searchTerm = document.getElementById('searchInput').value.trim();
    applyFilters();
}

async function loadPosts() {
    allPosts = Array.isArray(window.__POSTS_DATA__) ? window.__POSTS_DATA__ :
        await fetch('/json/posts.json').then(response => response.json());

    const params = new URLSearchParams(window.location.search);
    const viewButtons = Array.from(document.querySelectorAll('[data-post-view]'));
    function setView(next) {
        view = next === 'list' ? 'list' : 'board';
        document.getElementById('posts').dataset.view = view;
        viewButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.postView === view)));
    }
    setView(params.get('view'));
    viewButtons.forEach(button => button.addEventListener('click', () => {
        setView(button.dataset.postView);
        const url = new URL(location.href);
        if (view === 'list') url.searchParams.set('view', view);
        else url.searchParams.delete('view');
        history.replaceState(history.state, '', url);
    }));
    const tag = params.get('tag');
    const column = params.get('columns');
    filters.tag.value = tag && tag !== '全部' ? canonicalTag(tag) : '';
    filters.column.value = column && column !== '全部' ? column : '';
    searchTerm = params.get('search')?.trim() || '';
    const searchInput = document.getElementById('searchInput');
    searchInput.value = searchTerm;
    searchInput.addEventListener('input', () => {
        if (!searchInput.value && searchTerm) searchBlog();
    });

    const drawer = document.querySelector('[data-post-filters]');
    const summary = drawer.querySelector('summary');
    const wide = matchMedia('(min-width: 1001px)');
    drawer.open = wide.matches;
    wide.addEventListener('change', () => { drawer.open = wide.matches; });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !wide.matches && drawer.open) {
            drawer.open = false;
            summary.focus();
        }
    });
    document.addEventListener('click', event => {
        if (!wide.matches && drawer.open && !drawer.contains(event.target)) drawer.open = false;
    });

    initFilter('tag', drawer, wide);
    initFilter('column', drawer, wide);
    document.querySelectorAll('.posts-fold-toggle').forEach(button => {
        const isTag = button.dataset.target === 'tagFilterWrap';
        setPanelOpen(button, isTag ? Boolean(filters.tag.value) : wide.matches || Boolean(filters.column.value));
        button.addEventListener('click', () => setPanelOpen(button, button.getAttribute('aria-expanded') === 'false'));
    });
    document.getElementById('postsMoreTags').addEventListener('click', () => {
        const list = document.getElementById('tagFilter');
        const previousHeight = list.getBoundingClientRect().height;
        list.getAnimations().find(animation => animation.id === 'post-tag-list')?.cancel();
        showAllTags = !showAllTags;
        updateMoreTags();
        if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce') return;
        const height = list.getBoundingClientRect().height;
        if (height === previousHeight) return;
        const animation = list.animate([
            { height: previousHeight + 'px', overflow: 'clip' },
            { height: height + 'px', overflow: 'clip' }
        ], { duration: 235, easing: 'ease-out' });
        animation.id = 'post-tag-list';
    });
    document.getElementById('postsTagSearch').addEventListener('input', updateMoreTags);
    document.getElementById('postsResetFilters').addEventListener('click', () => {
        filters.tag.value = '';
        filters.column.value = '';
        searchInput.value = '';
        searchTerm = '';
        applyFilters();
        searchInput.focus();
    });
    applyFilters();
}

function renderPostRows(container, posts) {
    if (!container) return;
    container.replaceChildren(...posts.map(post => {
        const row = document.createElement('article');
        row.className = 'post-item post-item-link';
        row.innerHTML = '<div class="post-item-body"><div class="post-topics"></div><h2 class="post-title"><a></a></h2><p class="post-board-summary"></p><div class="post-date"><time></time><span></span></div></div>';
        const title = row.querySelector('.post-title a');
        title.href = `/posts/${post.file.replace(/\.md$/, '')}`;
        title.textContent = post.title;
        const date = row.querySelector('time');
        date.dateTime = post.date;
        date.textContent = post.date;
        row.querySelector('.post-date span').textContent = ` · ${Math.max(1, Math.ceil((post.wordCount || 0) / 400))} 分钟`;
        const summary = row.querySelector('.post-board-summary');
        summary.textContent = post.description || '';
        const topics = row.querySelector('.post-topics');
        const addTopic = (label, prefix) => {
            const link = document.createElement('a');
            link.href = prefix + encodeURIComponent(label);
            link.textContent = label;
            topics.append(link);
        };
        if (post.columns?.length) addTopic(post.columns[0], '/posts/');
        else if (post.tags?.length) addTopic(post.tags[0], '/posts/?tag=');
        if (post.cover) {
            const cover = document.createElement('div');
            cover.className = 'post-cover-wrap';
            const image = new Image();
            image.className = 'post-cover';
            image.alt = '';
            image.loading = 'lazy';
            image.decoding = 'async';
            image.referrerPolicy = 'no-referrer';
            image.src = post.cover;
            cover.append(image);
            row.prepend(cover);
        }
        return row;
    }));
}

// 渲染分页
function renderPagination() {
    const totalPages = Math.ceil(resultCount / postsPerPage);
    const pageNumbers = document.getElementById('pageNumbers');
    pageNumbers.innerHTML = '';

    const pages = Array.from({ length: totalPages }, (_, index) => index + 1)
        .filter(page => totalPages <= 7 || page === 1 || page === totalPages || Math.abs(page - currentPage) <= 1);
    pages.forEach((i, index) => {
        if (index && i - pages[index - 1] > 1) {
            const gap = document.createElement('span');
            gap.className = 'page-gap';
            gap.textContent = '…';
            gap.setAttribute('aria-hidden', 'true');
            pageNumbers.append(gap);
        }
        const pageBtn = document.createElement('button');
        pageBtn.type = 'button';
        pageBtn.className = `page-btn ${i === currentPage ? 'active' : ''}`;
        pageBtn.textContent = i;
        pageBtn.setAttribute('aria-label', `第 ${i} 页`);
        if (i === currentPage) pageBtn.setAttribute('aria-current', 'page');
        pageBtn.onclick = () => goToPage(i);
        pageNumbers.appendChild(pageBtn);
    });

    // 更新上一页/下一页按钮状态
    document.querySelector('.prev-btn').disabled = currentPage === 1;
    document.querySelector('.next-btn').disabled = currentPage >= totalPages;

    // 如果只有一页，隐藏分页
    document.getElementById('pagination').hidden = totalPages <= 1;
}

// 跳转到指定页
function goToPage(page) {
    if (page === currentPage) return;
    const focus = document.activeElement;
    const fromPagination = document.getElementById('pagination').contains(focus);
    currentPage = page;
    renderResults();
    if (fromPagination) {
        const firstPost = document.querySelector('#posts .post-title a');
        firstPost?.focus({ preventScroll: true });
    }
    const reduceMotion = document.documentElement.dataset.motion === 'reduce';
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'instant' : 'smooth' });
}

// 上一页
function prevPage() {
    if (currentPage > 1) {
        goToPage(currentPage - 1);
    }
}

// 下一页
function nextPage() {
    const totalPages = Math.ceil(resultCount / postsPerPage);

    if (currentPage < totalPages) {
        goToPage(currentPage + 1);
    }
}

document.addEventListener('DOMContentLoaded', loadPosts);
