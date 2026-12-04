import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { getCollection, render } from 'astro:content';
import { parseFragment, serialize } from 'parse5';
import type { DefaultTreeAdapterTypes } from 'parse5';
import postsIndex from '../../../posts/posts.json';
import { SITE_TITLE, SITE_URL } from '@siteConfig';
import { buildPostCaseMap, resolveCaseSlug } from '../../utils/post-case-map';

const omitted = new Set(['script', 'style', 'iframe', 'object', 'embed', 'form', 'button', 'input', 'textarea', 'template']);
const linkAttributes = new Set(['href', 'src', 'poster']);
const safeAttributes = new Set(['alt', 'title', 'lang', 'dir', 'colspan', 'rowspan', 'width', 'height', 'start', 'open']);

function escapeXml(text: string) {
  return text.replace(/[<>&"']/g, character => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;',
  })[character]!);
}

function articleHtml(html: string, url: URL) {
  const fragment = parseFragment(html);
  function clean(parent: DefaultTreeAdapterTypes.ParentNode) {
    parent.childNodes = parent.childNodes.filter(node => {
      if (!('tagName' in node)) return node.nodeName === '#text';
      if (omitted.has(node.tagName) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return false;
      node.attrs = node.attrs.filter(attribute => {
        if (safeAttributes.has(attribute.name)) return true;
        if (!linkAttributes.has(attribute.name) || !attribute.value.trim()) return false;
        try {
          const target = new URL(attribute.value, url);
          if (!['https:', 'http:'].includes(target.protocol)) return false;
          attribute.value = target.href;
          return true;
        } catch { return false; }
      });
      clean(node);
      return true;
    });
  }
  clean(fragment);
  return serialize(fragment);
}

export async function GET() {
  const [entries, caseMap, container] = await Promise.all([
    getCollection('posts'), buildPostCaseMap(), AstroContainer.create(),
  ]);
  const bySlug = new Map(entries.map(entry => [entry.id.replace(/\.md$/i, '').toLowerCase(), entry]));
  const items = [];
  for (const post of postsIndex.slice(0, 50)) {
    const slug = post.file.replace(/\.md$/i, '').replace(/\\/g, '/');
    const entry = bySlug.get(slug.toLowerCase());
    if (!entry) continue;
    const link = new URL('/posts/' + resolveCaseSlug(slug, caseMap), SITE_URL);
    const { Content } = await render(entry);
    const rendered = await container.renderToString(Content);
    const html = articleHtml(rendered, new URL(link.pathname + '/', SITE_URL));
    const summary = String(entry.data.description || '');
    items.push(`<item>
      <title>${escapeXml(post.title)}</title>
      <link>${escapeXml(link.href)}</link>
      <guid isPermaLink="true">${escapeXml(link.href)}</guid>
      <pubDate>${new Date(post.date + 'T00:00:00+08:00').toUTCString()}</pubDate>
      ${summary ? `<description>${escapeXml(escapeXml(summary))}</description>` : ''}
      <content:encoded>${escapeXml(html)}</content:encoded>
    </item>`);
  }
  const self = new URL('/posts/rss-full.xml', SITE_URL);
  return new Response(`<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${escapeXml(SITE_TITLE)} · 全文</title>
    <link>${escapeXml(SITE_URL)}/</link>
    <atom:link href="${self.href}" rel="self" type="application/rss+xml" />
    <description>奇夸克的文章全文订阅</description>
    <language>zh-cn</language>
    ${items.join('\n')}
  </channel>
</rss>`, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
}
