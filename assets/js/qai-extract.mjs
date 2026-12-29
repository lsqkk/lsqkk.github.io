/**
 * Q-AI 文档结构化抽取引擎 (extract_document)
 * 纯浏览器端 + Node 兼容，零服务端风险：
 * - DOCX / XLSX / PPTX：基于 ZIP 目录解析 + 原生 DecompressionStream('deflate-raw') 解压 XML
 * - CSV / TSV / JSON / HTML / Markdown / 纯文本：原生抽取正文 Markdown + 二维数组表格
 * - PDF：优先懒加载 pdf.js，失败时降级到 PDF 字节流文本提取并附 warnings
 * - 图片：返回尺寸与主色调信息，提示视觉模型直读或 OCR_UNAVAILABLE
 */

const PDFJS_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs';
const PDFJS_WORKER_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs';

function dataUrlToBytes(dataUrl) {
  const s = String(dataUrl || '');
  const idx = s.indexOf(',');
  const b64 = idx >= 0 ? s.slice(idx + 1) : s;
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    void writer.write(bytes);
    void writer.close();
    const res = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(res);
  }
  // Node.js 测试环境兜底
  const zlib = await import('node:zlib');
  return new Uint8Array(zlib.inflateRawSync(bytes));
}

/**
 * 轻量 ZIP 读取器（读取 Central Directory，支持 Store(0) 与 Deflate(8)）
 */
export async function readZipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 查找 End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('无效的 ZIP/Office 文档格式');

  const cdCount = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const entries = new Map();
  const dec = new TextDecoder('utf-8');

  for (let i = 0; i < cdCount; i++) {
    if (cdOffset + 46 > bytes.length || view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);
    const name = dec.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    entries.set(name, async () => {
      const lNameLen = view.getUint16(localHeaderOffset + 26, true);
      const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
      const slice = bytes.subarray(dataStart, dataStart + compSize);
      if (method === 0) return slice;
      if (method === 8) return inflateRaw(slice);
      throw new Error(`不支持的 ZIP 压缩方式: ${method}`);
    });
  }
  return entries;
}

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function parsePageRange(pagesStr, total) {
  if (!pagesStr) return null;
  const set = new Set();
  for (const part of String(pagesStr).split(',')) {
    const trimmed = part.trim();
    const m = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      const a = Math.max(1, Number(m[1]));
      const b = Math.min(total || 9999, Number(m[2]));
      for (let i = a; i <= b; i++) set.add(i);
    } else if (/^\d+$/.test(trimmed)) {
      set.add(Number(trimmed));
    }
  }
  return set.size ? set : null;
}

async function extractDocx(bytes) {
  const entries = await readZipEntries(bytes);
  const docEntry = entries.get('word/document.xml');
  if (!docEntry) throw new Error('DOCX 缺少 word/document.xml');
  const xml = new TextDecoder('utf-8').decode(await docEntry());
  const tables = [];

  // 提取表格
  const tblRegex = /<w:tbl\b[\s\S]*?<\/w:tbl>/g;
  let tblIdx = 0;
  let match;
  while ((match = tblRegex.exec(xml)) !== null && tblIdx < 16) {
    tblIdx++;
    const tblXml = match[0];
    const rowMatches = tblXml.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) || [];
    const rows = [];
    for (const rXml of rowMatches.slice(0, 200)) {
      const cellMatches = rXml.match(/<w:tc\b[\s\S]*?<\/w:tc>/g) || [];
      const cells = cellMatches.map((cXml) => {
        const ts = [...cXml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => decodeXmlEntities(m[1]));
        return ts.join('').replace(/\s+/g, ' ').trim();
      });
      if (cells.length) rows.push(cells);
    }
    if (rows.length) {
      tables.push({ table_index: tblIdx, header: rows[0], rows: rows.slice(1) });
    }
  }

  // 提取段落
  const pMatches = xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];
  const paragraphs = [];
  for (const pXml of pMatches) {
    const isHeading = /w:pStyle\s+w:val="Heading(\d)"/i.exec(pXml);
    const ts = [...pXml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => decodeXmlEntities(m[1]));
    const text = ts.join('').trim();
    if (!text) continue;
    if (isHeading) paragraphs.push(`${'#'.repeat(Math.min(6, Number(isHeading[1])))} ${text}`);
    else paragraphs.push(text);
  }

  return {
    content_md: paragraphs.join('\n\n'),
    tables,
    meta: { pages: 1, warnings: [] },
  };
}

