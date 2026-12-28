/**
 * post-standalone.js
 * 修改说明：移除 fetch/parse 逻辑，仅保留 DOM 处理和 UI 增强。
 */
// @ts-check

// 1. 初始化入口
document.addEventListener('DOMContentLoaded', async () => {
    wrapPostTables();
    initSidebarToggle();
    initBackToTop();
    void initPostGallery();

    // The article and its navigation are ready before the math stylesheet.
    const mathStyle = document.querySelector('link#post-math-style');
    if (mathStyle instanceof HTMLLinkElement) {
        if (mathStyle.media === 'all') renderMath();
        else mathStyle.addEventListener('load', renderMath, { once: true });
    }
    initTOCSpy();

    // 初始化动态侧栏遮罩（渐隐效果）
    updateSidebarMask();
    var sidebarScroll = document.querySelector('.post-sidebar-scroll');
    if (sidebarScroll) {
        sidebarScroll.addEventListener('scroll', updateSidebarMask, { passive: true });
    }
    window.addEventListener('resize', updateSidebarMask);

    // 初始化段落划线点赞评论
    await initPostAnnotationFeature();

    // 加载同标签/同专栏相关文章
    loadRelatedPosts();
});

async function initPostAnnotationFeature() {
    ensureStyle('/assets/css/post-annotation.css', 'post-annotation-style');
    await ensureScript('/assets/js/post-annotation.js', 'post-annotation-script');
    if (typeof window.initPostAnnotations === 'function') {
        window.initPostAnnotations();
    }
}

/**
 * @param {string} href
 * @param {string} id
 */
function ensureStyle(href, id) {
    if (id && document.getElementById(id)) {
        return;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    if (id) {
        link.id = id;
    }
    document.head.appendChild(link);
}

/**
 * @param {string} src
 * @param {string} id
 * @returns {Promise<void>}
 */
function ensureScript(src, id) {
    return new Promise((resolve, reject) => {
        if (id) {
            const exists = document.getElementById(id);
            if (exists) {
                if (exists.dataset.loaded === 'true' || typeof window.initPostAnnotations === 'function') {
                    resolve();
                    return;
                }
                exists.addEventListener('load', () => resolve(), { once: true });
                exists.addEventListener('error', () => reject(new Error(`script load failed: ${src}`)), { once: true });
                return;
            }
        }

        const script = document.createElement('script');
        script.src = src;
        script.defer = true;
        if (id) {
            script.id = id;
        }
        script.onload = () => {
            script.dataset.loaded = 'true';
            resolve();
        };
        script.onerror = () => reject(new Error(`script load failed: ${src}`));
        document.body.appendChild(script);
    });
}

function wrapPostTables() {
    const tables = document.querySelectorAll('.post-content table');
    tables.forEach((table) => {
        if (!(table instanceof HTMLTableElement)) return;
        if (table.parentElement && table.parentElement.classList.contains('table-scroll')) return;
        const wrapper = document.createElement('div');
        wrapper.className = 'table-scroll';
        table.parentElement?.insertBefore(wrapper, table);
        wrapper.appendChild(table);
    });
}

async function initPostGallery() {
    ensureStyle('/assets/css/dynamic-gallery.css', 'dynamic-gallery-style');
    try {
        if (!window.DynamicGallery) await ensureScript('/assets/js/dynamic-gallery.js', 'dynamic-gallery-script');
    } catch (err) {
        console.warn('Dynamic gallery load failed', err);
        return;
    }

    if (!window.DynamicGallery || typeof window.DynamicGallery.registerImages !== 'function') {
        return;
    }

    const content = document.querySelector('.post-content');
    if (!content) return;
    const images = Array.from(content.querySelectorAll('img:not(.post-inline-card-image)'));
    if (!images.length) return;

    const urls = images.map((img) => img.currentSrc || img.src).filter(Boolean);
    if (!urls.length) return;
    const galleryId = window.DynamicGallery.registerImages(urls);
    if (!galleryId) return;

    images.forEach((img, index) => {
        if (!(img instanceof HTMLImageElement)) return;
        if (img.dataset.galleryBound === 'true') return;
        img.dataset.galleryBound = 'true';
        img.classList.add('post-gallery-image');
        const trigger = img.closest('a[href]') || img;
        if (trigger === img) {
            img.tabIndex = 0;
            img.setAttribute('role', 'button');
            img.setAttribute('aria-label', img.alt ? '查看图片：' + img.alt : '查看第 ' + (index + 1) + ' 张图片');
        }
        trigger.setAttribute('aria-haspopup', 'dialog');
        const open = (event) => {
            event.preventDefault();
            event.stopPropagation();
            window.DynamicGallery.open(galleryId, index, trigger);
        };
        img.addEventListener('click', open);
        trigger.addEventListener('keydown', (event) => {
            if (event instanceof KeyboardEvent && (event.key === 'Enter' || event.key === ' ')) open(event);
        });
    });
}

function initSidebarToggle() {
    const group = document.querySelector('.post-sidebar-group');
    const toggle = /** @type {HTMLButtonElement | null} */ (document.querySelector('.sidebar-toggle'));
    if (!(group instanceof HTMLElement)) return;
    const close = () => { if (group.classList.contains('active')) { toggleSidebar(); toggle?.focus(); } };
    group.querySelector('.post-sidebar-close')?.addEventListener('click', close);
    group.addEventListener('click', event => { if (event.target instanceof Element && event.target.closest('.toc-item a')) close(); });
    document.addEventListener('keydown', event => {
        if (!group.classList.contains('active')) return;
        if (event.key === 'Escape') { event.preventDefault(); close(); }
        if (event.key === 'Tab') {
            const items = Array.from(group.querySelectorAll('a[href],button,[tabindex="0"]')).filter(el => el.getClientRects().length);
            const first = items[0], last = items[items.length-1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); if (last instanceof HTMLElement) last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); if (first instanceof HTMLElement) first.focus(); }
        }
    });
    window.matchMedia('(min-width:1101px)').addEventListener('change', event => {
        if (event.matches) { group.classList.remove('active'); document.body.classList.remove('sidebar-open'); document.querySelector('.sidebar-backdrop')?.classList.remove('active'); toggle?.setAttribute('aria-expanded','false'); }
    });
}

