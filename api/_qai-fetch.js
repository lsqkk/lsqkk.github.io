import {readVisual} from './_qai-visual.js';
import { parse } from 'parse5';
import { publicResource, publicResourceEndpoint, RelayError } from './_public-resource.js';

const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'iframe', 'svg', 'canvas', 'template',
  'nav', 'footer', 'aside', 'form', 'button', 'input', 'select', 'textarea',
]);

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'blockquote',
  'ul', 'ol', 'li', 'pre', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);

function getAttr(node, name) {
  if (!node?.attrs) return '';
  const hit = node.attrs.find((a) => a.name === name);
  return hit ? hit.value : '';
}

function textContent(node) {
  if (!node) return '';
  if (node.nodeName === '#text') return node.value || '';
  if (SKIP_TAGS.has(node.tagName)) return '';
  let out = '';
  for (const child of node.childNodes || []) out += textContent(child);
  return out;
}

function cleanInline(str) {
  return String(str || '').replace(/\s+/g, ' ').trim();
}

function extractTables(root, maxTables = 8) {
  const tables = [];
  function walk(node) {
    if (!node || tables.length >= maxTables) return;
    if (SKIP_TAGS.has(node.tagName)) return;
    if (node.tagName === 'table') {
      let caption = '';
      const headers = [];
      const rows = [];
      const collectRows = (el) => {
        for (const ch of el.childNodes || []) {
          if (ch.tagName === 'caption' && !caption) {
            caption = cleanInline(textContent(ch)).slice(0, 120);
          } else if (ch.tagName === 'tr') {
            const cells = (ch.childNodes || [])
              .filter((c) => c.tagName === 'th' || c.tagName === 'td')
              .map((c) => cleanInline(textContent(c)).slice(0, 160));
            if (!cells.length) continue;
            const isHeader = (ch.childNodes || []).some((c) => c.tagName === 'th') && !headers.length && !rows.length;
            if (isHeader) headers.push(...cells);
            else if (rows.length < 60) rows.push(cells);
          } else if (['thead', 'tbody', 'tfoot'].includes(ch.tagName)) {
            collectRows(ch);
          }
        }
      };
      collectRows(node);
      // 若无显式 <th> 且有至少 2 行，将首行提升为表头
      if (!headers.length && rows.length >= 2) {
        headers.push(...rows.shift());
      }
      if (headers.length || rows.length) {
        tables.push({ ...(caption ? { caption } : {}), headers, rows });
      }
      return;
    }
    for (const child of node.childNodes || []) walk(child);
  }
  walk(root);
  return tables;
}

function nodeToMarkdown(node, baseUrl, depth = 0) {
  if (!node || depth > 40) return '';
  if (node.nodeName === '#text') return node.value.replace(/\s+/g, ' ');
  const tag = node.tagName;
  if (!tag || SKIP_TAGS.has(tag)) return '';
  if (tag === 'br') return '\n';
  if (tag === 'hr') return '\n---\n';

  const childrenMd = () => (node.childNodes || []).map((c) => nodeToMarkdown(c, baseUrl, depth + 1)).join('');

  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const txt = cleanInline(textContent(node));
    return txt ? `\n\n${'#'.repeat(level)} ${txt}\n\n` : '';
  }
  if (tag === 'a') {
    const txt = cleanInline(textContent(node));
    const href = getAttr(node, 'href').trim();
    if (!txt) return '';
    if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
      try {
        const resolved = new URL(href, baseUrl).href;
        if (/^https?:\/\//i.test(resolved)) return `[${txt}](${resolved})`;
      } catch {}
    }
    return txt;
  }
  if (tag === 'pre') {
    const code = textContent(node).trim();
    return code ? `\n\n\`\`\`\n${code.slice(0, 4000)}\n\`\`\`\n\n` : '';
  }
  if (tag === 'code') {
    const code = cleanInline(textContent(node));
    return code ? `\`${code}\`` : '';
  }
  if (tag === 'blockquote') {
    const inner = childrenMd().trim().replace(/\n+/g, '\n> ');
    return inner ? `\n\n> ${inner}\n\n` : '';
  }
  if (tag === 'li') {
    const inner = cleanInline(childrenMd());
    return inner ? `\n- ${inner}` : '';
  }
  if (tag === 'table') {
    return '\n\n[表格内容已结构化提取至 tables 字段]\n\n';
  }
  const inner = childrenMd();
  if (BLOCK_TAGS.has(tag)) return `\n\n${inner.trim()}\n\n`;
  return inner;
}

