/**
 * glass-tooltip.mjs
 * 轻量全局委托 Tooltip 模块（含 Shadow DOM 穿透与快捷键键帽徽章）：
 * - 自动接管带 title / data-tooltip 属性的可见元素（含 open Shadow DOM，如 QuarkBot）
 * - 悬停约 260ms 显示，键盘 :focus-visible 立即显示，移出/点击/滚动/Esc 立即隐藏
 * - 将原生 title 暂存至 data-quark-tooltip，杜绝浏览器原生黄框双重弹出
 * - 纯图标按钮缺少 aria-label 时自动补齐无障碍名称
 * - 自动识别 data-shortcut 或尾缀 (Ctrl/⌘+K) 并渲染为精致 <kbd> 键帽徽章
 * - 复用 surfaces.css 浮层玻璃材质，pointer-events: none，视口边界自动翻转
 */

const TOOLTIP_ATTR = 'data-quark-tooltip';
const HOVER_DELAY_MS = 260;

let tooltipEl = null;
let activeTarget = null;
let showTimer = null;

function ensureTooltipEl() {
    if (tooltipEl?.isConnected) return tooltipEl;
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'quark-glass-tooltip';
    tooltipEl.className = 'glass-tooltip glass-surface glass-popover';
    tooltipEl.setAttribute('role', 'tooltip');
    tooltipEl.setAttribute('popover', 'manual');
    tooltipEl.hidden = true;
    document.body.appendChild(tooltipEl);
    return tooltipEl;
}

function adoptTitleAttribute(el) {
    if (!(el instanceof Element)) return;
    if (el.tagName === 'IFRAME' || el.tagName === 'STYLE' || el.tagName === 'SCRIPT') return;
    const raw = el.getAttribute('title');
    if (raw === null) return;
    const text = raw.trim();
    el.removeAttribute('title');
    if (!text) return;
    el.setAttribute(TOOLTIP_ATTR, text);
    if (
        (el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'button') &&
        !el.hasAttribute('aria-label') &&
        !el.hasAttribute('aria-labelledby') &&
        !(el.textContent || '').trim()
    ) {
        el.setAttribute('aria-label', text);
    }
}

function adoptAllTitles(root = document) {
    if (!root || !root.querySelectorAll) return;
    if (root instanceof Element) {
        if (root.hasAttribute('title')) adoptTitleAttribute(root);
        if (root.shadowRoot) adoptAllTitles(root.shadowRoot);
    }
    for (const el of root.querySelectorAll('[title]')) {
        adoptTitleAttribute(el);
    }
    for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) adoptAllTitles(el.shadowRoot);
    }
}

function getTooltipData(el) {
    const raw = (el.getAttribute('data-tooltip') || el.getAttribute(TOOLTIP_ATTR) || '').trim();
    const explicitShortcut = (el.getAttribute('data-shortcut') || '').trim();
    if (explicitShortcut) return { text: raw, shortcut: explicitShortcut };
    // Auto-extract trailing shortcut hints like "搜索站内 (Ctrl/⌘+K)" or "关闭 (Esc)"
    const m = raw.match(/^(.*?)\s*[（(]((?:Ctrl|⌘|Alt|Shift|Esc|Enter|Space|Tab)[^)）]{0,18})[)）]\s*$/i);
    if (m && m[1].trim()) {
        return { text: m[1].trim(), shortcut: m[2].trim() };
    }
    return { text: raw, shortcut: '' };
}

function findTooltipTargetFromEvent(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const node of path) {
        if (!(node instanceof Element)) continue;
        if (node.hasAttribute('title')) adoptTitleAttribute(node);
        if (node.hasAttribute('data-tooltip') || node.hasAttribute(TOOLTIP_ATTR)) {
            const data = getTooltipData(node);
            if (data.text) return node;
        }
    }
    return null;
}

function positionTooltip(target, tip) {
    const rect = target.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 8;
    const margin = 8;

    const tipRect = tip.getBoundingClientRect();
    const spaceAbove = rect.top - gap - margin;
    const spaceBelow = vh - rect.bottom - gap - margin;
    const placeTop = spaceAbove >= tipRect.height || spaceAbove >= spaceBelow;

    let top = placeTop ? rect.top - gap - tipRect.height : rect.bottom + gap;
    top = Math.max(margin, Math.min(vh - margin - tipRect.height, top));

    let left = rect.left + rect.width / 2 - tipRect.width / 2;
    left = Math.max(margin, Math.min(vw - margin - tipRect.width, left));

    tip.style.top = `${Math.round(top)}px`;
    tip.style.left = `${Math.round(left)}px`;
    tip.dataset.placement = placeTop ? 'top' : 'bottom';
}

function renderTooltipContent(tip, { text, shortcut }) {
    tip.replaceChildren();
    const label = document.createElement('span');
    label.className = 'glass-tooltip-text';
    label.textContent = text;
    tip.appendChild(label);
    if (shortcut) {
        const kbd = document.createElement('kbd');
        kbd.className = 'glass-kbd glass-tooltip-kbd';
        kbd.textContent = shortcut;
        tip.appendChild(kbd);
    }
}

function showTooltip(target) {
    const data = getTooltipData(target);
    if (!data.text || !target.isConnected) return;
    const tip = ensureTooltipEl();
    activeTarget = target;
    renderTooltipContent(tip, data);
    tip.hidden = false;
    try {
        if (!tip.matches(':popover-open')) tip.showPopover();
    } catch {}
    positionTooltip(target, tip);
    tip.classList.add('is-visible');
}

function hideTooltip() {
    clearTimeout(showTimer);
    showTimer = null;
    activeTarget = null;
    if (!tooltipEl) return;
    tooltipEl.classList.remove('is-visible');
    try {
        if (tooltipEl.matches(':popover-open')) tooltipEl.hidePopover();
    } catch {}
    tooltipEl.hidden = true;
}

function init() {
    if (window.__quarkGlassTooltipInited) return;
    window.__quarkGlassTooltipInited = true;

    adoptAllTitles(document);

    const observer = new MutationObserver(records => {
        for (const rec of records) {
            if (rec.type === 'attributes' && rec.attributeName === 'title' && rec.target instanceof Element) {
                adoptTitleAttribute(rec.target);
            } else if (rec.type === 'childList') {
                for (const node of rec.addedNodes) {
                    if (node instanceof Element) adoptAllTitles(node);
                }
            }
        }
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['title'] });

    document.addEventListener('pointerover', event => {
        const target = findTooltipTargetFromEvent(event);
        if (!target) return;
        if (target === activeTarget) return;
        clearTimeout(showTimer);
        showTimer = setTimeout(() => showTooltip(target), HOVER_DELAY_MS);
    });

    document.addEventListener('pointerout', event => {
        const from = findTooltipTargetFromEvent(event);
        if (!from) return;
        const related = event.relatedTarget instanceof Element ? event.relatedTarget : null;
        if (related && from.contains(related)) return;
        hideTooltip();
    });

    document.addEventListener('focusin', event => {
        const target = findTooltipTargetFromEvent(event);
        if (!target) return;
        try {
            if (!target.matches(':focus-visible')) return;
        } catch {}
        clearTimeout(showTimer);
        showTooltip(target);
    });

    document.addEventListener('focusout', hideTooltip);
    document.addEventListener('pointerdown', hideTooltip, { passive: true });
    document.addEventListener('scroll', hideTooltip, { passive: true, capture: true });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && activeTarget) hideTooltip();
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
    init();
}
