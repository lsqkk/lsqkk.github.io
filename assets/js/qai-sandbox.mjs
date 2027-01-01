/**
 * Q-AI 浏览器端隔离代码沙箱 (JS + Python/Pyodide Web Worker)
 * 安全与能力特性：
 * 1. 独立 Blob Web Worker，无 DOM 访问权限，硬超时直接 worker.terminate() 彻底中止死循环
 * 2. 统一工作区 VFS 挂载：JS fs 与 Python /work 双向互通，完整支持文本与二进制字节流 (Uint8Array / bytes)
 * 3. 显式二进制导出：JS outputFile(name, data, mime) / outputChart(spec) 与 Python output_file(name, data, mime)
 * 4. Python 生态增强：自动识别内置科学包 (numpy/pandas/scipy/matplotlib/scikit-learn/pillow/sympy 等) + 启动期 micropip 自动安装白名单文档库 (openpyxl/python-docx/python-pptx/pypdf/reportlab 等)，包加载完成后立即断网隔离
 * 5. matplotlib 自动尝试加载中文字体并修复负号显示
 */

const MAX_STDOUT_CHARS = 12_000;
const MAX_STDERR_CHARS = 6_000;
const MAX_TABLE_ROWS = 50;
const MAX_TEXT_ARTIFACT_BYTES = 4_000_000;
const MAX_BINARY_ARTIFACT_BYTES = 4 * 1024 * 1024;
export const capabilities = Object.freeze({
  network:'offline', cwd:'/work', text_file_limit:MAX_TEXT_ARTIFACT_BYTES,
  binary_bytes:MAX_BINARY_ARTIFACT_BYTES, python_file_bytes:MAX_BINARY_ARTIFACT_BYTES,
  mount_bytes:16*1024*1024, artifacts:['auto','none','explicit'],
  fs_api:['list','stat','statSync','exists','existsSync','readFile','readFileSync','readBytes','writeFile','writeFileSync','appendFileSync','readdirSync','rm','unlink'],
  python:'Pyodide 0.26.4，按 import 或 packages 加载', dom:'html_parse',
});
const PYODIDE_CDN = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/';
// 可跨域中文字体 OTF/TTF 源（经验证支持 CORS *，并在浏览器 CacheStorage 中持久缓存）
const CJK_FONT_URLS = [
  'https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf',
  'https://cdn.jsdelivr.net/gh/lxgw/LxgwWenKai-Lite@main/fonts/TTF/LXGWWenKaiLite-Regular.ttf',
];

function truncateText(text, limit) {
  const s = String(text || '');
  if (s.length <= limit) return { text: s, truncated: false };
  return {
    text: `${s.slice(0, limit)}\n...[输出过长，已截断，总计 ${s.length} 字符]`,
    truncated: true,
  };
}