function initBackToTop() {
    const button = document.querySelector('.back-to-top');
    if (!(button instanceof HTMLButtonElement)) return;
    const updateVisibility = () => {
        const hidden = window.scrollY <= 240;
        if (button.inert === hidden) return;
        button.inert = hidden;
        button.setAttribute('aria-hidden', String(hidden));
        button.tabIndex = hidden ? -1 : 0;
    };
    updateVisibility();
    window.addEventListener('scroll', updateVisibility, { passive: true });
    button.addEventListener('click', () => {
        const reduceMotion = document.documentElement.dataset.motion === 'reduce' ||
            document.body.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
        document.getElementById('post-start')?.focus({ preventScroll: true });
        window.scrollTo({ top: 0, behavior: reduceMotion ? 'instant' : 'smooth' });
    });
}

// ── Dynamic sidebar scroll mask ──
function applyScrollMask(el) {
    var st = el.scrollTop;
    var sh = el.scrollHeight;
    var ch = el.clientHeight;

    // No mask if content doesn't overflow
    if (sh <= ch + 1) {
        el.style.removeProperty('-webkit-mask-image');
        el.style.removeProperty('mask-image');
        return;
    }

    var atTop = st <= 3;
    var atBottom = sh - st - ch <= 3;

    var mask = 'linear-gradient(to bottom';
    if (atTop) {
        mask += ', black 0%';
    } else {
        mask += ', transparent 0%, black 16px';
    }
    mask += ', black calc(100% - 16px)';
    if (atBottom) {
        mask += ', black 100%';
    } else {
        mask += ', transparent 100%';
    }
    mask += ')';

    el.style.setProperty('-webkit-mask-image', mask);
    el.style.setProperty('mask-image', mask);
}

function updateSidebarMask() {
    var scrollEl = document.querySelector('.post-sidebar-scroll');
    if (scrollEl) applyScrollMask(scrollEl);
    var mobileEl = document.querySelector('.post-sidebar-group.active');
    if (mobileEl) applyScrollMask(mobileEl);
}

// 3. 渲染数学公式 (KaTeX)
function renderMath() {
    const content = document.getElementById('content');
    if (!content || !window.renderMathInElement) return;

    window.renderMathInElement(content, {
        delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\(', right: '\\)', display: false },
            { left: '\\[', right: '\\]', display: true }
        ],
        throwOnError: false
    });
}

