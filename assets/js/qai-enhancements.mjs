/**
 * Q-AI WebUI 增强模块
 * 参考 lsqkk/intelligent-deepseek 的交互式呈现协议，以原生零依赖方式提供：
 * 1. 可开关的系统提示词预设（智能可视化组件、维基配图、推荐卡片、天气卡片、学术块、提示块）
 * 2. 沙箱 dsui HTML 交互组件渲染（主题同步、自动高度、安全回传到输入框）
 * 3. Wikimedia Commons 在线配图画廊
 * 4. Open-Meteo 实时天气卡片（免 Key、支持跨域）
 * 5. 推荐 / 引用卡片
 * 6. GitHub Alert 提示块与 ::: theorem 学术环境
 * 7. Markdown 表格排序与 CSV 导出
 * 8. ChatGPT / DeepSeek 分享链接与文本对话导入解析器
 */

export const DEFAULT_ENHANCE_SETTINGS = Object.freeze({
  enabled: true,
  visualWidget: true,
  visualPreference: 'auto', // 'auto' | 'explicit' | 'frequent'
  inlineImages: true,
  referenceCards: true,
  weatherCards: true,
  calloutsAndAcademic: true,
  tableTools: true,
  widgetSendMode: 'draft', // 'draft' | 'send'
  customProtocol: '',
});

const STORAGE_KEY = 'quark_qai_enhance_settings';

export function loadEnhanceSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ENHANCE_SETTINGS };
    const parsed = JSON.parse(raw);
    const out = { ...DEFAULT_ENHANCE_SETTINGS };
    if (parsed && typeof parsed === 'object') {
      for (const key of Object.keys(DEFAULT_ENHANCE_SETTINGS)) {
        if (parsed[key] !== undefined && typeof parsed[key] === typeof DEFAULT_ENHANCE_SETTINGS[key]) {
          out[key] = parsed[key];
        }
      }
      if (!['auto', 'explicit', 'frequent'].includes(out.visualPreference)) out.visualPreference = 'auto';
      if (!['draft', 'send'].includes(out.widgetSendMode)) out.widgetSendMode = 'draft';
    }
    return out;
  } catch {
    return { ...DEFAULT_ENHANCE_SETTINGS };
  }
}

export function saveEnhanceSettings(next) {
  const merged = { ...DEFAULT_ENHANCE_SETTINGS, ...next };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  return merged;
}

/**
 * 构建注入到 system prompt 的极简增强摘要（遵循渐进式披露：详细语法通过 load_skill('dsui-visuals') 按需读取）
 */
export function buildEnhancementSystemPrompt(settings = loadEnhanceSettings()) {
  if (!settings || !settings.enabled) return '';
  const triggerLine = settings.visualPreference === 'explicit'
    ? '触发策略：仅在用户明确要求交互界面、可视化图表、模拟器或小工具时生成交互组件。'
    : settings.visualPreference === 'frequent'
      ? '触发策略：对有实质内容的趋势、对比、计算、规划、教学演示或参数调节，积极优先生成交互组件增强理解。'
      : '触发策略：当用户明确要求，或回答涉及数据可视化、计算/换算、规划、对比、表单、模拟、教学演示、小游戏且交互界面能显著提升理解或决策时，主动生成交互组件；简单问答或用户要求纯文字/看源码时直接用普通文本或普通代码块。';

  const parts = [
    `【智能可视化与富呈现能力已启用】`,
    triggerLine,
    `1. 交互微应用：必须使用 \`\`\`dsui 代码块（禁止写成 html，否则只显示源码无法交互），输出完整自包含 HTML（内联 CSS/JS，无外链/CDN/网络请求/localStorage）。初次渲染即展示有效结果、高度自适应（避免 100vh）、body 背景透明无大外框阴影，在 :root 定义 --fg/--muted/--border/--accent 并在 :root[data-ds-theme="dark"] 适配深色。需要回传用户操作结果时调用 window.dsui.sendPayload({ type, summary, data }) 或 window.dsui.sendMessage(text)。`,
    `2. 维基配图：介绍人物、地标、文物、动植物、科学结构或背景设施时，可用 \`\`\`dsui-image 围栏写一行 JSON（如 {"query":"red panda","count":3}，简洁英文公开关键词）；若已有可靠图片直链直接用 Markdown 图片。`,
    `3. 实时天气卡：查询实况或预报时用 \`\`\`dsui-weather 围栏写 JSON（如 {"city":"北京","days":5}）；若需基于真实气温给建议，先调用 get_weather 工具。`,
    `4. 地点/行程卡与推荐卡片：地点分布用 \`\`\`dsui-map（如 {"city":"西安","places":["碑林博物馆","钟楼"]}）；推荐书籍/工具/主页用 \`\`\`dsui-reference（已知网址写 {"title","url","description","category"}，未知网址写 {"query","category"}，每次最多 3 张）。`,
    `5. 学术块与图示：提示块用 > [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]；定理/定义/证明用 ::: theorem 标题 ... :::；UML 图用 \`\`\`plantuml。首次编写复杂交互组件前可调用 load_skill("dsui-visuals") 查看完整规范并用 preview_dsui 校验。`,
  ];
  if (settings.customProtocol && settings.customProtocol.trim()) {
    parts.push(`【附加呈现偏好】\n${settings.customProtocol.trim()}`);
  }
  return parts.join('\n');
}

/* ============================================================================
 * 1. 全局 Widget 消息路由 (沙箱 iframe -> 宿主)
 * ============================================================================ */

const widgetsByToken = new Map();
const allWidgets = new Set();
let routerInstalled = false;
let onWidgetSendCallback = null;
let onWidgetPayloadCallback = null;
let onOpenArtifactCallback = null;

export function setWidgetSendHandler(fn) {
  onWidgetSendCallback = fn;
}

export function setWidgetPayloadHandler(fn) {
  onWidgetPayloadCallback = fn;
}

export function setOpenArtifactHandler(fn) {
  onOpenArtifactCallback = fn;
}

