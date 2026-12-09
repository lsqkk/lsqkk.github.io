function toText(value) {
  if (value == null) return "";
  if (Array.isArray(value)) return value.join(" ").trim();
  return String(value).trim();
}

function createTextNode(value) {
  return { type: "text", value };
}

function createElement(tagName, properties = {}, children = []) {
  return { type: "element", tagName, properties, children };
}

export function rehypePostCard() {
  const visit = (node, parent = null, index = -1) => {
    if (!node || typeof node !== "object") return;

    if (node.type === "element" && node.properties) {
      const id = toText(node.properties.id);
      if (id === "card" && parent && index >= 0) {
        const title = toText(node.properties.title) || "未命名卡片";
        const intro = toText(node.properties.intro || node.properties.summary);
        const tag = toText(node.properties.tag);
        const description = toText(node.properties.description);
        const href = toText(node.properties.href || node.properties.link);
        const image = toText(node.properties.image || node.properties.img || node.properties.src);
        const metaChildren = [];

        if (tag) {
          metaChildren.push(
            createElement("span", { className: ["post-inline-card-chip", "is-tag"] }, [createTextNode(tag)]),
          );
        }
        if (description) {
          metaChildren.push(
            createElement(
              "span",
              { className: ["post-inline-card-chip", "is-description"] },
              [createTextNode(description)],
            ),
          );
        }

        const bodyChildren = [];
        if (metaChildren.length > 0) {
          bodyChildren.push(createElement("div", { className: ["post-inline-card-meta"] }, metaChildren));
        }
        bodyChildren.push(
          createElement("h3", { className: ["post-inline-card-title"] }, [createTextNode(title)]),
        );
        if (intro) {
          bodyChildren.push(
            createElement("p", { className: ["post-inline-card-intro"] }, [createTextNode(intro)]),
          );
        }

        const cardChildren = [];
        if (image) {
          cardChildren.push(
            createElement("div", { className: ["post-inline-card-media"] }, [
              createElement("img", {
                className: ["post-inline-card-image"],
                src: image,
                alt: title,
                loading: "lazy",
                decoding: "async",
                referrerpolicy: "no-referrer",
              }),
            ]),
          );
        }
        cardChildren.push(createElement("div", { className: ["post-inline-card-body"] }, bodyChildren));

        const tagName = href ? "a" : "div";
        const properties = {
          className: ["post-inline-card", href ? "is-link" : "is-static"],
        };
        if (href) properties.href = href;

        parent.children[index] = createElement(tagName, properties, cardChildren);
        return;
      }
    }

    if (Array.isArray(node.children)) {
      node.children.forEach((child, childIndex) => visit(child, node, childIndex));
    }
  };

  return (tree) => {
    visit(tree);
  };
}

