document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    if (!(event.target instanceof HTMLButtonElement)) return;
    const group = event.target.parentElement;
    if (!group?.matches('.segmented-control')) return;

    const buttons = [...group.querySelectorAll(':scope > button[aria-pressed]:not(:disabled, [aria-disabled="true"], [hidden])')]
        .filter(button => button.getClientRects().length > 0);
    const current = buttons.indexOf(event.target);
    if (current < 0 || buttons.length < 2) return;

    const forward = getComputedStyle(group).direction === 'rtl' ? -1 : 1;
    const step = event.key === 'ArrowRight' ? forward : -forward;
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
        (current + buttons.length + step) % buttons.length;
    event.preventDefault();
    buttons[index].focus({ preventScroll: true });
    if (buttons[index].getAttribute('aria-pressed') !== 'true') buttons[index].click();
});
