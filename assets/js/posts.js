// 移除硬编码的标签数组
// const allTags = ['全部', '技术', '杂谈', '社科'];
let allTags = ['全部']; // 初始只包含"全部"标签
let currentTag = '全部';
let allColumns = ['全部'];
let currentColumn = '全部';
let currentPage = 1;
const postsPerPage = 10;
let allPosts = [];

function setFilterPanelsVisible(visible) {
    const tagPanel = document.getElementById('tagFilterPanel');
    const columnPanel = document.getElementById('columnFilterPanel');
    if (tagPanel) tagPanel.style.display = visible ? 'block' : 'none';
    if (columnPanel) columnPanel.style.display = visible ? 'block' : 'none';
}

function updateFilterCounts() {
    const tagCount = document.getElementById('tagCount');
    const columnCount = document.getElementById('columnCount');
    if (tagCount) tagCount.textContent = String(Math.max(0, allTags.length - 1));
    if (columnCount) columnCount.textContent = String(Math.max(0, allColumns.length - 1));
}

function initFoldPanels() {
    document.querySelectorAll('.posts-fold-toggle').forEach(btn => {
        if (!(btn instanceof HTMLButtonElement)) return;
        btn.setAttribute('aria-controls',btn.dataset.target);
        btn.setAttribute('aria-expanded','false');
        const initialPanel=document.getElementById(btn.dataset.target);
        if(initialPanel)initialPanel.inert=true;
        btn.addEventListener('click', () => {
            const targetId = btn.dataset.target;
            if (!targetId) return;
            const panel = document.getElementById(targetId);
            const wrapper = btn.closest('.posts-fold-panel');
            if (!(panel instanceof HTMLElement) || !(wrapper instanceof HTMLElement)) return;

            const isOpen = wrapper.classList.contains('open');
            btn.setAttribute('aria-expanded',String(!isOpen));
            panel.inert=isOpen;
            if (isOpen) {
                panel.style.maxHeight = `${panel.scrollHeight}px`;
                requestAnimationFrame(() => {
                    panel.style.maxHeight = '0px';
                    panel.style.opacity = '0';
                });
                wrapper.classList.remove('open');
                return;
            }

            wrapper.classList.add('open');
            panel.style.opacity = '1';
            panel.style.maxHeight = `${panel.scrollHeight}px`;
        });
    });
}

// 事件委托：避免内联 onclick 的字符串注入和 DOM 重建问题
function setupFilterDelegation() {
    const tagFilter = document.getElementById('tagFilter');
    if (tagFilter && !tagFilter.dataset.delegation) {
        tagFilter.addEventListener('click', (e) => {
            const btn = e.target.closest('.tag-btn');
            if (btn && btn.dataset.tag) {
                filterByTag(btn.dataset.tag);
            }
        });
        tagFilter.dataset.delegation = 'true';
    }

    const columnFilter = document.getElementById('columnFilter');
    if (columnFilter && !columnFilter.dataset.delegation) {
        columnFilter.addEventListener('click', (e) => {
            const btn = e.target.closest('.tag-btn');
            if (btn && btn.dataset.column) {
                filterByColumn(btn.dataset.column);
            }
        });
        columnFilter.dataset.delegation = 'true';
    }
}

// 获取URL参数
function getUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const searchParam = params.get('search');
    const tagParam = params.get('tag');
    const columnsParam = params.get('columns');
    return {
        search: searchParam,
        tag: tagParam,
        columns: columnsParam
    };
}

// 从文章数据中提取所有标签
function extractTagsFromPosts(posts) {
    const tagSet = new Set();

    posts.forEach(post => {
        if (post.tags && Array.isArray(post.tags)) {
            post.tags.forEach(tag => {
                if (tag && tag.trim() !== '') {
                    tagSet.add(tag.trim());
                }
            });
        }
    });

    // 将Set转换为数组并排序
    const tags = Array.from(tagSet).sort();

    // 在开头添加"全部"标签
    return ['全部', ...tags];
}

