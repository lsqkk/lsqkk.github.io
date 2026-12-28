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

function classifySurfaceSize(surface) {
    const rect = surface.getBoundingClientRect();
    const area = rect.width * rect.height;
    if (area >= 65000 || rect.height >= 260) return 'panel';
    if (area >= 12000 || rect.width >= 240) return 'sheet';
    return 'chip';
}

async function enableRefraction(surface, state) {
    engine ??= import('../vendor/xcyberpunkx0-liquid-glass.mjs').catch(() => {
        engine = undefined;
    });
    const library = await engine;
    if (library && surfaces.get(surface) === state && surface.isConnected) {
        const size = state.size || 'sheet';
        const isLarge = size === 'panel';
        // Subtle meniscus refraction: tighter on large panels so content stays razor sharp,
        // richer curved-edge optics + gentle chromatic dispersion on desktop GPUs.
        const scale = isLarge ? -0.52 * state.strength : -0.68 * state.strength;
        const passes = state.strength >= 25 ? (isLarge ? 3 : 1) : 1;
        state.glass = library.liquidGlass(surface, {
            scale,
            passes,
            chroma: isLarge ? 1.8 : 0,
            bezel: isLarge ? 22 : undefined,
        });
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
        if (!open.has(surface)) {
            surface.removeAttribute('data-floating-glass');
            surface.removeAttribute('data-floating-glass-size');
        }
        surfaces.delete(surface);
    }
    for (const surface of visible) {
        if (surfaces.has(surface)) continue;
        const size = classifySurfaceSize(surface);
        const state = { strength, size };
        surfaces.set(surface, state);
        surface.setAttribute('data-floating-glass', '');
        surface.setAttribute('data-floating-glass-size', size);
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
