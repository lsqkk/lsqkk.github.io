import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  const root = process.cwd();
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

  const normalizeInternalPath = (link, prefix = "") => {
    if (!link) return "";
    const raw = String(link).trim();
    if (!raw) return "";
    if (raw.startsWith("http://") || raw.startsWith("https://")) return "";
    if (raw.startsWith("/")) return normalizePath(raw);
    if (prefix) return normalizePath(`/${prefix}/${raw}`);
    return normalizePath(`/${raw}`);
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

  const extraEntries = [];
  const loadJson = async (relPath) => {
    try {
      const raw = await fs.readFile(path.join(root, relPath), "utf-8");
      return JSON.parse(raw);
    } catch {
      return null;
    }
  };

  const toolData = await loadJson(path.join("assets", "pages", "tool", "tool.json"));
  if (toolData?.categories) {
    toolData.categories.forEach((cat) => {
      (cat.tools || []).forEach((tool) => {
        const pathValue = normalizeInternalPath(tool.url || tool.link || "");
        if (!pathValue) return;
        extraEntries.push({ path: pathValue, title: tool.name || pathValue });
      });
    });
  }

  const gamesData = await loadJson(path.join("assets", "pages", "games", "game.json"));
  if (gamesData) {
    ["multiplayer", "singlePlayer", "classic"].forEach((key) => {
      (gamesData[key] || []).forEach((game) => {
        const pathValue = normalizeInternalPath(game.link || "", "games");
        if (!pathValue) return;
        const directoryHref = game.link.endsWith("/") ? `/${pathValue}/` : undefined;
        extraEntries.push({ path: pathValue, title: game.name || pathValue, href: directoryHref });
      });
    });
  }

  const labData = await loadJson(path.join("assets", "pages", "a", "projects.json"));
  if (labData?.categories) {
    labData.categories.forEach((cat) => {
      (cat.projects || []).forEach((proj) => {
        const pathValue = normalizeInternalPath(proj.link || "", "a");
        if (!pathValue) return;
        extraEntries.push({ path: pathValue, title: proj.name || pathValue });
      });
    });
  }

  const blogData = await loadJson(path.join("assets", "pages", "blog", "functions.json"));
  if (blogData?.categories) {
    blogData.categories.forEach((cat) => {
      (cat.functions || []).forEach((fn) => {
        const pathValue = normalizeInternalPath(fn.link || "");
        if (!pathValue) return;
        extraEntries.push({ path: pathValue, title: fn.name || pathValue });
      });
    });
  }

  const mergedMap = new Map();
  entries.forEach((item) => mergedMap.set(item.path, item));
  for (const item of extraEntries) {
    if (!item.path) continue;
    if (mergedMap.has(item.path)) continue;
    const { href } = await readPage(item.path);
    mergedMap.set(item.path, { ...item, href: item.href ?? href });
  }

  const outPath = path.join(distJsonDir, "site-pages.json");
  await fs.writeFile(outPath, JSON.stringify(Array.from(mergedMap.values()), null, 2), "utf-8");
}
