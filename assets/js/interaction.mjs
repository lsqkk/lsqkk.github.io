function selectTab(tab) {
    if (tab.matches('[hidden], :disabled, [aria-disabled="true"], [aria-selected="true"]')) return;

    const group = tab.parentElement;
    for (const button of group.querySelectorAll(':scope > button[role="tab"]')) {
        const selected = button === tab;
        button.setAttribute('aria-selected', String(selected));
        button.tabIndex = selected ? 0 : -1;
        const panel = document.getElementById(button.getAttribute('aria-controls'));
        if (panel) panel.hidden = !selected;
    }
    group.dispatchEvent(new CustomEvent('quark-tab-change', { detail: { tab: tab.dataset.tab } }));
}

document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const tab = event.target.closest('[data-tabs] > button[role="tab"]');
    if (tab instanceof HTMLButtonElement) selectTab(tab);
});

document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    if (!(event.target instanceof HTMLButtonElement)) return;
    const group = event.target.parentElement;
    const tabs = group?.hasAttribute('data-tabs');
    if (!tabs && !group?.matches('.segmented-control')) return;

    const state = tabs ? 'aria-selected' : 'aria-pressed';
    const buttons = [...group.querySelectorAll(`:scope > button[${state}]:not(:disabled, [aria-disabled="true"], [hidden])`)]
        .filter(button => button.getClientRects().length > 0);
    const current = buttons.indexOf(event.target);
    if (current < 0 || buttons.length < 2) return;

    const forward = getComputedStyle(group).direction === 'rtl' ? -1 : 1;
    const step = event.key === 'ArrowRight' ? forward : -forward;
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
        (current + buttons.length + step) % buttons.length;
    event.preventDefault();
    buttons[index].focus({ preventScroll: !tabs });
    if (buttons[index].getAttribute(state) !== 'true') buttons[index].click();
});
