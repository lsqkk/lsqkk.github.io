(() => {
    const fallback = '/assets/img/post-cover-fallback.jpg';

    document.addEventListener('error', ({ target }) => {
        if (!(target instanceof HTMLImageElement) || !target.matches('.post-cover, .post-hero-image')) return;
        if (target.getAttribute('src') !== fallback) {
            target.src = fallback;
            return;
        }
        target.closest('.post-cover-wrap')?.setAttribute('hidden', '');
        target.closest('.post-hero')?.classList.add('is-image-missing');
    }, true);
})();