export function rehypeFilePreview() {
  return (tree) => {
    let hasFilePreview = false;

    const visit = (node, parent = null, index = -1) => {
      if (!node || typeof node !== "object") return;

      if (node.type === "element" && node.tagName === "filepreview" && parent && index >= 0) {
        hasFilePreview = true;
        const src = toText(node.properties?.src);
        const title = toText(node.properties?.title);
        const rawSize = toText(node.properties?.size);

        if (!src) {
          parent.children[index] = createElement("div", { className: ["post-file-preview-error"] }, [
            createTextNode("文件预览：缺少 src 属性"),
          ]);
          return;
        }

        // ── Derive file type from src extension ──
        const ext = src.split(".").pop().toLowerCase();
        const fileType = ext || "file";
        const typeUpper = fileType.toUpperCase();

        // ── Display name ──
        const fileName = src.split("/").pop();
        const displayName = title || fileName;

        // ── URL-encode for non-ASCII characters ──
        const encodedSrc = src
          .split("/")
          .map((part) => {
            try {
              return encodeURIComponent(decodeURIComponent(part));
            } catch {
              return encodeURIComponent(part);
            }
          })
          .join("/");

        // ── Build viewer content ──
        const isPdf = fileType === "pdf";
        let viewerChildren;
        if (isPdf) {
          viewerChildren = [
            createElement("iframe", {
              className: ["post-file-preview-frame"],
              "data-src": encodedSrc + "#view=FitH",
              loading: "lazy",
              title: displayName,
              referrerpolicy: "no-referrer",
            }),
          ];
        } else {
          viewerChildren = [
            createElement("div", { className: ["post-file-preview-placeholder"] }, [
              createTextNode(`此 ${typeUpper} 文件暂不支持在线预览，请下载后查看。`),
            ]),
          ];
        }

        const viewer = createElement("div", { className: ["post-file-preview-viewer"] }, viewerChildren);
        const body = createElement("div", { className: ["post-file-preview-body"], "data-fp-body": "" }, [
          viewer,
        ]);

        // ── Header ──
        const iconText = createElement("span", { className: ["post-file-preview-icon-text"] }, [createTextNode(typeUpper)]);
        const icon = createElement("div", { className: ["post-file-preview-icon"] }, [iconText]);

        const nameEl = createElement("span", { className: ["post-file-preview-name"] }, [createTextNode(displayName)]);
        const metaParts = [`${typeUpper} 文档`];
        if (rawSize) metaParts.push(`· ${rawSize}`);
        const metaEl = createElement("span", { className: ["post-file-preview-meta"] }, [
          createTextNode(metaParts.join(" ")),
        ]);
        const info = createElement("div", { className: ["post-file-preview-info"] }, [nameEl, metaEl]);

        // ── Actions ──
        const toggleLabel = createElement("span", { className: ["post-file-preview-toggle-label"] }, [
          createTextNode("展开预览"),
        ]);
        const toggleArrow = createElement("span", { className: ["post-file-preview-toggle-arrow"] }, [
          createTextNode("▶"),
        ]);
        const toggleEl = createElement("span", { className: ["post-file-preview-toggle"] }, [toggleLabel, toggleArrow]);

        const downloadLink = createElement("a", {
          className: ["post-file-preview-download"],
          href: encodedSrc,
          download: "",
          "aria-label": "下载文件",
        }, [createTextNode("下载")]);

        const actions = createElement("div", { className: ["post-file-preview-actions"] }, [toggleEl, downloadLink]);
        const header = createElement(
          "div",
          {
            className: ["post-file-preview-header"],
            "data-fp-toggle": "",
            role: "button",
            tabindex: "0",
            "aria-expanded": "false",
          },
          [icon, info, actions],
        );

        // ── Root ──
        parent.children[index] = createElement(
          "div",
          { className: ["post-file-preview"], "data-fp-root": "" },
          [header, body],
        );
        return;
      }

      if (Array.isArray(node.children)) {
        node.children.forEach((child, childIndex) => visit(child, node, childIndex));
      }
    };

    visit(tree);

    // ── Inject the shared toggle script once per post ──
    if (hasFilePreview) {
      const scriptCode =
        '!function(){var d=document;function t(e){var h=e.type==="click"?e.target.closest("[data-fp-toggle]"):e.target.closest("[data-fp-toggle]");if(!h)return;if(e.type==="keydown"&&e.key!=="Enter"&&e.key!==" ")return;if(e.type==="keydown")e.preventDefault();if(e.target.closest(".post-file-preview-download"))return;var r=h.closest("[data-fp-root]");if(!r)return;var b=r.querySelector("[data-fp-body]");var x=r.classList.toggle("is-expanded");h.setAttribute("aria-expanded",x);if(x){var f=b.querySelector("iframe[data-src]");if(f){f.src=f.dataset.src;f.removeAttribute("data-src")}}requestAnimationFrame(function(){b.style.maxHeight=x?b.scrollHeight+"px":"0px"})}d.addEventListener("click",t);d.addEventListener("keydown",t)}();';
      tree.children.push({
        type: "element",
        tagName: "script",
        properties: { "data-fp-init": "" },
        children: [{ type: "text", value: scriptCode }],
      });
    }
  };
}

export function rehypeNote() {
  return (tree) => {
    const visit = (node, parent = null, index = -1) => {
      if (!node || typeof node !== "object") return;

      if (
        node.type === "element" &&
        node.tagName === "note" &&
        parent && index >= 0
      ) {
        const type = toText(node.properties?.type) || "info";
        const title = toText(node.properties?.title);

        const validTypes = ["info", "warning", "tip", "danger"];
        const noteType = validTypes.includes(type) ? type : "info";

        const iconMap = { info: "i", warning: "!", tip: "*", danger: "!" };
        const icon = iconMap[noteType] || "i";

        // ── Header ──
        const iconEl = createElement("span", { className: ["post-note-icon"] }, [createTextNode(icon)]);
        const titleText = title || { info: "信息", warning: "注意", tip: "提示", danger: "警告" }[noteType];
        const titleEl = createElement("span", { className: ["post-note-title"] }, [createTextNode(titleText)]);

        const headerChildren = [iconEl, titleEl];
        const header = createElement("div", { className: ["post-note-header"] }, headerChildren);

        // ── Body ──
        const body = createElement("div", { className: ["post-note-body"] }, node.children || []);

        // ── Root ──
        parent.children[index] = createElement(
          "div",
          { className: ["post-note", `is-${noteType}`] },
          [header, body],
        );
        return;
      }

      if (Array.isArray(node.children)) {
        node.children.forEach((child, childIndex) => visit(child, node, childIndex));
      }
    };

    visit(tree);
  };
}