function initTOCSpy() {
    const entries = Array.from(document.querySelectorAll('.post-toc-box .toc-item'), (item) => ({
        item,
        heading: document.getElementById(item.getAttribute('data-heading') || ''),
    }));
    if (!entries.length) return;

    let activeItem;
    const updateActive = () => {
        let nextItem;
        for (const { heading, item } of entries) {
            if (!heading) continue;
            const rect = heading.getBoundingClientRect();
            if (!rect.width && !rect.height) continue;
            nextItem ??= item;
            if (rect.top > 140) break;
            nextItem = item;
        }

        if (activeItem === nextItem) return;
        activeItem?.classList.remove('active');
        activeItem?.querySelector('a')?.removeAttribute('aria-current');
        activeItem = nextItem;
        if (!activeItem) return;
        activeItem.classList.add('active');
        activeItem.querySelector('a')?.setAttribute('aria-current', 'location');
        scrollActiveTocIntoView(activeItem);
    };

    updateActive();
    let pending = false;
    window.addEventListener('scroll', () => {
        if (pending) return;
        pending = true;
        window.requestAnimationFrame(() => { pending = false; updateActive(); });
    }, { passive: true });
    window.addEventListener('resize', updateActive);
}

// ── Sidebar auto-scroll to keep active TOC item visible ──
function scrollActiveTocIntoView(activeItem) {
    var scrollContainer = document.querySelector('.post-sidebar-scroll');
    if (!scrollContainer) return;

    var itemRect = activeItem.getBoundingClientRect();
    var containerRect = scrollContainer.getBoundingClientRect();
    var relTop = itemRect.top - containerRect.top;
    var relBottom = itemRect.bottom - containerRect.top;
    var padding = 16;

    if (relBottom > containerRect.height - padding) {
        scrollContainer.scrollTop += relBottom - containerRect.height + padding;
    } else if (relTop < padding) {
        scrollContainer.scrollTop += relTop - padding;
    }
}

// 6. 同标签 / 同专栏相关文章
async function loadRelatedPosts() {
    var container = document.getElementById('post-tags-container');
    if (!(container instanceof HTMLElement)) return;

    var tagsJson = container.getAttribute('data-tags');
    var columnsJson = container.getAttribute('data-columns');
    var currentTitle = container.getAttribute('data-post-title') || '';
    var currentPath = container.getAttribute('data-post-path') || '';

    /** @type {string[]} */
    var tags = [];
    /** @type {string[]} */
    var columns = [];
    try { if (tagsJson) tags = JSON.parse(tagsJson); } catch (e) { tags = []; }
    try { if (columnsJson) columns = JSON.parse(columnsJson); } catch (e) { columns = []; }

    var hasTag = tags.length > 0;
    var hasColumn = columns.length > 0;
    if (!hasTag && !hasColumn) return;

    try {
        var resp = await fetch('/json/posts.json');
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        /** @type {Array<{title:string,file:string,date:string,tags:string[],columns:string[]}>} */
        var allPosts = await resp.json();
        if (!Array.isArray(allPosts)) throw new Error('Invalid posts.json');

        // Filter out current post by path
        var currentFile = '';
        // data-post-path looks like 2026/2606
        if (currentPath) currentFile = currentPath + '.md';

        // Clear containers before appending
        var tagContainer = document.getElementById('relatedByTag');
        var colContainer = document.getElementById('relatedByColumn');
        if (tagContainer) tagContainer.innerHTML = '';
        if (colContainer) colContainer.innerHTML = '';

        // Same tag matches — one section per tag, each correctly filtered
        if (hasTag) {
            tags.forEach(function(tag) {
                var tagLabel = tag + '标签下的文章';
                var relatedByTag = allPosts.filter(function (p) {
                    if (p.file === currentFile) return false;
                    if (!Array.isArray(p.tags)) return false;
                    return p.tags.indexOf(tag) >= 0;
                }).slice(0, 5);

                if (relatedByTag.length > 0) {
                    renderRelatedList('relatedByTag', relatedByTag, tagLabel);
                }
            });
        }

        // Same column matches — show first matching column name
        if (hasColumn) {
            var colLabel = columns[0] + '专栏下的文章';
            var relatedByColumn = allPosts.filter(function (p) {
                if (p.file === currentFile) return false;
                if (!Array.isArray(p.columns) || p.columns.length === 0) return false;
                return p.columns.some(function (c) { return columns.indexOf(c) >= 0; });
            }).slice(0, 5);

            if (relatedByColumn.length > 0) {
                renderRelatedList('relatedByColumn', relatedByColumn, colLabel);
            }
        }

        // Show the box if anything was rendered
        var box = document.getElementById('postRelatedBox');
        if (box && (document.getElementById('relatedByTag')?.children.length > 0 ||
                     document.getElementById('relatedByColumn')?.children.length > 0)) {
            box.classList.remove('is-empty');
        }
    } catch (e) {
        console.warn('相关文章加载失败:', e);
    }
}

