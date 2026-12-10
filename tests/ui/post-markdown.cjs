const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { statSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { inflateRawSync } = require("node:zlib");
const { pathToFileURL } = require("node:url");

let playwright;
try {
  playwright = require("playwright");
} catch {
  const windows = process.platform === "win32";
  const root = execFileSync(windows ? "npm.cmd" : "npm", ["root", "-g"], {
    encoding: "utf8",
    shell: windows,
  }).trim();
  playwright = createRequire(path.join(root, "package.json"))("playwright");
}

const base = process.env.BASE_URL || "http://127.0.0.1:4321";
const article = "/posts/2023/2204/";
const discussionArticle = "/posts/2026/2631/";
const descriptionArticle = "/posts/2026/2629/";
const attachment = "/assets/pdf/exam/高数下复习手册.pdf";
const longLine = `const answer = "${"long text ".repeat(30)}";`;
const plantSource = "读者 -> 文章 : 查看图表";
const markdown = `
## Markdown

1001. 第一项，${"测试长段落".repeat(25)}
      - 子项
        - [x] 已完成
1002. 第二项

~~~javascript
${longLine}
~~~

~~~mermaid
flowchart LR
  A[Start] --> B[Finish]
~~~

~~~mermaid
not a diagram
~~~

~~~puml
${plantSource}
~~~

~~~plantuml
invalid diagram
~~~

<div id="card" title="文字卡片" intro="没有封面的静态卡片"></div>
<filepreview src="/assets/测试.PDF?rev=2#page=2" size="旧尺寸"></filepreview>
<filepreview src="/assets/测试.PDF?rev=2" title="同一附件"></filepreview>
<filepreview src="/assets/未知大小.zip"></filepreview>
<filepreview src="https://example.com/path/extra.zip?download=1" title="外站附件" size="10 KB"></filepreview>
`;

async function checkInitialReadingUi(browser) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
  });
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  try {
    await context.route("**/*", async (route) => {
      const url = route.request().url();
      if (url.endsWith("/katex.min.css")) {
        await pending;
        return route.fulfill({ contentType: "text/css", body: "" });
      }
      if (url.endsWith("/assets/js/post-standalone.js")) await pending;
      return url.startsWith(base + "/") ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    await page.goto(base + "/posts/ml/1/", { waitUntil: "commit" });
    const toc = page.getByRole("navigation", { name: "文章目录" });
    const links = toc.getByRole("link");
    await links.first().waitFor();
    await page.locator(".header").waitFor();
    assert.notEqual(await page.evaluate(() => document.readyState), "complete");
    assert.equal(await page.locator(".toc-skeleton").count(), 0);
    assert(await page.locator("#prevPost[href], #nextPost[href]").first().isVisible());
    assert(await links.evaluateAll((anchors) => anchors.every((anchor) =>
      document.getElementById(decodeURIComponent(anchor.hash.slice(1))),
    )));

    release();
    await page.locator(".post-content .katex").first().waitFor();
    await toc.locator('a[aria-current="location"]').waitFor();

    const backToTop = page.locator(".back-to-top");
    assert(await backToTop.isHidden());
    assert.equal(await backToTop.getAttribute("tabindex"), "-1");
    const transitionVisibility = (top) => backToTop.evaluate((button, y) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Missing opacity transition")), 2000);
      const onEnd = (event) => {
        if (event.target !== button || event.propertyName !== "opacity") return;
        clearTimeout(timer);
        button.removeEventListener("transitionend", onEnd);
        resolve(getComputedStyle(button).visibility);
      };
      button.addEventListener("transitionend", onEnd);
      window.scrollTo({ top: y, behavior: "instant" });
    }), top);
    assert.equal(await transitionVisibility(700), "visible");
    assert.equal(await backToTop.getAttribute("tabindex"), "0");
    assert.equal(await transitionVisibility(0), "hidden");
    assert.equal(await backToTop.getAttribute("tabindex"), "-1");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => window.scrollTo({ top: 700, behavior: "instant" }));
    await backToTop.waitFor();
    await backToTop.press("Enter");
    await page.waitForFunction(() => window.scrollY === 0);
    assert(await page.locator("#post-start").evaluate((node) => document.activeElement === node));
  } finally {
    release();
    await context.close();
  }
}

