// @ts-check

(function () {
    const galleryStore = new Map();
    let gallerySeq = 0;

    function safeImageUrl(value) {
        try {
            const url = new URL(value, location.href);
            return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
        } catch { return ''; }
    }

    function nextGalleryId() {
        gallerySeq += 1;
        return `dg-${gallerySeq}`;
    }

    /**
     * @param {string} markdown
     */
    function extractImages(markdown) {
        const source = String(markdown || '');
        const matches = Array.from(source.matchAll(/!\[.*?\]\((.*?)\)/g));
        const images = matches.map((item) => item[1]).filter(Boolean);
        const text = source.replace(/!\[.*?\]\((.*?)\)/g, '').trim();
        return { text, images };
    }

    /**
     * Create a preview grid with an overflow count on the final tile.
     * Full image list is stored for modal viewing.
     * @param {string[]} images
     * @param {number} [limit]
     */
    function createGalleryHtml(images, limit = 9) {
        if (!Array.isArray(images) || images.length === 0) return '';
        const galleryId = nextGalleryId();
        galleryStore.set(galleryId, images);

        const total = images.length;
        const displayCount = Math.min(total, limit);
        const perRow = displayCount <= 4 ? 2 : 3;
        const rows = Math.ceil(displayCount / perRow);
        let html = `<div class="gallery-container" data-gallery-size="${displayCount}" data-gallery-id="${galleryId}">`;

        let imgIdx = 0;
        for (let row = 0; row < rows; row += 1) {
            html += '<div class="gallery-row">';
            const start = row * perRow;
            const end = Math.min(start + perRow, displayCount);
            for (let i = start; i < end; i += 1, imgIdx += 1) {
                const image = safeImageUrl(images[imgIdx]).replace(/[&"]/g, char => char === "&" ? "&amp;" : "&quot;");
                const isOverflow = imgIdx === displayCount - 1 && total > displayCount;
                html += `
                    <button type="button" class="gallery-item${isOverflow ? ' gallery-item-overflow' : ''}" aria-label="查看图片 ${imgIdx + 1}" aria-haspopup="dialog" onclick="DynamicGallery.open('${galleryId}', ${imgIdx}, this)">
                        <img src="${image}" alt="动态图片 ${imgIdx + 1}" loading="lazy" data-skeleton-img onload="this.closest('.gallery-item')?.classList.add('is-loaded')" onerror="this.closest('.gallery-item')?.classList.add('is-error')">
                        ${isOverflow ? `<div class="gallery-overlay">+${total - displayCount}</div>` : ''}
                    </button>
                `;
            }
            html += '</div>';
        }

        html += '</div>';
        return html;
    }

    /**
     * @param {string[]} images
     */
    function registerImages(images) {
        if (!Array.isArray(images) || images.length === 0) return '';
        const galleryId = nextGalleryId();
        galleryStore.set(galleryId, images);
        return galleryId;
    }

    /**
     * @param {ParentNode} root
     */
    function hydrateStaticGalleries(root = document) {
        const containers = root.querySelectorAll('.gallery-container[data-gallery-images]');
        containers.forEach((container) => {
            if (!(container instanceof HTMLElement)) return;
            if (container.dataset.galleryHydrated === 'true') return;
            let images = [];
            try {
                images = JSON.parse(container.dataset.galleryImages || '[]');
            } catch {
                images = [];
            }
            if (!Array.isArray(images) || images.length === 0) return;
            const galleryId = registerImages(images);
            container.dataset.galleryId = galleryId;
            container.dataset.galleryHydrated = 'true';
            container.querySelectorAll('.gallery-item').forEach((btn) => {
                if (!(btn instanceof HTMLElement)) return;
                const index = Number(btn.dataset.galleryIndex || '0');
                btn.setAttribute('aria-haspopup', 'dialog');
                btn.addEventListener('click', () => openGallery(galleryId, index, btn));
            });
        });
    }

    let modal;
    let showModal;
    let activeGallery = '';
    let activeIndex = 0;

    function ensureModal() {
        if (modal) return;
        modal = document.createElement('dialog');
        modal.className = 'gallery-modal app-dialog';
        modal.setAttribute('aria-labelledby', 'gallery-viewer-title');
        modal.innerHTML = `
            <header class="gallery-toolbar">
                <h2 id="gallery-viewer-title">图片预览</h2>
                <span class="gallery-counter" role="status"></span>
                <a class="gallery-image-source" target="_blank" rel="noopener noreferrer">原图 ↗</a>
                <button type="button" class="gallery-close" data-gallery-close aria-label="关闭预览" autofocus>×</button>
            </header>
            <div class="gallery-modal-main">
                <img class="current-image" alt="" draggable="false">
                <p class="gallery-image-state" role="status" hidden></p>
            </div>
            <footer class="gallery-footer" aria-label="切换图片">
                <button type="button" class="gallery-step" data-gallery-prev aria-label="上一张">‹</button>
                <div class="gallery-thumbnails" aria-label="缩略图"></div>
                <button type="button" class="gallery-step" data-gallery-next aria-label="下一张">›</button>
            </footer>
        `;
        document.body.append(modal);
        showModal = window.QuarkDialog.bind(modal);
        modal.querySelector('[data-gallery-close]').addEventListener('click', closeGallery);
        modal.querySelector('[data-gallery-prev]').addEventListener('click', () => changeImage(activeGallery, activeIndex - 1));
        modal.querySelector('[data-gallery-next]').addEventListener('click', () => changeImage(activeGallery, activeIndex + 1));
        modal.addEventListener('keydown', event => {
            const last = (galleryStore.get(activeGallery)?.length || 1) - 1;
            const destinations = { ArrowLeft: activeIndex - 1, ArrowRight: activeIndex + 1, Home: 0, End: last };
            if (!Object.hasOwn(destinations, event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            changeImage(activeGallery, destinations[event.key]);
        });

        const stage = modal.querySelector('.gallery-modal-main');
        let start;
        stage.addEventListener('touchstart', event => {
            start = event.touches.length === 1 ? event.touches[0] : null;
        }, { passive: true });
        stage.addEventListener('touchcancel', () => { start = null; });
        stage.addEventListener('touchend', event => {
            if (!start || event.touches.length) return;
            const end = event.changedTouches[0];
            const dx = end.clientX - start.clientX;
            const dy = end.clientY - start.clientY;
            start = null;
            if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
                changeImage(activeGallery, activeIndex + (dx < 0 ? 1 : -1));
            }
        }, { passive: true });
    }

    function buildThumbnails(images) {
        const thumbnails = modal.querySelector('.gallery-thumbnails');
        thumbnails.replaceChildren(...images.map((value, index) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'thumbnail';
            button.setAttribute('aria-label', '查看第 ' + (index + 1) + ' 张图片');
            const image = document.createElement('img');
            image.alt = '';
            image.loading = 'lazy';
            const url = safeImageUrl(value);
            if (url) image.src = url;
            button.append(image);
            button.addEventListener('click', () => changeImage(activeGallery, index));
            return button;
        }));
        modal.querySelector('.gallery-footer').hidden = images.length < 2;
    }

    function updateModal(images) {
        const image = modal.querySelector('.current-image');
        const state = modal.querySelector('.gallery-image-state');
        const original = modal.querySelector('.gallery-image-source');
        const url = safeImageUrl(images[activeIndex]);
        original.hidden = !url;
        if (url) original.href = url;
        else original.removeAttribute('href');
        image.hidden = true;
        image.alt = '第 ' + (activeIndex + 1) + ' 张图片';
        state.hidden = false;
        state.textContent = url ? '正在加载图片…' : '图片暂不可用';
        image.onload = () => { image.hidden = false; state.hidden = true; };
        image.onerror = () => { state.textContent = '图片暂不可用'; };
        if (url) {
            image.src = url;
            if (image.complete) {
                if (image.naturalWidth) { image.hidden = false; state.hidden = true; }
                else state.textContent = '图片暂不可用';
            }
        } else image.removeAttribute('src');

        modal.querySelector('.gallery-counter').textContent = (activeIndex + 1) + ' / ' + images.length;
        modal.querySelector('[data-gallery-prev]').setAttribute('aria-disabled', String(activeIndex === 0));
        modal.querySelector('[data-gallery-next]').setAttribute('aria-disabled', String(activeIndex === images.length - 1));
        const thumbs = modal.querySelector('.gallery-thumbnails');
        [...thumbs.children].forEach((button, index) => {
            if (index === activeIndex) button.setAttribute('aria-current', 'true');
            else button.removeAttribute('aria-current');
        });
        requestAnimationFrame(() => {
            const active = thumbs.children[activeIndex];
            if (active instanceof HTMLElement) {
                thumbs.scrollLeft = active.offsetLeft - (thumbs.clientWidth - active.offsetWidth) / 2;
            }
        });
    }

    function openGallery(galleryId, index, opener = document.activeElement) {
        const images = galleryStore.get(galleryId);
        if (!images?.length || !window.QuarkDialog) return;
        ensureModal();
        if (activeGallery !== galleryId) buildThumbnails(images);
        activeGallery = galleryId;
        activeIndex = Math.max(0, Math.min(Math.trunc(Number(index)) || 0, images.length - 1));
        updateModal(images);
        showModal(opener);
    }

    function closeGallery() {
        if (modal?.open) modal.close();
    }

    function changeImage(galleryId, index) {
        const images = galleryStore.get(galleryId);
        if (!modal?.open || galleryId !== activeGallery || !images || index < 0 || index >= images.length || index === activeIndex) return;
        activeIndex = index;
        updateModal(images);
    }

    function resetGalleries() {
        closeGallery();
        galleryStore.clear();
        gallerySeq = 0;
        activeGallery = '';
    }

    /**
     * Initialize skeleton loading: add is-loaded class when images finish loading.
     * Handles both cached (already complete) and fresh images.
     * @param {ParentNode} [root=document]
     */
    function initSkeletonImages(root) {
        root = root || document;
        root.querySelectorAll('img[data-skeleton-img]').forEach(function (img) {
            if (!(img instanceof HTMLImageElement)) return;
            if (img.dataset.skeletonInit === 'true') return;
            img.dataset.skeletonInit = 'true';

            const parent = img.closest('.gallery-item');
            if (!parent) return;

            if (img.complete && img.hasAttribute('src')) {
                parent.classList.add(img.naturalWidth ? 'is-loaded' : 'is-error');
                return;
            }

            img.addEventListener('load', function () {
                parent.classList.add('is-loaded');
            }, { once: true });

            img.addEventListener('error', function () {
                parent.classList.add('is-error');
            }, { once: true });
        });
    }

    // Auto-initialize on DOMContentLoaded for already-rendered content
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
            initSkeletonImages();
        });
    } else {
        initSkeletonImages();
    }

    window.DynamicGallery = {
        extractImages,
        createGalleryHtml,
        registerImages,
        hydrateStaticGalleries,
        initSkeletonImages,
        open: openGallery,
        change: changeImage,
        close: closeGallery,
        reset: resetGalleries
    };
})();