function extractColumnsFromPosts(posts) {
    const columnSet = new Set();

    posts.forEach(post => {
        if (post.columns && Array.isArray(post.columns)) {
            post.columns.forEach(column => {
                if (column && String(column).trim() !== '') {
                    columnSet.add(String(column).trim());
                }
            });
        }
    });

    const columns = Array.from(columnSet).sort();
    return ['全部', ...columns];
}

// 加载文章列表
async function loadPosts() {
    const preloadedPosts = Array.isArray(window.__POSTS_DATA__) ? window.__POSTS_DATA__ : null;
    allPosts = preloadedPosts || await fetch('/posts/posts.json').then(r => r.json());

    // 确保所有文章都有tags数组
    allPosts.forEach(post => {
        if (!post.tags) post.tags = ['未分类'];
        if (!post.columns) post.columns = [];
    });

    // 从文章数据中提取标签
    allTags = extractTagsFromPosts(allPosts);
    allColumns = extractColumnsFromPosts(allPosts);

    renderTagFilter();
    renderColumnFilter();
    updateFilterCounts();
    initFoldPanels();
    renderPosts();
    renderPagination();
    const filterDrawer=document.querySelector('[data-post-filters]');
    if(filterDrawer) {
        const wide=matchMedia('(min-width:1001px)');
        filterDrawer.open=wide.matches;
        wide.addEventListener('change',()=>filterDrawer.open=wide.matches);
        document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!wide.matches&&filterDrawer.open){filterDrawer.open=false;filterDrawer.querySelector('summary').focus();}});
        document.addEventListener('click',event=>{if(!wide.matches&&filterDrawer.open&&!filterDrawer.contains(event.target))filterDrawer.open=false;});
    }
    document.getElementById('postsResetFilters')?.addEventListener('click',()=>{
        currentTag='全部';currentColumn='全部';currentPage=1;
        const url=new URL(location.href);['tag','columns','search'].forEach(key=>url.searchParams.delete(key));history.replaceState(null,'',url);
        const searchInput=document.getElementById('searchInput');if(searchInput)searchInput.value='';
        document.getElementById('searchResults').style.display='none';document.getElementById('posts').style.display='block';
        setFilterPanelsVisible(true);renderTagFilter();renderColumnFilter();renderPosts();renderPagination();
    });

    // 使用事件委托替代内联 onclick（一次性绑定，避免 DOM 重建导致事件丢失）
    setupFilterDelegation();

    // 检查URL参数，如果有搜索词则自动执行搜索
    const urlParams = getUrlParams();

    if (urlParams.search) {

        // 等待导航栏加载完成
        setTimeout(() => {
            const searchInput = document.getElementById('searchInput');

            if (searchInput) {
                searchInput.value = urlParams.search;
                // 直接调用搜索函数，不等待用户操作
                performSearch(urlParams.search);
            } else {
                console.error('未找到搜索框元素!');
            }
        }, 100);
        return;
    }

    let didApplyFilter = false;
    if (urlParams.tag && allTags.includes(urlParams.tag)) {
        currentTag = urlParams.tag;
        didApplyFilter = true;
    }
    if (urlParams.columns && allColumns.includes(urlParams.columns)) {
        currentColumn = urlParams.columns;
        didApplyFilter = true;
    }

    if (didApplyFilter) {
        const searchResults = document.getElementById('searchResults');
        if (searchResults) searchResults.style.display = 'none';
        setFilterPanelsVisible(true);
        const posts = document.getElementById('posts');
        if (posts) posts.style.display = 'block';
        renderTagFilter();
        renderColumnFilter();
        renderPosts();
        renderPagination();
    }
}