async function checkArticleDescription(page) {
  await page.goto(base + descriptionArticle, { waitUntil: "domcontentloaded" });
  const trigger = page.getByRole("button", { name: "文章简介" });
  const description = page.locator("#post-description");
  const cover = page.locator(".post-hero");
  const meta = page.locator(".post-meta");
  const initialMetaY = (await meta.boundingBox()).y;
  const buttonBounds = await trigger.boundingBox();
  const coverBounds = await cover.boundingBox();
  const topInset = buttonBounds.y - coverBounds.y;
  const rightInset = coverBounds.x + coverBounds.width - (buttonBounds.x + buttonBounds.width);
  assert(topInset >= 12 && Math.abs(topInset - rightInset) <= 1);

  await trigger.press("Enter");
  await description.waitFor();
  assert.match(await description.locator("p").textContent(), /《咬文嚼字》/);
  const panelBounds = await description.boundingBox();
  assert(Math.abs(buttonBounds.x - (panelBounds.x + panelBounds.width) - 8) <= 1);
  assert(Math.abs(panelBounds.y - buttonBounds.y) <= 1);
  assert.equal((await meta.boundingBox()).y, initialMetaY);
  await page.keyboard.press("Escape");
  await description.waitFor({ state: "hidden" });

  // Reproduce the top of the trigger approaching the fixed navigation bar.
  await trigger.evaluate((button) => {
    const header = document.querySelector("body > .header");
    const delta = button.getBoundingClientRect().top - header.offsetHeight + 5;
    window.scrollBy({ top: delta, behavior: "instant" });
    document.querySelector("#post-description p").textContent = "长简介会在浮层里换行和滚动。".repeat(180);
    button.click();
  });
  await description.waitFor();
  assert(await description.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    const nav = document.querySelector("body > .header").getBoundingClientRect();
    const button = document.querySelector(".post-description-trigger").getBoundingClientRect();
    const point = document.elementFromPoint(bounds.left + 8, bounds.top + 8);
    return node.matches(":popover-open") && bounds.top >= nav.bottom + 7
      && bounds.top < button.bottom && bounds.bottom <= innerHeight - 11
      && bounds.left >= 11 && bounds.right <= document.documentElement.clientWidth - 11
      && node.contains(point) && node.scrollHeight > node.clientHeight;
  }));
  await page.mouse.click(4, 4);
  await description.waitFor({ state: "hidden" });
}

