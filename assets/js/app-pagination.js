(() => {
    const transitions = new WeakMap();
    const systemMotion = matchMedia('(prefers-reduced-motion: reduce)');

    function showPage(panel, direction) {
        if (!panel) return;
        transitions.get(panel)?.cancel();
        if (systemMotion.matches || document.documentElement.dataset.motion === 'reduce' ||
            document.body.classList.contains('reduce-motion')) return;

        const rtl = getComputedStyle(panel).direction === 'rtl';
        const offset = direction * (rtl ? -12 : 12);
        const animation = panel.animate([
            { opacity: .55, translate: `${offset}px 0` },
            { opacity: 1, translate: 'none' },
        ], { duration: 220, easing: 'cubic-bezier(.16, 1, .3, 1)' });
        transitions.set(panel, animation);
    }

    function render(container, { current, total, pageSize, onChange, panel }) {
        const pages = Math.ceil(total / pageSize);
        container.hidden = pages < 2;
        container.replaceChildren();
        if (container.hidden) return;

        const range = document.createElement('span');
        range.className = 'app-pagination-range';
        range.textContent = `${(current - 1) * pageSize + 1}–${Math.min(current * pageSize, total)} / ${total} 条`;

        const controls = document.createElement('div');
        controls.className = 'app-pagination-controls';
        const select = document.createElement('select');
        select.setAttribute('aria-label', '跳转页码');
        for (let page = 1; page <= pages; page++) {
            select.add(new Option(`第 ${page} / ${pages} 页`, String(page), false, page === current));
        }
        const change = page => {
            if (page === current) return;
            onChange(page);
            showPage(panel, Math.sign(page - current));
        };
        select.addEventListener('change', () => change(Number(select.value)));
        const step = (text, label, target) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = text;
            button.setAttribute('aria-label', label);
            button.disabled = target < 1 || target > pages;
            button.addEventListener('click', () => change(target));
            return button;
        };
        controls.append(step('‹', '上一页', current - 1), select, step('›', '下一页', current + 1));
        container.append(range, controls);
    }
    window.QuarkPagination = { render };
})();
