const surfaceSelector = 'dialog, [popover], .glass-popover:not([data-pocket-shelf]), .back-to-top, [data-glass-surface]';
const overlayPositions = new Set(['absolute', 'fixed', 'sticky']);
const allowed = matchMedia('(forced-colors: none) and (prefers-reduced-motion: no-preference) and (prefers-reduced-transparency: no-preference) and (prefers-contrast: no-preference)');
const surfaces = new Map();
let engine;
let frame;

function isVisible(surface) {
    if (surface.closest('[hidden], [inert], dialog:not([open]), [popover]:not(:popover-open), [data-dropdown-closing]')) return false;
    const closedDetails = surface.closest('details:not([open])');
    if (closedDetails && surface.closest('summary')?.parentElement !== closedDetails) return false;
    if (!surface.getClientRects().length || surface.checkVisibility?.() === false) return false;
    const style = getComputedStyle(surface);
    return style.visibility === 'visible' &&
        (surface.dataset.glassSurface !== 'positioned' || overlayPositions.has(style.position));
}

async function enableRefraction(surface, state) {
    engine ??= import('../vendor/xcyberpunkx0-liquid-glass.mjs').catch(() => {
        engine = undefined;
    });
    const library = await engine;
    if (library && surfaces.get(surface) === state && surface.isConnected) {
        state.glass = library.liquidGlass(surface, { scale: -0.8 * state.strength, passes: 1 });
    }
}

function refresh() {
    frame = undefined;
    const root = document.documentElement;
    const preferences = window.QuarkUserPreferences?.get();
    const enabled = preferences?.floatingGlassEnabled !== false && allowed.matches && root.dataset.motion !== 'reduce';
    const transparency = preferences?.floatingGlassTransparency ?? 38;
    const strength = transparency > 0 && CSS.supports('backdrop-filter', 'url(#filter)')
        ? preferences?.floatingGlassRefraction ?? 60
        : 0;
    const visible = enabled ? [...document.querySelectorAll(surfaceSelector)].filter(isVisible) : [];
    const open = new Set(visible);
    root.style.setProperty('--floating-glass-fill', `${100 - transparency}%`);

    for (const [surface, state] of surfaces) {
        if (open.has(surface) && state.strength === strength) continue;
        state.glass?.destroy();
        if (!open.has(surface)) surface.removeAttribute('data-floating-glass');
        surfaces.delete(surface);
    }
    for (const surface of visible) {
        if (surfaces.has(surface)) continue;
        const state = { strength };
        surfaces.set(surface, state);
        surface.setAttribute('data-floating-glass', '');
        if (strength) void enableRefraction(surface, state);
    }
}

function scheduleRefresh() {
    frame ??= requestAnimationFrame(refresh);
}

function containsSurface(node) {
    return node instanceof Element && (node.matches(surfaceSelector) || node.querySelector(surfaceSelector));
}

new MutationObserver((records) => {
    if (records.some((record) => {
        if (record.type === 'childList') return [...record.addedNodes, ...record.removedNodes].some(containsSurface);
        const { target, attributeName } = record;
        if (attributeName === 'style') return target.hasAttribute('data-glass-surface');
        return surfaces.has(target) || containsSurface(target);
    })) scheduleRefresh();
}).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'open', 'popover', 'hidden', 'inert', 'data-dropdown-closing', 'data-glass-surface', 'style']
});

document.addEventListener('toggle', (event) => {
    if (event.target.matches(surfaceSelector)) scheduleRefresh();
}, { capture: true });
window.addEventListener('quark-preferences-updated', scheduleRefresh);
window.addEventListener('resize', scheduleRefresh);
allowed.addEventListener('change', scheduleRefresh);
scheduleRefresh();