async function checkArticleDiscussion(page, width) {
  await page.emulateMedia({ reducedMotion: width === 320 ? "reduce" : "no-preference" });
  await page.goto(base + discussionArticle, { waitUntil: "domcontentloaded" });
  const paragraph = page.locator(".post-content p").filter({ hasText: "关于这部电影的讨论又多了起来" }).first();
  await paragraph.scrollIntoViewIfNeeded();
  const layout = () => page.locator(".post-layout-wrap").evaluate((node) => {
    const { x, width } = node.getBoundingClientRect();
    return { x, width };
  });
  const initialLayout = await layout();
  if (width === 1440) {
    assert(await page.evaluate(() => innerWidth > document.documentElement.clientWidth));
  }
  const dialog = page.locator("dialog.post-annotation-modal");
  await dialog.waitFor({ state: "attached" });
  await dialog.evaluate((node) => {
    node.addEventListener("transitionend", (event) => {
      if (event.target !== node || event.propertyName !== "opacity" || event.pseudoElement) return;
      node.dataset[node.open ? "entered" : "exited"] = "true";
    });
  });
  const selection = "关于这部电影的讨论又多了起来";
  const selectPassage = () => paragraph.evaluate((node, selection) => {
    const text = node.firstChild;
    const start = text.textContent.indexOf(selection);
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + selection.length);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, selection);
  await selectPassage();
  const comment = page.getByRole("button", { name: "评论这段" });
  await comment.press("Enter");
  await page.getByRole("dialog", { name: "段落讨论" }).waitFor();
  assert.deepEqual(await layout(), initialLayout);
  if (width !== 320) await page.locator('dialog[data-entered="true"]').waitFor();
  assert.equal(await dialog.locator("blockquote").textContent(), selection);
  assert(await dialog.getByText("评论 0").isVisible());
  assert(await dialog.getByRole("status").isVisible());
  assert(await dialog.getByRole("button", { name: "关闭段落讨论" }).evaluate((node) => node === document.activeElement));
  assert(await dialog.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight;
  }));
  assert(await dialog.evaluate((node) =>
    getComputedStyle(node).backgroundColor === getComputedStyle(node.querySelector("header")).backgroundColor,
  ));

  const profile = dialog.locator(".post-annotation-profile");
  await profile.locator("summary").click();
  await dialog.getByLabel("头像类型").selectOption("image");
  assert(await dialog.getByLabel("头像图片地址").isVisible());
  assert(await dialog.getByRole("group", { name: "头像颜色" }).isHidden());
  await dialog.getByLabel("头像类型").selectOption("color");
  await dialog.getByRole("button", { name: "绿色" }).click();
  assert.equal(await dialog.getByRole("button", { name: "绿色" }).getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await layout(), initialLayout);
  if (width !== 320) assert.equal(await dialog.getAttribute("data-exited"), "true");
  assert(await paragraph.evaluate((node) => node === document.activeElement));

  await selectPassage();
  await comment.click();
  await page.getByRole("dialog", { name: "段落讨论" }).waitFor();
  await page.mouse.click(4, 4);
  await dialog.waitFor({ state: "hidden" });
}

