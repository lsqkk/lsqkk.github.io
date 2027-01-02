// @ts-check

(function () {
    document.addEventListener('DOMContentLoaded', () => {
        const detail = window.__DT_DETAIL__;
        const container = document.getElementById('dynamic-detail-content');
        const titleEl = document.getElementById('dynamic-detail-title');
        if (!container || !detail) return;

        const content = detail.content || '';
        const images = Array.isArray(detail.images) ? detail.images : [];
        const emotionParser = typeof QQEmotionParser === 'function' ? new QQEmotionParser() : null;
        const fmt = window.DynamicFormat;

        if (titleEl && fmt && typeof fmt.formatTitleHtml === 'function') {
            titleEl.innerHTML = fmt.formatTitleHtml(detail.title || '', content, {
                interactive: true,
                emotionParser
            });
            fmt.bindMentionLinks(titleEl);
        }

        let htmlContent = '';
        if (fmt && typeof fmt.formatContentHtml === 'function') {
            htmlContent = fmt.formatContentHtml(content, { emotionParser });
        } else {
            const parsedText = emotionParser ? emotionParser.parse(content) : content;
            htmlContent = window.marked ? window.marked.parse(parsedText, { breaks: true, gfm: true }) : parsedText;
        }

        const galleryHtml = images.length > 0 && window.DynamicGallery
            ? window.DynamicGallery.createGalleryHtml(images)
            : '';

        container.innerHTML = `${htmlContent}${galleryHtml}`;

        if (fmt && typeof fmt.bindMentionLinks === 'function') {
            fmt.bindMentionLinks(container);
        }

        if (window.DynamicGallery && typeof window.DynamicGallery.initSkeletonImages === 'function') {
            window.DynamicGallery.initSkeletonImages(container);
        }

        // Keyboard left/right navigation between adjacent dynamics
        document.addEventListener('keydown', (event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const active = document.activeElement;
            if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) {
                return;
            }
            if (document.querySelector('dialog[open]')) return;

            if (event.key === 'ArrowLeft') {
                const prevLink = document.querySelector('[data-pager-prev]');
                if (prevLink instanceof HTMLAnchorElement && prevLink.href) {
                    window.location.href = prevLink.href;
                }
            } else if (event.key === 'ArrowRight') {
                const nextLink = document.querySelector('[data-pager-next]');
                if (nextLink instanceof HTMLAnchorElement && nextLink.href) {
                    window.location.href = nextLink.href;
                }
            }
        });
    });
})();