// 执行搜索的核心函数
function performSearch(searchTerm) {
    const searchTermLower = searchTerm.toLowerCase().trim();

    if (searchTermLower === '') {
        // 如果搜索词为空，显示正常列表
        document.getElementById('searchResults').style.display = 'none';
        setFilterPanelsVisible(true);
        document.getElementById('posts').style.display = 'block';
        const url=new URL(location.href);url.searchParams.delete('search');history.replaceState(null,'',url);
        renderPosts();renderPagination();
        return;
    }

    const searchResults = allPosts.filter(post =>
        post.title.toLowerCase().includes(searchTermLower) ||
        (post.tags && post.tags.some(tag => tag.toLowerCase().includes(searchTermLower))) ||
        (post.columns && post.columns.some(column => column.toLowerCase().includes(searchTermLower)))
    );
    const status=document.getElementById('postsListStatus');if(status)status.textContent=`找到 ${searchResults.length} 篇文章`;
    const reset=document.getElementById('postsResetFilters');if(reset)reset.hidden=false;

    const searchResultsContainer = document.getElementById('searchResults');
    searchResultsContainer.innerHTML = '';

    if (searchResults.length > 0) {
        renderPostRows(searchResultsContainer, searchResults);
    } else {
        searchResultsContainer.innerHTML = '<div style="color: #666; text-align: center;">未找到相关文章</div>';
    }

    // 显示搜索结果，隐藏正常列表
    document.getElementById('searchResults').style.display = 'block';
    setFilterPanelsVisible(false);
    document.getElementById('posts').style.display = 'none';
    document.getElementById('pagination').hidden = true;

    // 更新URL参数（不刷新页面）
    const url = new URL(window.location);
    if (searchTerm) {
        url.searchParams.set('search', searchTerm);
    } else {
        url.searchParams.delete('search');
    }
    window.history.replaceState({}, '', url);
}

// 搜索博客功能
async function searchBlog() {
    const searchTerm = document.getElementById('searchInput').value;
    performSearch(searchTerm);
}

// 获取当前页的文章
function getCurrentPagePosts() {
    const filteredPosts = getFilteredPosts();

    const startIndex = (currentPage - 1) * postsPerPage;
    const endIndex = startIndex + postsPerPage;
    return filteredPosts.slice(startIndex, endIndex);
}

// 渲染标签筛选器：首次创建按钮，后续只切换 active 类（避免 DOM 重建引发动画/重排闪烁）
function renderTagFilter() {
    const tagFilter = document.getElementById('tagFilter');
    if (!tagFilter) return;
    // 首次渲染：创建所有按钮
    if (!tagFilter.children.length) {
        tagFilter.replaceChildren(...allTags.map(tag => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'tag-btn' + (tag === currentTag ? ' active' : '');
            btn.setAttribute('aria-pressed', String(tag === currentTag));
            btn.dataset.tag = tag;
            btn.textContent = tag;
            return btn;
        }));
        return;
    }
    // 后续切换：只更新 active 类
    tagFilter.querySelectorAll('.tag-btn').forEach(btn => {
        const active = btn.dataset.tag === currentTag;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
    });
}

function renderColumnFilter() {
    const columnFilter = document.getElementById('columnFilter');
    if (!columnFilter) return;
    if (!columnFilter.children.length) {
        columnFilter.replaceChildren(...allColumns.map(column => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'tag-btn' + (column === currentColumn ? ' active' : '');
            btn.setAttribute('aria-pressed', String(column === currentColumn));
            btn.dataset.column = column;
            btn.textContent = column;
            return btn;
        }));
        return;
    }
    columnFilter.querySelectorAll('.tag-btn').forEach(btn => {
        const active = btn.dataset.column === currentColumn;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
    });
}

// 按标签筛选
function filterByTag(tag) {
    currentTag = tag;
    currentPage = 1;
    renderTagFilter();
    renderPosts();
    renderPagination();

    // 清除搜索状态
    document.getElementById('searchInput').value = '';
    document.getElementById('searchResults').style.display = 'none';
    setFilterPanelsVisible(true);
    document.getElementById('posts').style.display = 'block';

    // 清除URL中的搜索参数
    const url = new URL(window.location);
    url.searchParams.delete('search');
    if (tag && tag !== '全部') {
        url.searchParams.set('tag', tag);
    } else {
        url.searchParams.delete('tag');
    }
    window.history.replaceState({}, '', url);
}