async function main() {
  const { createMarkdownProcessor } = await import("@astrojs/markdown-remark");
  const { default: config } = await import("../../astro.config.mjs");
  const processor = await createMarkdownProcessor(config.markdown);
  const fixture = (await processor.render(markdown, {
    fileURL: pathToFileURL(path.resolve("posts/fixture.md")),
  })).code;

  const browser = await playwright.chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    await checkInitialReadingUi(browser);
    for (const width of [320, 1440]) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        colorScheme: "dark",
        permissions: ["clipboard-read", "clipboard-write"],
      });
      let renderedPlantSource;
      let attachmentChecks = 0;
      await context.route("**/*", async (route) => {
        const url = route.request().url();
        if (url === base + article + "?fixture") {
          const response = await route.fetch();
          const original = await response.text();
          const body = original.replace(/<div id="content" class="post-content">/, (tag) => tag + fixture);
          assert.notEqual(body, original);
          return route.fulfill({ response, body });
        }
        if (url.startsWith("https://www.plantuml.com/plantuml/svg/")) {
          const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
          const base64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
          const encoded = url.split("/").at(-1).replace(/./g, (char) => base64[alphabet.indexOf(char)]);
          const source = inflateRawSync(Buffer.from(encoded, "base64")).toString();
          const valid = source.includes(plantSource);
          if (valid) renderedPlantSource = source;
          return route.fulfill({
            status: valid ? 200 : 400,
            contentType: "image/svg+xml",
            headers: { "access-control-allow-origin": "*" },
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="100"><rect width="600" height="100" fill="blue"/></svg>',
          });
        }
        if (route.request().method() === "HEAD") {
          const pathname = decodeURIComponent(new URL(url).pathname);
          if (pathname === "/assets/测试.PDF") {
            attachmentChecks += 1;
            return route.fulfill({ headers: { "content-length": "1536", "content-type": "application/pdf" } });
          }
          if (pathname === "/assets/未知大小.zip") return route.fulfill({ status: 405 });
        }
        return url.startsWith(base + "/") ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.goto(base + article, { waitUntil: "domcontentloaded" });
      await page.locator(".post-code-block pre[data-language=cpp] .line").first().waitFor();
      assert.equal(await page.locator('script[src*="highlight.js"],script[src*="mermaid"]').count(), 0);
      await page.goto(base + article + "?fixture", { waitUntil: "domcontentloaded" });

      const block = page.locator(".post-code-block").first();
      const wrap = block.getByRole("button", { name: "自动换行" });
      await wrap.waitFor();
      const pre = block.locator("pre");
      const toolbar = block.locator(".post-code-toolbar");
      const toolbarX = (await toolbar.boundingBox()).x;
      assert(await pre.evaluate((node) => {
        node.scrollLeft = node.scrollWidth;
        return node.scrollLeft > 0;
      }));
      assert.equal((await toolbar.boundingBox()).x, toolbarX);
      await wrap.click();
      assert.equal(await wrap.getAttribute("aria-pressed"), "true");
      assert(await pre.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
      const copy = block.getByRole("button", { name: "复制", exact: true });
      await copy.click();
      await block.getByRole("button", { name: "已复制" }).waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), longLine);

      const list = page.locator('.post-content ol[start="1001"]');
      assert(await list.evaluate((node) => {
        const indent = parseFloat(getComputedStyle(node).paddingInlineStart);
        return indent >= 44 && node.querySelector("ul ul input:checked");
      }));
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

      const mermaid = page.locator('[data-post-diagram="mermaid"]').first();
      await mermaid.scrollIntoViewIfNeeded();
      const svg = mermaid.locator(".post-diagram-preview svg");
      await svg.waitFor();
      const darkId = await svg.getAttribute("id");
      const token = pre.locator(".line span").first();
      const darkColor = await token.evaluate((node) => getComputedStyle(node).color);
      await page.evaluate(() => {
        document.documentElement.dataset.siteTheme = "light";
        document.documentElement.dataset.siteResolvedTheme = "light";
        document.body.classList.remove("dark-mode");
      });
      await svg.locator(`xpath=self::*[@id != "${darkId}"]`).waitFor();
      assert.notEqual(await token.evaluate((node) => getComputedStyle(node).color), darkColor);
      await mermaid.getByText("图表源码").click();
      assert.match(await mermaid.locator("pre:visible").textContent(), /A\[Start\] --> B\[Finish\]/);

      const brokenMermaid = page.locator('[data-post-diagram="mermaid"]').last();
      await brokenMermaid.scrollIntoViewIfNeeded();
      await brokenMermaid.getByText("图表渲染失败，已展开源码。").waitFor();
      assert.equal(await brokenMermaid.locator("pre:visible").textContent(), "not a diagram");

      const plant = page.locator('[data-post-diagram="plantuml"]').first();
      await plant.scrollIntoViewIfNeeded();
      const image = plant.locator(".post-diagram-preview img");
      await image.waitFor();
      assert.equal(await image.evaluate((node) => node.naturalWidth), 600);
      assert.equal(renderedPlantSource, `@startuml\n${plantSource}\n@enduml`);
      if (width === 320) assert(await plant.locator(".post-diagram-preview").evaluate((node) => node.scrollWidth > node.clientWidth));
      const brokenPlant = page.locator('[data-post-diagram="plantuml"]').last();
      await brokenPlant.scrollIntoViewIfNeeded();
      await brokenPlant.getByText("图表渲染失败，已展开源码。").waitFor();
      assert.equal(await brokenPlant.locator("pre:visible").textContent(), "invalid diagram");

      const fileSizes = page.locator("[data-file-size]");
      await fileSizes.nth(1).waitFor();
      assert.equal(await fileSizes.nth(0).textContent(), "1.5 KiB");
      assert.equal(await fileSizes.nth(1).textContent(), "1.5 KiB");
      assert.equal(attachmentChecks, 1);
      assert.equal(await fileSizes.nth(2).isHidden(), true);
      assert.equal(await fileSizes.nth(3).textContent(), "10 KB");
      assert.equal(await page.getByRole("link", { name: "打开文件 外站附件" }).getAttribute("target"), "_blank");
      const sampleFrame = page.locator(".post-file-preview-frame").first();
      assert.equal(await sampleFrame.getAttribute("data-src"), "/assets/测试.PDF?rev=2#page=2");
      assert.equal(await sampleFrame.getAttribute("src"), null);
      assert(await page.getByText("文字卡片").isVisible());

      await page.emulateMedia({ colorScheme: width === 320 ? "dark" : "light" });
      await page.goto(base + "/posts/ml/1/", { waitUntil: "domcontentloaded" });
      const card = page.locator("a.post-inline-card");
      await card.scrollIntoViewIfNeeded();
      const beforeHover = await card.boundingBox();
      await card.hover();
      assert.deepEqual(await card.boundingBox(), beforeHover);
      assert.deepEqual(await card.evaluate((node) => {
        const style = getComputedStyle(node);
        return [style.boxShadow, style.backdropFilter, style.transform];
      }), ["none", "none", "none"]);
      assert.equal(await card.locator("h3").count(), 0);
      assert.equal(await card.getAttribute("aria-haspopup"), null);
      assert.match(await card.getAttribute("href"), /^https:\/\//);
      assert(await page.locator(".post-note.is-tip").first().isVisible());

      await page.goto(base + "/posts/2026/2611/", { waitUntil: "domcontentloaded" });
      const disclosure = page.locator(".post-disclosure");
      assert(await disclosure.locator("ul").isHidden());
      await disclosure.locator("summary").press("Enter");
      assert(await disclosure.locator("ul").isVisible());
      await disclosure.locator("summary").press("Space");
      assert(await disclosure.locator("ul").isHidden());

      const size = page.locator("[data-file-size]");
      await size.waitFor();
      const kib = statSync(path.resolve(attachment.slice(1))).size / 1024;
      assert.equal(await size.textContent(), `${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(kib)} KiB`);
      const preview = page.locator(".post-file-preview-toggle");
      const frame = page.locator(".post-file-preview-frame");
      assert.equal(await frame.getAttribute("src"), null);
      const downloadLink = page.getByRole("link", { name: /^下载 / });
      const [download] = await Promise.all([page.waitForEvent("download"), downloadLink.press("Enter")]);
      assert.equal(download.suggestedFilename(), attachment.split("/").at(-1));
      assert.equal(await preview.getAttribute("aria-expanded"), "false");
      await preview.press("Space");
      assert.equal(await preview.getAttribute("aria-expanded"), "true");
      assert.equal(decodeURI(await frame.getAttribute("src")), attachment + "#view=FitH");
      assert(await frame.isVisible());
      assert(await page.getByRole("link", { name: "在新窗口打开 PDF" }).isVisible());
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.getByRole("button", { name: /^收起 / }).press("Enter");
      assert(await frame.isHidden());

      await page.goto(base + "/posts/2026/2614/", { waitUntil: "domcontentloaded" });
      const files = page.locator(".post-file-preview");
      assert.equal(await files.count(), 2);
      await files.last().getByRole("button", { name: "预览 四套模拟题" }).click();
      assert(await files.last().locator("iframe").isVisible());
      assert.equal(await files.first().locator("iframe").getAttribute("src"), null);
      await checkArticleDescription(page);
      await checkArticleDiscussion(page, width);
      assert.deepEqual(pageErrors, []);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  console.log("Article Markdown, embeds and discussion passed at 320px and 1440px");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
