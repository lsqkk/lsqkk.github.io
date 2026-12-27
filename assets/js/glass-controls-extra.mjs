/**
 * glass-controls-extra.mjs
 * 站点产品化体验增强：
 * 1. QuarkToast —— 非阻塞浮层玻璃轻提示栈（success / info / warn / error）
 * 2. glass-range —— 全站 <input type="range"> 实时进度填充 (--range-progress)
 */

const TOAST_ICONS = {
    success: '✓',
    info: 'i',
    warn: '!',
    error: '×',
};

let toastStack = null;

function ensureToastStack() {
    if (toastStack?.isConnected) return toastStack;
    toastStack = document.createElement('div');
    toastStack.id = 'quark-toast-stack';
    toastStack.className = 'glass-toast-stack';
    toastStack.setAttribute('aria-live', 'polite');
    toastStack.setAttribute('aria-relevant', 'additions removals');
    toastStack.setAttribute('popover', 'manual');
    document.body.appendChild(toastStack);
    return toastStack;
}

function showToast(message, type = 'info', duration = 2800) {
    if (!document.body) return null;
    const text = String(message ?? '').trim();
    if (!text) return null;
    const stack = ensureToastStack();
    try {
        if (!stack.matches(':popover-open')) stack.showPopover();
    } catch {}

    const toast = document.createElement('div');
    toast.className = `glass-toast glass-surface glass-popover is-${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.style.setProperty('--toast-duration', `${duration}ms`);

    const icon = document.createElement('span');
    icon.className = 'glass-toast-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = TOAST_ICONS[type] || TOAST_ICONS.info;

    const body = document.createElement('span');
    body.className = 'glass-toast-text';
    body.textContent = text;

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'glass-toast-close';
    close.setAttribute('aria-label', '关闭提示');
    close.textContent = '×';

    toast.append(icon, body, close);
    stack.appendChild(toast);

    // Cap visible stack at 4 toasts
    while (stack.children.length > 4) {
        stack.firstElementChild?.remove();
    }

    let timer = null;
    let remaining = duration;
    let startedAt = Date.now();
    let dismissed = false;

    const dismiss = () => {
        if (dismissed) return;
        dismissed = true;
        clearTimeout(timer);
        toast.classList.add('is-leaving');
        setTimeout(() => {
            toast.remove();
            if (!stack.children.length) {
                try {
                    if (stack.matches(':popover-open')) stack.hidePopover();
                } catch {}
            }
        }, 180);
    };

    const startTimer = () => {
        if (duration <= 0) return;
        startedAt = Date.now();
        toast.classList.remove('is-paused');
        timer = setTimeout(dismiss, remaining);
    };

    const pauseTimer = () => {
        if (duration <= 0) return;
        clearTimeout(timer);
        remaining = Math.max(400, remaining - (Date.now() - startedAt));
        toast.classList.add('is-paused');
    };

    close.addEventListener('click', dismiss);
    toast.addEventListener('pointerenter', pauseTimer);
    toast.addEventListener('pointerleave', startTimer);

    requestAnimationFrame(() => toast.classList.add('is-visible'));
    startTimer();
    return { dismiss };
}

window.QuarkToast = {
    show: showToast,
    success: (msg, ms) => showToast(msg, 'success', ms),
    info: (msg, ms) => showToast(msg, 'info', ms),
    warn: (msg, ms) => showToast(msg, 'warn', ms),
    error: (msg, ms) => showToast(msg, 'error', ms ?? 4000),
};

// ── glass-range: live progress fill variable on every <input type="range"> ──
function updateRangeProgress(input) {
    if (!(input instanceof HTMLInputElement) || input.type !== 'range') return;
    const min = input.min === '' ? 0 : Number(input.min);
    const max = input.max === '' ? 100 : Number(input.max);
    const val = Number(input.value);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--range-progress', `${Math.max(0, Math.min(100, pct)).toFixed(2)}%`);
    input.dataset.glassRange = 'true';
}

function scanRanges(root = document) {
    if (!root || !root.querySelectorAll) return;
    if (root instanceof HTMLInputElement && root.type === 'range') {
        updateRangeProgress(root);
        return;
    }
    for (const input of root.querySelectorAll('input[type="range"]')) {
        updateRangeProgress(input);
    }
}

document.addEventListener('input', event => {
    if (event.target instanceof HTMLInputElement && event.target.type === 'range') {
        updateRangeProgress(event.target);
    }
}, { capture: true, passive: true });

document.addEventListener('change', event => {
    if (event.target instanceof HTMLInputElement && event.target.type === 'range') {
        updateRangeProgress(event.target);
    }
}, { capture: true, passive: true });

function init() {
    scanRanges(document);
    const mo = new MutationObserver(records => {
        for (const rec of records) {
            for (const node of rec.addedNodes) {
                if (node instanceof Element) scanRanges(node);
            }
        }
    });
    mo.observe(document.body, { childList: true, subtree: true });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
    init();
}