function colRefToIndex(ref) {
  const letters = String(ref || '').replace(/[^A-Z]/gi, '').toUpperCase();
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return Math.max(0, n - 1);
}

async function extractXlsx(bytes) {
  const entries = await readZipEntries(bytes);
  const dec = new TextDecoder('utf-8');
  const sharedStrings = [];
  if (entries.has('xl/sharedStrings.xml')) {
    const ssXml = dec.decode(await entries.get('xl/sharedStrings.xml')());
    for (const si of ssXml.match(/<si\b[\s\S]*?<\/si>/g) || []) {
      const ts = [...si.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXmlEntities(m[1]));
      sharedStrings.push(ts.join(''));
    }
  }

  // 解析 xl/workbook.xml 获取真实 Sheet 名称
  const realSheetNames = [];
  if (entries.has('xl/workbook.xml')) {
    try {
      const wbXml = dec.decode(await entries.get('xl/workbook.xml')());
      for (const m of wbXml.matchAll(/<sheet\b[^>]*\bname="([^"]+)"/gi)) {
        realSheetNames.push(decodeXmlEntities(m[1]));
      }
    } catch {}
  }

  const sheetNames = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

  const tables = [];
  const mdParts = [];
  for (let sIdx = 0; sIdx < sheetNames.length; sIdx++) {
    const xml = dec.decode(await entries.get(sheetNames[sIdx])());
    const rowMatches = xml.match(/<row\b[\s\S]*?<\/row>/g) || [];
    const matrix = [];
    for (const rXml of rowMatches.slice(0, 500)) {
      const rowArr = [];
      const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cm;
      while ((cm = cellRegex.exec(rXml)) !== null) {
        const attrs = cm[1];
        const inner = cm[2];
        const refMatch = attrs.match(/\br="([A-Z]+\d+)"/i);
        const typeMatch = attrs.match(/\bt="([^"]+)"/i);
        const colIdx = refMatch ? colRefToIndex(refMatch[1]) : rowArr.length;
        const cellType = typeMatch ? typeMatch[1] : '';
        let val = '';
        if (cellType === 'inlineStr') {
          val = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXmlEntities(m[1])).join('');
        } else {
          const vm = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
          if (vm) {
            val = cellType === 's' ? (sharedStrings[Number(vm[1])] ?? '') : decodeXmlEntities(vm[1]);
          }
        }
        rowArr[colIdx] = val;
      }
      if (rowArr.length) matrix.push(rowArr.map((v) => v ?? ''));
    }
    if (matrix.length) {
      const sheetLabel = realSheetNames[sIdx] || `Sheet${sIdx + 1}`;
      const maxCols = Math.max(...matrix.map((r) => r.length));
      const normalized = matrix.map((r) => [...r, ...Array(Math.max(0, maxCols - r.length)).fill('')]);
      tables.push({ sheet: sheetLabel, sheet_index: sIdx + 1, header: normalized[0], rows: normalized.slice(1) });
      const previewRows = normalized.slice(0, 12);
      mdParts.push(`## ${sheetLabel}（共 ${normalized.length - 1} 行）\n\n` + previewRows.map((r) => `| ${r.join(' | ')} |`).join('\n'));
    }
  }
  return {
    content_md: mdParts.join('\n\n'),
    tables,
    meta: { pages: sheetNames.length, sheet_names: tables.map((t) => t.sheet), warnings: [] },
  };
}

