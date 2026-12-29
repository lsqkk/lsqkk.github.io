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

function extractTables(root, maxTables = 6) {
  const tables = [];
  function walk(node) {
    if (!node || tables.length >= maxTables) return;
    if (SKIP_TAGS.has(node.tagName)) return;
    if (node.tagName === 'table') {
      const headers = [];
      const rows = [];
      const collectRows = (el) => {
        for (const ch of el.childNodes || []) {
          if (ch.tagName === 'tr') {
            const cells = (ch.childNodes || [])
              .filter((c) => c.tagName === 'th' || c.tagName === 'td')
              .map((c) => cleanInline(textContent(c)).slice(0, 160));
            if (!cells.length) continue;
            const isHeader = (ch.childNodes || []).some((c) => c.tagName === 'th') && !headers.length && !rows.length;
            if (isHeader) headers.push(...cells);
            else if (rows.length < 40) rows.push(cells);
          } else if (['thead', 'tbody', 'tfoot'].includes(ch.tagName)) {
            collectRows(ch);
          }
        }
      };
      collectRows(node);
      if (headers.length || rows.length) {
        tables.push({ headers, rows });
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

export function extractWebpageContent(htmlBuffer, finalUrl, contentType = '', maxChars = 16000) {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1]
    || /charset\s*=\s*["']?([\w-]+)/i.exec(htmlBuffer.toString('latin1', 0, 4096))?.[1]
    || 'utf-8';
  let decoder;
  try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder('utf-8'); }
  const decoded = decoder.decode(htmlBuffer);

  const isPlain = /^(?:text\/plain|text\/markdown|application\/json|text\/csv)/i.test(contentType);
  if (isPlain) {
    const limit = Math.max(1000, Math.min(32000, Number(maxChars) || 16000));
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

  const root = findPrimaryRoot(body);
  const rawMd = nodeToMarkdown(root, finalUrl)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const limit = Math.max(1000, Math.min(32000, Number(maxChars) || 16000));
  const truncated = rawMd.length > limit;
  const content_md = truncated ? rawMd.slice(0, limit) : rawMd;
  const tables = extractTables(root);

  return {
    title: cleanInline(meta.get('og:title') || meta.get('twitter:title') || title).slice(0, 240) || finalUrl.hostname,
    author: cleanInline(meta.get('author') || meta.get('article:author') || '').slice(0, 120),
    published_date: cleanInline(
      meta.get('article:published_time') || meta.get('publishdate') || meta.get('date') || meta.get('og:updated_time') || ''
    ).slice(0, 64),
    canonical_url: canonicalUrl,
    content_md,
    tables,
    truncated,
    total_chars: rawMd.length,
    estimated_tokens: Math.ceil(content_md.length / 3),
  };
}

export default publicResourceEndpoint(async ({ url, max_chars }, res) => {
  const { body, status, headers, url: finalUrl } = await publicResource(url, {
    limit: 512 * 1024,
    accept: 'text/html,application/xhtml+xml,text/markdown,text/plain,application/json,text/csv;q=0.9,*/*;q=0.5',
    prefixOnly: true,
  });
  if (status < 200 || status >= 300) {
    throw new RelayError(`目标站点返回 HTTP ${status}`, status === 404 ? 404 : 502);
  }
  const contentType = headers['content-type'] || '';
  if (!/^(?:text\/|application\/(?:xhtml\+xml|json))/i.test(contentType)) {
    throw new RelayError(`不支持抓取该内容类型 (${contentType || 'unknown'})，仅支持网页或文本资源`, 415);
  }
  const extracted = extractWebpageContent(body, finalUrl, contentType, Number(max_chars) || 16000);
  return res.status(200).json(extracted);
});
