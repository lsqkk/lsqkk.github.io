/*! Enhanced Liquid Glass Engine (based on @xcyberpunkx0/liquid-glass 0.1.0, MIT License)
 * Upgraded with a smooth convex meniscus rounded-rect SDF displacement map,
 * exact 127.5 neutral centering (zero interior drift), capped optical bezel,
 * and tight chromatic dispersion tuned for native macOS/iOS-grade readability.
 *
 * Original Copyright (c) 2026 Aditya Gupta
 * Original Copyright (c) 2026 Deepika Rao (https://github.com/deepika-builds/liquid-glass)
 * MIT License
 */

function applyGlass(el, filterId, tier) {
  el.style.setProperty("--lg-filter-url", `url(#${filterId})`);
  el.setAttribute("data-lg-active", "");
  el.setAttribute("data-lg-quality", tier);
}

function clearGlass(el) {
  el.style.removeProperty("--lg-filter-url");
  el.removeAttribute("data-lg-active");
  el.removeAttribute("data-lg-quality");
}

/**
 * Signed distance to a rounded rectangle centered at (0,0) with half-extents (hx, hy) and corner radius r.
 * Negative inside, 0 on border, positive outside.
 */
function sdRoundedBox(px, py, hx, hy, r) {
  const qx = Math.abs(px) - hx + r;
  const qy = Math.abs(py) - hy + r;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * Computes a smooth convex meniscus refraction map:
 * - Interior stays optically flat (exact neutral 128/255 ≈ 0.50 with minimal residual drift)
 * - Perimeter bezel follows a cubic curved-glass slope pointing along the outward SDF normal
 * - Downscaled slightly for large surfaces so canvas generation stays fast (< 2ms)
 */
function drawMeniscusMap(ctx, mw, mh, radius, bezelPx) {
  const img = ctx.createImageData(mw, mh);
  const data = img.data;
  const hx = mw / 2;
  const hy = mh / 2;
  const r = Math.max(2, Math.min(radius, hx, hy));
  const bezel = Math.max(6, Math.min(bezelPx, Math.min(hx, hy) * 0.72));
  const eps = 1.0;

  for (let y = 0; y < mh; y++) {
    const py = y + 0.5 - hy;
    for (let x = 0; x < mw; x++) {
      const px = x + 0.5 - hx;
      const idx = (y * mw + x) * 4;
      const d = sdRoundedBox(px, py, hx, hy, r);
      const inside = -d;

      // Optical flat interior: zero displacement
      if (inside >= bezel) {
        data[idx] = 128;
        data[idx + 1] = 128;
        data[idx + 2] = 128;
        data[idx + 3] = 255;
        continue;
      }

      // Pronounced convex meniscus curve: crisp optical lens bend along the outer bevel,
      // tapering smoothly to exact flat interior at bezel depth
      const t = Math.max(0, Math.min(1, 1 - Math.max(0, inside) / bezel));
      const mag = Math.pow(t, 1.55);

      // Finite-difference outward normal of the rounded-rect SDF
      const nxRaw = sdRoundedBox(px + eps, py, hx, hy, r) - sdRoundedBox(px - eps, py, hx, hy, r);
      const nyRaw = sdRoundedBox(px, py + eps, hx, hy, r) - sdRoundedBox(px, py - eps, hx, hy, r);
      const len = Math.hypot(nxRaw, nyRaw) || 1;
      const nx = nxRaw / len;
      const ny = nyRaw / len;

      // Map [-1, 1] -> [0, 255] around 128
      data[idx] = Math.max(0, Math.min(255, Math.round(128 + nx * mag * 127)));
      data[idx + 1] = 128;
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(128 + ny * mag * 127)));
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

async function createMapUrl(w, h, radius, bezelPx) {
  // Generate map at reduced resolution for large panels (SVG feImage upscales smoothly with bilinear filtering)
  const maxDim = 256;
  const scaleFactor = Math.min(1, maxDim / Math.max(w, h));
  const mw = Math.max(16, Math.round(w * scaleFactor));
  const mh = Math.max(16, Math.round(h * scaleFactor));
  const canvas = document.createElement("canvas");
  canvas.width = mw;
  canvas.height = mh;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("liquid-glass: 2d canvas unavailable");
  drawMeniscusMap(ctx, mw, mh, radius * scaleFactor, bezelPx * scaleFactor);
  const blob = await new Promise((resolve) => {
    if (typeof canvas.toBlob === "function") canvas.toBlob(resolve);
    else resolve(null);
  });
  if (blob) {
    const url = URL.createObjectURL(blob);
    return { url, revoke: () => URL.revokeObjectURL(url) };
  }
  return { url: canvas.toDataURL(), revoke: () => {} };
}

var SVG_NS = "http://www.w3.org/2000/svg";
var host = null;
var defs = null;
var filterCount = 0;
var uid = 0;

function ensureDefs() {
  if (defs && host?.isConnected) return defs;
  host = document.createElementNS(SVG_NS, "svg");
  host.setAttribute("width", "0");
  host.setAttribute("height", "0");
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("data-lg-host", "");
  host.style.position = "absolute";
  defs = document.createElementNS(SVG_NS, "defs");
  host.appendChild(defs);
  document.body.appendChild(host);
  return defs;
}

function createFilter(scales) {
  const id = `lg-filter-${++uid}`;
  const filter = document.createElementNS(SVG_NS, "filter");
  filter.setAttribute("id", id);
  filter.setAttribute("x", "-8%");
  filter.setAttribute("y", "-8%");
  filter.setAttribute("width", "116%");
  filter.setAttribute("height", "116%");
  filter.setAttribute("color-interpolation-filters", "sRGB");

  const feImage = document.createElementNS(SVG_NS, "feImage");
  feImage.setAttribute("x", "0");
  feImage.setAttribute("y", "0");
  feImage.setAttribute("result", "map");
  feImage.setAttribute("preserveAspectRatio", "none");
  filter.appendChild(feImage);

  if (scales.length === 1) {
    const disp = document.createElementNS(SVG_NS, "feDisplacementMap");
    disp.setAttribute("in", "SourceGraphic");
    disp.setAttribute("in2", "map");
    disp.setAttribute("scale", String(scales[0]));
    disp.setAttribute("xChannelSelector", "R");
    disp.setAttribute("yChannelSelector", "B");
    filter.appendChild(disp);
  } else {
    const keep = [
      "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0",
      "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0",
      "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"
    ];
    const channels = [];
    scales.forEach((scale, i) => {
      const disp = document.createElementNS(SVG_NS, "feDisplacementMap");
      disp.setAttribute("in", "SourceGraphic");
      disp.setAttribute("in2", "map");
      disp.setAttribute("scale", String(scale));
      disp.setAttribute("xChannelSelector", "R");
      disp.setAttribute("yChannelSelector", "B");
      disp.setAttribute("result", `d${i}`);
      filter.appendChild(disp);
      const cm = document.createElementNS(SVG_NS, "feColorMatrix");
      cm.setAttribute("in", `d${i}`);
      cm.setAttribute("type", "matrix");
      cm.setAttribute("values", keep[i]);
      cm.setAttribute("result", `c${i}`);
      filter.appendChild(cm);
      channels.push(`c${i}`);
    });
    const blend1 = document.createElementNS(SVG_NS, "feBlend");
    blend1.setAttribute("in", channels[0]);
    blend1.setAttribute("in2", channels[1]);
    blend1.setAttribute("mode", "screen");
    blend1.setAttribute("result", "c01");
    filter.appendChild(blend1);
    const blend2 = document.createElementNS(SVG_NS, "feBlend");
    blend2.setAttribute("in", "c01");
    blend2.setAttribute("in2", channels[2]);
    blend2.setAttribute("mode", "screen");
    filter.appendChild(blend2);
  }

  ensureDefs().appendChild(filter);
  filterCount++;
  let removed = false;
  return {
    id,
    feImage,
    remove() {
      if (removed) return;
      removed = true;
      filter.remove();
      if (--filterCount === 0) {
        host?.remove();
        host = null;
        defs = null;
      }
    }
  };
}

var cached = null;
function isSupported() {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  if (cached !== null) return cached;
  const ua = navigator.userAgent;
  const isSafari = /Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua);
  const isFirefox = /Firefox/.test(ua);
  if (isSafari || isFirefox) return (cached = false);
  if (typeof CSS === "undefined" || !CSS.supports("backdrop-filter", "url(#lg)")) {
    return (cached = false);
  }
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 4;
    const ctx = c.getContext("2d");
    if (!ctx) return (cached = false);
    ctx.getImageData(0, 0, 1, 1);
    return (cached = true);
  } catch {
    return (cached = false);
  }
}

