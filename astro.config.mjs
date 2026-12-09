import path from "node:path";
import fs from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import sitemapCompat from "./scripts/sitemap-compat.mjs";
import directoryPages from "./scripts/directory-pages.mjs";
import sitePagesIndex from "./scripts/site-pages-index.mjs";
import { rehypePostCard, rehypeFilePreview, rehypeNote } from "./scripts/post-embeds.mjs";
import optimizeStatic from "./scripts/optimize-static.mjs";
import { diagramLanguages, rehypePostMarkdown } from "./scripts/post-markdown.mjs";
import retiredPages from "./src/config/retired-pages.json" with { type: "json" };
import rehypeRaw from "rehype-raw";

const API_BASE_PLACEHOLDER = "__API_BASE__";
const ROOT = process.cwd();
const API_JSON_PATH = path.join(ROOT, "src", "config", "json", "api.json");

function apiBaseInjector() {
  return {
    name: "api-base-injector",
    hooks: {
      "astro:build:done": async ({ dir }) => {
        let apiBase = "https://api.130923.xyz";
        try {
          const config = JSON.parse(await fs.readFile(API_JSON_PATH, "utf8"));
          if (typeof config?.apiBase === "string" && config.apiBase.trim()) {
            apiBase = config.apiBase.trim();
          }
        } catch (err) {
          console.warn("[api-base-injector] Failed to read api.json, using default.", err);
        }

        if (!apiBase || !apiBase.includes("http")) return;

        const distRoot = fileURLToPath(dir);
        const textExts = new Set([".js", ".css", ".html", ".json", ".xml", ".svg"]);

        const walk = async (dirPath) => {
          const entries = await fs.readdir(dirPath, { withFileTypes: true });
          for (const entry of entries) {
            const full = path.join(dirPath, entry.name);
            if (entry.isDirectory()) {
              await walk(full);
              continue;
            }
            const ext = path.extname(entry.name).toLowerCase();
            if (!textExts.has(ext)) continue;
            const content = await fs.readFile(full, "utf-8");
            if (!content.includes(API_BASE_PLACEHOLDER)) continue;
            const injected = content.split(API_BASE_PLACEHOLDER).join(apiBase);
            await fs.writeFile(full, injected, "utf-8");
          }
        };

        await walk(distRoot);
      },
    },
  };
}

export default defineConfig({
  site: "https://lsqkk.github.io", // canonical URL (also in src/config/site.js)
  integrations: [{
    name: "quark-site-services",
    hooks: {
      "astro:config:setup": ({ injectScript }) => {
        injectScript("head-inline", `
          const interactionStyle = document.createElement('link');
          interactionStyle.rel = 'stylesheet';
          interactionStyle.href = '/assets/css/interaction.css';
          document.head.append(interactionStyle);
        `);
        injectScript("head-inline", `try {
          const { theme, motion } = JSON.parse(localStorage.getItem('quark_site_preferences') || '{}');
          if (!document.documentElement.hasAttribute('data-system-theme') && (theme === 'light' || theme === 'dark')) document.documentElement.dataset.siteTheme = theme;
          if (motion === 'reduce') document.documentElement.dataset.motion = 'reduce';
        } catch {}`);
        injectScript("page", `const entry = '/assets/js/site-services.mjs'; import(/* @vite-ignore */ entry);
          const controls = '/assets/js/interaction.mjs'; import(/* @vite-ignore */ controls);`);
      },
    },
  }, sitemap({
    filter(url) {
      const pathname = new URL(url).pathname.replace(/\/index(?:\.html)?\/?$/, "").replace(/\/$/, "");
      return !retiredPages.some(page => page.path === pathname);
    },
    serialize(item) {
      const url = new URL(item.url);
      url.pathname = url.pathname.replace(/\/index(?:\.html)?\/?$/, '/').replace(/\/?$/, '/');
      return { ...item, url: url.href };
    },
  }), sitemapCompat(), directoryPages(), apiBaseInjector(), sitePagesIndex(), optimizeStatic()],
  redirects: process.argv.includes("dev") ? buildDevRedirects() : undefined,
  markdown: {
    syntaxHighlight: { type: "shiki", excludeLangs: diagramLanguages },
    shikiConfig: { themes: { light: "github-light", dark: "github-dark" } },
    remarkRehype: {
      allowDangerousHtml: true,
    },
    rehypePlugins: [rehypeRaw, rehypePostCard, rehypeFilePreview, rehypeNote, rehypePostMarkdown],
  },
  build: {
    format: "file",
    assets: "assets",
  },
  vite: {
    build: {
      cssMinify: "lightningcss",
      minify: "esbuild",
    },
    resolve: {
      alias: {
        "@siteConfig": path.resolve("src/config/site.js"),
      },
    },
    plugins: [devApiBase()],
  },
});

/**
 * In production `__API_BASE__` is replaced after the build. In dev the
 * placeholder is left in `<script src="__API_BASE__/api/...">` and Vite tries
 * to resolve it as a module. Replace it for dev so the preview server runs.
 */
function devApiBase() {
  let apiBase = "";
  try {
    apiBase = JSON.parse(
      readFileSync(API_JSON_PATH, "utf8"),
    ).apiBase || "";
  } catch {
    // keep the placeholder when the config is unavailable
  }
  return {
    name: "dev-api-base",
    apply: "serve",
    enforce: "pre",
    transform(code) {
      if (!apiBase || !code.includes(API_BASE_PLACEHOLDER)) return null;
      return { code: code.split(API_BASE_PLACEHOLDER).join(apiBase), map: null };
    },
  };
}

/**
 * `build.format: "file"` turns `pages/x/index/index.astro` into `x/index.html`,
 * so GitHub Pages serves it at `/x`. Astro dev instead exposes `/x/index`,
 * which makes directory links 404 locally. Add redirects in dev only;
 * production output is untouched.
 */
function buildDevRedirects() {
  const pagesDir = path.join(ROOT, "src", "pages");
  const redirects = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name === "index.astro" && path.basename(dir) === "index") {
        const rel = path.relative(pagesDir, path.dirname(dir)).split(path.sep).join("/");
        if (!rel) continue;
        redirects[`/${rel}`] = `/${rel}/index`;
      }
    }
  };
  walk(pagesDir);
  return redirects;
}