export function syncAllWidgetsTheme(isDark) {
  const theme = isDark ? 'dark' : 'light';
  for (const w of allWidgets) {
    if (!w.iframe || !w.iframe.contentWindow) continue;
    try {
      w.iframe.contentWindow.postMessage({ __dsuiHost: w.token, type: 'theme', theme }, '*');
    } catch {}
  }
}

function ensureWidgetRouter() {
  if (routerInstalled) return;
  routerInstalled = true;
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object' || !data.__dsui) return;
    const widget = widgetsByToken.get(data.__dsui);
    if (!widget || !widget.iframe || event.source !== widget.iframe.contentWindow) return;
    if (data.type === 'height') {
      const h = Math.max(80, Math.min(900, Math.ceil(Number(data.height) || 120)));
      widget.iframe.style.height = `${h}px`;
    } else if (data.type === 'title' && typeof data.text === 'string' && widget.titleEl) {
      widget.titleEl.textContent = data.text.trim().slice(0, 80) || '交互组件';
    } else if (data.type === 'sendMessage' && typeof data.text === 'string') {
      const settings = loadEnhanceSettings();
      if (typeof onWidgetSendCallback === 'function') {
        onWidgetSendCallback(data.text.slice(0, 8000), settings.widgetSendMode);
      }
    } else if (data.type === 'sendPayload' && data.payload && typeof data.payload === 'object') {
      const settings = loadEnhanceSettings();
      const payload = {
        type: String(data.payload.type || 'widget_payload').slice(0, 64),
        summary: String(data.payload.summary || '').slice(0, 240),
        data: data.payload.data ?? {},
      };
      if (typeof onWidgetPayloadCallback === 'function') {
        onWidgetPayloadCallback(payload, settings.widgetSendMode);
      } else if (typeof onWidgetSendCallback === 'function') {
        onWidgetSendCallback(`[组件回传 ${payload.type}] ${payload.summary}\n\`\`\`json\n${JSON.stringify(payload.data, null, 2)}\n\`\`\``, settings.widgetSendMode);
      }
    }
  });
}

export function buildWidgetSrcDoc(code, token, isDark) {
  const theme = isDark ? 'dark' : 'light';
  const bridge = `<script>(function(){
    var T=${JSON.stringify(token)};
    var lastH=0,lastG=0,lastS=0;
    function post(m){try{m.__dsui=T;parent.postMessage(m,'*');}catch(e){}}
    document.addEventListener('pointerdown',function(e){if(e.isTrusted)lastG=Date.now();},true);
    document.addEventListener('keydown',function(e){if(e.isTrusted)lastG=Date.now();},true);
    function measure(){
      try{
        var h=Math.max(document.documentElement.scrollHeight||0,(document.body&&document.body.scrollHeight)||0);
        if(h&&Math.abs(h-lastH)>2){lastH=h;post({type:'height',height:h});}
      }catch(e){}
    }
    window.dsui={
      theme:${JSON.stringify(theme)},
      resize:measure,
      setTitle:function(t){post({type:'title',text:String(t||'').slice(0,80)});},
      sendMessage:function(t){
        var now=Date.now();
        if(now-lastS<1000)return false;
        if(now-lastG>5000)return false;
        lastS=now;post({type:'sendMessage',text:String(t||'')});return true;
      },
      sendPayload:function(p){
        var now=Date.now();
        if(now-lastS<800)return false;
        if(now-lastG>5000)return false;
        if(!p||typeof p!=='object')return false;
        lastS=now;post({type:'sendPayload',payload:p});return true;
      },
      onThemeChange:function(cb){window.addEventListener('dsui:theme',function(e){try{cb(e.detail);}catch(_){}});}
    };
    window.addEventListener('message',function(e){
      var d=e.data;if(!d||d.__dsuiHost!==T)return;
      if(d.type==='theme'){
        document.documentElement.setAttribute('data-ds-theme',d.theme);
        document.documentElement.style.colorScheme=d.theme;
        window.dsui.theme=d.theme;
        window.dispatchEvent(new CustomEvent('dsui:theme',{detail:d.theme}));
        measure();
      }
    });
    document.addEventListener('click',function(e){
      var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;
      if(a&&/^https?:\\/\\//i.test(a.getAttribute('href')||''))e.preventDefault();
    },true);
    if(window.ResizeObserver){try{new ResizeObserver(measure).observe(document.documentElement);}catch(e){}}
    window.addEventListener('load',function(){measure();setTimeout(measure,150);});
    setTimeout(measure,60);
  })();<\/script>`;

  const baseStyle = `<style>
    :root{--fg:#111827;--muted:#6b7280;--border:#e5e7eb;--accent:#2563eb;color-scheme:light;font-family:"Microsoft YaHei UI","Microsoft YaHei",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}
    :root[data-ds-theme="dark"]{--fg:#f3f4f6;--muted:#9ca3af;--border:#374151;--accent:#60a5fa;color-scheme:dark;}
    html,body{margin:0;padding:8px 2px;background:transparent;color:var(--fg);}
  </style>`;

  const trimmed = String(code || '').trim();
  const hasHtml = /<html[\s>]/i.test(trimmed);
  if (hasHtml) {
    let html = trimmed.replace(/<html([^>]*)>/i, `<html$1 data-ds-theme="${theme}">`);
    if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, `${baseStyle}${bridge}</head>`);
    else html = `${baseStyle}${bridge}${html}`;
    return html;
  }
  return `<!DOCTYPE html><html lang="zh-CN" data-ds-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${baseStyle}${bridge}</head><body>${trimmed}</body></html>`;
}

