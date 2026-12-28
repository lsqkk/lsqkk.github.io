#!/usr/bin/env node
/**
 * 一键 UI 规范自动化审查脚本（Playwright 计算样式与结构检查）
 *
 * 将 src/docs/UI/ 中的文字准则转为可执行的断言与诊断报告，无需截图即可定位问题。
 *
 * 用法示例：
 *   npm run audit:ui
 *   node scripts/audit-ui.mjs --group=all --json=test-results/ui-audit/report.json
 *   node scripts/audit-ui.mjs --routes=/,/tool/,/posts/ --viewports=1440,390 --themes=light,dark
 *   node scripts/audit-ui.mjs --static-only
 *   node scripts/audit-ui.mjs --strict
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { THRESHOLDS, ROUTE_GROUPS, ALLOWLIST } from './ui-audit.config.mjs';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const DIST_DIR = path.join(ROOT, 'dist');

function parseArgs(argv) {
  const opts = {
    group: 'core',
    routes: null,
    viewports: [1440, 390],
    themes: ['light', 'dark'],
    baseUrl: process.env.BASE_URL || null,
    json: null,
    strict: false,
    staticCss: true,
    staticOnly: false,
    maxPerRule: 6,
    quiet: false,
  };
  for (const arg of argv.slice(2)) {
    if (arg === '--strict') opts.strict = true;
    else if (arg === '--static-only') opts.staticOnly = true;
    else if (arg === '--no-static') opts.staticCss = false;
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg.startsWith('--group=')) opts.group = arg.slice(8);
    else if (arg.startsWith('--routes=')) opts.routes = arg.slice(9).split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg.startsWith('--viewports=')) opts.viewports = arg.slice(12).split(',').map(Number).filter((n) => Number.isFinite(n) && n > 0);
    else if (arg.startsWith('--themes=')) opts.themes = arg.slice(9).split(',').map((s) => s.trim()).filter((s) => s === 'light' || s === 'dark');
    else if (arg.startsWith('--base-url=')) opts.baseUrl = arg.slice(11);
    else if (arg.startsWith('--json=')) opts.json = path.resolve(ROOT, arg.slice(7));
    else if (arg.startsWith('--max-per-rule=')) opts.maxPerRule = Math.max(1, Number(arg.slice(15)) || 6);
  }
  return opts;
}

function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    const globalRoot = execFileSync(
      process.platform === 'win32' ? 'npm.cmd' : 'npm',
      ['root', '-g'],
      { encoding: 'utf8', shell: process.platform === 'win32' }
    ).trim();
    return createRequire(path.join(globalRoot, 'package.json'))('playwright');
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function startStaticServer(dir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname;
      try {
        pathname = decodeURIComponent(reqUrl.pathname);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      if (pathname.includes('..')) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const candidates = [
        path.join(dir, pathname),
        path.join(dir, pathname, 'index.html'),
        pathname.endsWith('/') ? path.join(dir, pathname.slice(0, -1) + '.html') : path.join(dir, pathname + '.html'),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const ext = path.extname(candidate).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
          fs.createReadStream(candidate).pipe(res);
          return;
        }
      }
      const notFound = path.join(dir, '404.html');
      if (fs.existsSync(notFound)) {
        res.writeHead(404, { 'Content-Type': MIME['.html'] });
        fs.createReadStream(notFound).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not Found');
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function isAllowed(issue) {
  return ALLOWLIST.some((entry) => {
    if (entry.rule && entry.rule !== issue.rule) return false;
    if (entry.route) {
      if (typeof entry.route === 'string' && entry.route !== issue.route) return false;
      if (entry.route instanceof RegExp && !entry.route.test(issue.route)) return false;
    }
    if (entry.selector && (!issue.selector || !entry.selector.test(issue.selector))) return false;
    return true;
  });
}

function walkCssFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkCssFiles(full, out);
    else if (entry.name.endsWith('.css') && !entry.name.endsWith('.min.css')) out.push(full);
  }
  return out;
}

function walkScriptFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'vendor' || entry.name === 'node_modules') continue;
      walkScriptFiles(full, out);
    } else if (/\.(js|mjs|ts|astro)$/i.test(entry.name) && !entry.name.endsWith('.min.js') && entry.name !== 'app-dialog.js') {
      out.push(full);
    }
  }
  return out;
}

function runStaticJsAudit() {
  const issues = [];
  const files = [
    ...walkScriptFiles(path.join(ROOT, 'assets/js')),
    ...walkScriptFiles(path.join(ROOT, 'assets/pages')),
    ...walkScriptFiles(path.join(ROOT, 'src')),
  ];
  const dialogRe = /(?<![.\w])(?:alert|confirm|prompt)\s*\(|window\.(?:alert|confirm|prompt)\s*\(/;
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
      if (trimmed.includes('QuarkDialog.')) continue;
      if (dialogRe.test(line)) {
        issues.push({
          source: 'static-js',
          route: rel,
          rule: 'no-native-dialog',
          severity: 'error',
          selector: `${rel}:${i + 1}`,
          message: '禁止使用浏览器原生 alert/confirm/prompt，请改用 QuarkDialog',
          snippet: trimmed.slice(0, 140),
        });
      }
    }
  }
  return issues;
}

function runStaticCssAudit() {
  const issues = [];
  const files = [
    ...walkCssFiles(path.join(ROOT, 'assets/css')),
    ...walkCssFiles(path.join(ROOT, 'assets/pages')),
  ];
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('//')) continue;

      // 1. Large hardcoded border-radius (>= 14px)
      const radMatches = [...line.matchAll(/border-radius\s*:\s*([^;}{]+)/gi)];
      for (const m of radMatches) {
        const vals = [...m[1].matchAll(/(\d+(?:\.\d+)?)px/g)].map((x) => Number(x[1])).filter((v) => v < 100);
        const maxVal = Math.max(0, ...vals);
        if (maxVal >= THRESHOLDS.maxRadiusError) {
          issues.push({
            source: 'static-css',
            route: rel,
            rule: 'css-large-radius',
            severity: 'error',
            selector: `${rel}:${i + 1}`,
            message: `圆角值 ${maxVal}px 过大（规范 2–10px，建议用 var(--radius-xl) / var(--radius-lg)）`,
            snippet: trimmed.slice(0, 140),
          });
        } else if (maxVal > THRESHOLDS.maxRadiusWarn) {
          issues.push({
            source: 'static-css',
            route: rel,
            rule: 'css-large-radius',
            severity: 'warn',
            selector: `${rel}:${i + 1}`,
            message: `圆角值 ${maxVal}px 偏大（建议收敛至 var(--radius-xl) = 10px 或 12px 以内）`,
            snippet: trimmed.slice(0, 140),
          });
        }
      }

      // 2. Side accent bar (border-left/right >= 3px)
      if (/border-(?:left|right)\s*:\s*([3-9]|\d{2,})px\s+solid/i.test(line)) {
        issues.push({
          source: 'static-css',
          route: rel,
          rule: 'css-side-accent-bar',
          severity: 'warn',
          selector: `${rel}:${i + 1}`,
          message: '检测到单侧加粗实线边框，圆角容器禁用单侧彩条（建议用浅底或完整细描边）',
          snippet: trimmed.slice(0, 140),
        });
      }

      // 3. transition: all
      if (/transition\s*:\s*all\b/i.test(line)) {
        issues.push({
          source: 'static-css',
          route: rel,
          rule: 'css-transition-all',
          severity: 'warn',
          selector: `${rel}:${i + 1}`,
          message: '避免使用 transition: all，应显式列出需要过渡的属性',
          snippet: trimmed.slice(0, 140),
        });
      }

      // 4. Rogue backdrop-filter outside surfaces.css
      if (rel !== 'assets/css/surfaces.css' && /backdrop-filter\s*:\s*blur\s*\(/i.test(line)) {
        issues.push({
          source: 'static-css',
          route: rel,
          rule: 'css-rogue-backdrop-filter',
          severity: 'warn',
          selector: `${rel}:${i + 1}`,
          message: '浮层玻璃应统一收口至 assets/css/surfaces.css 与 floating-glass.js',
          snippet: trimmed.slice(0, 140),
        });
      }

      // 5. Overly thick focus outline (>= 3px solid)
      if (/:focus-visible\b/i.test(line) && /outline\s*:\s*([3-9]|\d{2,})px\s+solid/i.test(line)) {
        issues.push({
          source: 'static-css',
          route: rel,
          rule: 'focus-ring-quality',
          severity: 'warn',
          selector: `${rel}:${i + 1}`,
          message: '焦点环过粗（≥3px 实线），建议收敛为 2px 柔和描边 + outline-offset: 2px',
          snippet: trimmed.slice(0, 140),
        });
      }

      // 6. Decorative infinite pulse/ping/blink animations (deslop-ui)
      if (/animation(?:-name)?\s*:[^;]*(?:\bpulse\b|\bping\b|\bblink\b)[^;]*\binfinite\b/i.test(line) && !/quark-bot-blink/i.test(line)) {
        issues.push({
          source: 'static-css',
          route: rel,
          rule: 'css-pulsing-dot',
          severity: 'warn',
          selector: `${rel}:${i + 1}`,
          message: '避免装饰性无限脉冲/闪烁动画（如 pulsing dot）',
          snippet: trimmed.slice(0, 140),
        });
      }

      // 7. Font-weight shift on hover (layout shift risk)
      if (/:hover\b[^{]*\{[^}]*font-weight\s*:/i.test(line)) {
        issues.push({
          source: 'static-css',
          route: rel,
          rule: 'css-hover-weight-shift',
          severity: 'warn',
          selector: `${rel}:${i + 1}`,
          message: '悬停切换 font-weight 会导致宽度抖动，建议改用颜色/底色或描边',
          snippet: trimmed.slice(0, 140),
        });
      }
    }
  }
  return issues;
}

/**
 * 在浏览器页面内执行的 DOM 与计算样式审查逻辑
 */
