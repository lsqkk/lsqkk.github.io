import path from "node:path";
import { readdirSync } from "node:fs";
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import sitemapCompat from "./scripts/sitemap-compat.mjs";
import directoryPages from "./scripts/directory-pages.mjs";
import sitePagesIndex from "./scripts/site-pages-index.mjs";
import { rehypePostEmbeds } from "./scripts/post-embeds.mjs";
import optimizeStatic from "./scripts/optimize-static.mjs";
import { diagramLanguages, rehypePostMarkdown } from "./scripts/post-markdown.mjs";
import retiredPages from "./src/config/retired-pages.json" with { type: "json" };
import rehypeRaw from "rehype-raw";

import { injectApiBase } from "./src/config/api-base.mjs";

const ROOT = process.cwd();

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
          if (!document.querySelector('script[src="/assets/js/app-dialog.js"]')) {
            const dialogScript = document.createElement('script');
            dialogScript.src = '/assets/js/app-dialog.js';
            dialogScript.defer = true;
            document.head.append(dialogScript);
          }
        `);
        injectScript("head-inline", `try {
          const { theme, motion } = JSON.parse(localStorage.getItem('quark_site_preferences') || '{}');
          if (!document.documentElement.hasAttribute('data-system-theme') && (theme === 'light' || theme === 'dark')) document.documentElement.dataset.siteTheme = theme;
          if (motion === 'reduce') document.documentElement.dataset.motion = 'reduce';
        } catch {}`);
        injectScript("page", `import '/src/scripts/floating-glass.js';
          const entry = '/assets/js/site-services.mjs'; import(/* @vite-ignore */ entry);
          const controls = '/assets/js/interaction.mjs'; import(/* @vite-ignore */ controls);
          const glassSelect = '/assets/js/glass-select.mjs'; import(/* @vite-ignore */ glassSelect);
          const glassTooltip = '/assets/js/glass-tooltip.mjs'; import(/* @vite-ignore */ glassTooltip);
          const glassExtra = '/assets/js/glass-controls-extra.mjs'; import(/* @vite-ignore */ glassExtra);`);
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
  }), sitemapCompat(), directoryPages(), sitePagesIndex(), optimizeStatic()],
  redirects: process.argv.includes("dev") ? buildDevRedirects() : undefined,
  markdown: {
    syntaxHighlight: { type: "shiki", excludeLangs: diagramLanguages },
    shikiConfig: { themes: { light: "github-light", dark: "github-dark" } },
    remarkRehype: {
      allowDangerousHtml: true,
    },
    rehypePlugins: [rehypeRaw, rehypePostEmbeds, rehypePostMarkdown],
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
    plugins: [{
      name: "site-api-base",
      enforce: "pre",
      transform(code) {
        const injected = injectApiBase(code);
        return injected === code ? null : { code: injected, map: null };
      },
    }],
  },
});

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