function buildJsWorkerSource() {
  return `
    'use strict';
    const __origPostMessage = self.postMessage.bind(self);
    // 严格封锁所有网络与外部导入 API（network = false）
    const __blockedNet = () => { throw new Error('NETWORK_DISABLED: 沙箱处于无网隔离模式，禁止网络请求。'); };
    try {
      self.fetch = __blockedNet;
      self.XMLHttpRequest = function() { __blockedNet(); };
      self.WebSocket = function() { __blockedNet(); };
      self.EventSource = function() { __blockedNet(); };
      self.importScripts = __blockedNet;
      if (self.navigator && 'sendBeacon' in self.navigator) {
        try { Object.defineProperty(self.navigator, 'sendBeacon', { value: __blockedNet }); } catch {}
      }
    } catch {}

    const __MIME_BY_EXT = {
      zip: 'application/zip',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      pdf: 'application/pdf',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif',
      svg: 'image/svg+xml',
      csv: 'text/csv;charset=utf-8',
      json: 'application/json;charset=utf-8',
      html: 'text/html;charset=utf-8',
      md: 'text/markdown;charset=utf-8',
      txt: 'text/plain;charset=utf-8',
      bin: 'application/octet-stream',
    };
    const __BIN_EXTS = new Set(['zip','xlsx','docx','pptx','pdf','png','jpg','jpeg','webp','gif','bin','gz','tar','wasm','mp3','wav','mp4','ico']);
    const __enc = new TextEncoder();
    const __dec = new TextDecoder('utf-8', { fatal: false });

    function __inferMime(name, explicit) {
      if (explicit && typeof explicit === 'string' && explicit.includes('/')) return explicit;
      const ext = (String(name || '').split('.').pop() || '').toLowerCase();
      return __MIME_BY_EXT[ext] || 'application/octet-stream';
    }
    function __u8ToB64(u8) {
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < u8.length; i += chunk) {
        bin += String.fromCharCode(...u8.subarray(i, i + chunk));
      }
      return btoa(bin);
    }
    function __b64ToU8(b64) {
      const bin = atob(String(b64 || ''));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    function __toBytes(data) {
      if (data instanceof Uint8Array) return data;
      if (data instanceof ArrayBuffer) return new Uint8Array(data);
      if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      return null;
    }
    function __buildSvgChart(spec = {}) {
      const type = ['bar', 'line', 'pie'].includes(spec.type) ? spec.type : 'bar';
      const title = String(spec.title || '图表');
      const unit = String(spec.unit || '');
      const labels = Array.isArray(spec.labels) ? spec.labels.slice(0, 20) : [];
      const values = Array.isArray(spec.values) ? spec.values.slice(0, labels.length).map((v) => Number(v) || 0) : [];
      if (!labels.length || !values.length) throw new Error('render_chart 需要非空的 labels 和 values 数组');
      const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const W = 640, H = 340;
      const palette = ['#2563eb', '#16a34a', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#ea580c', '#4f46e5'];
      const maxVal = Math.max(...values.map((v) => Math.abs(v)), 1);
      if (type === 'pie') {
        const sum = values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
        let angle = -Math.PI / 2;
        const cx = 190, cy = 185, r = 105;
        const slices = [], legends = [];
        values.forEach((v, i) => {
          const val = Math.max(0, v);
          const frac = val / sum;
          const next = angle + frac * Math.PI * 2;
          const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
          const x2 = cx + r * Math.cos(next), y2 = cy + r * Math.sin(next);
          const color = palette[i % palette.length];
          slices.push('<path d="M ' + cx + ' ' + cy + ' L ' + x1.toFixed(1) + ' ' + y1.toFixed(1) + ' A ' + r + ' ' + r + ' 0 ' + (frac > 0.5 ? 1 : 0) + ' 1 ' + x2.toFixed(1) + ' ' + y2.toFixed(1) + ' Z" fill="' + color + '"/>');
          const ly = 72 + i * 24;
          if (i < 10) legends.push('<rect x="340" y="' + (ly - 10) + '" width="12" height="12" rx="3" fill="' + color + '"/><text x="358" y="' + ly + '" font-size="12" fill="currentColor">' + esc(labels[i]) + ' · ' + val + esc(unit) + ' (' + (frac * 100).toFixed(1) + '%)</text>');
          angle = next;
        });
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto;font-family:\\'Microsoft YaHei UI\\',\\'PingFang SC\\',sans-serif;color:#18181b;background:#ffffff;border-radius:10px"><text x="24" y="34" font-size="16" font-weight="700" fill="currentColor">' + esc(title) + '</text>' + slices.join('') + legends.join('') + '</svg>';
      }
      const padL = 56, padR = 24, padT = 56, padB = 52;
      const plotW = W - padL - padR, plotH = H - padT - padB;
      const stepX = plotW / Math.max(1, labels.length);
      const grid = [0, 0.25, 0.5, 0.75, 1].map((t) => {
        const y = padT + plotH * (1 - t);
        const val = (maxVal * t).toFixed(maxVal >= 100 ? 0 : 1);
        return '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="#e5e7eb" stroke-dasharray="3,3"/><text x="' + (padL - 8) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="#6b7280">' + val + '</text>';
      }).join('');
      let series = '';
      if (type === 'line') {
        const pts = values.map((v, i) => ({ x: padL + stepX * (i + 0.5), y: padT + plotH * (1 - Math.max(0, v) / maxVal), v }));
        series = '<polyline fill="none" stroke="#2563eb" stroke-width="2.5" points="' + pts.map((p) => p.x.toFixed(1) + ',' + p.y.toFixed(1)).join(' ') + '"/>'
          + pts.map((p) => '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="4" fill="#2563eb"/><text x="' + p.x.toFixed(1) + '" y="' + (p.y - 8).toFixed(1) + '" text-anchor="middle" font-size="11" fill="#18181b">' + p.v + esc(unit) + '</text>').join('');
      } else {
        const barW = Math.max(12, Math.min(44, stepX * 0.58));
        series = values.map((v, i) => {
          const num = Math.max(0, v);
          const h = (num / maxVal) * plotH;
          const x = padL + stepX * i + (stepX - barW) / 2;
          const y = padT + plotH - h;
          const color = palette[i % palette.length];
          return '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="4" fill="' + color + '"/><text x="' + (x + barW / 2).toFixed(1) + '" y="' + (y - 6).toFixed(1) + '" text-anchor="middle" font-size="11" fill="#18181b">' + num + esc(unit) + '</text>';
        }).join('');
      }
      const xLabels = labels.map((l, i) => '<text x="' + (padL + stepX * (i + 0.5)).toFixed(1) + '" y="' + (H - 22) + '" text-anchor="middle" font-size="11.5" fill="#52525b">' + esc(String(l).slice(0, 10)) + '</text>').join('');
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto;font-family:\\'Microsoft YaHei UI\\',\\'PingFang SC\\',sans-serif;color:#18181b;background:#ffffff;border-radius:10px"><text x="24" y="34" font-size="16" font-weight="700" fill="currentColor">' + esc(title) + (unit ? ' (' + esc(unit) + ')' : '') + '</text>' + grid + series + xLabels + '</svg>';
    }

    self.onmessage = async (event) => {
      function publish(name,explicit){const {artifacts,paths}=event.data; return name!=='.capabilities.json' && artifacts!=='none' && (artifacts!=='explicit'||explicit||paths.includes(name))}
      const { code, stdin = '', files = {} } = event.data || {};
      const t0 = performance.now();
      const stdoutChunks = [];
      const stderrChunks = [];
      const tables = [];
      const images = [];
      // 统一 VFS 条目：{ is_binary: boolean, text?: string, bytes?: Uint8Array, mime: string }
      const vfs = Object.create(null);
      for (const [name, entry] of Object.entries(files || {})) {
        if (entry && typeof entry === 'object' && entry.is_binary) {
          vfs[name] = { is_binary: true, bytes: __b64ToU8(entry.base64 || ''), mime: __inferMime(name, entry.mime) };
        } else {
          const text = typeof entry === 'string' ? entry : String(entry?.content ?? '');
          vfs[name] = { is_binary: false, text, mime: __inferMime(name, entry?.mime) };
        }
      }
      const writtenFiles = new Set();

      const fmtArg = (v) => {
        if (typeof v === 'string') return v;
        if (v instanceof Uint8Array) return 'Uint8Array(' + v.length + ')';
        try { return JSON.stringify(v); } catch { return String(v); }
      };

      const sandboxConsole = {
        log: (...args) => stdoutChunks.push(args.map(fmtArg).join(' ')),
        info: (...args) => stdoutChunks.push(args.map(fmtArg).join(' ')),
        warn: (...args) => stderrChunks.push('[warn] ' + args.map(fmtArg).join(' ')),
        error: (...args) => stderrChunks.push('[error] ' + args.map(fmtArg).join(' ')),
        table: (rows, title) => pushTable(rows, title || 'console.table'),
      };

      function normalizeTableTitle(title) {
        if (typeof title === 'string' && title.trim()) return title.trim().slice(0, 80);
        if (title && typeof title === 'object') {
          const candidate = title.title || title.name || title.label || title.caption;
          if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().slice(0, 80);
        }
        return '表格结果';
      }

      function pushTable(rows, title = '表格结果') {
        if (!Array.isArray(rows) || !rows.length) return;
        const safeTitle = normalizeTableTitle(title);
        const first = rows[0];
        if (first && typeof first === 'object' && !Array.isArray(first)) {
          const cols = [...new Set(rows.slice(0, 50).flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : [])))].slice(0, 24);
          const dataRows = rows.slice(0, ${MAX_TABLE_ROWS}).map((r) => cols.map((c) => r?.[c] ?? ''));
          tables.push({ title: safeTitle, columns: cols, rows: dataRows, total_rows: rows.length, truncated: rows.length > ${MAX_TABLE_ROWS} });
        } else if (Array.isArray(first)) {
          const cols = first.map((_, idx) => 'col_' + (idx + 1));
          const dataRows = rows.slice(0, ${MAX_TABLE_ROWS}).map((r) => Array.isArray(r) ? r.slice(0, 24) : [r]);
          tables.push({ title: safeTitle, columns: cols, rows: dataRows, total_rows: rows.length, truncated: rows.length > ${MAX_TABLE_ROWS} });
        }
      }

      function writeVfsEntry(name, content, mimeOverride = '') {
        const key = String(name || '').replace(/^\\/+/, '').slice(0, 120);
        if (key === '.capabilities.json') throw new Error('能力清单只读');
        if (!key) throw new Error('文件名无效');
        const ext = (key.split('.').pop() || '').toLowerCase();
        const bytes = __toBytes(content);
        if (bytes) {
          if (bytes.length > ${MAX_BINARY_ARTIFACT_BYTES}) {
            throw new Error('写入二进制文件超过单文件大小上限 (${MAX_BINARY_ARTIFACT_BYTES} 字节)');
          }
          const mime = __inferMime(key, mimeOverride);
          vfs[key] = { is_binary: true, bytes: new Uint8Array(bytes), mime };
          writtenFiles.add(key);
          return { filename: key, bytes: bytes.length, mime, is_binary: true };
        }
        const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
        if (text.length > ${MAX_TEXT_ARTIFACT_BYTES}) {
          throw new Error('写入文本文件超过单文件大小上限 (${MAX_TEXT_ARTIFACT_BYTES} 字符)，请拆成 '+Math.ceil(text.length/${MAX_TEXT_ARTIFACT_BYTES})+' 个文件');
        }
        const mime = __inferMime(key, mimeOverride);
        const isBin = __BIN_EXTS.has(ext) && !mime.startsWith('text/') && mime !== 'image/svg+xml';
        if (isBin) {
          const u8 = __enc.encode(text);
          vfs[key] = { is_binary: true, bytes: u8, mime };
          writtenFiles.add(key);
          return { filename: key, bytes: u8.length, mime, is_binary: true };
        }
        vfs[key] = { is_binary: false, text, mime };
        writtenFiles.add(key);
        return { filename: key, chars: text.length, mime, is_binary: false };
      }

      const fs = {
        list: () => Object.keys(vfs),
        exists: (name) => Object.prototype.hasOwnProperty.call(vfs, String(name)),
        stat: (name) => {
          const key = String(name);
          if (!Object.prototype.hasOwnProperty.call(vfs, key)) throw new Error('ENOENT: 工作区中不存在文件 ' + key);
          const item = vfs[key];
          return { filename: key, is_binary: item.is_binary, mime: item.mime, size: item.is_binary ? item.bytes.length : item.text.length };
        },
        readBytes: (name) => {
          const key = String(name);
          if (!Object.prototype.hasOwnProperty.call(vfs, key)) throw new Error('ENOENT: 工作区中不存在文件 ' + key);
          const item = vfs[key];
          return item.is_binary ? new Uint8Array(item.bytes) : __enc.encode(item.text);
        },
        readFile: (name, encoding = 'utf8') => {
          const key = String(name);
          if (!Object.prototype.hasOwnProperty.call(vfs, key)) {
            throw new Error('ENOENT: 工作区中不存在文件 ' + key);
          }
          const item = vfs[key];
          if (encoding === 'binary' || encoding === 'bytes') {
            return item.is_binary ? new Uint8Array(item.bytes) : __enc.encode(item.text);
          }
          if (encoding === 'base64') {
            return __u8ToB64(item.is_binary ? item.bytes : __enc.encode(item.text));
          }
          return item.is_binary ? __dec.decode(item.bytes) : item.text;
        },
        writeFile: (name, content, opts) => writeVfsEntry(name, content, typeof opts === 'string' ? opts : opts?.mime),
      };

      fs.existsSync=fs.exists;
      fs.statSync=fs.stat;
      fs.readFileSync = fs.readFile;
      fs.writeFileSync = fs.writeFile;
      const explicit = new Set();
      fs.readdirSync = (dir='.') => {
        const prefix = dir==='.' || dir==='/' ? '' : String(dir).replace(/\\/$/,'')+'/';
        return [...new Set(fs.list().filter(n=>n.startsWith(prefix)).map(n=>n.slice(prefix.length).split('/')[0]))];
      };
      fs.rm = fs.unlink = fs.rmSync = fs.unlinkSync = name => {
        if (!writtenFiles.has(name)) throw new Error('只能删除本次写入的临时文件');
        writtenFiles.delete(name);
        explicit.delete(name);
        delete vfs[name];
      };
      fs.appendFileSync = (name,text) => {
        if (vfs[name]?.is_binary) throw new Error('仅支持追加文本');
        return writeVfsEntry(name,(vfs[name]?.text || '')+String(text));
      };
      const outputFile = (name,data,mime='') => {
        if(data===undefined){
          const key=String(name);
          if(!writtenFiles.has(key))throw Error('只能按路径导出本次已写入的文件，请先 fs.writeFileSync 或直接 outputFile(name,data)');
          explicit.add(key);
          return fs.stat(key);
        }
        const out=writeVfsEntry(name,data,mime);
        explicit.add(out.filename);
        return out;
      };
      const outputChart = (spec) => {
        const svg = __buildSvgChart(spec);
        const slug = String(spec?.filename || spec?.title || 'chart').replace(/[^\\w\\u4e00-\\u9fa5.-]+/g, '-').slice(0, 48) || 'chart';
        const filename = slug.endsWith('.svg') ? slug : slug + '.svg';
        outputFile(filename, svg, 'image/svg+xml');
        return { filename, mime: 'image/svg+xml', chars: svg.length };
      };

      const stdinLines = String(stdin || '').split(/\\r?\\n/);
      let stdinIdx = 0;
      const readStdin = () => String(stdin || '');
      const readLine = () => (stdinIdx < stdinLines.length ? stdinLines[stdinIdx++] : '');

      let exitCode = 0;
      let returnValue = undefined;
      try {
        const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
        const fn = new AsyncFunction('console', 'fs', 'stdin', 'readStdin', 'readLine', 'outputTable', 'outputFile', 'outputChart', 'render_chart', code);
        returnValue = await fn(sandboxConsole, fs, String(stdin || ''), readStdin, readLine, pushTable, outputFile, outputChart, outputChart);
        if (Array.isArray(returnValue) && returnValue.length && typeof returnValue[0] === 'object' && !tables.length) {
          pushTable(returnValue, '返回值表格');
        } else if (returnValue !== undefined && !stdoutChunks.length) {
          stdoutChunks.push(fmtArg(returnValue));
        }
      } catch (err) {
        exitCode = 1;
        stderrChunks.push(err?.message || String(err));
      }

      const artifacts = [];
      for (const name of writtenFiles) {
        if (!publish(name,explicit.has(name))) continue;
        const item = vfs[name];
        if (!item) continue;
        if (item.is_binary) {
          const dataUrl = 'data:' + item.mime + ';base64,' + __u8ToB64(item.bytes);
          artifacts.push({ filename: name, is_binary: true, mime: item.mime, byte_length: item.bytes.length, data_url: dataUrl });
          if (/^image\\/(png|jpeg|webp|gif)$/i.test(item.mime)) {
            images.push({ filename: name, mime: item.mime, data_url: dataUrl });
          }
        } else {
          artifacts.push({ filename: name, is_binary: false, mime: item.mime, content: item.text });
          if (/\\.svg$/i.test(name) || item.mime === 'image/svg+xml') {
            images.push({ filename: name, mime: 'image/svg+xml', data_url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(item.text) });
          }
        }
      }

      __origPostMessage({
        exit_code: exitCode,
        stdout: stdoutChunks.join('\\n'),
        stderr: stderrChunks.join('\\n'),
        tables,
        artifacts,
        images,
        duration_ms: Math.round(performance.now() - t0),
      });
    };
  `;
}