function findPrimaryRoot(body) {
  if (!body) return null;
  let best = null;
  const search = (node) => {
    if (!node || best) return;
    if (node.tagName === 'article' || node.tagName === 'main') {
      if (textContent(node).trim().length > 160) {
        best = node;
        return;
      }
    }
    for (const ch of node.childNodes || []) search(ch);
  };
  search(body);
  return best || body;
}

function matchSimpleSelector(node, selector) {
  if (!node?.tagName || !selector) return false;
  const sel = selector.trim();
  const idMatch = sel.match(/^([a-z0-9]*)#([\w-]+)$/i);
  if (idMatch) {
    return (!idMatch[1] || node.tagName === idMatch[1].toLowerCase()) && getAttr(node, 'id') === idMatch[2];
  }
  const clsMatch = sel.match(/^([a-z0-9]*)\.([\w-]+)$/i);
  if (clsMatch) {
    const classes = getAttr(node, 'class').split(/\s+/);
    return (!clsMatch[1] || node.tagName === clsMatch[1].toLowerCase()) && classes.includes(clsMatch[2]);
  }
  return node.tagName === sel.toLowerCase();
}

function findBySelector(root, selector) {
  if (!root || !selector) return null;
  let found = null;
  const walk = (n) => {
    if (!n || found) return;
    if (matchSimpleSelector(n, selector)) { found = n; return; }
    for (const c of n.childNodes || []) walk(c);
  };
  walk(root);
  return found;
}

function grepMarkdownLines(md, pattern, contextLines = 2) {
  if (!pattern) return [];
  const needle = String(pattern).slice(0,256).toLowerCase();
  const lines = String(md || '').split(/\r?\n/);
  const ctx = Math.max(0, Math.min(8, Number(contextLines) || 2));
  const matches = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toLowerCase().includes(needle)) {
      const start = Math.max(0, i - ctx);
      const end = Math.min(lines.length, i + ctx + 1);
      matches.push({
        line: i + 1,
        text: lines[i].slice(0, 300),
        context: lines.slice(start, end).join('\n').slice(0, 800),
      });
      if (matches.length >= 25) break;
    }
  }
  return matches;
}