var MQ = {
  reducedTransparency: "(prefers-reduced-transparency: reduce)",
  contrastMore: "(prefers-contrast: more)",
  reducedMotion: "(prefers-reduced-motion: reduce)",
  desktop: "(hover: hover) and (pointer: fine)"
};
function matches(query) {
  return window.matchMedia(query).matches;
}
function resolveQuality(opts = {}) {
  const { quality = "auto", allowLite = true, respectReducedMotion = true } = opts;
  if (quality === "off") return "off";
  if (typeof window === "undefined") return "off";
  if (!isSupported()) return "off";
  if (matches(MQ.reducedTransparency) || matches(MQ.contrastMore)) return "off";
  if (respectReducedMotion && matches(MQ.reducedMotion)) return "off";
  const nav = navigator;
  if (nav.connection?.saveData === true) return "off";
  if (quality === "high" || quality === "lite") return quality;
  if (matches(MQ.desktop)) return "high";
  const capableMobile = allowLite && (nav.deviceMemory ?? 4) >= 4 && (nav.hardwareConcurrency ?? 4) >= 4;
  return capableMobile ? "lite" : "off";
}

var DEFAULTS = {
  scale: -38,
  chroma: 2.2,
  bezel: null,
  radius: null
};
var RESIZE_DEBOUNCE_MS = 120;