function buildPythonWorkerSource() {
  return `
    'use strict';
    const __origPostMessage = self.postMessage.bind(self);
    const __blockedNet = () => { throw new Error('NETWORK_DISABLED: Python 沙箱已封锁网络访问。'); };
    const __CJK_FONT_URLS = ${JSON.stringify(CJK_FONT_URLS)};

    const __PYODIDE_BUILTIN_MAP = {
      sqlite3: 'sqlite3',
      numpy: 'numpy',
      pandas: 'pandas',
      scipy: 'scipy',
      matplotlib: 'matplotlib',
      sympy: 'sympy',
      sklearn: 'scikit-learn',
      'scikit-learn': 'scikit-learn',
      PIL: 'pillow',
      pillow: 'pillow',
      bs4: 'beautifulsoup4',
      beautifulsoup4: 'beautifulsoup4',
      yaml: 'pyyaml',
      pyyaml: 'pyyaml',
      lxml: 'lxml',
      networkx: 'networkx',
      statsmodels: 'statsmodels',
      regex: 'regex',
      jsonschema: 'jsonschema',
      micropip: 'micropip',
    };

    const __PYPI_WHITELIST_MAP = {
      openpyxl: 'openpyxl',
      xlsxwriter: 'XlsxWriter',
      docx: 'python-docx',
      'python-docx': 'python-docx',
      pptx: 'python-pptx',
      'python-pptx': 'python-pptx',
      pypdf: 'pypdf',
      reportlab: 'reportlab',
      fpdf: 'fpdf2',
      fpdf2: 'fpdf2',
      markdown: 'markdown',
      tabulate: 'tabulate',
      jinja2: 'Jinja2',
      chardet: 'chardet',
      toml: 'toml',
    };

    const __MIME_BY_EXT = {
      zip: 'application/zip',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      pdf: 'application/pdf',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif',
      svg: 'image/svg+xml',
      csv: 'text/csv;charset=utf-8',
      json: 'application/json;charset=utf-8',
      html: 'text/html;charset=utf-8',
      md: 'text/markdown;charset=utf-8',
      txt: 'text/plain;charset=utf-8',
      bin: 'application/octet-stream',
    };
    const __BIN_EXTS = new Set(['zip','xlsx','docx','pptx','pdf','png','jpg','jpeg','webp','gif','bin','gz','tar','wasm','mp3','wav','mp4','ico']);

    function __u8ToB64(u8) {
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < u8.length; i += chunk) {
        bin += String.fromCharCode(...u8.subarray(i, i + chunk));
      }
      return btoa(bin);
    }
    function __b64ToU8(b64) {
      const bin = atob(String(b64 || ''));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }

    let boot;
    self.onmessage = async (event) => {
      const {artifacts:policy,paths}=event.data;
      const { code, stdin = '', files = {}, packages = [] } = event.data || {};
      const t0 = performance.now();
      try {
        if (!boot) {
          importScripts('${PYODIDE_CDN}pyodide.js');
          boot = loadPyodide({ indexURL: '${PYODIDE_CDN}' });
        }
        const pyodide = await boot;
        if (event.data.warm) return;

        // 1. 解析需要预加载的 Pyodide 内置包与 PyPI 纯 Python 白名单包
        const builtinPkgs = new Set();
        const pypiPkgs = new Set();
        const addPkg = (raw) => {
          const k = String(raw || '').trim();
          if (!k || !/^[a-zA-Z0-9_.-]{1,40}$/.test(k)) return;
          if (__PYODIDE_BUILTIN_MAP[k]) builtinPkgs.add(__PYODIDE_BUILTIN_MAP[k]);
          else if (__PYPI_WHITELIST_MAP[k]) pypiPkgs.add(__PYPI_WHITELIST_MAP[k]);
          else if (__PYODIDE_BUILTIN_MAP[k.toLowerCase()]) builtinPkgs.add(__PYODIDE_BUILTIN_MAP[k.toLowerCase()]);
          else if (__PYPI_WHITELIST_MAP[k.toLowerCase()]) pypiPkgs.add(__PYPI_WHITELIST_MAP[k.toLowerCase()]);
        };

        for (const p of Array.isArray(packages) ? packages : []) addPkg(p);
        for (const modName of Object.keys(__PYODIDE_BUILTIN_MAP)) {
          if (new RegExp('(?:\\\\b(?:import|from)\\\\s+' + modName + '\\\\b|find_spec\\\\([\\x27"]' + modName + '[\\x27"]\\\\))').test(code)) {
            addPkg(modName);
          }
        }
        for (const modName of Object.keys(__PYPI_WHITELIST_MAP)) {
          if (new RegExp('(?:\\\\b(?:import|from)\\\\s+' + modName + '\\\\b|find_spec\\\\([\\x27"]' + modName + '[\\x27"]\\\\))').test(code)) {
            addPkg(modName);
          }
        }

        if (pypiPkgs.size) builtinPkgs.add('micropip');
        if (builtinPkgs.size) {
          await pyodide.loadPackage([...builtinPkgs]);
        }
        const installWarnings = [];
        if (pypiPkgs.size) {
          try {
            const micropip = pyodide.pyimport('micropip');
            await micropip.install([...pypiPkgs]);
          } catch (e) {
            installWarnings.push('[micropip] 部分扩展包安装失败: ' + (e?.message || String(e)));
          }
        }

        // 2. 若加载了 matplotlib，在断网前尝试拉取中文字体（优先复用 CacheStorage 缓存，首次 18s 超时）
        let cjkFontPath = '';
        if (builtinPkgs.has('matplotlib')) {
          let fontCache = null;
          try { if (typeof caches !== 'undefined') fontCache = await caches.open('qai-pyodide-fonts-v1'); } catch {}
          for (const fUrl of __CJK_FONT_URLS) {
            try {
              let resp = fontCache ? await fontCache.match(fUrl) : null;
              if (!resp) {
                resp = await fetch(fUrl, { signal: AbortSignal.timeout(18000), credentials: 'omit' });
                if (!resp.ok) continue;
                if (fontCache) { try { await fontCache.put(fUrl, resp.clone()); } catch {} }
              }
              const buf = new Uint8Array(await resp.arrayBuffer());
              if (buf.byteLength > 20_000) {
                const ext = fUrl.endsWith('.otf') ? '.otf' : '.ttf';
                cjkFontPath = '/tmp/qai_cjk' + ext;
                pyodide.FS.writeFile(cjkFontPath, buf);
                break;
              }
            } catch {}
          }
        }

        // 通知宿主 Pyodide 环境已就绪，开始正式代码执行计时
        __origPostMessage({ phase: 'exec_start' });

        // 3. 启动阶段完成后立即封锁 JS 网络 API（代码执行期严格无网隔离）
        try {
          self.fetch = __blockedNet;
          self.XMLHttpRequest = function() { __blockedNet(); };
          self.WebSocket = function() { __blockedNet(); };
          self.EventSource = function() { __blockedNet(); };
          self.importScripts = __blockedNet;
        } catch {}

        // 4. 挂载工作区全部文件到 /work（完整保留二进制与文本）
        try { pyodide.FS.mkdir('/work'); } catch {}
        const initialSig = new Map();
        for (const [name, entry] of Object.entries(files || {})) {
          const safeName = String(name).replace(/^\\/+/, '').replace(/\\//g, '_');
          const full = '/work/' + safeName;
          if (entry && typeof entry === 'object' && entry.is_binary) {
            const u8 = __b64ToU8(entry.base64 || '');
            pyodide.FS.writeFile(full, u8);
            initialSig.set(safeName, u8);
          } else {
            const text = typeof entry === 'string' ? entry : String(entry?.content ?? '');
            pyodide.FS.writeFile(full, text, { encoding: 'utf8' });
            initialSig.set(safeName, text);
          }
        }

        pyodide.globals.set('__QAI_USER_CODE__', String(code || ''));
        pyodide.globals.set('__QAI_STDIN__', String(stdin || ''));
        pyodide.globals.set('__QAI_CJK_FONT__', cjkFontPath);

        const wrapper = \`
import io, os, sys, json, traceback
os.chdir('/work')
_stdout = io.StringIO()
_stderr = io.StringIO()
_orig_out, _orig_err, _orig_in = sys.stdout, sys.stderr, sys.stdin
sys.stdout, sys.stderr, sys.stdin = _stdout, _stderr, io.StringIO(__QAI_STDIN__)
_exit_code = 0
_tables = []
_explicit_outputs = {}

_missing = object()
def output_file(name, data=_missing, mime=None):
    raw = str(name)
    safe = raw.removeprefix('/work/').lstrip('/').replace('/', '_')
    if safe in ('', '.', '..', '.capabilities.json'):
        raise ValueError('请输入工作区输出文件名')
    path = '/work/' + safe
    # Accept both output_file(path) and an existing /work/name with its
    # own basename as second argument. Never dereference arbitrary paths.
    if data is _missing or (raw == path and isinstance(data,str) and data == safe and os.path.isfile(path)):
        if raw not in (safe,path) or not os.path.isfile(path) or os.path.islink(path):
            raise ValueError('按路径导出仅支持 /work 下的普通文件')
        _explicit_outputs[safe] = {'is_binary': False, 'mime': mime or ''}
        return path
    if isinstance(data, (bytes, bytearray, memoryview)):
        with open(path, 'wb') as _f:
            _f.write(bytes(data))
        _explicit_outputs[safe] = {'is_binary': True, 'mime': mime or ''}
    else:
        text = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False, indent=2)
        with open(path, 'w', encoding='utf-8') as _f:
            _f.write(text)
        _explicit_outputs[safe] = {'is_binary': False, 'mime': mime or ''}
    return path

_cjk_font_name = ''
if __QAI_CJK_FONT__:
    try:
        import matplotlib
        from matplotlib import font_manager
        font_manager.fontManager.addfont(__QAI_CJK_FONT__)
        _prop = font_manager.FontProperties(fname=__QAI_CJK_FONT__)
        _cjk_font_name = _prop.get_name()
        # 为常见中文字体名注册别名，避免模型代码写 SimHei / Microsoft YaHei 时仍回退到 DejaVu Sans
        for _alias in ('SimHei', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', 'Noto Sans SC', 'WenQuanYi Micro Hei', 'Source Han Sans SC'):
            font_manager.fontManager.ttflist.append(font_manager.FontEntry(
                fname=__QAI_CJK_FONT__, name=_alias, style='normal', variant='normal', weight=400, stretch='normal', size='scalable'
            ))
        matplotlib.rcParams['font.family'] = 'sans-serif'
        matplotlib.rcParams['font.sans-serif'] = [_cjk_font_name, 'SimHei', 'DejaVu Sans']
        matplotlib.rcParams['axes.unicode_minus'] = False
    except Exception:
        pass

_ns = {'__name__': '__main__', 'output_file': output_file, 'QAI_CJK_FONT_NAME': _cjk_font_name}

def _df_to_table(df, title='DataFrame'):
    try:
        cols = [str(c) for c in list(df.columns)][:24]
        total = int(len(df))
        head = df.head(${MAX_TABLE_ROWS})
        rows = []
        for _, r in head.iterrows():
            rows.append([None if (v != v) else (v.item() if hasattr(v, 'item') else str(v) if not isinstance(v, (int, float, bool, str, type(None))) else v) for v in list(r)[:24]])
        _tables.append({'title': title, 'columns': cols, 'rows': rows, 'total_rows': total, 'truncated': total > ${MAX_TABLE_ROWS}})
    except Exception:
        pass

try:
    exec(compile(__QAI_USER_CODE__, '<sandbox>', 'exec'), _ns)
    for _k in ('result_df', 'output_df', 'df'):
        _v = _ns.get(_k)
        if _v is not None and hasattr(_v, 'columns') and hasattr(_v, 'iterrows'):
            _df_to_table(_v, _k)
            break
    if not _tables:
        for _k, _v in _ns.items():
            if not _k.startswith('_') and hasattr(_v, 'columns') and hasattr(_v, 'iterrows'):
                _df_to_table(_v, _k)
                break
    try:
        if 'matplotlib.pyplot' in sys.modules:
            _plt = sys.modules['matplotlib.pyplot']
            _fignums = _plt.get_fignums()
            for _idx, _num in enumerate(_fignums[:3]):
                _fig = _plt.figure(_num)
                _out_path = f'/work/chart_{_idx + 1}.png'
                _fig.savefig(_out_path, format='png', dpi=144, bbox_inches='tight')
            _plt.close('all')
    except Exception:
        pass
except Exception:
    _exit_code = 1
    _stderr.write(traceback.format_exc())
finally:
    sys.stdout, sys.stderr, sys.stdin = _orig_out, _orig_err, _orig_in

json.dumps({
    'exit_code': _exit_code,
    'stdout': _stdout.getvalue(),
    'stderr': _stderr.getvalue(),
    'tables': _tables,
    'explicit_outputs': _explicit_outputs, 'font': _cjk_font_name,
})
\`;
        const rawJson = await pyodide.runPythonAsync(wrapper);
        const parsed = JSON.parse(rawJson);
        const explicitOutputs = parsed.explicit_outputs || {};

        // 5. 收集 /work 下所有新生成或修改的文本产物、二进制产物与图片产物
        const artifacts = [];
        const images = [];
        try {
          const entries = pyodide.FS.readdir('/work').filter((n) => n !== '.' && n !== '..');
          for (const name of entries) {
            const full = '/work/' + name;
            const stat = pyodide.FS.stat(full);
            if (!pyodide.FS.isFile(stat.mode)) continue;
            if (name==='.capabilities.json' || policy==='none' || (policy==='explicit' && !Object.hasOwn(explicitOutputs,name) && !paths.includes(name))) continue;
            if (stat.size > ${MAX_BINARY_ARTIFACT_BYTES}) { installWarnings.push(name+' 超出 4 MiB，未导出'); continue; }

            const ext = (name.split('.').pop() || '').toLowerCase();
            const rawBytes = pyodide.FS.readFile(full);
            const exp = explicitOutputs[name];

            // 判断是否修改过
            const original = initialSig.get(name);
            if (exp?.is_binary || __BIN_EXTS.has(ext) || rawBytes.slice(0,512).some(b=>b===0)) {
              if (!exp && original instanceof Uint8Array && original.length===rawBytes.length && original.every((b,i)=>rawBytes[i]===b)) continue;
              const mime = exp?.mime || __MIME_BY_EXT[ext] || 'application/octet-stream';
              const dataUrl = 'data:' + mime + ';base64,' + __u8ToB64(rawBytes);
              if (/^(png|jpg|jpeg|webp|gif)$/.test(ext) || /^image\\/(png|jpeg|webp|gif)$/i.test(mime)) {
                images.push({ filename: name, mime, data_url: dataUrl });
              } else {
                artifacts.push({ filename: name, is_binary: true, mime, byte_length: rawBytes.length, data_url: dataUrl });
              }
              continue;
            }


            const content = new TextDecoder('utf-8').decode(rawBytes);
            if (content.length > ${MAX_TEXT_ARTIFACT_BYTES}) { installWarnings.push(name+' 超出文本上限，未导出'); continue; }
            const txtSig = content;
            if (!exp && initialSig.get(name) === txtSig) continue;
            const mime = exp?.mime || __MIME_BY_EXT[ext] || 'text/plain;charset=utf-8';
            artifacts.push({ filename: name, is_binary: false, mime, content });
            if (ext === 'svg' || mime === 'image/svg+xml') {
              images.push({ filename: name, mime: 'image/svg+xml', data_url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(content) });
            }
          }
        } catch {}

        const extraErr = installWarnings.length ? (installWarnings.join('\\n') + (parsed.stderr ? '\\n' + parsed.stderr : '')) : parsed.stderr;
        __origPostMessage({
          exit_code: parsed.exit_code,
          stdout: parsed.stdout,
          stderr: extraErr,
          tables: parsed.tables || [],
          artifacts,
          images,
          cjk_font_loaded: Boolean(parsed.font),
          duration_ms: Math.round(performance.now() - t0),
        });
      } catch (err) {
        __origPostMessage({
          unavailable: true,
          error: err?.message || String(err),
          duration_ms: Math.round(performance.now() - t0),
        });
      }
    };
  `;
}