export function extractWebpageContent(htmlBuffer, finalUrl, contentType = '', maxChars = 16000, { selector = '', grep = '', contextLines = 2 } = {}) {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1]
    || /charset\s*=\s*["']?([\w-]+)/i.exec(htmlBuffer.toString('latin1', 0, 4096))?.[1]
    || 'utf-8';
  let decoder;
  try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder('utf-8'); }
  const decoded = decoder.decode(htmlBuffer);

  const isPlain = /^(?:text\/plain|text\/markdown|application\/json|text\/csv)/i.test(contentType);
  if (isPlain) {
    const limit = Math.max(1000, Math.min(300000, Number(maxChars) || 16000));
    const truncated = decoded.length > limit;
    const content_md = truncated ? decoded.slice(0, limit) : decoded;
    return {
      title: finalUrl.pathname.split('/').pop() || finalUrl.hostname,
      author: '',
      published_date: '',
      canonical_url: finalUrl.href,
      content_md,
      tables: [],
      truncated,
      total_chars: decoded.length,
      estimated_tokens: Math.ceil(content_md.length / 3),
    };
  }

  const doc = parse(decoded);
  const html = doc.childNodes.find((n) => n.tagName === 'html');
  const head = html?.childNodes?.find((n) => n.tagName === 'head');
  const body = html?.childNodes?.find((n) => n.tagName === 'body') || html || doc;

  const meta = new Map();
  let title = '';
  let canonical = '';
  for (const node of head?.childNodes || []) {
    if (node.tagName === 'title' && !title) title = cleanInline(textContent(node));
    if (node.tagName === 'link' && getAttr(node, 'rel').toLowerCase() === 'canonical') {
      canonical = getAttr(node, 'href').trim();
    }
    if (node.tagName === 'meta') {
      const key = (getAttr(node, 'property') || getAttr(node, 'name') || '').toLowerCase();
      const val = getAttr(node, 'content').trim();
      if (key && val && !meta.has(key)) meta.set(key, val);
    }
  }

  let canonicalUrl = finalUrl.href;
  if (canonical) {
    try {
      const u = new URL(canonical, finalUrl);
      if (/^https?:\/\//i.test(u.href)) canonicalUrl = u.href;
    } catch {}
  }

  const selected = selector ? findBySelector(body, selector) : null;
  const root = selected || findPrimaryRoot(body);
  const rawMd = nodeToMarkdown(root, finalUrl)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const matches = grep ? grepMarkdownLines(rawMd, grep, contextLines) : [];
  const limit = Math.max(1000, Math.min(300000, Number(maxChars) || 16000));
  const truncated = rawMd.length > limit;
  const content_md = grep && matches.length
    ? matches.map((m) => `[L${m.line}] ${m.context}`).join('\n---\n').slice(0, limit)
    : (truncated ? rawMd.slice(0, limit) : rawMd);
  const tables = extractTables(root);

  return {
    title: cleanInline(meta.get('og:title') || meta.get('twitter:title') || title).slice(0, 240) || finalUrl.hostname,
    author: cleanInline(meta.get('author') || meta.get('article:author') || '').slice(0, 120),
    published_date: cleanInline(
      meta.get('article:published_time') || meta.get('publishdate') || meta.get('date') || meta.get('og:updated_time') || ''
    ).slice(0, 64),
    canonical_url: canonicalUrl,
    content_md,
    matches,
    tables,
    truncated,
    total_chars: rawMd.length,
    estimated_tokens: Math.ceil(content_md.length / 3),
  };
}

export default publicResourceEndpoint(async ({ url, max_chars, selector, grep, context_lines, raw, visual }, res) => {
  if(visual)return res.status(200).json(await readVisual(url,visual));
  const isRaw = raw === '1' || raw === 'true';
  const { body, status, headers, url: finalUrl } = await publicResource(url, {
    limit: 512 * 1024,
    accept: isRaw
      ? 'text/markdown,text/plain,application/json,*/*;q=0.5'
      : 'text/html,application/xhtml+xml,text/markdown,text/plain,application/json,text/csv;q=0.9,*/*;q=0.5',
    prefixOnly: true,
  });
  if (status < 200 || status >= 300) {
    throw new RelayError(`目标站点返回 HTTP ${status}`, status === 404 ? 404 : 502);
  }
  const contentType = headers['content-type'] || '';
  if (isRaw) {
    if (!/^(?:text\/|application\/(?:json|octet-stream|x-yaml|yaml))/i.test(contentType) && contentType) {
      throw new RelayError(`该资源不是文本/Markdown 格式 (${contentType})`, 415);
    }
    const text = new TextDecoder('utf-8').decode(body);
    const limit = Math.max(1000, Math.min(300000, Number(max_chars) || 64000));
    return res.status(200).json({
      url: finalUrl.href,
      content_type: contentType,
      content: text.slice(0, limit),
      truncated: text.length > limit || body.length >= 512 * 1024,
      total_chars: text.length,
    });
  }
  if (!/^(?:text\/|application\/(?:xhtml\+xml|json))/i.test(contentType)) {
    throw new RelayError(`不支持抓取该内容类型 (${contentType || 'unknown'})，仅支持网页或文本资源`, 415);
  }
  const extracted = extractWebpageContent(body, finalUrl, contentType, Number(max_chars) || 16000, {
    selector: String(selector || '').trim(),
    grep: String(grep || '').trim(),
    contextLines: Number(context_lines) || 2,
  });
  if (body.length >= 512 * 1024) extracted.truncated = true;
  return res.status(200).json(extracted);
});
