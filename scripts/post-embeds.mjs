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

function renderCard(properties) {
  const title = toText(properties.title) || "未命名卡片";
  const intro = toText(properties.intro || properties.summary);
  const tag = toText(properties.tag);
  const description = toText(properties.description);
  const href = toText(properties.href || properties.link);
  const image = toText(properties.image || properties.img || properties.src);

  const meta = [];
  for (const [kind, value] of [["tag", tag], ["description", description]]) {
    if (value) meta.push(createElement("span", { className: ["post-inline-card-chip", `is-${kind}`] }, [createTextNode(value)]));
  }

  const body = [];
  if (meta.length) body.push(createElement("div", { className: ["post-inline-card-meta"] }, meta));
  body.push(createElement("div", { className: ["post-inline-card-title"] }, [createTextNode(title)]));
  if (intro) body.push(createElement("p", { className: ["post-inline-card-intro"] }, [createTextNode(intro)]));

  const children = [];
  if (image) {
    children.push(createElement("div", { className: ["post-inline-card-media"] }, [
      createElement("img", {
        className: ["post-inline-card-image"],
        src: image,
        alt: "",
        loading: "lazy",
        decoding: "async",
        referrerPolicy: "no-referrer",
      }),
    ]));
  }
  children.push(createElement("div", { className: ["post-inline-card-body"] }, body));
  if (href) {
    children.push(createElement("span", {
      className: ["post-inline-card-arrow"],
      ariaHidden: "true",
    }, [createTextNode("→")]));
  }

  return createElement(href ? "a" : "div", {
    className: ["post-inline-card"],
    ...(href ? { href } : {}),
  }, children);
}

