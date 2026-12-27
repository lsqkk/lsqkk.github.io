import { copyText } from "../../assets/js/clipboard.mjs";

const content = document.querySelector(".post-content");

function initPostDescription() {
  const panel = document.getElementById("post-description");
  const trigger = document.querySelector(".post-description-trigger");
  if (!panel || !trigger) return;

  const viewport = window.visualViewport;
  function position() {
    const gap = 8;
    const margin = 12;
    const anchor = trigger.getBoundingClientRect();
    const navigation = document.querySelector("body > .header");
    const leftEdge = (viewport?.offsetLeft ?? 0) + margin;
    const rightEdge = Math.min(document.documentElement.clientWidth, leftEdge - margin + (viewport?.width ?? innerWidth)) - margin;
    const topEdge = Math.max((viewport?.offsetTop ?? 0) + margin, (navigation?.offsetHeight ?? 0) + gap);
    const bottomEdge = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight) - margin;
    if (anchor.bottom <= topEdge || anchor.top >= bottomEdge || anchor.right <= leftEdge || anchor.left >= rightEdge) return false;

    const leftSpace = anchor.left - gap - leftEdge;
    const rightSpace = rightEdge - anchor.right - gap;
    let width;
    let x;
    let top;
    let bottom = bottomEdge;
    let above = false;

    if (Math.max(leftSpace, rightSpace) >= 180) {
      const useLeft = leftSpace >= 180;
      width = Math.min(352, useLeft ? leftSpace : rightSpace);
      x = useLeft ? anchor.left - gap - width : anchor.right + gap;
      top = Math.max(topEdge, Math.min(anchor.top, bottomEdge - 120));
    } else {
      width = Math.min(352, rightEdge - leftEdge);
      x = Math.max(leftEdge, Math.min(anchor.right - width, rightEdge - width));
      const belowStart = Math.max(topEdge, anchor.bottom + gap);
      const aboveEnd = anchor.top - gap;
      above = aboveEnd - topEdge > bottomEdge - belowStart;
      top = above ? topEdge : belowStart;
      if (above) bottom = aboveEnd;
    }

    if (bottom <= top || width <= 0) return false;
    panel.style.setProperty("--description-width", `${width}px`);
    panel.style.setProperty("--description-left", `${x}px`);
    panel.style.setProperty("--description-top", above ? "auto" : `${top}px`);
    panel.style.setProperty("--description-bottom", above ? `${innerHeight - bottom}px` : "auto");
    panel.style.setProperty("--description-height", `${bottom - top}px`);
    return true;
  }

  panel.addEventListener("beforetoggle", (event) => {
    if (event.newState === "open" && !position()) event.preventDefault();
  });

  const update = () => {
    if (panel.matches(":popover-open") && !position()) panel.hidePopover();
  };
  window.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  viewport?.addEventListener("scroll", update);
  viewport?.addEventListener("resize", update);
}

function initFilePreviews() {
  const sizes = new Map();
  const sizeUnits = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const numberFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });

  async function readSize(url) {
    try {
      const response = await fetch(url, { method: "HEAD", mode: "same-origin" });
      const length = response.headers.get("content-length");
      const encoding = response.headers.get("content-encoding");
      const type = response.headers.get("content-type")?.split(";")[0].trim();
      if (!response.ok || !length || !/^\d+$/.test(length)) return;
      if (encoding && encoding !== "identity") return;
      if (type === "text/html" && !/\.html?$/i.test(url.pathname)) return;

      const bytes = Number(length);
      if (!Number.isSafeInteger(bytes)) return;
      const unit = bytes === 0 ? 0 : Math.floor(Math.log2(bytes) / 10);
      return `${numberFormat.format(bytes / 1024 ** unit)} ${sizeUnits[unit]}`;
    } catch {
      // Keep the legacy size, if any, when the host cannot provide one.
    }
  }

  for (const file of content.querySelectorAll(".post-file-preview")) {
    const toggle = file.querySelector(".post-file-preview-toggle");
    if (toggle) {
      const panel = document.getElementById(toggle.getAttribute("aria-controls"));
      const frame = panel.querySelector("iframe");
      toggle.addEventListener("click", () => {
        const expanded = panel.hidden;
        panel.hidden = !expanded;
        toggle.setAttribute("aria-expanded", String(expanded));
        toggle.textContent = expanded ? "收起" : "预览";
        toggle.setAttribute("aria-label", `${expanded ? "收起" : "预览"} ${frame.title}`);
        if (expanded && frame.dataset.src) {
          frame.src = frame.dataset.src;
          delete frame.dataset.src;
        }
      });
      toggle.hidden = false;
    }

    const size = file.querySelector("[data-file-size]");
    const link = file.querySelector(".post-file-preview-download");
    const url = new URL(link.href);
    if (url.origin !== location.origin) continue;
    url.hash = "";
    if (!sizes.has(url.href)) sizes.set(url.href, readSize(url));
    sizes.get(url.href).then((value) => {
      if (!value) return;
      size.textContent = value;
      size.hidden = false;
    });
  }
}

