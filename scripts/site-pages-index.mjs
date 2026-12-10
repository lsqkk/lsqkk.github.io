import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import registry from "../assets/data/features.json" with { type: "json" };

export default function sitePagesIndex() {
  return {
    name: "site-pages-index",
    hooks: {
      "astro:build:done": async ({ dir }) => {
        await writeSitePagesIndex(fileURLToPath(dir));
      },
    },
  };
}

async function writeSitePagesIndex(distRoot) {
  const distJsonDir = path.join(distRoot, "json");
  await fs.mkdir(distJsonDir, { recursive: true });

  const readIfExists = async (target) => {
    try {
      return await fs.readFile(target, "utf-8");
    } catch {
      return "";
    }
  };

  const extractLocs = (xml) => {
    if (!xml) return [];
    const locs = [];
    const re = /<loc>([^<]+)<\/loc>/g;
    let match;
    while ((match = re.exec(xml))) {
      locs.push(match[1].trim());
    }
    return locs;
  };

  const normalizePath = (url) => {
    try {
      const parsed = new URL(url, "https://lsqkk.github.io");
      return parsed.pathname.replace(/^\//, "").replace(/\/$/, "");
    } catch {
      return String(url || "").replace(/^\//, "").replace(/\/$/, "");
    }
  };

  const sitemapCandidates = [
    path.join(distRoot, "sitemap-index.xml"),
    path.join(distRoot, "sitemap.xml"),
    path.join(distRoot, "sitemap-0.xml"),
  ];

  let sitemapXml = "";
  for (const candidate of sitemapCandidates) {
    sitemapXml = await readIfExists(candidate);
    if (sitemapXml) break;
  }

  const urlSet = new Set();
  if (sitemapXml.includes("<sitemapindex")) {
    const childLocs = extractLocs(sitemapXml);
    for (const child of childLocs) {
      const childPath = normalizePath(child);
      const childXml = await readIfExists(path.join(distRoot, childPath));
      extractLocs(childXml).forEach((loc) => {
        const pathValue = normalizePath(loc);
        if (pathValue) urlSet.add(pathValue);
      });
    }
  } else {
    extractLocs(sitemapXml).forEach((loc) => {
      const pathValue = normalizePath(loc);
      if (pathValue) urlSet.add(pathValue);
    });
  }

  const readPage = async (pathValue) => {
    let slug = pathValue;
    try { slug = decodeURI(pathValue); } catch {}
    const href = `/${pathValue}`;
    const candidates = pathValue.endsWith(".html")
      ? [[slug, href]]
      : [[`${slug}/index.html`, `${href}/`], [`${slug}.html`, href]];
    for (const [file, route] of candidates) {
      const html = await readIfExists(path.join(distRoot, file));
      if (!html) continue;
      return { href: route, title: html.match(/<title>([^<]+)<\/title>/i)?.[1].trim() || href };
    }
    return { href, title: href };
  };

  const entries = [];
  for (const pathValue of urlSet) {
    entries.push({
      path: pathValue,
      ...await readPage(pathValue),
    });
  }

  const mergedMap = new Map(entries.map(item => [item.path, item]));
  for (const feature of Object.values(registry.features)) {
    if (!feature.href.startsWith('/')) continue;
    const pathValue = normalizePath(feature.href);
    if (mergedMap.has(pathValue)) continue;
    const { href } = await readPage(pathValue);
    mergedMap.set(pathValue, { path: pathValue, title: feature.name, href });
  }

  const outPath = path.join(distJsonDir, "site-pages.json");
  await fs.writeFile(outPath, JSON.stringify(Array.from(mergedMap.values()), null, 2), "utf-8");
}