function renderFilePreview(properties, id) {
  const src = toText(properties.src);
  let url;
  try {
    if (src && !/^[?#]/.test(src)) url = new URL(src, "https://post-file.invalid/");
  } catch {
    // Invalid references use the same message as missing ones.
  }
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    return createElement("div", { className: ["post-file-preview-error"] }, [
      createTextNode("文件预览：请填写有效的文件地址"),
    ]);
  }

  const fileName = url.pathname.split("/").at(-1) || "附件";
  let decodedName = fileName;
  try {
    decodedName = decodeURIComponent(fileName);
  } catch {
    // Keep the original name if it contains incomplete escapes.
  }
  const extension = /\.([a-z0-9]{1,12})$/i.exec(decodedName)?.[1].toLowerCase();
  const fileType = extension?.toUpperCase() || "文件";
  const title = toText(properties.title) || decodedName;
  const legacySize = toText(properties.size);
  const isPdf = extension === "pdf";
  const isExternal = /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(src);
  const action = isExternal ? "打开文件" : "下载";
  const panelId = `post-file-preview-${id}`;
  const openTarget = { target: "_blank", rel: ["noopener", "noreferrer"] };

  const info = createElement("div", { className: ["post-file-preview-info"] }, [
    createElement("div", { className: ["post-file-preview-name"] }, [createTextNode(title)]),
    createElement("div", { className: ["post-file-preview-meta"] }, [
      createTextNode(fileType),
      createElement("span", { dataFileSize: "", hidden: !legacySize }, [createTextNode(legacySize)]),
    ]),
  ]);
  const actions = [];
  if (isPdf) {
    actions.push(createElement("button", {
      type: "button",
      className: ["post-file-preview-toggle"],
      ariaControls: panelId,
      ariaExpanded: "false",
      ariaLabel: `预览 ${title}`,
      hidden: true,
    }, [createTextNode("预览")]));
  }
  actions.push(createElement("a", {
    className: ["post-file-preview-download"],
    href: src,
    ...(isExternal ? openTarget : { download: "" }),
    ariaLabel: `${action} ${title}`,
  }, [createTextNode(action)]));

  const children = [
    createElement("div", { className: ["post-file-preview-header"] }, [
      info,
      createElement("div", { className: ["post-file-preview-actions"] }, actions),
    ]),
  ];
  if (isPdf) {
    children.push(createElement("div", {
      id: panelId,
      className: ["post-file-preview-body"],
      hidden: true,
    }, [
      createElement("iframe", {
        className: ["post-file-preview-frame"],
        dataSrc: url.hash ? src : `${src}#view=FitH`,
        title,
        referrerPolicy: "no-referrer",
      }),
      createElement("a", { className: ["post-file-preview-open"], href: src, ...openTarget }, [
        createTextNode("在新窗口打开 PDF"),
      ]),
    ]));
  }

  return createElement("div", { className: ["post-file-preview"] }, children);
}

function renderPaperCard(properties) {
  const title = toText(properties.title) || "未命名论文";
  const authors = toText(properties.authors);
  const venue = toText(properties.venue);
  const year = toText(properties.year);
  const topic = toText(properties.topic);
  const doi = toText(properties.doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
  const arxiv = toText(properties.arxiv).replace(/^https?:\/\/arxiv\.org\/abs\//i, "");
  const rawUrl = toText(properties.url || properties.href || properties.link);
  const code = toText(properties.code || properties.repo);
  const pdf = toText(properties.pdf);
  const summary = toText(properties.abstract || properties.summary || properties.takeaway);

  const primaryUrl = rawUrl || (doi ? `https://doi.org/${doi}` : arxiv ? `https://arxiv.org/abs/${arxiv}` : "");
  const linkKind = doi ? "DOI" : arxiv ? "arXiv" : primaryUrl ? "原文" : "";
  const openTarget = { target: "_blank", rel: ["noopener", "noreferrer"] };

  const chips = [];
  if (venue) chips.push(createElement("span", { className: ["post-paper-chip", "is-venue"] }, [createTextNode(venue)]));
  if (year) chips.push(createElement("span", { className: ["post-paper-chip", "is-year"] }, [createTextNode(year)]));
  if (topic) chips.push(createElement("span", { className: ["post-paper-chip", "is-topic"] }, [createTextNode(topic)]));
  if (linkKind) chips.push(createElement("span", { className: ["post-paper-chip", "is-kind"] }, [createTextNode(linkKind)]));

  const children = [];
  if (chips.length) {
    children.push(createElement("div", { className: ["post-paper-meta"] }, chips));
  }

  const titleNode = primaryUrl
    ? createElement("a", { className: ["post-paper-title-link"], href: primaryUrl, ...openTarget }, [createTextNode(title)])
    : createTextNode(title);
  children.push(createElement("div", { className: ["post-paper-title"] }, [titleNode]));

  if (authors) {
    children.push(createElement("div", { className: ["post-paper-authors"] }, [createTextNode(authors)]));
  }
  if (summary) {
    children.push(createElement("p", { className: ["post-paper-summary"] }, [createTextNode(summary)]));
  }

  const actions = [];
  if (doi) {
    actions.push(createElement("a", {
      className: ["post-paper-action", "is-primary"],
      href: `https://doi.org/${doi}`,
      ...openTarget,
      ariaLabel: `通过 DOI 打开 ${title}`,
    }, [
      createElement("span", { className: ["post-paper-action-label"] }, [createTextNode("DOI")]),
      createElement("span", { className: ["post-paper-action-id"] }, [createTextNode(doi)]),
      createElement("span", { className: ["post-paper-action-arrow"], ariaHidden: "true" }, [createTextNode("↗")]),
    ]));
  } else if (arxiv) {
    actions.push(createElement("a", {
      className: ["post-paper-action", "is-primary"],
      href: `https://arxiv.org/abs/${arxiv}`,
      ...openTarget,
      ariaLabel: `在 arXiv 打开 ${title}`,
    }, [
      createElement("span", { className: ["post-paper-action-label"] }, [createTextNode("arXiv")]),
      createElement("span", { className: ["post-paper-action-id"] }, [createTextNode(arxiv)]),
      createElement("span", { className: ["post-paper-action-arrow"], ariaHidden: "true" }, [createTextNode("↗")]),
    ]));
  } else if (primaryUrl) {
    actions.push(createElement("a", {
      className: ["post-paper-action", "is-primary"],
      href: primaryUrl,
      ...openTarget,
    }, [
      createTextNode("访问发布页"),
      createElement("span", { className: ["post-paper-action-arrow"], ariaHidden: "true" }, [createTextNode("↗")]),
    ]));
  }

  if (rawUrl && (doi || arxiv) && rawUrl !== `https://doi.org/${doi}` && rawUrl !== `https://arxiv.org/abs/${arxiv}`) {
    actions.push(createElement("a", {
      className: ["post-paper-action"],
      href: rawUrl,
      ...openTarget,
    }, [createTextNode("发布页 ↗")]));
  }
  if (code) {
    actions.push(createElement("a", {
      className: ["post-paper-action"],
      href: code,
      ...openTarget,
    }, [createTextNode("开源代码 / Artifact ↗")]));
  }
  if (pdf) {
    actions.push(createElement("a", {
      className: ["post-paper-action"],
      href: pdf,
      ...openTarget,
    }, [createTextNode("PDF ↗")]));
  }

  // Generate BibTeX entry for one-click copy
  const firstAuthor = (authors.split(/[,&]| and /i)[0] || "paper").trim().replace(/\([^)]*\)/g, "").trim();
  const citeLast = (firstAuthor.split(/\s+/).at(-1) || "ref").replace(/[^a-z0-9]/gi, "").toLowerCase();
  const citeVenue = venue.replace(/[^a-z0-9]/gi, "").toLowerCase() || "paper";
  const citeKey = `${citeLast}${year || ""}${citeVenue}`;
  const cleanAuthors = authors.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim().replace(/,\s*/g, " and ");
  const bibLines = [
    `@inproceedings{${citeKey},`,
    `  title     = {${title}},`,
    ...(cleanAuthors ? [`  author    = {${cleanAuthors}},`] : []),
    ...(venue ? [`  booktitle = {${venue}},`] : []),
    ...(year ? [`  year      = {${year}},`] : []),
    ...(doi ? [`  doi       = {${doi}},`] : []),
    ...(primaryUrl ? [`  url       = {${primaryUrl}},`] : []),
    `}`,
  ];
  const bibtex = bibLines.join("\n");

  actions.push(createElement("button", {
    type: "button",
    className: ["post-paper-action", "is-copy"],
    dataCopyText: bibtex,
    dataCopyLabel: "BibTeX",
    ariaLabel: `复制 ${title} 的 BibTeX 引用`,
  }, [createTextNode("BibTeX")]));

  if (doi) {
    actions.push(createElement("button", {
      type: "button",
      className: ["post-paper-action", "is-copy"],
      dataCopyText: doi,
      dataCopyLabel: "复制 DOI",
      ariaLabel: `复制 DOI ${doi}`,
    }, [createTextNode("复制 DOI")]));
  }

  if (actions.length) {
    children.push(createElement("div", { className: ["post-paper-actions"] }, actions));
  }

  return createElement("figure", { className: ["post-paper-card"], role: "group", ariaLabel: `论文引用：${title}` }, children);
}

const noteTypes = new Map([
  ["info", { title: "信息", icon: "i" }],
  ["warning", { title: "注意", icon: "!" }],
  ["tip", { title: "提示", icon: "*" }],
  ["danger", { title: "警告", icon: "!" }],
]);

function renderNote(node) {
  const requestedType = toText(node.properties?.type);
  const type = noteTypes.has(requestedType) ? requestedType : "info";
  const { title, icon } = noteTypes.get(type);
  return createElement("div", { className: ["post-note", `is-${type}`] }, [
    createElement("div", { className: ["post-note-header"] }, [
      createElement("span", { className: ["post-note-icon"], ariaHidden: "true" }, [createTextNode(icon)]),
      createElement("span", { className: ["post-note-title"] }, [createTextNode(toText(node.properties?.title) || title)]),
    ]),
    createElement("div", { className: ["post-note-body"] }, node.children),
  ]);
}

export function rehypePostEmbeds() {
  return (tree) => {
    let previewCount = 0;
    function visit(parent) {
      parent.children?.forEach((node, index) => {
        if (node.type !== "element") return;
        const properties = node.properties || {};
        if (toText(properties.id) === "card") {
          parent.children[index] = renderCard(properties);
        } else if (node.tagName === "filepreview") {
          parent.children[index] = renderFilePreview(properties, ++previewCount);
        } else if (node.tagName === "paper") {
          parent.children[index] = renderPaperCard(properties);
        } else {
          visit(node);
          if (node.tagName === "note") parent.children[index] = renderNote(node);
        }
      });
    }
    visit(tree);
  };
}