function filterByColumn(column) {
    currentColumn = column;
    currentPage = 1;
    renderColumnFilter();
    renderPosts();
    renderPagination();

    document.getElementById('searchInput').value = '';
    document.getElementById('searchResults').style.display = 'none';
    setFilterPanelsVisible(true);
    document.getElementById('posts').style.display = 'block';

    const url = new URL(window.location);
    url.searchParams.delete('search');
    if (column && column !== '全部') {
        url.searchParams.set('columns', column);
    } else {
        url.searchParams.delete('columns');
    }
    window.history.replaceState({}, '', url);
}

function getFilteredPosts() {
    return allPosts.filter(post => {
        const tagPass = currentTag === '全部' || (post.tags && post.tags.includes(currentTag));
        const columnPass = currentColumn === '全部' || (post.columns && post.columns.includes(currentColumn));
        return tagPass && columnPass;
    });
}

// 渲染文章列表
function renderPosts() {
    const postsToShow = getCurrentPagePosts();
    const filters=[currentTag,currentColumn].filter(value=>value!=='全部');
    const status=document.getElementById('postsListStatus');if(status)status.textContent=`${filters.length?filters.join(' · ')+' · ':''}共 ${getFilteredPosts().length} 篇文章`;
    const reset=document.getElementById('postsResetFilters');if(reset)reset.hidden=!filters.length;

    renderPostRows(document.getElementById('posts'), postsToShow);
}

function renderPostRows(container, posts) {
    if (!container) return;
    container.replaceChildren(...posts.map(post => {
        const row = document.createElement('article');
        row.className = 'post-item post-item-link';
        row.innerHTML = '<div class="post-item-body"><h2 class="post-title"><a></a></h2><div class="post-date"><time></time><span></span></div><div class="post-tags"></div></div>';
        const title = row.querySelector('.post-title a');
        title.href = `/posts/${post.file.replace(/\.md$/, '')}`;
        title.textContent = post.title;
        const date = row.querySelector('time');
        date.dateTime = post.date;
        date.textContent = post.date;
        row.querySelector('.post-date span').textContent = ` · ${Math.max(1, Math.ceil((post.wordCount || 0) / 400))} 分钟`;
        const tags = row.querySelector('.post-tags');
        const addTag = (label, prefix, className) => {
            const link = document.createElement('a');
            link.className = className;
            link.href = prefix + encodeURIComponent(label);
            link.textContent = label;
            tags.append(link);
        };
        (post.columns || []).forEach(column => addTag(column, '/posts/', 'post-tag post-tag-column tag-link'));
        (post.tags || ['未分类']).forEach(tag => addTag(tag, '/posts/?tag=', 'post-tag tag-link'));
        if (post.cover) {
            const cover = document.createElement('div');
            cover.className = 'post-cover-wrap';
            const image = new Image();
            image.className = 'post-cover';
            image.alt = '';
            image.loading = 'lazy';
            image.decoding = 'async';
            image.referrerPolicy = 'no-referrer';
            image.addEventListener('error', () => cover.remove(), { once: true });
            image.src = post.cover;
            cover.append(image);
            row.append(cover);
        }
        return row;
    }));
}

// 渲染分页
function renderPagination() {
    const filteredPosts = getFilteredPosts();

    const totalPages = Math.ceil(filteredPosts.length / postsPerPage);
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
    renderPosts();
    renderPagination();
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
    const filteredPosts = getFilteredPosts();
    const totalPages = Math.ceil(filteredPosts.length / postsPerPage);

    if (currentPage < totalPages) {
        goToPage(currentPage + 1);
    }
}

// 初始化加载
document.addEventListener('DOMContentLoaded', loadPosts);

// 监听搜索输入框的Enter键
document.addEventListener('DOMContentLoaded', function () {

});