/**
 * 在浏览器 Web Worker 中执行代码
 */
// Only a pristine interpreter may be leased. Never reuse user globals, packages or files.
let standby;
function spawnWorker(source) {
  const workerUrl = URL.createObjectURL(new Blob([source],{type:'application/javascript'}));
  try { return new Worker(workerUrl); }
  finally { URL.revokeObjectURL(workerUrl); }
}
export function warmPython() {
  if (standby || typeof Worker==='undefined' || globalThis.navigator?.connection?.saveData) return;
  const worker = spawnWorker(buildPythonWorkerSource());
  standby = worker;
  const retire = () => {
    if (standby===worker) { worker.terminate(); standby=null; }
  };
  worker.onerror = worker.onmessage = retire;
  worker.postMessage({warm:true});
  setTimeout(retire,90000);
}

export async function executeInBrowserSandbox({
  language = 'js',
  code = '',
  stdin = '',
  files = {},
  artifacts='auto', paths=[], timeoutMs,
  packages = [],
  signal,
} = {}) {
  const lang = String(language || 'js').toLowerCase();
  if (!['js', 'javascript', 'python', 'py'].includes(lang)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_ARGS',
        message: `不支持的沙箱语言：${language}`,
        suggestion: '请使用 language: "js" 或 language: "python"。',
      },
    };
  }
  const isPython = lang === 'python' || lang === 'py';
  const clampedTimeout = Math.max(1000, Math.min(45000, Number(timeoutMs) || (isPython ? 30000 : 15000)));
  // Pyodide 首次加载运行环境及 micropip 装包与用户代码执行分离计时：加载阶段给足 75s
  const bootTimeout = isPython ? 75000 : clampedTimeout;

  if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return {
      ok: false,
      error: {
        code: 'SANDBOX_UNAVAILABLE',
        message: '当前运行环境不支持 Web Worker 沙箱。',
        suggestion: '已返回可执行代码，请交给用户本地运行，或改用 calculate_math 完成基础计算。',
      },
      fallback: { mode: 'local_code_card', language: isPython ? 'python' : 'js', code },
      meta: { degraded: true },
    };
  }

  const worker = isPython && standby || spawnWorker(isPython ? buildPythonWorkerSource() : buildJsWorkerSource());
  if (worker===standby) standby=null;

  return new Promise((resolve) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      try { worker.terminate(); } catch {}

    };

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(payload);
    };

    const onAbort = () => {
      finish({
        ok: false,
        error: {
          code: 'ABORTED',
          message: '代码执行已被用户中止。',
          suggestion: '等待用户下一步指示。',
        },
      });
    };
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    let timer = setTimeout(() => {
      finish({
        ok: false,
        error: {
          code: 'TIMEOUT',
          message: `沙箱${isPython ? '加载或' : ''}执行超时，已强制销毁 Worker。`,
          suggestion: isPython
            ? '若是首次加载 Pyodide 或扩展包较慢导致超时，请重试（浏览器已缓存）或改用 language: "js" 执行轻量计算。'
            : '请检查是否存在死循环或全量大数据计算；建议先抽样小批量数据，或将 timeout_ms 调高至最多 45000。',
        },
        meta: { duration_ms: bootTimeout, cost_hint: 'high' },
      });
    }, bootTimeout);

    worker.onerror = (err) => {
      finish({
        ok: false,
        error: {
          code: 'SANDBOX_UNAVAILABLE',
          message: `沙箱 Worker 启动失败：${err.message || '未知错误'}`,
          suggestion: isPython
            ? '浏览器可能离线或无法访问 Pyodide CDN，建议改用 language: "js" 重试，或返回代码给用户本地运行。'
            : '请检查代码语法，或返回代码给用户本地运行。',
        },
        fallback: { mode: 'local_code_card', language: isPython ? 'python' : 'js', code },
        meta: { degraded: true },
      });
    };

    worker.onmessage = (event) => {
      const data = event.data || {};
      if (data.phase === 'exec_start') {
        clearTimeout(timer);
        timer = setTimeout(() => {
          finish({
            ok: false,
            error: {
              code: 'TIMEOUT',
              message: `Python 代码执行超过 ${clampedTimeout}ms 上限，已强制销毁 Worker。`,
              suggestion: '请优化算法或先抽样小批量数据，或调高 timeout_ms（上限 45000）。',
            },
            meta: { duration_ms: clampedTimeout, cost_hint: 'high' },
          });
        }, clampedTimeout);
        return;
      }
      if (data.unavailable) {
        finish({
          ok: false,
          error: {
            code: 'SANDBOX_UNAVAILABLE',
            message: `Python (Pyodide) 沙箱当前不可用：${data.error || '无法加载运行环境'}`,
            suggestion: '已触发降级策略：建议改用 language: "js" 执行，或直接将代码呈现给用户在本地运行。',
          },
          fallback: { mode: 'local_code_card', language: 'python', code },
          meta: { duration_ms: data.duration_ms || 0, degraded: true },
        });
        return;
      }

      const out = truncateText(data.stdout, MAX_STDOUT_CHARS);
      const err = truncateText(data.stderr, MAX_STDERR_CHARS);
      const ok = data.exit_code === 0;
      finish({
        ok,
        data: {
          language: isPython ? 'python' : 'js',
          exit_code: data.exit_code,
          stdout: out.text,
          stderr: err.text,
          truncated: out.truncated || err.truncated,
          tables: Array.isArray(data.tables) ? data.tables : [],
          raw_artifacts: Array.isArray(data.artifacts) ? data.artifacts : [],
          images: Array.isArray(data.images) ? data.images : [],
          ...(isPython ? { cjk_font_loaded: Boolean(data.cjk_font_loaded) } : {}),
          duration_ms: data.duration_ms || 0,
        },
        ...(ok ? {} : {
          error: {
            code: 'RUNTIME_ERROR',
            message: err.text.slice(0, 300) || '代码运行报错（非零退出码）',
            suggestion: '请根据 stderr 中的报错信息修正代码后重新调用 run_code。',
          },
        }),
        meta: {
          duration_ms: data.duration_ms || 0,
          estimated_tokens: Math.ceil((out.text.length + err.text.length) / 3),
          cost_hint: (data.duration_ms || 0) > 5000 ? 'medium' : 'low',
        },
      });
    };

    worker.postMessage({ code: String(code || ''), stdin: String(stdin || ''), files:{...files,'.capabilities.json':{content:JSON.stringify(capabilities)}}, packages, artifacts, paths });
  });
}