function evaluatePageInBrowser({ thresholds, theme }) {
  const issues = [];
  const push = (rule, severity, selector, message, value) => {
    issues.push({ rule, severity, selector, message, value });
  };

  function getSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    const tag = el.tagName.toLowerCase();
    if (el.id) return `${tag}#${el.id}`;
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).filter((c) => c && !c.startsWith('astro-')).slice(0, 2)
      : [];
    return cls.length ? `${tag}.${cls.join('.')}` : tag;
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest('[hidden], [inert], dialog:not([open]), [popover]:not(:popover-open)')) return false;
    const closedDetails = el.closest('details:not([open])');
    if (closedDetails && el.closest('summary')?.parentElement !== closedDetails) return false;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  function parseRgba(color) {
    if (!color || color === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    const m = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  }

  function luminance({ r, g, b }) {
    const ch = [r, g, b].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }

  function contrastRatio(c1, c2) {
    const l1 = luminance(c1);
    const l2 = luminance(c2);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
  }

  function effectiveBg(el) {
    let cur = el;
    const layers = [];
    while (cur && cur.nodeType === 1) {
      const bg = parseRgba(getComputedStyle(cur).backgroundColor);
      if (bg && bg.a > 0.02) {
        layers.push(bg);
        if (bg.a >= 0.99) break;
      }
      cur = cur.parentElement;
    }
    let base = theme === 'dark' ? { r: 15, g: 17, b: 21, a: 1 } : { r: 245, g: 246, b: 248, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) {
      const fg = layers[i];
      const a = fg.a;
      base = {
        r: Math.round(fg.r * a + base.r * (1 - a)),
        g: Math.round(fg.g * a + base.g * (1 - a)),
        b: Math.round(fg.b * a + base.b * (1 - a)),
        a: 1,
      };
    }
    return base;
  }

  function hasFourSideBorder(style) {
    const sides = [
      [style.borderTopWidth, style.borderTopStyle, style.borderTopColor],
      [style.borderRightWidth, style.borderRightStyle, style.borderRightColor],
      [style.borderBottomWidth, style.borderBottomStyle, style.borderBottomColor],
      [style.borderLeftWidth, style.borderLeftStyle, style.borderLeftColor],
    ];
    return sides.every(([w, s, c]) => {
      if (s === 'none' || s === 'hidden') return false;
      if (parseFloat(w) < 0.75) return false;
      const rgba = parseRgba(c);
      return !rgba || rgba.a > 0.05;
    });
  }

  function isFloatingOverlay(el, style) {
    if (el.matches('dialog, [popover], .glass-surface, .glass-bar, .glass-popover, [data-floating-glass], [data-glass-surface], .back-to-top, .header, .site-header, nav.header, .nav-dropdown, .quick-search, .quark-inbox')) {
      return true;
    }
    if (['fixed', 'sticky'].includes(style.position)) return true;
    if (style.position === 'absolute' && Number(style.zIndex) >= 10) return true;
    return false;
  }

  function parseRadiusPx(style) {
    return Math.max(
      parseFloat(style.borderTopLeftRadius) || 0,
      parseFloat(style.borderTopRightRadius) || 0,
      parseFloat(style.borderBottomRightRadius) || 0,
      parseFloat(style.borderBottomLeftRadius) || 0
    );
  }

  function isPillOrCircle(rect, radius) {
    const minDim = Math.min(rect.width, rect.height);
    const ratio = Math.max(rect.width, rect.height) / Math.max(1, minDim);
    // True circles (avatars, dials, orbits, orbs, icons) and pills
    if (ratio <= 1.35 && radius >= minDim * 0.4) return true;
    if (rect.height <= 44 && radius >= rect.height * 0.45) return true;
    return false;
  }

  // 1. Horizontal overflow
  const vw = window.innerWidth;
  const sw = document.documentElement.scrollWidth;
  if (sw > vw + 1) {
    const offenders = [];
    for (const el of document.querySelectorAll('body *')) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 2 && r.width < vw * 4) {
        const parentStyle = el.parentElement ? getComputedStyle(el.parentElement) : null;
        if (parentStyle && /(auto|scroll|hidden|clip)/.test(parentStyle.overflowX)) continue;
        offenders.push(`${getSelector(el)}(+${Math.round(r.right - vw)}px)`);
        if (offenders.length >= 3) break;
      }
    }
    push(
      'horizontal-overflow',
      'error',
      offenders[0] || 'documentElement',
      `页面横向溢出 +${Math.round(sw - vw)}px（scrollWidth=${sw}, innerWidth=${vw}）${offenders.length ? '，来源: ' + offenders.join(', ') : ''}`,
      `${sw - vw}px`
    );
  }

  // Precompute boxed container set for nesting checks
  const all = [...document.querySelectorAll('body *')];
  const boxedSet = new Set();
  const skipBoxTags = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'CODE', 'PRE', 'KBD', 'IMG', 'SVG', 'CANVAS', 'VIDEO', 'IFRAME', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'OPTION', 'SPAN', 'LABEL', 'SUMMARY']);

  for (const el of all) {
    if (skipBoxTags.has(el.tagName)) continue;
    if (!isVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 90 || rect.height < 42) continue;
    const style = getComputedStyle(el);
    if (!hasFourSideBorder(style)) continue;
    // Skip very thin tag-like chips/badges
    if (rect.height < 34) continue;
    boxedSet.add(el);
  }

  const seenNesting = new Set();
  const seenRadius = new Set();
  const seenConcentric = new Set();
  const seenContrast = new Set();
  const seenFont = new Set();
  const seenTinyFont = new Set();
  const seenTransition = new Set();

  for (const el of all) {
    if (!el || el.nodeType !== 1) continue;
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') continue;
    if (el.closest('svg, .katex, .mjx-container, pre code')) continue;

    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) continue;
    const sel = getSelector(el);

    // 2. Stuck at opacity: 0 for major headings/content
    if (parseFloat(style.opacity) === 0 && /^(H1|H2|MAIN|ARTICLE)$/.test(tag) && rect.height > 20) {
      push('opacity-zero-stuck', 'error', sel, `主要内容元素处于 opacity: 0，可能依赖未完成动画`, '0');
    }

    // 3. Box-in-box nesting depth
    if (boxedSet.has(el)) {
      let depth = 1;
      let parent = el.parentElement;
      const chain = [sel];
      while (parent && parent !== document.body) {
        if (boxedSet.has(parent)) {
          depth++;
          chain.unshift(getSelector(parent));
        }
        parent = parent.parentElement;
      }
      if (depth >= thresholds.boxNestingError && !seenNesting.has(chain.join(' > '))) {
        seenNesting.add(chain.join(' > '));
        push('no-box-in-box', 'error', chain.join(' > '), `四边描边容器嵌套 ${depth} 层（上限 2 层），存在框框套框框`, `${depth}层`);
      } else if (depth === thresholds.boxNestingWarn && !el.matches('dialog, .modal, .popup-content') && !seenNesting.has(chain.join(' > '))) {
        // Check if parent is also a card-like container (not just outer layout wrapper)
        const parentBox = chain[0];
        if (!/^(main|body|div\.catalog-rail)/i.test(parentBox)) {
          seenNesting.add(chain.join(' > '));
          push('no-box-in-box', 'warn', chain.join(' > '), `四边描边容器嵌套 ${depth} 层，建议内层改用留白/分隔线/--surface-soft`, `${depth}层`);
        }
      }
    }

    // 4. Max border-radius & concentric radius
    const radius = parseRadiusPx(style);
    if (radius > 0 && rect.width >= 80 && rect.height >= 48 && !isPillOrCircle(rect, radius) && !skipBoxTags.has(tag)) {
      if (radius >= thresholds.maxRadiusError && !seenRadius.has(sel)) {
        seenRadius.add(sel);
        push('max-border-radius', 'error', sel, `圆角 ${radius}px 过大（规范 2–10px，最大建议 12px）`, `${radius}px`);
      } else if (radius > thresholds.maxRadiusWarn && !seenRadius.has(sel)) {
        seenRadius.add(sel);
        push('max-border-radius', 'warn', sel, `圆角 ${radius}px 偏大（建议收敛至 --radius-xl = 10px）`, `${radius}px`);
      }
    }

    if (radius >= 6 && el.parentElement && el.parentElement !== document.body && !skipBoxTags.has(tag) && rect.width >= 60 && rect.height >= 36) {
      const ps = getComputedStyle(el.parentElement);
      const pr = parseRadiusPx(ps);
      const pad = Math.min(
        parseFloat(ps.paddingTop) || 0,
        parseFloat(ps.paddingLeft) || 0
      );
      if (pr >= 6 && (hasFourSideBorder(ps) || (parseRgba(ps.backgroundColor)?.a || 0) > 0.2)) {
        if (radius > pr + 1.5 && !seenConcentric.has(sel)) {
          seenConcentric.add(sel);
          push('concentric-radius', 'warn', `${getSelector(el.parentElement)} > ${sel}`, `内层圆角(${radius}px)大于外层圆角(${pr}px)`, `${radius}px > ${pr}px`);
        } else if (pad >= 8 && pr >= 10 && radius > Math.max(0, pr - pad) + 4 && !seenConcentric.has(sel)) {
          seenConcentric.add(sel);
          push('concentric-radius', 'warn', `${getSelector(el.parentElement)} > ${sel}`, `嵌套圆角未遵循同心几何：外层 ${pr}px - 内边距 ${Math.round(pad)}px，建议内层 ≤ ${Math.max(0, Math.round(pr - pad))}px（当前 ${radius}px）`, `${radius}px`);
        }
      }
    }

    // 5. Single-side colored accent bar on rounded container
    if (radius >= 4 && !['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(tag)) {
      const bl = parseFloat(style.borderLeftWidth) || 0;
      const br = parseFloat(style.borderRightWidth) || 0;
      const bt = parseFloat(style.borderTopWidth) || 0;
      const bb = parseFloat(style.borderBottomWidth) || 0;
      if (bl >= 3 && style.borderLeftStyle === 'solid' && bt <= 1.5 && bb <= 1.5 && br <= 1.5) {
        push('no-side-accent-bar', 'error', sel, `圆角容器(${radius}px)存在左侧 ${bl}px 实线强调条，违反全站规范`, `${bl}px`);
      }
      if (br >= 3 && style.borderRightStyle === 'solid' && bt <= 1.5 && bb <= 1.5 && bl <= 1.5) {
        push('no-side-accent-bar', 'error', sel, `圆角容器(${radius}px)存在右侧 ${br}px 实线强调条，违反全站规范`, `${br}px`);
      }
    }

    // 6. Glass layer discipline
    const bf = style.backdropFilter || style.webkitBackdropFilter || '';
    if (bf && bf !== 'none' && /blur\s*\(/i.test(bf) && !isFloatingOverlay(el, style)) {
      push('glass-layer-discipline', 'error', sel, `非浮层内容元素使用了 backdrop-filter: ${bf}（玻璃材质仅限浮层）`, bf);
    }

    // 7. Heavy drop shadow on static content
    const bs = style.boxShadow;
    if (bs && bs !== 'none' && !isFloatingOverlay(el, style) && rect.width >= 80 && rect.height >= 40) {
      const shadowParts = bs.split(/,(?![^(]*\))/);
      for (const sp of shadowParts) {
        const colorM = sp.match(/rgba?\([^)]+\)/i);
        const rgba = colorM ? parseRgba(colorM[0]) : null;
        const lengths = sp.replace(/rgba?\([^)]+\)/gi, '').replace(/inset/gi, '').trim().split(/\s+/).map(parseFloat).filter(Number.isFinite);
        const blur = lengths[2] || 0;
        const alpha = rgba ? rgba.a : 0;
        if ((blur >= thresholds.heavyShadowBlur && alpha >= 0.1) || alpha >= thresholds.heavyShadowAlpha) {
          push('heavy-shadow', 'warn', sel, `静态内容元素阴影偏重（blur=${blur}px, alpha=${alpha.toFixed(2)}），建议弱化或改用 1px 描边`, bs.slice(0, 80));
          break;
        }
      }
    }

    // 8. Dark mode white leak (exclude intentional inverted primary buttons & media)
    if (theme === 'dark' && rect.width >= 120 && rect.height >= 44 && !['IMG', 'CANVAS', 'VIDEO', 'IFRAME', 'BUTTON', 'A'].includes(tag)) {
      const bg = parseRgba(style.backgroundColor);
      if (bg && bg.a >= 0.85 && luminance(bg) > 0.72) {
        push('dark-mode-white-leak', 'error', sel, `深色模式下存在大面积亮白背景 rgb(${bg.r},${bg.g},${bg.b})`, style.backgroundColor);
      }
    }

    // 9. Text contrast (WCAG AA heuristic; skip text layered over background-image/gradient/transparent fill)
    const directText = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim().length > 0).map((n) => n.textContent.trim()).join(' ');
    const hasBgImage = (style.backgroundImage && style.backgroundImage !== 'none')
      || (style.webkitBackgroundClip === 'text' || style.backgroundClip === 'text');
    let hasAncestorBgImage = false;
    for (let anc = el.parentElement, steps = 0; anc && steps < 4; anc = anc.parentElement, steps++) {
      const as = getComputedStyle(anc);
      if (as.backgroundImage && as.backgroundImage !== 'none') {
        const abg = parseRgba(as.backgroundColor);
        if (!abg || abg.a < 0.85) { hasAncestorBgImage = true; break; }
      }
    }
    if (directText && rect.width >= 10 && rect.height >= 10 && !hasBgImage && !hasAncestorBgImage && !el.closest('button[disabled], input[disabled], .disabled, [aria-disabled="true"]')) {
      const fg = parseRgba(style.color);
      const bg = effectiveBg(el);
      if (fg && bg && fg.a > 0.25) {
        const effFg = fg.a < 0.99 ? {
          r: Math.round(fg.r * fg.a + bg.r * (1 - fg.a)),
          g: Math.round(fg.g * fg.a + bg.g * (1 - fg.a)),
          b: Math.round(fg.b * fg.a + bg.b * (1 - fg.a)),
          a: 1,
        } : fg;
        const ratio = contrastRatio(effFg, bg);
        const fontSize = parseFloat(style.fontSize) || 14;
        const fontWeight = parseInt(style.fontWeight, 10) || 400;
        const isLarge = fontSize >= 24 || (fontSize >= 18.67 && fontWeight >= 700);
        const warnThreshold = isLarge ? thresholds.contrastLargeWarn : thresholds.contrastNormalWarn;
        if (ratio < warnThreshold && !seenContrast.has(sel)) {
          seenContrast.add(sel);
          const sev = ratio < thresholds.contrastError ? 'error' : 'warn';
          push(
            'low-contrast',
            sev,
            sel,
            `文本对比度 ${ratio.toFixed(2)}:1（建议 ≥ ${warnThreshold}:1）文字="${directText.slice(0, 24)}"`,
            `${ratio.toFixed(2)}:1`
          );
        }
      }

      // 10. Tiny font
      const fontSize = parseFloat(style.fontSize) || 14;
      if (fontSize < thresholds.minFontSize && !['SUP', 'SUB', 'KBD', 'SMALL'].includes(tag) && !seenTinyFont.has(sel)) {
        seenTinyFont.add(sel);
        push('tiny-font', 'warn', sel, `字号 ${fontSize}px 过小（建议 ≥ ${thresholds.minFontSize}px）文字="${directText.slice(0, 20)}"`, `${fontSize}px`);
      }
    }

    // 11. Form font inheritance (allow intentional --interface-font / Inter or monospace)
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) {
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (!['hidden', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'button'].includes(type)) {
        const bodyFont = getComputedStyle(document.body).fontFamily.split(',')[0].replace(/['"]/g, '').trim().toLowerCase();
        const inputFont = style.fontFamily.split(',')[0].replace(/['"]/g, '').trim().toLowerCase();
        const isAllowedUiFont = /mono|consolas|courier|fira code|jetbrains|inter|xwwk|lxgw/i.test(style.fontFamily);
        if (inputFont && bodyFont && inputFont !== bodyFont && !isAllowedUiFont && !seenFont.has(sel)) {
          seenFont.add(sel);
          push('form-font-inherit', 'warn', sel, `表单字体(${inputFont})未继承站点字体(${bodyFont})`, inputFont);
        }
      }
    }

    // 12. Accessible button name
    if ((tag === 'BUTTON' || el.getAttribute('role') === 'button') && isVisible(el)) {
      const hasLabel = (el.getAttribute('aria-label') || '').trim().length > 0
        || (el.getAttribute('aria-labelledby') || '').trim().length > 0
        || (el.getAttribute('title') || '').trim().length > 0
        || (el.textContent || '').trim().length > 0;
      if (!hasLabel) {
        push('a11y-button-name', 'error', sel, '可见按钮缺少文字、aria-label 或 title', '');
      }
    }

    // 13. Accessible img alt
    if (tag === 'IMG' && !el.hasAttribute('alt')) {
      push('a11y-img-alt', 'warn', sel, `图片缺少 alt 属性（装饰图请写 alt=""）src=${(el.getAttribute('src') || '').slice(0, 48)}`, '');
    }

    // 14. transition: all (only when transition-duration > 0.001s to avoid reduced-motion 1e-5s UA noise)
    const transDur = parseFloat(style.transitionDuration) || 0;
    if (style.transitionProperty === 'all' && transDur > 0.001 && !seenTransition.has(sel) && seenTransition.size < 3) {
      seenTransition.add(sel);
      push('transition-all', 'warn', sel, `计算样式为 transition: all ${style.transitionDuration}，建议改为具体属性`, style.transitionDuration);
    }

    // 15. Native unenhanced <select>
    if (tag === 'SELECT' && isVisible(el) && !el.hasAttribute('data-glass-select-enhanced') && !el.hasAttribute('data-native-select') && !el.closest('[data-native-select]') && !el.hasAttribute('aria-hidden') && style.opacity !== '0' && style.pointerEvents !== 'none' && !el.multiple && !(el.size > 1)) {
      push('no-native-select', 'warn', sel, '可见原生 <select> 未接入 glass-select 浮层增强（或标注 data-native-select）', el.name || el.id || '');
    }

    // 16. Native title tooltip attribute on visible elements
    if (el.hasAttribute('title') && (el.getAttribute('title') || '').trim().length > 0 && !['IFRAME', 'STYLE', 'SCRIPT'].includes(tag) && isVisible(el)) {
      push('no-native-title-tooltip', 'warn', sel, `元素仍依赖原生 title="${el.getAttribute('title').trim().slice(0, 24)}"，应由 glass-tooltip 接管`, el.getAttribute('title').trim());
    }

    // 17. Top-layer cursor safety when custom cursor mode is enabled
    if (document.getElementById('cursor-hide-style') && el.matches('dialog[open], [popover]:popover-open') && style.cursor === 'none') {
      push('cursor-top-layer-safe', 'error', sel, '启用自定义光标时 top-layer 弹窗/浮层 cursor 为 none，用户将丢失指针', 'none');
    }

    // 18. Popover clipping outside viewport
    if (el.matches('[popover]:popover-open, .glass-popover.is-visible, .glass-select-menu:popover-open')) {
      if (rect.right > vw + 2 || rect.left < -2 || rect.bottom > window.innerHeight + 2 || rect.top < -2) {
        push('popover-clipping', 'warn', sel, `浮层超出视口边界（left=${Math.round(rect.left)}, top=${Math.round(rect.top)}, right=${Math.round(rect.right)}, bottom=${Math.round(rect.bottom)}）`, `${vw}x${window.innerHeight}`);
      }
    }

    // 19. Mobile touch target check (compact viewports <= 420px)
    if (vw <= 420 && (tag === 'BUTTON' || el.getAttribute('role') === 'button') && isVisible(el)) {
      if (rect.height > 0 && rect.height < 30 && rect.width > 0 && rect.width < 160 && !el.closest('pre, code, .katex, p')) {
        push('touch-target', 'warn', sel, `小屏触控按钮高度仅 ${Math.round(rect.height)}px（建议 ≥ 32px，理想 40-44px）`, `${Math.round(rect.height)}px`);
      }
    }

    // 20. Chunky range slider track guard (prevents min-height leakage onto <input type="range">)
    if (tag === 'INPUT' && (el.getAttribute('type') || '').toLowerCase() === 'range' && isVisible(el)) {
      const h = rect.height;
      if (h > 28) {
        push('glass-range-proportion', 'warn', sel, `滑块轨道高度 ${Math.round(h)}px 过厚（可能是 min-height 泄漏导致视觉扁平臃肿，建议 ≤ 24px）`, `${Math.round(h)}px`);
      }
    }

    // 21. Deslop: Emoji used as UI/navigation icon
    if (/^(BUTTON|A|H1|H2)$/.test(tag) && isVisible(el) && !el.closest('article, .post-content, .dynamic-content, .message-content')) {
      const directEmoji = directText.match(/\p{Extended_Pictographic}/u);
      if (directEmoji && /^(HEADER|NAV)$/.test(el.closest('header, nav')?.tagName || '')) {
        push('no-emoji-ui-icon', 'warn', sel, `导航/标题按钮含 Emoji 图标 "${directEmoji[0]}"，请改用统一 SVG 图标`, directEmoji[0]);
      }
    }

    // 22. Deslop: Sparkle icons
    if (el.matches('i.fa-sparkles, i.fa-wand-magic-sparkles, svg[class*="sparkle" i], [data-icon*="sparkle" i]')) {
      push('no-sparkle-icon', 'warn', sel, '避免使用 sparkle 装饰性星标图标，请选择匹配语义的图标', '');
    }

    // 23. Deslop: Decorative ¶ / § or separator joins (· / |) in headings/meta
    if (/^(H1|H2|H3|H4)$/.test(tag) && isVisible(el) && !el.closest('article, .post-content')) {
      if (/[¶§]/.test(directText)) {
        push('no-decorative-symbol', 'warn', sel, `标题含装饰性符号 "${directText.match(/[¶§]/)[0]}"`, directText.slice(0, 24));
      }
      if (/\s[·|]\s/.test(directText)) {
        push('no-separator-join', 'warn', sel, `标题使用分隔符拼接 "${directText.slice(0, 30)}"，建议改用排版层级或间距`, directText.slice(0, 30));
      }
    }
  }

  // 24. Deslop: Nested open modal dialogs
  const openModals = [...document.querySelectorAll('dialog[open]')].filter((d) => isVisible(d));
  if (openModals.length > 1) {
    push('no-nested-modal', 'error', openModals.map(getSelector).join(', '), `同时打开了 ${openModals.length} 个 dialog 弹窗，禁止模态框叠加嵌套`, `${openModals.length}`);
  }

  return issues;
}

function summarizeIssues(issues) {
  const byRule = new Map();
  const bySeverity = { error: 0, warn: 0, info: 0 };
  for (const issue of issues) {
    bySeverity[issue.severity] = (bySeverity[issue.severity] || 0) + 1;
    if (!byRule.has(issue.rule)) byRule.set(issue.rule, { error: 0, warn: 0, items: [] });
    const entry = byRule.get(issue.rule);
    entry[issue.severity] = (entry[issue.severity] || 0) + 1;
    entry.items.push(issue);
  }
  return { byRule, bySeverity };
}

async function main() {
  const opts = parseArgs(process.argv);
  const startTime = Date.now();
  const allIssues = [];
  let suppressedCount = 0;

  // Step 1: Static CSS & JS scan
  if (opts.staticCss) {
    const cssIssues = runStaticCssAudit();
    for (const issue of cssIssues) {
      if (isAllowed(issue)) suppressedCount++;
      else allIssues.push(issue);
    }
    const jsIssues = runStaticJsAudit();
    for (const issue of jsIssues) {
      if (isAllowed(issue)) suppressedCount++;
      else allIssues.push(issue);
    }
  }

  // Step 2: Runtime Playwright audit
  let routes = opts.routes || ROUTE_GROUPS[opts.group] || ROUTE_GROUPS.core;
  let serverObj = null;
  let baseUrl = opts.baseUrl;

  if (!opts.staticOnly) {
    if (!baseUrl) {
      if (!fs.existsSync(DIST_DIR)) {
        console.error('未找到 dist/ 目录。请先运行 npm run build，或通过 --base-url=... 指定运行中的站点地址。');
        process.exit(1);
      }
      serverObj = await startStaticServer(DIST_DIR);
      baseUrl = serverObj.url;
    }

    const playwright = loadPlaywright();
    const browser = await playwright.chromium.launch();

    try {
      for (const theme of opts.themes) {
        for (const width of opts.viewports) {
          const context = await browser.newContext({
            viewport: { width, height: 900 },
            colorScheme: theme,
            reducedMotion: 'reduce',
          });
          await context.route('**/*', (r) => {
            const url = r.request().url();
            return url.startsWith(baseUrl) ? r.continue() : r.abort();
          });

          const page = await context.newPage();
          let pageErrors = [];
          page.on('pageerror', (err) => pageErrors.push(err.message));

          for (const route of routes) {
            pageErrors = [];
            try {
              const resp = await page.goto(baseUrl + route, { waitUntil: 'domcontentloaded', timeout: 15000 });
              if (!resp || resp.status() >= 400) {
                allIssues.push({
                  source: 'runtime',
                  route,
                  viewport: width,
                  theme,
                  rule: 'route-status',
                  severity: 'error',
                  selector: route,
                  message: `页面返回异常状态 ${resp ? resp.status() : 'no response'}`,
                });
                continue;
              }
              // Give JS layout/hydration a short moment to settle
              await page.waitForTimeout(220);

              const found = await page.evaluate(evaluatePageInBrowser, { thresholds: THRESHOLDS, theme });
              for (const item of found) {
                const full = { source: 'runtime', route, viewport: width, theme, ...item };
                if (isAllowed(full)) suppressedCount++;
                else allIssues.push(full);
              }
              for (const msg of pageErrors) {
                allIssues.push({
                  source: 'runtime',
                  route,
                  viewport: width,
                  theme,
                  rule: 'page-error',
                  severity: 'error',
                  selector: 'window',
                  message: `未捕获异常: ${msg}`,
                });
              }
            } catch (err) {
              allIssues.push({
                source: 'runtime',
                route,
                viewport: width,
                theme,
                rule: 'page-load-error',
                severity: 'error',
                selector: route,
                message: `加载失败: ${err.message}`,
              });
            }
          }
          await context.close();
        }
      }
    } finally {
      await browser.close();
      if (serverObj) serverObj.server.close();
    }
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  const { byRule, bySeverity } = summarizeIssues(allIssues);

  // Deduplicate identical rule+route+selector items across viewports/themes for cleaner terminal output
  if (!opts.quiet) {
    console.log('\n============================================================');
    console.log(`奇夸克 UI 规范自动审查报告  (${elapsed}s)`);
    console.log(`模式: ${opts.staticOnly ? '仅静态 CSS' : `静态 CSS + ${routes.length} 路由 × ${opts.viewports.join('/')}px × ${opts.themes.join('/')}`}`);
    console.log(`总计: ${bySeverity.error} error(s), ${bySeverity.warn} warn(s), ${suppressedCount} allowlisted`);
    console.log('============================================================\n');

    const sortedRules = [...byRule.entries()].sort((a, b) => (b[1].error - a[1].error) || (b[1].warn - a[1].warn));
    for (const [rule, data] of sortedRules) {
      const badge = data.error > 0 ? '[ERROR]' : '[WARN ]';
      console.log(`${badge} ${rule}  (error: ${data.error}, warn: ${data.warn})`);
      const unique = new Map();
      for (const item of data.items) {
        const key = `${item.route}|${item.selector}`;
        if (!unique.has(key)) unique.set(key, item);
      }
      let shown = 0;
      for (const item of unique.values()) {
        if (shown >= opts.maxPerRule) {
          console.log(`   ... 其余 ${unique.size - shown} 处详见 --json 报告`);
          break;
        }
        const ctx = item.source === 'runtime' ? ` [${item.viewport}px ${item.theme}]` : '';
        console.log(`   - ${item.route}${ctx} | ${item.selector} -> ${item.message}`);
        shown++;
      }
      console.log('');
    }
  }

  if (opts.json) {
    fs.mkdirSync(path.dirname(opts.json), { recursive: true });
    fs.writeFileSync(
      opts.json,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          elapsedSeconds: Number(elapsed),
          routes: opts.staticOnly ? [] : routes,
          viewports: opts.staticOnly ? [] : opts.viewports,
          themes: opts.staticOnly ? [] : opts.themes,
          summary: { ...bySeverity, suppressed: suppressedCount },
          ruleCounts: Object.fromEntries(
            [...byRule.entries()].map(([k, v]) => [k, { error: v.error, warn: v.warn }])
          ),
          issues: allIssues,
        },
        null,
        2
      )
    );
    if (!opts.quiet) console.log(`JSON 报告已保存至: ${path.relative(ROOT, opts.json)}`);
  }

  if (opts.strict && bySeverity.error > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
