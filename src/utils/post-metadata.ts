import fs from "node:fs/promises";
import path from "node:path";
import type { CollectionEntry } from "astro:content";

type PostEntry = CollectionEntry<"posts">;

export function normalizeDate(date: unknown): string {
  if (!date) return "1970-01-01";
  if (date instanceof Date) return date.toISOString().slice(0, 10);
  const text = String(date).trim();
  const match = text.match(/^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
  return match ? `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}` : text;
}

export function normalizeTags(tags: unknown): string[] {
  if (!tags) return [];
  const values = Array.isArray(tags) ? tags : String(tags).split(",");
  return values.map((tag) => String(tag).trim()).filter(Boolean);
}

export function postColumns(post: PostEntry): string[] {
  const data = post.data as PostEntry["data"] & { 专栏?: unknown };
  const columns = data.columns ?? data.column ?? data.专栏;
  if (!columns) return [];
  const values = Array.isArray(columns) ? columns : String(columns).split(",");
  return values
    .map((column) => String(column).trim().replace(/^["']|["']$/g, ""))
    .map((column) => column.replace(/[\\/]/g, "").trim())
    .filter(Boolean);
}

export function extractTitle(post: PostEntry): string {
  if (post.data.title) return String(post.data.title).trim();
  const heading = post.body.match(/^#\s+(.+)$/m);
  if (heading) return heading[1].trim();
  return post.id.replace(/\.md$/i, "").split("/").pop() || "untitled";
}

export async function readPostCovers(): Promise<Map<string, string>> {
  const covers = new Map<string, string>();
  try {
    const postsIndex = JSON.parse(await fs.readFile(path.join(process.cwd(), "posts", "posts.json"), "utf8"));
    if (Array.isArray(postsIndex)) {
      for (const entry of postsIndex) {
        if (!entry?.file || typeof entry.cover !== "string" || !entry.cover.trim()) continue;
        const file = String(entry.file);
        const cover = entry.cover.trim();
        covers.set(file, cover);
        covers.set(file.replace(/\.md$/i, ""), cover);
      }
    }
  } catch (error) {
    console.warn("读取 posts.json 失败:", error);
  }
  return covers;
}