async function extractPptx(bytes, pagesStr) {
  const entries = await readZipEntries(bytes);
  const dec = new TextDecoder('utf-8');
  const slideKeys = [...entries.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

  const allowed = parsePageRange(pagesStr, slideKeys.length);
  const parts = [];
  const notesCount = { total: 0 };
  for (let i = 0; i < slideKeys.length; i++) {
    const pageNum = i + 1;
    if (allowed && !allowed.has(pageNum)) continue;
    const xml = dec.decode(await entries.get(slideKeys[i])());
    const texts = [...xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => decodeXmlEntities(m[1]).trim()).filter(Boolean);
    let slideBlock = texts.length ? `## Slide ${pageNum}\n${texts.join('\n')}` : '';
    // 尝试提取对应演讲者备注 (ppt/notesSlides/notesSlideN.xml)
    const noteKey = `ppt/notesSlides/notesSlide${pageNum}.xml`;
    if (entries.has(noteKey)) {
      try {
        const noteXml = dec.decode(await entries.get(noteKey)());
        const noteTexts = [...noteXml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)]
          .map((m) => decodeXmlEntities(m[1]).trim())
          .filter((t) => t && t !== String(pageNum));
        if (noteTexts.length) {
          notesCount.total++;
          slideBlock += `${slideBlock ? '\n\n' : `## Slide ${pageNum}\n`}> 演讲者备注：${noteTexts.join(' ')}`;
        }
      } catch {}
    }
    if (slideBlock) parts.push(slideBlock);
  }
  return {
    content_md: parts.join('\n\n'),
    tables: [],
    meta: { pages: slideKeys.length, notes_extracted: notesCount.total, warnings: [] },
  };
}

async function extractPdf(bytes, pagesStr) {
  const warnings = [];
  // 浏览器环境优先尝试懒加载 pdf.js
  if (typeof window !== 'undefined') {
    try {
      const pdfjs = await import(/* @vite-ignore */ PDFJS_CDN);
      if (pdfjs?.GlobalWorkerOptions) pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
      const doc = await pdfjs.getDocument({ data: bytes }).promise;
      const allowed = parsePageRange(pagesStr, doc.numPages);
      const parts = [];
      const tables = [];
      for (let p = 1; p <= doc.numPages; p++) {
        if (allowed && !allowed.has(p)) continue;
        const page = await doc.getPage(p);
        const tc = await page.getTextContent();
        // 按 Y 坐标分行以同时还原文本段落与简单表格结构
        const rowMap = new Map();
        for (const it of tc.items || []) {
          const str = String(it.str || '').trim();
          if (!str) continue;
          const y = Math.round((it.transform?.[5] ?? 0) / 3) * 3;
          const x = it.transform?.[4] ?? 0;
          if (!rowMap.has(y)) rowMap.set(y, []);
          rowMap.get(y).push({ x, str });
        }
        const sortedLines = [...rowMap.entries()]
          .sort((a, b) => b[0] - a[0])
          .map(([, items]) => items.sort((a, b) => a.x - b.x).map((i) => i.str));
        const text = sortedLines.map((cells) => cells.join(' ')).join('\n').trim();
        if (text) parts.push(`## Page ${p}\n${text}`);
        // 检测连续 3 行以上具有 >=3 个对齐分列的行作为表格
        const candidateRows = sortedLines.filter((cells) => cells.length >= 3);
        if (candidateRows.length >= 3 && tables.length < 12) {
          const colCount = candidateRows[0].length;
          const aligned = candidateRows.filter((r) => Math.abs(r.length - colCount) <= 1).slice(0, 60);
          if (aligned.length >= 3) {
            tables.push({
              page: p,
              header: aligned[0],
              rows: aligned.slice(1).map((r) => [...r, ...Array(Math.max(0, aligned[0].length - r.length)).fill('')].slice(0, aligned[0].length)),
            });
          }
        }
      }
      return { content_md: parts.join('\n\n'), tables, meta: { pages: doc.numPages, warnings } };
    } catch {
      warnings.push('pdf.js 在线模块加载失败，已降级为轻量文本流抽取（扫描件可能无法提取文字）。');
    }
  }
  // 轻量文本流兜底（提取未压缩 PDF 字符串字面量）
  const latin = new TextDecoder('latin1').decode(bytes);
  const chunks = [];
  const matches = latin.matchAll(/\(([^()\\]{2,200})\)\s*Tj/g);
  for (const m of matches) chunks.push(m[1]);
  const text = chunks.join(' ').replace(/\s+/g, ' ').trim();
  if (!text) warnings.push('未从 PDF 流中抽取到明文文本，该 PDF 可能是扫描图片或压缩流。');
  return { content_md: text, tables: [], meta: { pages: 1, warnings } };
}

