import { randomInt } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const PROJECT_ROOT = process.cwd();
const POSTS_DIR = path.join(PROJECT_ROOT, "posts");
const OUTPUT_FILE = path.join(POSTS_DIR, "posts.json");
const BING_ORIGIN = "https://www.bing.com";
const BING_ARCHIVE = `${BING_ORIGIN}/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=zh-CN`;
const FALLBACK_COVER = "/assets/img/post-cover-fallback.jpg";

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function normalizeDate(value) {
  if (!value) return "1970-01-01";
  const str = String(value).trim();
  const hit = str.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
  if (hit) {
    return `${hit[1]}-${hit[2].padStart(2, "0")}-${hit[3].padStart(2, "0")}`;
  }
  return str;
}

function parseTags(frontmatter) {
  const fm = frontmatter.replace(/\r\n/g, "\n");

  const listBlock = fm.match(/(?:^|\n)tags:\s*\n((?:[ \t]*-[^\n]*\n?)*)/);
  if (listBlock && listBlock[1].trim()) {
    return listBlock[1]
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("-"))
      .map((line) => line.slice(1).trim())
      .filter(Boolean);
  }

  const inline = fm.match(/(?:^|\n)tags:\s*(.+)\s*(?:\n|$)/);
  if (!inline) return [];
  const raw = inline[1].trim();
  if (!raw) return [];

  if (raw.startsWith("[") && raw.endsWith("]")) {
    return raw
      .slice(1, -1)
      .split(",")
      .map((tag) => tag.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }

  return raw
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function parseDate(frontmatter) {
  const fm = frontmatter.replace(/\r\n/g, "\n");
  const hit = fm.match(/(?:^|\n)date:\s*(.+)\s*(?:\n|$)/);
  return normalizeDate(hit ? hit[1] : "");
}

function parseScalarField(frontmatter, fieldName) {
  const fm = frontmatter.replace(/\r\n/g, "\n");
  const hit = fm.match(new RegExp(`(?:^|\\n)${fieldName}:\\s*(.+)\\s*(?:\\n|$)`));
  if (!hit) return "";
  return String(hit[1]).trim().replace(/^["']|["']$/g, "");
}

function parseColumns(frontmatter) {
  const fm = frontmatter.replace(/\r\n/g, "\n");

  const listBlock = fm.match(/(?:^|\n)(?:column|columns|专栏):\s*\n((?:[ \t]*-[^\n]*\n?)*)/);
  if (listBlock && listBlock[1].trim()) {
    return listBlock[1]
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("-"))
      .map((line) => line.slice(1).trim())
      .map((item) => item.replace(/^["']|["']$/g, ""))
      .map((item) => item.replace(/[\\/]/g, "").trim())
      .filter(Boolean);
  }

  const inline = fm.match(/(?:^|\n)(?:column|columns|专栏):\s*(.+)\s*(?:\n|$)/);
  if (!inline) return [];
  const raw = inline[1].trim();
  if (!raw) return [];

  if (raw.startsWith("[") && raw.endsWith("]")) {
    return raw
      .slice(1, -1)
      .split(",")
      .map((item) => item.trim().replace(/^["']|["']$/g, ""))
      .map((item) => item.replace(/[\\/]/g, "").trim())
      .filter(Boolean);
  }

  return raw
    .split(",")
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .map((item) => item.replace(/[\\/]/g, "").trim())
    .filter(Boolean);
}

function stripFrontmatter(content) {
  const match = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?/);
  if (!match) return { frontmatter: "", body: content };
  return { frontmatter: match[1], body: content.slice(match[0].length) };
}

function extractTitle(body, relPath) {
  const hit = body.match(/^\s*#\s+(.+)$/m);
  if (hit) return hit[1].trim();
  const name = path.basename(relPath, ".md");
  return name;
}

function extractDescription(body, relPath) {
  const title = extractTitle(body, relPath);
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const h1Index = lines.findIndex((line) => /^\s*#\s+/.test(line));
  if (h1Index === -1) return title;

  for (let index = h1Index + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    const match = line.match(/^\*(?!\*)(.+?)(?<!\*)\*$/);
    return match ? match[1].trim() : title;
  }

  return title;
}

async function findAllMdFiles(dir) {
  /** @type {string[]} */
  const out = [];

  async function walk(current) {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (entry.isFile() && entry.name.endsWith(".md")) {
        out.push(toPosix(path.relative(POSTS_DIR, full)));
      }
    }
  }

  await walk(dir);
  out.sort();
  return out;
}

async function loadExistingCovers() {
  try {
    const raw = await fs.readFile(OUTPUT_FILE, "utf8");
    const items = JSON.parse(raw);
    if (!Array.isArray(items)) return new Map();
    const map = new Map();
    for (const item of items) {
      const cover = typeof item?.cover === "string" ? item.cover.trim() : "";
      if (item?.file && cover && cover !== FALLBACK_COVER && !cover.startsWith("https://bing.img.run/")) {
        map.set(String(item.file), cover);
      }
    }
    return map;
  } catch (err) {
    return new Map();
  }
}

async function fetchBingCovers() {
  try {
    const response = await fetch(BING_ARCHIVE, { signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { images } = await response.json();
    if (!Array.isArray(images)) throw new Error("响应中缺少 images");
    return [...new Set(images.flatMap(image => {
      if (typeof image?.url !== "string") return [];
      const match = image.url.match(/^\/th\?id=(OHR\.[\w.-]+\.jpg)(?:&|$)/);
      return match ? [`${BING_ORIGIN}/th?id=${match[1]}`] : [];
    }))];
  } catch (err) {
    console.warn("获取必应壁纸失败:", err?.message || err);
    return [];
  }
}

async function assignMissingCovers(posts, existingCovers) {
  const missing = posts.filter(post => !post.cover);
  if (!missing.length) return;

  const archived = [...new Set(existingCovers.values())].filter(
    cover => /^https:\/\/(?:www|cn)\.bing\.com\/th\?id=OHR\./.test(cover),
  );
  const recent = (await fetchBingCovers()).filter(cover => !archived.includes(cover));
  let available = [...archived];

  for (const post of missing) {
    if (!available.length) available = [...archived];
    const pool = recent.length ? recent : available;
    post.cover = pool.length ? pool.splice(randomInt(pool.length), 1)[0] : FALLBACK_COVER;
  }
}

async function buildPostsJson() {
  const mdFiles = await findAllMdFiles(POSTS_DIR);
  const existingCovers = await loadExistingCovers();
  const posts = [];

  for (const relPath of mdFiles) {
    const fullPath = path.join(POSTS_DIR, relPath);
    const raw = await fs.readFile(fullPath, "utf8");
    const { frontmatter, body } = stripFrontmatter(raw);
    const frontmatterTitle = parseScalarField(frontmatter, "title");
    const frontmatterDescription = parseScalarField(frontmatter, "description");
    posts.push({
      title: frontmatterTitle || extractTitle(body, relPath),
      description: frontmatterDescription || extractDescription(body, relPath),
      file: relPath,
      date: parseDate(frontmatter),
      tags: parseTags(frontmatter),
      columns: parseColumns(frontmatter),
      wordCount: body.trim().length,
      cover: existingCovers.get(relPath) || "",
    });
  }

  posts.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  await assignMissingCovers(posts, existingCovers);
  await fs.writeFile(OUTPUT_FILE, `${JSON.stringify(posts, null, 4)}\n`, "utf8");
  console.log(`已生成 posts.json，共 ${posts.length} 篇文章`);
}

buildPostsJson().catch((err) => {
  console.error("生成 posts.json 失败:", err);
  process.exit(1);
});