function mountDsuiWidget(pre, code, isDark) {
  ensureWidgetRouter();
  const token = 'w_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const titleMatch = code.match(/<title[^>]*>([^<]+)<\/title>/i);
  const initialTitle = titleMatch ? titleMatch[1].trim().slice(0, 60) : '交互组件';

  const card = document.createElement('div');
  card.className = 'qai-widget-card qai-widget-seamless';

  const bar = document.createElement('div');
  bar.className = 'qai-widget-toolbar';
  const titleEl = document.createElement('span');
  titleEl.className = 'qai-widget-title';
  titleEl.textContent = initialTitle;

  const actions = document.createElement('div');
  actions.className = 'qai-widget-actions';

  const toggleCodeBtn = document.createElement('button');
  toggleCodeBtn.type = 'button';
  toggleCodeBtn.className = 'qai-widget-btn';
  toggleCodeBtn.textContent = '源码';

  const popoutBtn = document.createElement('button');
  popoutBtn.type = 'button';
  popoutBtn.className = 'qai-widget-btn';
  popoutBtn.textContent = '分屏预览';
  popoutBtn.onclick = () => {
    if (typeof onOpenArtifactCallback === 'function') {
      onOpenArtifactCallback({ title: initialTitle, code, isDark });
    }
  };

  const downloadBtn = document.createElement('button');
  downloadBtn.type = 'button';
  downloadBtn.className = 'qai-widget-btn';
  downloadBtn.textContent = '下载';
  downloadBtn.onclick = () => {
    const blob = new Blob([code], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${initialTitle.replace(/[^\w\u4e00-\u9fa5-]+/g, '-') || 'widget'}.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  actions.append(popoutBtn, toggleCodeBtn, downloadBtn);
  bar.append(titleEl, actions);

  const iframe = document.createElement('iframe');
  iframe.className = 'qai-widget-frame';
  iframe.setAttribute('sandbox', 'allow-scripts allow-forms');
  iframe.setAttribute('title', initialTitle);
  iframe.dataset.dsuiToken = token;
  iframe.srcdoc = buildWidgetSrcDoc(code, token, isDark);

  const sourceWrap = document.createElement('pre');
  sourceWrap.className = 'qai-widget-source';
  sourceWrap.hidden = true;
  const sourceCode = document.createElement('code');
  sourceCode.className = 'language-html';
  sourceCode.textContent = code;
  sourceWrap.append(sourceCode);

  toggleCodeBtn.onclick = () => {
    const showSource = sourceWrap.hidden;
    sourceWrap.hidden = !showSource;
    iframe.hidden = showSource;
    toggleCodeBtn.textContent = showSource ? '预览' : '源码';
  };

  card.append(bar, iframe, sourceWrap);
  const record = { token, iframe, titleEl };
  widgetsByToken.set(token, record);
  allWidgets.add(record);
  pre.replaceWith(card);
}

/* ============================================================================
 * 2. Wikimedia Commons 在线配图画廊
 * ============================================================================ */

const imageCache = new Map();

async function fetchWikimediaImages(query, count) {
  const key = `${query}::${count}`;
  if (imageCache.has(key)) return imageCache.get(key);
  const url = new URL('/w/api.php', 'https://commons.wikimedia.org');
  url.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    origin: '*',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: `${query} filetype:bitmap`,
    gsrlimit: String(Math.min(count * 3, 12)),
    prop: 'imageinfo',
    iiprop: 'url|mime',
    iiurlwidth: '640',
  });
  const pending = fetch(url.href, { signal: AbortSignal.timeout(10000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      const pages = data?.query?.pages || [];
      return pages
        .sort((a, b) => (a.index || 0) - (b.index || 0))
        .flatMap(({ title, imageinfo }) => {
          const info = imageinfo?.[0];
          if (!title?.startsWith('File:') || !/^image\/(?:jpeg|png|webp|gif)$/.test(info?.mime || '')) return [];
          const src = info.thumburl || info.url;
          if (!/^https:\/\/(?:upload|thumb)\.wikimedia\.org\//.test(src || '')) return [];
          return [{
            src,
            title: title.slice(5).replace(/_/g, ' '),
            href: `https://commons.wikimedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
          }];
        })
        .slice(0, count);
    })
    .catch(() => []);
  imageCache.set(key, pending);
  return pending;
}

function mountImageBlock(pre, raw) {
  let req;
  try {
    const parsed = JSON.parse(raw.trim());
    const query = typeof parsed?.query === 'string' ? parsed.query.trim() : '';
    const count = Math.max(1, Math.min(4, Number(parsed?.count) || 2));
    if (!query || query.length > 120) return false;
    req = { query, count };
  } catch {
    return false;
  }

  const gallery = document.createElement('div');
  gallery.className = 'qai-image-gallery';
  const placeholder = document.createElement('span');
  placeholder.className = 'qai-enh-loading';
  placeholder.textContent = `正在检索「${req.query}」相关配图…`;
  gallery.append(placeholder);
  pre.replaceWith(gallery);

  fetchWikimediaImages(req.query, Math.min(8, req.count + 4)).then((pool) => {
    gallery.innerHTML = '';
    if (!pool.length) {
      gallery.remove();
      return;
    }
    let cursor = req.count;
    const shown = pool.slice(0, req.count);
    const renderCard = (imgInfo) => {
      const box = document.createElement('div');
      box.className = 'qai-image-card';

      const a = document.createElement('a');
      a.href = imgInfo.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = imgInfo.title;

      const img = document.createElement('img');
      img.src = imgInfo.src;
      img.alt = imgInfo.title;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => box.remove();

      const foot = document.createElement('div');
      foot.className = 'qai-image-foot';
      const cap = document.createElement('span');
      cap.className = 'qai-image-caption';
      cap.textContent = imgInfo.title.replace(/\.[^.]+$/, '').slice(0, 34) + ' ↗';

      const swapBtn = document.createElement('button');
      swapBtn.type = 'button';
      swapBtn.className = 'qai-image-swap-btn';
      swapBtn.title = '这张不对？换一张或通知 AI 换词重搜';
      swapBtn.textContent = '换一张';
      swapBtn.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (cursor < pool.length) {
          const next = pool[cursor++];
          box.replaceWith(renderCard(next));
        } else if (typeof onWidgetPayloadCallback === 'function') {
          onWidgetPayloadCallback({
            type: 'image_replace',
            summary: `配图「${imgInfo.title.slice(0, 30)}」不够贴切，请更换更精准的英文检索词重新配图`,
            data: { query: req.query, rejected_title: imgInfo.title },
          }, loadEnhanceSettings().widgetSendMode);
        }
      };

      a.append(img);
      foot.append(cap, swapBtn);
      box.append(a, foot);
      return box;
    };
    for (const imgInfo of shown) gallery.append(renderCard(imgInfo));
  });
  return true;
}

/* ============================================================================
 * 3. 推荐 / 引用卡片
 * ============================================================================ */

const REF_CATEGORIES = {
  encyclopedia: '百科',
  book: '图书',
  answer: '问答',
  homepage: '主页',
  article: '文章',
  resource: '资源',
};

const REF_SEARCH = {
  encyclopedia: ['百度百科', 'https://baike.baidu.com/search/word', 'word'],
  book: ['豆瓣读书', 'https://search.douban.com/book/subject_search?cat=1001', 'search_text'],
  answer: ['知乎', 'https://www.zhihu.com/search?type=content', 'q'],
};

function mountReferenceBlock(pre, raw) {
  let values;
  try {
    const parsed = JSON.parse(raw.trim());
    values = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return false;
  }

  const cards = [];
  for (const v of values.slice(0, 3)) {
    if (!v || typeof v !== 'object') continue;
    const label = REF_CATEGORIES[v.category] || '资源';
    const description = typeof v.description === 'string' ? v.description.trim().slice(0, 200) : '';
    let href = '', title = '', source = '';
    if (typeof v.url === 'string' && /^https?:\/\//i.test(v.url.trim())) {
      try {
        const u = new URL(v.url.trim());
        if (!u.username && !u.password) {
          href = u.href;
          source = u.host;
          title = (typeof v.title === 'string' ? v.title.trim() : '') || u.host;
        }
      } catch {}
    } else if (typeof v.query === 'string' && v.query.trim()) {
      const [name, endpoint, param] = REF_SEARCH[v.category] || ['Bing', 'https://www.bing.com/search', 'q'];
      const u = new URL(endpoint);
      u.searchParams.set(param, v.query.trim());
      href = u.href;
      source = `${name}搜索`;
      title = (typeof v.title === 'string' ? v.title.trim() : '') || v.query.trim();
    }
    if (href && title) cards.push({ href, title, description, source, label });
  }
  if (!cards.length) return false;

  const grid = document.createElement('div');
  grid.className = 'qai-ref-grid';
  for (const c of cards) {
    const a = document.createElement('a');
    a.className = 'qai-ref-card';
    a.href = c.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';

    const body = document.createElement('div');
    body.className = 'qai-ref-body';
    const meta = document.createElement('span');
    meta.className = 'qai-ref-meta';
    meta.textContent = `${c.label} · ${c.source}`;
    const strong = document.createElement('strong');
    strong.className = 'qai-ref-title';
    strong.textContent = c.title;
    body.append(meta, strong);
    if (c.description) {
      const desc = document.createElement('span');
      desc.className = 'qai-ref-desc';
      desc.textContent = c.description;
      body.append(desc);
    }

    const arrow = document.createElement('span');
    arrow.className = 'qai-ref-arrow';
    arrow.textContent = '↗';
    a.append(body, arrow);
    grid.append(a);
  }
  pre.replaceWith(grid);
  return true;
}

/* ============================================================================
 * 4. Open-Meteo 天气卡片
 * ============================================================================ */

function weatherSvgIcon(code) {
  const c = Number(code) || 0;
  if (c === 0 || c === 1) return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`;
  if (c >= 51 && c <= 67 || (c >= 80 && c <= 82)) return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M8 19v2M12 19v2M16 19v2"/></svg>`;
  if (c >= 71 && c <= 77) return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M8 19h.01M12 21h.01M16 19h.01"/></svg>`;
  if (c >= 95) return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M13 13l-3 5h4l-2 4"/></svg>`;
  return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>`;
}

const WEATHER_CODES = {
  0: '晴', 1: '大部晴朗', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '小毛毛雨', 53: '毛毛雨', 55: '密毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  71: '小雪', 73: '中雪', 75: '大雪',
  80: '阵雨', 81: '较强阵雨', 82: '强阵雨',
  95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷暴',
};

function weatherInfo(code) {
  return [WEATHER_CODES[code] || '多云', weatherSvgIcon(code)];
}

function mountWeatherBlock(pre, raw) {
  let req;
  try {
    const parsed = JSON.parse(raw.trim());
    const city = typeof parsed?.city === 'string' ? parsed.city.trim() : '';
    const days = Math.max(1, Math.min(7, Number(parsed?.days) || 5));
    if (!city) return false;
    req = { city, days };
  } catch {
    return false;
  }

  const card = document.createElement('div');
  card.className = 'qai-weather-card';
  card.innerHTML = `<span class="qai-enh-loading">正在查询「${req.city.replace(/[<>]/g, '')}」实时天气…</span>`;
  pre.replaceWith(card);

  (async () => {
    try {
      const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(req.city)}&count=1&language=zh&format=json`;
      const geo = await fetch(geoUrl, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
      const place = geo?.results?.[0];
      if (!place) throw new Error('未找到该城市');
      const wxUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=${req.days}`;
      const wx = await fetch(wxUrl, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
      const [label, icon] = weatherInfo(wx.current?.weather_code);
      const cityName = place.name || req.city;
      const curTemp = Math.round(wx.current?.temperature_2m ?? 0);
      const feelsLike = Math.round(wx.current?.apparent_temperature ?? curTemp);
      const humidity = Math.round(wx.current?.relative_humidity_2m ?? 0);
      const wind = Math.round(wx.current?.wind_speed_10m ?? 0);

      // 回读通道：将客户端查到的真实天气数值写入全局缓存，供后续对话上下文读取
      window.__qaiWidgetState = window.__qaiWidgetState || { weather: {} };
      window.__qaiWidgetState.weather[cityName] = {
        city: cityName,
        label,
        temp_c: wx.current?.temperature_2m,
        feels_like_c: wx.current?.apparent_temperature,
        humidity_pct: wx.current?.relative_humidity_2m,
        wind_kmh: wx.current?.wind_speed_10m,
        daily: wx.daily,
        fetched_at: new Date().toISOString(),
      };

      card.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'qai-weather-head';
      head.innerHTML = `<div><div class="qai-weather-city">${icon}<span></span></div><div class="qai-weather-meta"></div></div><div class="qai-weather-temp"></div>`;
      head.querySelector('.qai-weather-city span').textContent = cityName;
      head.querySelector('.qai-weather-meta').textContent = `${label} · 体感 ${feelsLike}°C · 湿度 ${humidity}% · 风速 ${wind} km/h`;
      head.querySelector('.qai-weather-temp').textContent = `${curTemp}°C`;
      card.append(head);

      const daily = wx.daily;
      if (daily?.time?.length) {
        const strip = document.createElement('div');
        strip.className = 'qai-weather-strip';
        daily.time.forEach((d, i) => {
          const [dLabel, dIcon] = weatherInfo(daily.weather_code?.[i]);
          const day = document.createElement('div');
          day.className = 'qai-weather-day';
          const shortDate = i === 0 ? '今天' : d.slice(5);
          day.innerHTML = `<span class="qai-wd-date"></span><span class="qai-wd-icon" title="${dLabel}">${dIcon}</span><span class="qai-wd-range"></span>`;
          day.querySelector('.qai-wd-date').textContent = shortDate;
          day.querySelector('.qai-wd-range').textContent = `${Math.round(daily.temperature_2m_min?.[i] ?? 0)}° / ${Math.round(daily.temperature_2m_max?.[i] ?? 0)}°`;
          strip.append(day);
        });
        card.append(strip);
      }
    } catch {
      card.innerHTML = `<span class="qai-enh-loading">天气信息暂不可用</span>`;
    }
  })();
  return true;
}

/* ============================================================================
 * 5. GitHub Alert 提示块与学术块
 * ============================================================================ */

const ALERT_META = {
  NOTE: { label: '说明', cls: 'note' },
  TIP: { label: '提示', cls: 'tip' },
  IMPORTANT: { label: '重要', cls: 'important' },
  WARNING: { label: '注意', cls: 'warning' },
  CAUTION: { label: '警示', cls: 'caution' },
};

function enhanceCallouts(container) {
  container.querySelectorAll('blockquote').forEach((bq) => {
    if (bq.dataset.calloutDone) return;
    const firstP = bq.querySelector('p');
    if (!firstP) return;
    const m = firstP.innerHTML.match(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?:<br\s*\/?>)?\s*/i);
    if (!m) return;
    const type = m[1].toUpperCase();
    const meta = ALERT_META[type];
    bq.dataset.calloutDone = '1';
    bq.classList.add('qai-callout', `qai-callout-${meta.cls}`);
    firstP.innerHTML = firstP.innerHTML.slice(m[0].length);
    const title = document.createElement('div');
    title.className = 'qai-callout-title';
    title.textContent = meta.label;
    bq.prepend(title);
  });
}

const ACADEMIC_LABELS = {
  theorem: '定理',
  lemma: '引理',
  definition: '定义',
  proof: '证明',
  proposition: '命题',
  corollary: '推论',
};

function enhanceAcademicBlocks(container) {
  // 1) 单 <p> 内含 <br>（marked breaks:true 最常见形态，兼容 ::: 后有空格/属性/无换行）
  container.querySelectorAll('p').forEach((p) => {
    if (!p.parentNode) return;
    const rawText = (p.innerText || p.textContent || '').trim();
    if (!rawText.startsWith(':::')) return;
    const lines = p.innerHTML.split(/<br\s*\/?>|\r?\n/i).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return;
    const headClean = lines[0].replace(/<[^>]+>/g, '').trim();
    const tailClean = lines[lines.length - 1].replace(/<[^>]+>/g, '').trim();
    const m = headClean.match(/^:::\s*(theorem|lemma|definition|proof|proposition|corollary)(?:\s+(.+))?$/i);
    if (!m || tailClean !== ':::') return;
    const kind = m[1].toLowerCase();
    const extraTitle = (m[2] || '').trim();
    const box = document.createElement('div');
    box.className = `qai-academic qai-academic-${kind}`;
    const header = document.createElement('div');
    header.className = 'qai-academic-title';
    header.textContent = extraTitle ? `${ACADEMIC_LABELS[kind]} · ${extraTitle}` : ACADEMIC_LABELS[kind];
    const body = document.createElement('div');
    body.className = 'qai-academic-body';
    body.innerHTML = `<p>${lines.slice(1, -1).join('<br>')}</p>`;
    box.append(header, body);
    p.replaceWith(box);
  });

  // 2) 处理跨多个段落的情况（::: 开头和 ::: 结尾是独立段落）
  const nodes = [...container.querySelectorAll('p')];
  for (let i = 0; i < nodes.length; i++) {
    const startP = nodes[i];
    if (!startP.parentNode) continue;
    const lines = startP.innerHTML.split(/<br\s*\/?>/i);
    const firstLineText = lines[0].replace(/<[^>]+>/g, '').trim();
    const m = firstLineText.match(/^:::\s*(theorem|lemma|definition|proof|proposition|corollary)(?:\s+(.+))?$/i);
    if (!m) continue;
    const kind = m[1].toLowerCase();
    const extraTitle = (m[2] || '').trim();
    const between = [];
    if (lines.length > 1) {
      const rest = document.createElement('p');
      rest.innerHTML = lines.slice(1).join('<br>');
      if (rest.textContent.trim()) between.push(rest);
    }
    let endNode = null;
    let cur = startP.nextSibling;
    while (cur) {
      if (cur.nodeType === 1 && cur.tagName === 'P') {
        const curLines = cur.innerHTML.split(/<br\s*\/?>/i);
        const lastClean = curLines[curLines.length - 1].replace(/<[^>]+>/g, '').trim();
        if (lastClean === ':::') {
          if (curLines.length > 1) {
            const headPart = document.createElement('p');
            headPart.innerHTML = curLines.slice(0, -1).join('<br>');
            if (headPart.textContent.trim()) between.push(headPart);
          }
          endNode = cur;
          break;
        }
      }
      between.push(cur);
      cur = cur.nextSibling;
    }
    if (!endNode) continue;
    const box = document.createElement('div');
    box.className = `qai-academic qai-academic-${kind}`;
    const header = document.createElement('div');
    header.className = 'qai-academic-title';
    header.textContent = extraTitle ? `${ACADEMIC_LABELS[kind]} · ${extraTitle}` : ACADEMIC_LABELS[kind];
    box.append(header);
    const body = document.createElement('div');
    body.className = 'qai-academic-body';
    for (const n of between) body.append(n);
    box.append(body);
    startP.replaceWith(box);
    endNode.remove();
  }
}

/* ============================================================================
 * 6. Markdown 表格排序与 CSV 导出
 * ============================================================================ */

function enhanceTables(container) {
  container.querySelectorAll('table').forEach((table) => {
    if (table.dataset.qaiEnhanced) return;
    table.dataset.qaiEnhanced = '1';
    const wrap = document.createElement('div');
    wrap.className = 'qai-table-wrap';
    const tools = document.createElement('div');
    tools.className = 'qai-table-tools';
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'qai-table-btn';
    exportBtn.textContent = '导出 CSV';
    exportBtn.onclick = () => {
      const rows = [...table.querySelectorAll('tr')].map((tr) =>
        [...tr.querySelectorAll('th,td')]
          .map((cell) => `"${(cell.textContent || '').replace(/"/g, '""').trim()}"`)
          .join(',')
      );
      const blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `table-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    };
    tools.append(exportBtn);

    const headers = [...table.querySelectorAll('thead th')];
    headers.forEach((th, colIdx) => {
      th.classList.add('qai-sortable-th');
      th.title = '点击排序';
      let asc = true;
      th.onclick = () => {
        const tbody = table.querySelector('tbody');
        if (!tbody) return;
        const rows = [...tbody.querySelectorAll('tr')];
        rows.sort((a, b) => {
          const av = (a.children[colIdx]?.textContent || '').trim();
          const bv = (b.children[colIdx]?.textContent || '').trim();
          const an = Number(av.replace(/,/g, ''));
          const bn = Number(bv.replace(/,/g, ''));
          const cmp = Number.isFinite(an) && Number.isFinite(bn) && av !== '' && bv !== ''
            ? an - bn
            : av.localeCompare(bv, 'zh-CN');
          return asc ? cmp : -cmp;
        });
        rows.forEach((r) => tbody.append(r));
        asc = !asc;
      };
    });

    table.parentNode.insertBefore(wrap, table);
    wrap.append(tools, table);
  });
}

/* ============================================================================
 * 总增强入口（在 marked + highlight + KaTeX 之前调用）
 * ============================================================================ */

export function enhanceRichBlocks(container, { isDark = false, forceAll = false } = {}) {
  if (!container) return;
  const settings = loadEnhanceSettings();
  if (!forceAll && settings.enabled === false) return;

  container.querySelectorAll('pre > code').forEach((codeEl) => {
    const pre = codeEl.parentElement;
    if (!pre || pre.dataset.qaiEnhDone) return;
    const raw = codeEl.textContent || '';
    const langMatch = (codeEl.className || '').match(/(?:^|\s)language-([\w-]+)(?:\s|$)/i);
    const lang = langMatch ? langMatch[1].toLowerCase() : '';

    // 精确匹配语言名，避免 \blanguage-dsui\b 误命中 dsui-image / dsui-reference / dsui-weather！
    if (lang === 'dsui-image') {
      pre.dataset.qaiEnhDone = '1';
      if (!mountImageBlock(pre, raw)) pre.dataset.qaiEnhDone = '';
    } else if (lang === 'dsui-reference') {
      pre.dataset.qaiEnhDone = '1';
      if (!mountReferenceBlock(pre, raw)) pre.dataset.qaiEnhDone = '';
    } else if (lang === 'dsui-weather') {
      pre.dataset.qaiEnhDone = '1';
      if (!mountWeatherBlock(pre, raw)) pre.dataset.qaiEnhDone = '';
    } else if (lang === 'dsui') {
      pre.dataset.qaiEnhDone = '1';
      mountDsuiWidget(pre, raw, isDark);
    } else if (lang === 'dsui-map') {
      pre.dataset.qaiEnhDone = '1';
      mountMapCard(pre, raw);
    } else if (lang === 'plantuml') {
      pre.dataset.qaiEnhDone = '1';
      mountPlantUmlBlock(pre, raw);
    }
  });

  enhanceCallouts(container);
  enhanceAcademicBlocks(container);
  enhanceTables(container);
}

function mountMapCard(pre, raw) {
  try {
    const data = JSON.parse(raw.trim());
    const places = Array.isArray(data.places) ? data.places : [];
    const city = typeof data.city === 'string' ? data.city.trim() : '';
    if (!places.length) return false;
    const grid = document.createElement('div');
    grid.className = 'qai-ref-grid';
    for (const p of places.slice(0, 6)) {
      const name = Array.isArray(p) ? String(p[0]) : String(p);
      const q = city ? `${city} ${name}` : name;
      const a = document.createElement('a');
      a.className = 'qai-ref-card';
      a.href = `https://uri.amap.com/search?keyword=${encodeURIComponent(q)}`;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.innerHTML = `<div class="qai-ref-body"><span class="qai-ref-meta">地点 · 高德地图</span><strong class="qai-ref-title"></strong></div><span class="qai-ref-arrow">↗</span>`;
      a.querySelector('.qai-ref-title').textContent = name;
      grid.append(a);
    }
    pre.replaceWith(grid);
    return true;
  } catch {
    return false;
  }
}

function mountPlantUmlBlock(pre, raw) {
  const wrap = document.createElement('div');
  wrap.className = 'qai-diagram-wrap';
  const note = document.createElement('div');
  note.className = 'qai-enh-loading';
  note.textContent = 'PlantUML 图表代码（点击复制）';
  const code = document.createElement('pre');
  code.innerHTML = `<code></code>`;
  code.querySelector('code').textContent = raw.trim();
  wrap.append(note, code);
  pre.replaceWith(wrap);
}

/* ============================================================================
 * 7. ChatGPT / DeepSeek 分享对话解析与导入
 * ============================================================================ */

/**
 * 尝试从分享链接或粘贴内容解析出标准对话对象 { title, messages, createdAt, source }
 */
export function parseSharedConversationText(rawInput, fallbackTitle = '导入的对话') {
  const text = String(rawInput || '').trim();
  if (!text) throw new Error('内容为空');

  // 1) JSON 解析（ChatGPT mapping / linear_conversation / DeepSeek biz_data / 通用 messages 数组）
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const json = JSON.parse(text);
      const parsed = extractFromJson(json, fallbackTitle);
      if (parsed && parsed.messages.length > 0) return parsed;
    } catch {}
  }

  // 2) HTML 中提取 __NEXT_DATA__ 或 script 内嵌 JSON（针对 ChatGPT/DeepSeek 分享页源码）
  if (/<html|<script|__NEXT_DATA__/i.test(text)) {
    const nextMatch = text.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
    if (nextMatch) {
      try {
        const json = JSON.parse(nextMatch[1]);
        const parsed = extractFromJson(json, fallbackTitle);
        if (parsed && parsed.messages.length > 0) return parsed;
      } catch {}
    }
  }

  // 3) 纯文本 / Markdown 对话记录解析（User: / Assistant: / 用户：/ AI：）
  const roleRegex = /^\s*(?:#{1,3}\s*)?(?:\*\*)?(User|Assistant|Human|AI|ChatGPT|DeepSeek|用户|提问|回答|助手)(?:\*\*)?\s*[:：]\s*/i;
  const lines = text.split(/\r?\n/);
  const messages = [];
  let curRole = null;
  let buf = [];
  const flush = () => {
    const content = buf.join('\n').trim();
    if (curRole && content) messages.push({ role: curRole, content });
    buf = [];
  };
  for (const line of lines) {
    const m = line.match(roleRegex);
    if (m) {
      flush();
      const label = m[1].toLowerCase();
      curRole = ['user', 'human', '用户', '提问'].includes(label) ? 'user' : 'assistant';
      const rest = line.slice(m[0].length);
      if (rest) buf.push(rest);
    } else {
      buf.push(line);
    }
  }
  flush();
  if (messages.length >= 1) {
    const firstUser = messages.find((m) => m.role === 'user')?.content || '';
    return {
      title: fallbackTitle || firstUser.slice(0, 28) || '导入的对话',
      messages,
      createdAt: new Date().toISOString(),
      source: 'text',
    };
  }

  throw new Error('未能识别对话格式。支持 ChatGPT / DeepSeek 导出的 JSON、分享页源码，或 "用户：... / AI：..." 纯文本格式。');
}

function extractFromJson(data, fallbackTitle) {
  if (!data || typeof data !== 'object') return null;

  // Case A: Standard ChatGPT mapping tree (including Next.js serverResponse.data)
  const chatObj = data?.props?.pageProps?.serverResponse?.data || data?.serverResponse?.data || data;
  if (chatObj?.mapping && typeof chatObj.mapping === 'object') {
    const mapping = chatObj.mapping;
    let nodeId = chatObj.current_node || null;
    const chain = [];
    if (nodeId && mapping[nodeId]) {
      const seen = new Set();
      while (nodeId && mapping[nodeId] && !seen.has(nodeId)) {
        seen.add(nodeId);
        chain.unshift(mapping[nodeId]);
        nodeId = mapping[nodeId].parent || null;
      }
    } else {
      chain.push(...Object.values(mapping));
    }
    const messages = [];
    for (const node of chain) {
      const msg = node?.message;
      if (!msg || !msg.author) continue;
      const role = msg.author.role;
      if (role !== 'user' && role !== 'assistant') continue;
      const parts = Array.isArray(msg.content?.parts) ? msg.content.parts : [];
      const content = parts
        .map((p) => (typeof p === 'string' ? p : p?.text || ''))
        .filter(Boolean)
        .join('\n')
        .trim();
      if (content) messages.push({ role, content });
    }
    if (messages.length) {
      return {
        title: String(chatObj.title || fallbackTitle || 'ChatGPT 导入对话').slice(0, 60),
        messages,
        createdAt: chatObj.create_time ? new Date(chatObj.create_time * 1000).toISOString() : new Date().toISOString(),
        source: 'chatgpt',
      };
    }
  }

  // Case B: DeepSeek share JSON (data.biz_data.chat_messages or messages array)
  const dsMessages = data?.data?.biz_data?.chat_messages || data?.biz_data?.chat_messages || data?.chat_messages;
  if (Array.isArray(dsMessages)) {
    const messages = dsMessages
      .map((m) => {
        const role = String(m.role || '').toUpperCase() === 'USER' || m.role === 'user' ? 'user' : 'assistant';
        const content = String(m.content || '').trim();
        const reasoning = String(m.thinking_content || m.reasoning_content || '').trim();
        if (!content && !reasoning) return null;
        return reasoning ? { role, content, reasoning } : { role, content };
      })
      .filter(Boolean);
    if (messages.length) {
      const title = data?.data?.biz_data?.chat_session?.title || data?.title || fallbackTitle || 'DeepSeek 导入对话';
      return {
        title: String(title).slice(0, 60),
        messages,
        createdAt: new Date().toISOString(),
        source: 'deepseek',
      };
    }
  }

  // Case C: Array of chats or single { title, messages }
  if (Array.isArray(data?.messages)) {
    const messages = data.messages
      .filter((m) => m && ['user', 'assistant'].includes(m.role) && m.content)
      .map((m) => ({
        role: m.role,
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
        ...(m.reasoning ? { reasoning: String(m.reasoning) } : {}),
      }));
    if (messages.length) {
      return {
        title: String(data.title || fallbackTitle || '导入的对话').slice(0, 60),
        messages,
        createdAt: data.createdAt || new Date().toISOString(),
        source: 'json',
      };
    }
  }

  return null;
}

export async function fetchSharedConversationUrl(rawUrl, proxyBase = '') {
  let url;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('请输入有效的分享链接');
  }
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('仅支持 http/https 链接');
  const isChatGPT = /(?:chatgpt|chat\.openai)\.com$/i.test(url.hostname);
  const isDeepSeek = /deepseek\.com$/i.test(url.hostname);

  const target = proxyBase
    ? `${proxyBase.replace(/\/+$/, '')}${proxyBase.includes('?') ? '' : ''}${encodeURIComponent(url.href)}`
    : url.href;

  const response = await fetch(target, {
    signal: AbortSignal.timeout(15000),
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new Error(`拉取失败 (HTTP ${response.status})`);
  const bodyText = await response.text();
  const label = isChatGPT ? 'ChatGPT 分享对话' : isDeepSeek ? 'DeepSeek 分享对话' : '分享对话';
  return parseSharedConversationText(bodyText, label);
}

/* ============================================================================
 * 8. 联网搜索辅助（支持自定义 Search API / Tavily / Serper / SearXNG）
 * ============================================================================ */

export async function performWebSearch(query, { apiUrl = '', apiKey = '', provider = 'auto', modelBaseUrl = '', modelApiKey = '', freshness = '', domains = [], k = 6 } = {}, signal) {
  let q = String(query || '').trim();
  if (!q) return [];
  const limit = Math.max(1, Math.min(10, Number(k) || 6));
  const domainList = Array.isArray(domains) ? domains.map((d) => String(d || '').trim()).filter(Boolean) : [];
  if (domainList.length && !/\bsite:/i.test(q)) {
    q = `${q} (${domainList.slice(0, 3).map((d) => `site:${d}`).join(' OR ')})`;
  }
  const endpoint = String(apiUrl || '').trim();

  // 1) 未配置第三方搜索 API，且当前连接的是 DeepSeek 官方 API 时：优先直连 DeepSeek 官方 Search API (/v1/tools/search)
  if (!endpoint && String(modelBaseUrl || '').toLowerCase().includes('api.deepseek.com') && modelApiKey) {
    try {
      const dsRes = await fetch('https://api.deepseek.com/v1/tools/search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${modelApiKey}`,
        },
        body: JSON.stringify({ query: q, count: limit, need_content: false, ...(freshness ? { freshness } : {}) }),
        signal: signal || AbortSignal.timeout(12000),
      });
      if (dsRes.ok) {
        const dsData = await dsRes.json();
        const items = dsData?.results || dsData?.data?.results || dsData?.web_pages || dsData?.items || [];
        const mapped = items.slice(0, limit).map((r) => ({
          title: r.title || r.name || r.url || r.link || '网页结果',
          url: r.url || r.link || '',
          snippet: String(r.snippet || r.summary || r.content || r.description || '').slice(0, 280),
          date: r.published_date || r.date || r.published_at || '',
          source: 'DeepSeek Search',
        })).filter((r) => /^https?:\/\//i.test(r.url));
        if (mapped.length) return mapped;
      }
    } catch {
      // 网络或 CORS 限制时自动平滑回退到下方免密检索
    }
  }

  // 2) 无自定义 Search API 时：使用免 Key、原生支持 CORS 的 Wikipedia 实时检索作为零配置兜底
  if (!endpoint) {
    const cleanWikiQ = q.replace(/\s*\(site:[^)]+\)/gi, '').trim();
    const lang = /[\u4e00-\u9fa5]/.test(cleanWikiQ) ? 'zh' : 'en';
    const wikiUrl = new URL('/w/api.php', `https://${lang}.wikipedia.org`);
    wikiUrl.search = new URLSearchParams({
      action: 'query',
      list: 'search',
      srsearch: cleanWikiQ,
      srlimit: String(limit),
      format: 'json',
      origin: '*',
      utf8: '1',
    });
    const res = await fetch(wikiUrl.href, { signal: signal || AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`免密检索失败 (${res.status})`);
    const data = await res.json();
    const hits = data?.query?.search || [];
    return hits.map((h) => ({
      title: h.title,
      url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, '_'))}`,
      snippet: String(h.snippet || '').replace(/<[^>]+>/g, '').trim(),
      date: h.timestamp ? String(h.timestamp).slice(0, 10) : '',
      source: 'Wikipedia',
    }));
  }
  const url = endpoint.toLowerCase();
  const headers = { 'Content-Type': 'application/json' };
  let res;

  if (provider === 'tavily' || url.includes('tavily.com')) {
    const daysMap = { day: 1, week: 7, month: 30, year: 365 };
    res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        api_key: apiKey,
        query: q,
        search_depth: 'basic',
        max_results: limit,
        ...(daysMap[freshness] ? { days: daysMap[freshness] } : {}),
        ...(domainList.length ? { include_domains: domainList } : {}),
      }),
      signal,
    });
    if (!res.ok) throw new Error(`搜索请求失败 (${res.status})`);
    const data = await res.json();
    return (data.results || []).slice(0, limit).map((r) => ({
      title: r.title || r.url,
      url: r.url,
      snippet: (r.content || '').slice(0, 260),
      date: r.published_date || '',
      source: 'Tavily',
    }));
  }

  if (provider === 'serper' || url.includes('serper.dev')) {
    if (apiKey) headers['X-API-KEY'] = apiKey;
    const tbsMap = { day: 'qdr:d', week: 'qdr:w', month: 'qdr:m', year: 'qdr:y' };
    res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ q, num: limit, ...(tbsMap[freshness] ? { tbs: tbsMap[freshness] } : {}) }),
      signal,
    });
    if (!res.ok) throw new Error(`搜索请求失败 (${res.status})`);
    const data = await res.json();
    return (data.organic || []).slice(0, limit).map((r) => ({
      title: r.title || r.link,
      url: r.link,
      snippet: (r.snippet || '').slice(0, 260),
      date: r.date || '',
      source: 'Serper',
    }));
  }

  // SearXNG / generic GET ?q=...&format=json
  const target = new URL(endpoint);
  if (!target.searchParams.has('q')) target.searchParams.set('q', q);
  if (!target.searchParams.has('format')) target.searchParams.set('format', 'json');
  if (freshness && !target.searchParams.has('time_range')) target.searchParams.set('time_range', freshness);
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  res = await fetch(target.href, { headers, signal });
  if (!res.ok) throw new Error(`搜索请求失败 (${res.status})`);
  const data = await res.json();
  const list = data.results || data.organic || data.items || [];
  return list.slice(0, limit).map((r) => ({
    title: r.title || r.url || r.link,
    url: r.url || r.link || '',
    snippet: (r.content || r.snippet || r.description || '').slice(0, 260),
    date: r.publishedDate || r.date || '',
    source: 'Search API',
  }));
}