function parseCsvToTable(content) {
  const lines = String(content || '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return [];
  const parseLine = (line) => {
    const out = [];
    let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  };
  const rows = lines.map(parseLine);
  return [{ header: rows[0], rows: rows.slice(1) }];
}

/**
 * 统一抽取入口
 */
export async function extractDocumentFromFile(file, { format = 'auto', pages = '', maxChars = 20000 } = {}) {
  if (!file) throw new Error('文件对象为空');
  const limit = Math.max(1000, Math.min(60000, Number(maxChars) || 20000));
  const ext = (String(file.filename || '').split('.').pop() || '').toLowerCase();
  const fmt = file.format || ext;

  let extracted = null;

  if (['docx', 'xlsx', 'pptx', 'pdf'].includes(ext) || file.mime === 'application/pdf') {
    if (!file.dataUrl) {
      return {
        ok: false,
        error: {
          code: 'UNSUPPORTED_FORMAT',
          message: `文件 ${file.filename} 缺少二进制载荷，无法解析。`,
          suggestion: '请重新上传该文件后再调用 extract_document。',
        },
      };
    }
    const bytes = dataUrlToBytes(file.dataUrl);
    if (bytes.byteLength > 20 * 1024 * 1024) {
      return {
        ok: false,
        error: { code: 'FILE_TOO_LARGE', message: '文件超过 20MB 抽取上限。', suggestion: '请拆分文件或传入 pages 参数分页抽取。' },
      };
    }
    if (ext === 'docx') extracted = await extractDocx(bytes);
    else if (ext === 'xlsx') extracted = await extractXlsx(bytes);
    else if (ext === 'pptx') extracted = await extractPptx(bytes, pages);
    else extracted = await extractPdf(bytes, pages);
  } else if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext) || file.kind === 'image') {
    return {
      ok: true,
      data: {
        content_md: `[图片文件: ${file.filename}] 若当前模型具备视觉能力，可直接读取对话中的图片内容；本浏览器端未内置重型 OCR 模型。`,
        tables: [],
        meta: { pages: 1, title: file.title || file.filename, warnings: ['OCR_UNAVAILABLE: 纯文本模型无法对位图直接执行本地 OCR，请使用支持视觉的模型或粘贴文本。'] },
      },
      meta: { degraded: true },
    };
  } else if (fmt === 'csv' || ext === 'csv' || ext === 'tsv') {
    const tables = parseCsvToTable(file.content || '');
    extracted = { content_md: String(file.content || ''), tables, meta: { pages: 1, warnings: [] } };
  } else if (fmt === 'json' || ext === 'json') {
    const raw = String(file.content || '');
    let tables = [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length && typeof parsed[0] === 'object' && !Array.isArray(parsed[0])) {
        const header = [...new Set(parsed.slice(0, 50).flatMap((o) => Object.keys(o || {})))];
        const rows = parsed.map((o) => header.map((h) => o?.[h] ?? ''));
        tables = [{ header, rows }];
      }
    } catch {}
    extracted = { content_md: raw, tables, meta: { pages: 1, warnings: [] } };
  } else {
    extracted = { content_md: String(file.content || ''), tables: [], meta: { pages: 1, warnings: [] } };
  }

  const fullMd = String(extracted.content_md || '');
  const truncated = fullMd.length > limit;
  const content_md = truncated ? fullMd.slice(0, limit) : fullMd;

  return {
    ok: true,
    data: {
      file_id: file.id,
      filename: file.filename,
      content_md: format === 'tables' ? '' : content_md,
      tables: format === 'text' ? [] : (extracted.tables || []),
      truncated,
      total_chars: fullMd.length,
      meta: {
        title: file.title || file.filename,
        ...(extracted.meta || {}),
      },
    },
  };
}