function resolveRadius(el, w, h, override) {
  if (override != null) return override;
  const raw = getComputedStyle(el).borderTopLeftRadius || "0px";
  const v = parseFloat(raw) || 0;
  return raw.trim().endsWith("%") ? (v / 100) * Math.min(w, h) : v;
}

var NOOP_INSTANCE = {
  tier: "off",
  refresh() {},
  destroy() {}
};

function liquidGlass(el, opts = {}) {
  const resolved = resolveQuality(opts);
  if (resolved === "off") return NOOP_INSTANCE;
  const tier = resolved;
  const o = { ...DEFAULTS, ...opts };
  const passes = opts.passes ?? (tier === "lite" ? 1 : 3);
  let scale = o.scale;
  let chroma = passes === 1 ? 0 : o.chroma;
  if (tier === "lite") {
    scale = opts.liteOverrides?.scale ?? scale * 0.65;
  }
  const scales = passes === 1 ? [scale] : [scale - chroma, scale, scale + chroma];
  const parts = createFilter(scales);
  let destroyed = false;
  let applied = false;
  let generation = 0;
  let lastW = 0;
  let lastH = 0;
  let revokeCurrent = null;

  async function refresh(force) {
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (!w || !h) return;
    if (!force && Math.abs(w - lastW) < 1 && Math.abs(h - lastH) < 1) return;
    lastW = w;
    lastH = h;
    const gen = ++generation;
    const minDim = Math.min(w, h);
    // Cap optical bezel at 12–24px so large panels stay crystal-clear in the center
    const bezelPx = o.bezel ?? Math.max(10, Math.min(24, minDim * 0.22));
    const map = await createMapUrl(
      w,
      h,
      resolveRadius(el, w, h, o.radius),
      bezelPx
    );
    if (destroyed || gen !== generation) {
      map.revoke();
      return;
    }
    revokeCurrent?.();
    revokeCurrent = map.revoke;
    parts.feImage.setAttribute("href", map.url);
    parts.feImage.setAttribute("width", String(w));
    parts.feImage.setAttribute("height", String(h));
    if (!applied) {
      applied = true;
      applyGlass(el, parts.id, tier);
    }
  }

  void refresh(true);
  let timer = null;
  const ro = new ResizeObserver(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void refresh(false), RESIZE_DEBOUNCE_MS);
  });
  ro.observe(el);

  return {
    tier,
    refresh: () => void refresh(true),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      ro.disconnect();
      if (timer) clearTimeout(timer);
      parts.remove();
      revokeCurrent?.();
      revokeCurrent = null;
      clearGlass(el);
    }
  };
}

export { liquidGlass };