var relatedSectionCounter = 0;

/**
 * @param {string} value
 * @returns {string}
 */
function escapePostHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * @param {string} containerId
 * @param {Array<{title:string,file:string,date:string}>} posts
 * @param {string} label
 */
function renderRelatedList(containerId, posts, label) {
    var container = document.getElementById(containerId);
    if (!container) return;
    if (!posts || posts.length === 0) return;
    var sectionId = containerId + '-items-' + (++relatedSectionCounter);
    var html = '<div class="related-section">';
    html += '<button class="related-toggle" type="button" aria-expanded="false" aria-controls="' + sectionId + '" onclick="toggleRelatedSection(this)">';
    html += '<span class="related-toggle-icon" aria-hidden="true">▶</span> ';
    html += '<span class="related-section-title">' + escapePostHtml(label) + '</span>';
    html += '<span class="related-count">' + posts.length + '</span>';
    html += '</button>';
    html += '<div class="related-items" id="' + sectionId + '" hidden>';
    posts.forEach(function (p) {
        var slug = String(p.file || '').replace(/\.md$/i, '');
        var href = '/posts/' + encodeURI(slug);
        html += '<a class="related-post-item" href="' + escapePostHtml(href) + '">' +
                escapePostHtml(p.title) +
                '<span class="related-post-date">' + escapePostHtml(p.date || '') + '</span>' +
                '</a>';
    });
    html += '</div></div>';
    container.insertAdjacentHTML('beforeend', html);
}

window.toggleRelatedSection = function(btn) {
    var items = btn.nextElementSibling;
    var expanded = btn.getAttribute('aria-expanded') === 'true';
    btn.setAttribute('aria-expanded', String(!expanded));
    if (items) {
        items.hidden = expanded;
    }
};

// 侧栏切换（移动端展开/收起整个 sidebar-group）
function toggleSidebar() {
    const group = document.querySelector('.post-sidebar-group');
    const backdrop = document.querySelector('.sidebar-backdrop');
    if (!(group instanceof HTMLElement)) return;
    const willOpen = !group.classList.contains('active');
    group.classList.toggle('active', willOpen);
    const closeButton = group.querySelector('.post-sidebar-close');
    if (willOpen && closeButton instanceof HTMLElement) closeButton.focus();
    document.body.classList.toggle('sidebar-open', willOpen);
    if (backdrop instanceof HTMLElement) {
        backdrop.classList.toggle('active', willOpen);
    }
    const toggle = /** @type {HTMLButtonElement | null} */ (document.querySelector('.sidebar-toggle'));
    if (toggle instanceof HTMLElement) {
        toggle.setAttribute('aria-expanded', String(willOpen));
    }

    // Update sidebar mask after toggle
    if (willOpen) {
        requestAnimationFrame(function () {
            updateSidebarMask();
            // Add scroll listener for mobile sidebar
            if (window.matchMedia('(max-width: 1100px)').matches && group) {
                group.addEventListener('scroll', updateSidebarMask, { passive: true });
            }
        });
    } else {
        // Clean up mobile mask and scroll listener on close
        if (group) {
            group.style.removeProperty('-webkit-mask-image');
            group.style.removeProperty('mask-image');
            group.removeEventListener('scroll', updateSidebarMask);
        }
    }
}

// Toast 提示
function showToast(message) {
    var existing = document.getElementById('post-toast');
    if (existing) existing.remove();

    var toast = document.createElement('div');
    toast.id = 'post-toast';
    toast.className = 'post-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.textContent = message;
    document.body.appendChild(toast);

    // Trigger entrance
    requestAnimationFrame(function () {
        toast.classList.add('is-visible');
    });

    // Auto-dismiss
    setTimeout(function () {
        toast.classList.remove('is-visible');
        setTimeout(function () { toast.remove(); }, 300);
    }, 2200);
}

// 复制链接（含非安全上下文回退）
function copyLink() {
    var url = window.location.href;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(url).then(function () {
            showToast('链接已复制');
        }).catch(function () {
            fallbackCopyText(url);
        });
        return;
    }
    fallbackCopyText(url);
}

/**
 * @param {string} text
 */
function fallbackCopyText(text) {
    try {
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        area.style.pointerEvents = 'none';
        document.body.appendChild(area);
        area.select();
        var ok = document.execCommand('copy');
        area.remove();
        showToast(ok ? '链接已复制' : '复制失败');
    } catch (e) {
        showToast('复制失败');
    }
}