function initCodeBlocks() {
  for (const block of content.querySelectorAll(".post-code-block")) {
    const code = block.querySelector("pre > code");
    const wrap = block.querySelector('[data-code-action="wrap"]');
    const copy = block.querySelector('[data-code-action="copy"]');
    const status = block.querySelector(".post-code-status");
    wrap.hidden = copy.hidden = false;
    wrap.addEventListener("click", () => {
      const wrapped = block.classList.toggle("is-wrapped");
      if (wrapped) code.parentElement.scrollLeft = 0;
      wrap.setAttribute("aria-pressed", String(wrapped));
    });

    let reset;
    copy.addEventListener("click", async () => {
      clearTimeout(reset);
      const copied = await copyText(code.textContent);
      copy.textContent = status.textContent = copied ? "已复制" : "复制失败";
      copy.dataset.result = copied ? "success" : "error";
      reset = setTimeout(() => {
        copy.textContent = "复制";
        status.textContent = "";
        delete copy.dataset.result;
      }, 2000);
    });
  }
}

const root = document.documentElement;
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
const resolvedTheme = () => root.dataset.siteResolvedTheme || (systemTheme.matches ? "dark" : "light");
let mermaidModule;
let renderQueue = Promise.resolve();
let nextDiagramId = 0;

function renderMermaid(source, theme) {
  const render = renderQueue.then(async () => {
    mermaidModule ??= import("mermaid");
    const { default: mermaid } = await mermaidModule;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: theme === "dark" ? "dark" : "neutral",
      fontFamily: getComputedStyle(content).fontFamily,
    });
    const { svg } = await mermaid.render(`post-mermaid-${++nextDiagramId}`, source);
    const template = document.createElement("template");
    template.innerHTML = svg;
    const image = template.content.querySelector("svg");
    if (!image) throw new Error("Missing Mermaid SVG");
    const width = image.viewBox.baseVal.width;
    if (width > 0) image.style.setProperty("--post-diagram-width", `${Math.ceil(width)}px`);
    return image;
  });
  renderQueue = render.catch(() => {});
  return render;
}

async function loadPlantUml(url) {
  const response = await fetch(url, {
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("PlantUML rendering failed");
  const image = new Image();
  image.alt = "PlantUML 图表";
  const objectUrl = URL.createObjectURL(await response.blob());
  image.src = objectUrl;
  try {
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function initDiagrams() {
  const diagrams = [...content.querySelectorAll("[data-post-diagram]")];
  if (!diagrams.length) return;

  const render = async (figure) => {
    const preview = figure.querySelector(".post-diagram-preview");
    const status = figure.querySelector(".post-diagram-status");
    const details = figure.querySelector("details");
    const isMermaid = figure.dataset.postDiagram === "mermaid";
    const theme = resolvedTheme();
    if (figure.dataset.renderTheme === theme) return;
    figure.dataset.renderTheme = theme;

    status.textContent = "正在渲染图表…";
    status.hidden = !preview.hidden;
    try {
      const source = details.querySelector("code").textContent;
      const image = isMermaid ? await renderMermaid(source, theme) : await loadPlantUml(figure.dataset.diagramUrl);
      if (figure.dataset.renderTheme !== theme) return;
      preview.replaceChildren(image);
      preview.hidden = false;
      status.hidden = true;
    } catch {
      if (figure.dataset.renderTheme !== theme) return;
      status.textContent = preview.hidden ? "图表渲染失败，已展开源码。" : "图表主题更新失败。";
      status.hidden = false;
      if (preview.hidden) details.open = true;
    }
  };

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      render(target);
    }
  }, { rootMargin: "300px" });
  diagrams.forEach((figure) => observer.observe(figure));

  const refreshMermaid = () => {
    for (const figure of diagrams) {
      if (figure.dataset.postDiagram === "mermaid" && figure.dataset.renderTheme) render(figure);
    }
  };
  new MutationObserver(refreshMermaid).observe(root, {
    attributes: true,
    attributeFilter: ["data-site-resolved-theme"],
  });
  systemTheme.addEventListener("change", refreshMermaid);
}

function initPaperCards() {
  const buttons = content.querySelectorAll(".post-paper-card [data-copy-text]");
  buttons.forEach((btn) => {
    let timer;
    btn.addEventListener("click", async () => {
      const value = btn.getAttribute("data-copy-text") || "";
      const baseLabel = btn.getAttribute("data-copy-label") || btn.textContent || "复制";
      if (!value) return;
      try {
        await copyText(value);
        btn.textContent = "已复制";
        btn.classList.add("is-copied");
      } catch {
        btn.textContent = "复制失败";
      }
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        btn.textContent = baseLabel;
        btn.classList.remove("is-copied");
      }, 1800);
    });
  });
}

if (content) {
  initPostDescription();
  initFilePreviews();
  initCodeBlocks();
  initDiagrams();
  initPaperCards();
}
