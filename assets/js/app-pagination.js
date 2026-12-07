(() => {
    function render(container, { current, total, pageSize, onChange }) {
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
            if (page !== current) onChange(page);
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
