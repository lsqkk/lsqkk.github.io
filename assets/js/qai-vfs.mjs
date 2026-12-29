/**
 * Q-AI 会话级虚拟文件系统 (VFS)
 * 提供 file_id 句柄、幂等版本号更新、行范围读取、智能模糊锚点 patch_file、产物自检 validate_artifact
 * 零外部依赖，可在浏览器与 Node.js 测试环境无缝运行
 */

const VFS_STORAGE_KEY = 'qai_vfs_workspaces_v1';
const MAX_STORED_FILE_CHARS = 300_000;
const MAX_VERSIONS_PER_FILE = 8;

function shortHash(text) {
  let h = 0x811c9dc5;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const CODE_EXTS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'sh', 'bash', 'ps1', 'bat',
  'sql', 'css', 'scss', 'less', 'yaml', 'yml', 'xml', 'toml', 'ini', 'env',
  'c', 'cpp', 'h', 'hpp', 'java', 'go', 'rs', 'rb', 'php', 'swift', 'kt',
]);

function normalizeFilename(filename, format = '') {
  const cleaned = String(filename || 'document')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/^\.+/, '')
    .slice(0, 120) || 'document';
  const extMap = { word: 'doc', md: 'md', html: 'html', csv: 'csv', json: 'json', txt: 'txt', svg: 'svg', js: 'js', py: 'py' };
  const ext = extMap[format] || '';
  if (ext && !/\.[a-z0-9]{1,8}$/i.test(cleaned)) {
    return `${cleaned}.${ext}`;
  }
  return cleaned;
}

export function inferFormat(filename, explicitFormat = '') {
  const m = String(filename || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = m ? m[1] : '';
  if (CODE_EXTS.has(ext)) return 'code';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) return 'image';
  if (['pdf', 'docx', 'xlsx', 'pptx'].includes(ext)) return ext;
  if (['md', 'word', 'html', 'csv', 'json', 'txt', 'svg', 'dsui', 'code', 'image', 'binary'].includes(explicitFormat)) {
    return explicitFormat;
  }
  if (ext === 'doc') return 'word';
  if (ext === 'md' || ext === 'markdown') return 'md';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  if (ext === 'json') return 'json';
  if (ext === 'svg') return 'svg';
  return 'txt';
}

function countLines(text) {
  if (!text) return 0;
  return String(text).split(/\r?\n/).length;
}

/**
 * 在文件中模糊查找最接近 needle 的行区间，给 patch_file 失败提供可执行锚点建议
 */
export function findClosestAnchor(content, needle) {
  const lines = String(content || '').split(/\r?\n/);
  const needleLines = String(needle || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length || !needleLines.length) return null;

  const tokenize = (s) => new Set(
    String(s || '')
      .toLowerCase()
      .replace(/[^\w\u4e00-\u9fa5]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2 || /[\u4e00-\u9fa5]/.test(t))
  );
  // 也支持中文单字二元组
  const bigrams = (s) => {
    const clean = String(s || '').toLowerCase().replace(/\s+/g, '');
    const set = new Set();
    for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
    return set;
  };

  const targetText = needleLines.join(' ');
  const targetTokens = tokenize(targetText);
  const targetBi = bigrams(targetText);
  const windowSize = Math.max(1, Math.min(needleLines.length, 6));

  let bestScore = 0;
  let bestStart = 0;
  let bestEnd = 0;

  for (let i = 0; i < lines.length; i++) {
    const end = Math.min(lines.length, i + windowSize);
    const slice = lines.slice(i, end).join(' ');
    if (!slice.trim()) continue;
    const tok = tokenize(slice);
    const bi = bigrams(slice);
    let hit = 0;
    for (const t of targetTokens) if (tok.has(t)) hit++;
    let biHit = 0;
    for (const b of targetBi) if (bi.has(b)) biHit++;
    const tokScore = targetTokens.size ? hit / targetTokens.size : 0;
    const biScore = targetBi.size ? biHit / targetBi.size : 0;
    const score = tokScore * 0.45 + biScore * 0.55;
    if (score > bestScore) {
      bestScore = score;
      bestStart = i;
      bestEnd = end;
    }
  }

  if (bestScore < 0.18) return null;
  const snippet = lines.slice(bestStart, bestEnd).join('\n');
  return {
    start_line: bestStart + 1,
    end_line: bestEnd,
    similarity: Number(bestScore.toFixed(2)),
    anchor_preview: snippet.slice(0, 260),
  };
}

/**
 * 简易 CSV 行解析（支持双引号转义）
 */
function parseCsvRow(line) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return { cells, unclosedQuotes: inQuotes };
}

/**
 * 校验工作区产物质量（支持 format / content / all 内容级核验）
 */
export function validateFileContent(file, { checks = 'format', sourceFile = null, dateRange = null } = {}) {
  const issues = [];
  const content = String(file?.content || '');
  const format = file?.format || inferFormat(file?.filename);
  const lines = content.split(/\r?\n/);

  if (!content.trim() && !file?.dataUrl) {
    issues.push({ severity: 'error', level: 'error', rule: 'non_empty', line: 1, message: '文件内容为空', fix_hint: '请先写入有效内容后再交付' });
    return { valid: false, ok: false, score: 0, format, chars: 0, lines: 0, issues };
  }

  if (format === 'csv') {
    const nonEmpty = lines.map((l, idx) => ({ l, line: idx + 1 })).filter((x) => x.l.trim() !== '');
    if (nonEmpty.length < 2) {
      issues.push({ severity: 'warn', line: 1, message: 'CSV 少于 2 行（缺少数据行或表头）', fix_hint: '确认是否包含表头与至少一行数据' });
    }
    const headerParsed = parseCsvRow(nonEmpty[0]?.l || '');
    const expectedCols = headerParsed.cells.length;
    const seenHeaders = new Set();
    for (const h of headerParsed.cells) {
      const k = h.trim();
      if (k && seenHeaders.has(k)) {
        issues.push({ severity: 'warn', line: nonEmpty[0].line, message: `表头存在重复列名：${k}`, fix_hint: '重命名重复列以避免下游聚合冲突' });
      }
      if (k) seenHeaders.add(k);
    }
    let mismatchCount = 0;
    for (let i = 1; i < nonEmpty.length; i++) {
      const parsed = parseCsvRow(nonEmpty[i].l);
      if (parsed.unclosedQuotes) {
        issues.push({ severity: 'error', line: nonEmpty[i].line, message: '存在未闭合的双引号', fix_hint: '用 patch_file 补齐引号或转义为 ""' });
      }
      if (parsed.cells.length !== expectedCols) {
        mismatchCount++;
        if (mismatchCount <= 5) {
          issues.push({
            severity: 'error',
            line: nonEmpty[i].line,
            message: `列数不一致：表头 ${expectedCols} 列，当前行 ${parsed.cells.length} 列`,
            fix_hint: '检查是否缺少逗号或未给含逗号的字段加双引号',
          });
        }
      }
    }
    if (mismatchCount > 5) {
      issues.push({ severity: 'error', line: 0, message: `共有 ${mismatchCount} 行列数与表头不一致`, fix_hint: '建议用 run_code 重新清洗并规范导出 CSV' });
    }
  } else if (format === 'json') {
    try {
      JSON.parse(content);
    } catch (err) {
      issues.push({ severity: 'error', line: 1, message: `JSON 语法错误：${err.message}`, fix_hint: '检查逗号、引号或括号闭合' });
    }
  } else if (format === 'html' || format === 'dsui') {
    const extScript = content.match(/<script[^>]+src=["']https?:\/\/[^"']+["']/i);
    if (extScript) {
      issues.push({ severity: 'warn', line: 1, message: `检测到外部脚本引用：${extScript[0].slice(0, 80)}`, fix_hint: '沙箱组件应保持自包含，移除外链 CDN' });
    }
    const extLink = content.match(/<link[^>]+href=["']https?:\/\/[^"']+["']/i);
    if (extLink) {
      issues.push({ severity: 'warn', line: 1, message: `检测到外部样式表引用：${extLink[0].slice(0, 80)}`, fix_hint: '改为内联 <style> 以保证离线可用' });
    }
    if (format === 'dsui' && /\b(fetch|XMLHttpRequest|WebSocket|localStorage)\b/.test(content)) {
      issues.push({ severity: 'warn', line: 1, message: 'dsui 组件中出现网络请求或 localStorage 调用', fix_hint: '沙箱 iframe 内请勿使用外部网络请求或 localStorage' });
    }
    if (format === 'dsui' && !/:root\[data-ds-theme=["']dark["']\]/.test(content)) {
      issues.push({ severity: 'warn', rule: 'dsui_dark_theme', line: 1, message: 'dsui 组件缺少 :root[data-ds-theme="dark"] 深色模式适配', fix_hint: '补充暗色主题变量覆盖以确保深色模式可读' });
    }
    // 静态检查内联 <script> 语法是否合法
    const scriptMatches = [...content.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
    for (const sm of scriptMatches) {
      const jsBody = sm[1].trim();
      if (!jsBody) continue;
      try { new Function(jsBody); } catch (err) {
        issues.push({ severity: 'error', rule: 'js_syntax', line: 1, message: `组件内联 JS 语法错误：${err.message}`, fix_hint: '修正 script 标签内的 JS 语法' });
      }
    }
    const openDivs = (content.match(/<div\b/gi) || []).length;
    const closeDivs = (content.match(/<\/div>/gi) || []).length;
    if (Math.abs(openDivs - closeDivs) > 0) {
      issues.push({ severity: 'error', line: 1, message: `<div> 标签数量不匹配（开 ${openDivs} / 闭 ${closeDivs}）`, fix_hint: '补齐缺失的 </div> 标签' });
    }
  } else if (format === 'md' || format === 'word') {
    let fenceCount = 0;
    let emptyLinks = 0;
    lines.forEach((line, idx) => {
      if (/^\s*```/.test(line)) fenceCount++;
      if (/\[[^\]]+\]\(\s*\)/.test(line)) {
        emptyLinks++;
        if (emptyLinks <= 3) {
          issues.push({ severity: 'warn', line: idx + 1, message: '存在空链接 ()', fix_hint: '补全真实 URL 或移除链接语法' });
        }
      }
      if (/\[[^\]]+\]\((?:https?:\/\/example\.com|todo|xxx|#todo)\b/i.test(line)) {
        issues.push({ severity: 'warn', line: idx + 1, message: '检测到占位链接', fix_hint: '替换为核验过的真实来源链接' });
      }
    });
    if (fenceCount % 2 !== 0) {
      issues.push({ severity: 'error', line: lines.length, message: 'Markdown 代码围栏 ``` 未成对闭合', fix_hint: '在代码块末尾补上 ```' });
    }
  }

  // 内容级校验（checks === 'content' | 'all'）
  if (checks === 'content' || checks === 'all') {
    if (Array.isArray(dateRange) && dateRange.length === 2) {
      const [dStart, dEnd] = dateRange.map((d) => new Date(d).getTime());
      if (Number.isFinite(dStart) && Number.isFinite(dEnd)) {
        lines.forEach((line, idx) => {
          for (const m of line.matchAll(/\b(20\d{2}-\d{2}-\d{2})\b/g)) {
            const ts = new Date(m[1]).getTime();
            if (Number.isFinite(ts) && (ts < dStart || ts > dEnd)) {
              issues.push({
                severity: 'warn',
                level: 'warn',
                rule: 'date_range',
                line: idx + 1,
                message: `日期 ${m[1]} 超出预期区间 [${dateRange[0]}, ${dateRange[1]}]`,
                fix_hint: '核实该日期是否为录入错误或过期数据',
              });
            }
          }
        });
      }
    }
    if (sourceFile?.content) {
      const extractNums = (s) => new Set(
        (String(s || '').match(/\b\d+(?:\.\d+)?\b/g) || []).filter((n) => Number(n) >= 10 && n.length <= 12)
      );
      const srcNums = extractNums(sourceFile.content);
      const docNums = extractNums(content);
      const missingInSource = [...docNums].filter((n) => !srcNums.has(n)).slice(0, 8);
      if (srcNums.size > 0 && missingInSource.length > 0) {
        issues.push({
          severity: 'warn',
          level: 'warn',
          rule: 'source_number_consistency',
          line: 0,
          message: `发现 ${missingInSource.length} 个未在源文件 ${sourceFile.filename} 中直接出现的数值：${missingInSource.join(', ')}`,
          fix_hint: '若为聚合/衍生计算值（如合计、环比）可忽略；否则请核对是否抄录偏差',
        });
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warnCount = issues.filter((i) => i.severity === 'warn').length;
  const score = Math.max(0, 100 - errorCount * 30 - warnCount * 10);

  return {
    valid: errorCount === 0,
    ok: errorCount === 0,
    score,
    format,
    chars: content.length,
    lines: lines.length,
    sha256_short: shortHash(content),
    issues,
  };
}

/**
 * 创建虚拟文件系统实例（可注入自定义 storage，方便 Node 单元测试与浏览器 localStorage）
 */
export function createWorkspaceVfs({ workspaceId = 'default', storage = null } = {}) {
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : createMemoryStorage());

  function readAllWorkspaces() {
    try {
      const raw = store.getItem(VFS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeAllWorkspaces(all) {
    try {
      store.setItem(VFS_STORAGE_KEY, JSON.stringify(all));
    } catch {
      // 超出 localStorage 配额时裁剪最旧工作区历史版本
      for (const ws of Object.values(all)) {
        if (!ws || typeof ws !== 'object') continue;
        for (const f of Object.values(ws)) {
          if (f?.versions?.length > 1) f.versions = f.versions.slice(-1);
        }
      }
      try { store.setItem(VFS_STORAGE_KEY, JSON.stringify(all)); } catch {}
    }
  }

  function getBucket() {
    const all = readAllWorkspaces();
    const key = String(workspaceId || 'default');
    if (!all[key] || typeof all[key] !== 'object') all[key] = {};
    return { all, bucket: all[key], key };
  }

  function summarizeFile(f) {
    return {
      file_id: f.id,
      filename: f.filename,
      title: f.title,
      format: f.format,
      version: f.version,
      source: f.source || 'agent',
      chars: (f.content || '').length,
      lines: countLines(f.content || ''),
      sha256_short: f.sha256_short || shortHash(f.content || ''),
      updated_at: f.updatedAt,
    };
  }

  return {
    list() {
      const { bucket } = getBucket();
      return Object.values(bucket)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .map(summarizeFile);
    },

    get(fileId) {
      const { bucket } = getBucket();
      if (bucket[fileId]) return bucket[fileId];
      // 允许按文件名回退匹配
      const lower = String(fileId || '').trim().toLowerCase();
      return Object.values(bucket).find((f) => f.filename.toLowerCase() === lower) || null;
    },

    /**
     * 幂等写入：同工作区同名文件或指定 fileIdOverride 自动复用同一个 file_id 并递增 version
     */
    upsert({ filename, content, format = '', title = '', source = 'agent', mime = '', dataUrl = '', kind = '', fileIdOverride = '' }) {
      const { all, bucket } = getBucket();
      const fmt = inferFormat(filename, format);
      const normName = normalizeFilename(filename, fmt);
      const text = String(content ?? '').slice(0, MAX_STORED_FILE_CHARS);
      const hash = shortHash(dataUrl ? `${text}::${dataUrl.length}` : text);
      const now = Date.now();

      const existing = (fileIdOverride && bucket[fileIdOverride])
        || Object.values(bucket).find((f) => f.filename.toLowerCase() === normName.toLowerCase());
      if (existing) {
        const unchanged = existing.sha256_short === hash && existing.format === fmt;
        if (!unchanged) {
          existing.versions = Array.isArray(existing.versions) ? existing.versions : [];
          existing.versions.push({ version: existing.version, content: existing.content, updatedAt: existing.updatedAt });
          if (existing.versions.length > MAX_VERSIONS_PER_FILE) {
            existing.versions = existing.versions.slice(-MAX_VERSIONS_PER_FILE);
          }
          existing.version = (existing.version || 1) + 1;
          existing.content = text;
          existing.sha256_short = hash;
          existing.updatedAt = now;
        }
        if (title) existing.title = title;
        if (fmt) existing.format = fmt;
        if (mime) existing.mime = mime;
        if (dataUrl) existing.dataUrl = dataUrl;
        if (kind) existing.kind = kind;
        writeAllWorkspaces(all);
        return { file: existing, summary: summarizeFile(existing), reused: true, unchanged };
      }

      const id = 'file_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 6);
      const baseName = normName.replace(/\.[^.]+$/, '');
      const record = {
        id,
        filename: normName,
        baseName,
        title: title || baseName,
        format: fmt,
        mime,
        kind: kind || (dataUrl ? 'binary' : 'text'),
        ...(dataUrl ? { dataUrl } : {}),
        source,
        content: text,
        version: 1,
        sha256_short: hash,
        createdAt: now,
        updatedAt: now,
        versions: [],
      };
      bucket[id] = record;
      writeAllWorkspaces(all);
      return { file: record, summary: summarizeFile(record), reused: false, unchanged: false };
    },

    read(fileId, { startLine = 1, endLine = null, maxLines = 250 } = {}) {
      const file = this.get(fileId);
      if (!file) {
        const available = this.list().map((f) => `${f.file_id} (${f.filename})`).slice(0, 8);
        return {
          ok: false,
          error: {
            code: 'NOT_FOUND',
            message: `未找到文件 ${fileId}`,
            suggestion: available.length
              ? `当前工作区可用文件：${available.join(', ')}。请先调用 list_files 核对 file_id。`
              : '当前工作区暂无文件，可先通过 generate_document 创建或让用户上传附件。',
          },
        };
      }
      const allLines = String(file.content || '').split(/\r?\n/);
      const totalLines = allLines.length;
      const start = Math.max(1, Number(startLine) || 1);
      const capEnd = Math.min(totalLines, start + Math.max(1, Math.min(400, Number(maxLines) || 250)) - 1);
      const end = endLine ? Math.min(totalLines, Math.max(start, Number(endLine))) : capEnd;
      const sliced = allLines.slice(start - 1, end);
      const numbered = sliced.map((line, i) => `${start + i}: ${line}`).join('\n');
      return {
        ok: true,
        data: {
          ...summarizeFile(file),
          start_line: start,
          end_line: end,
          total_lines: totalLines,
          truncated: end < totalLines,
          content: numbered,
          raw_content: sliced.join('\n'),
        },
      };
    },

    patch(fileId, { oldText, newText, replaceAll = false, startLine = null, endLine = null }) {
      const { all, bucket } = getBucket();
      const file = bucket[fileId] || Object.values(bucket).find((f) => f.filename.toLowerCase() === String(fileId || '').toLowerCase());
      if (!file) {
        return {
          ok: false,
          error: {
            code: 'NOT_FOUND',
            message: `未找到文件 ${fileId}`,
            suggestion: '请先调用 list_files 获取正确的 file_id。',
          },
        };
      }
      const target = String(oldText ?? '');
      const replacement = String(newText ?? '');
      const content = String(file.content || '');

      // 模式 A：按行号区间替换（start_line + end_line）
      if (!target && startLine !== null && startLine !== undefined) {
        const lines = content.split(/\r?\n/);
        const s = Math.max(1, Number(startLine) || 1);
        const e = Math.min(lines.length, Math.max(s, Number(endLine ?? startLine) || s));
        if (s > lines.length) {
          return {
            ok: false,
            error: {
              code: 'INVALID_ARGS',
              message: `start_line (${s}) 超出文件总行数 (${lines.length})`,
              suggestion: `请先调用 read_file("${file.id}") 确认有效行号范围 1..${lines.length}。`,
            },
          };
        }
        file.versions = Array.isArray(file.versions) ? file.versions : [];
        file.versions.push({ version: file.version, content: file.content, updatedAt: file.updatedAt });
        if (file.versions.length > MAX_VERSIONS_PER_FILE) file.versions = file.versions.slice(-MAX_VERSIONS_PER_FILE);

        const nextLines = [...lines.slice(0, s - 1), ...replacement.split(/\r?\n/), ...lines.slice(e)];
        const nextContent = nextLines.join('\n');
        file.content = nextContent;
        file.version = (file.version || 1) + 1;
        file.sha256_short = shortHash(nextContent);
        file.updatedAt = Date.now();
        writeAllWorkspaces(all);
        return {
          ok: true,
          data: {
            ...summarizeFile(file),
            replaced_lines: [s, e],
            diff_summary: `已按行号替换 ${file.filename} 第 ${s}-${e} 行，升级至 v${file.version}`,
          },
          file,
        };
      }

      if (!target) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ARGS',
            message: '请提供 old_text 或 start_line/end_line 行号区间',
            suggestion: '可先调用 read_file 查看要替换的原文片段或行号。',
          },
        };
      }

      const occurrences = content.split(target).length - 1;
      if (occurrences === 0) {
        const hint = findClosestAnchor(content, target);
        return {
          ok: false,
          error: {
            code: 'ANCHOR_NOT_FOUND',
            message: `未在 ${file.filename} (v${file.version}) 中找到匹配的 old_text。`,
            suggestion: hint
              ? `最接近的内容在第 ${hint.start_line}-${hint.end_line} 行（相似度 ${hint.similarity}），可用锚点片段：\n${hint.anchor_preview}`
              : `请先调用 read_file("${file.id}") 检查最新行内容后重试，不要凭记忆猜测原文。`,
            candidates: hint ? [hint] : [],
          },
        };
      }
      if (occurrences > 1 && !replaceAll) {
        return {
          ok: false,
          error: {
            code: 'AMBIGUOUS_ANCHOR',
            message: `old_text 在 ${file.filename} 中出现了 ${occurrences} 次，无法确定要替换哪一处。`,
            suggestion: '请增加前后上下文行让 old_text 唯一，或显式设置 replace_all: true。',
          },
        };
      }

      file.versions = Array.isArray(file.versions) ? file.versions : [];
      file.versions.push({ version: file.version, content: file.content, updatedAt: file.updatedAt });
      if (file.versions.length > MAX_VERSIONS_PER_FILE) file.versions = file.versions.slice(-MAX_VERSIONS_PER_FILE);

      const nextContent = replaceAll ? content.split(target).join(replacement) : content.replace(target, replacement);
      file.content = nextContent;
      file.version = (file.version || 1) + 1;
      file.sha256_short = shortHash(nextContent);
      file.updatedAt = Date.now();
      writeAllWorkspaces(all);

      return {
        ok: true,
        data: {
          ...summarizeFile(file),
          replaced_count: replaceAll ? occurrences : 1,
          diff_summary: `已更新 ${file.filename} 至 v${file.version}（替换 ${replaceAll ? occurrences : 1} 处）`,
        },
        file,
      };
    },

    remove(fileId) {
      const { all, bucket } = getBucket();
      const file = bucket[fileId] || Object.values(bucket).find((f) => f.filename.toLowerCase() === String(fileId || '').toLowerCase());
      if (!file) {
        return {
          ok: false,
          error: {
            code: 'NOT_FOUND',
            message: `未找到文件 ${fileId}`,
            suggestion: '请调用 list_files 确认文件是否已被删除。',
          },
        };
      }
      delete bucket[file.id];
      writeAllWorkspaces(all);
      return { ok: true, data: { deleted_file_id: file.id, filename: file.filename } };
    },

    editTable(fileId, { ops = [], dryRun = false } = {}) {
      const { all, bucket } = getBucket();
      const file = bucket[fileId] || Object.values(bucket).find((f) => f.filename.toLowerCase() === String(fileId || '').toLowerCase());
      if (!file) {
        return { ok: false, error: { code: 'NOT_FOUND', message: `未找到文件 ${fileId}`, suggestion: '请先调用 list_files 核对 file_id。' } };
      }
      const fmt = file.format || inferFormat(file.filename);
      if (fmt !== 'csv' && fmt !== 'json') {
        return { ok: false, error: { code: 'INVALID_ARGS', message: `edit_table 仅支持 CSV 或 JSON 数组表格，当前为 ${fmt}`, suggestion: '文本文件请改用 patch_file。' } };
      }
      let headers = [];
      let rows = [];
      if (fmt === 'csv') {
        const lines = String(file.content || '').split(/\r?\n/).filter((l) => l.trim() !== '');
        if (!lines.length) return { ok: false, error: { code: 'INVALID_ARGS', message: 'CSV 文件为空' } };
        headers = parseCsvRow(lines[0]).cells.map((h) => h.trim());
        rows = lines.slice(1).map((l) => {
          const cells = parseCsvRow(l).cells;
          const obj = {};
          headers.forEach((h, i) => { obj[h] = coerceCell(cells[i] ?? ''); });
          return obj;
        });
      } else {
        let parsed;
        try { parsed = JSON.parse(file.content || '[]'); } catch (e) {
          return { ok: false, error: { code: 'INVALID_ARGS', message: `JSON 解析失败：${e.message}` } };
        }
        if (!Array.isArray(parsed)) return { ok: false, error: { code: 'INVALID_ARGS', message: 'JSON 根节点必须是对象数组' } };
        headers = [...new Set(parsed.flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : [])))];
        rows = parsed.map((r) => ({ ...(r || {}) }));
      }

      const rowCountBefore = rows.length;
      const preview = [];
      const evalRowExpr = (expr, row) => {
        const env = {};
        for (const [k, v] of Object.entries(row)) {
          const num = Number(v);
          env[k] = (v !== '' && v !== null && v !== undefined && Number.isFinite(num)) ? num : v;
        }
        const safe = String(expr || '').trim();
        const keys = Object.keys(env).sort((a, b) => b.length - a.length);
        // 用占位变量把中文/特殊列名映射为 __v0, __v1
        let jsExpr = safe;
        const vals = [];
        keys.forEach((k, idx) => {
          const varName = `__c${idx}`;
          const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          jsExpr = jsExpr.replace(new RegExp(`(?<![\\w\\u4e00-\\u9fa5])${escaped}(?![\\w\\u4e00-\\u9fa5])`, 'g'), varName);
          vals.push(env[k]);
        });
        const fn = new Function(
          ...keys.map((_, i) => `__c${i}`), 'round', 'abs', 'min', 'max', 'floor', 'ceil',
          `"use strict"; return (${jsExpr});`
        );
        return fn(...vals, (n, d = 0) => Number(Number(n).toFixed(d)), Math.abs, Math.min, Math.max, Math.floor, Math.ceil);
      };

      for (const opObj of Array.isArray(ops) ? ops : []) {
        const op = opObj?.op;
        if (op === 'set_col' || op === 'add_col') {
          const col = String(opObj.col || '').trim();
          if (!col) continue;
          if (!headers.includes(col)) headers.push(col);
          rows.forEach((row, idx) => {
            const before = row[col];
            const after = opObj.expr ? evalRowExpr(opObj.expr, row) : opObj.value;
            row[col] = after;
            if (preview.length < 20 && before !== after) preview.push({ row: idx + 1, col, before: before ?? null, after });
          });
        } else if (op === 'drop_col') {
          const col = String(opObj.col || '').trim();
          headers = headers.filter((h) => h !== col);
          rows.forEach((r, idx) => {
            if (col in r) {
              if (preview.length < 20) preview.push({ row: idx + 1, col, before: r[col], after: null });
              delete r[col];
            }
          });
        } else if (op === 'rename_col') {
          const from = String(opObj.from || '').trim();
          const to = String(opObj.to || '').trim();
          if (from && to && headers.includes(from)) {
            headers = headers.map((h) => (h === from ? to : h));
            rows.forEach((r) => { r[to] = r[from]; delete r[from]; });
            if (preview.length < 20) preview.push({ row: 0, col: `${from} -> ${to}`, before: from, after: to });
          }
        } else if (op === 'drop_rows' || op === 'filter') {
          const cond = String(opObj.where || '').trim();
          if (!cond) continue;
          const next = [];
          rows.forEach((r, idx) => {
            const matched = Boolean(evalRowExpr(cond, r));
            const keep = op === 'filter' ? matched : !matched;
            if (keep) next.push(r);
            else if (preview.length < 20) preview.push({ row: idx + 1, col: '*', before: JSON.stringify(r).slice(0, 80), after: '(已删除)' });
          });
          rows = next;
        } else if (op === 'sort') {
          const col = String(opObj.col || '').trim();
          const dir = opObj.order === 'desc' ? -1 : 1;
          if (col) {
            rows.sort((a, b) => {
              const av = a[col], bv = b[col];
              if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
              return String(av ?? '').localeCompare(String(bv ?? ''), 'zh-CN') * dir;
            });
          }
        }
      }

      const serializeCsvCell = (v) => {
        const s = v === null || v === undefined ? '' : String(v);
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const nextContent = fmt === 'csv'
        ? [headers.map(serializeCsvCell).join(','), ...rows.map((r) => headers.map((h) => serializeCsvCell(r[h])).join(','))].join('\n')
        : JSON.stringify(rows, null, 2);

      if (dryRun) {
        return {
          ok: true,
          data: {
            file_id: file.id,
            filename: file.filename,
            version: file.version,
            dry_run: true,
            preview,
            row_count_before: rowCountBefore,
            row_count_after: rows.length,
            headers,
          },
          file,
        };
      }

      file.versions = Array.isArray(file.versions) ? file.versions : [];
      file.versions.push({ version: file.version, content: file.content, updatedAt: file.updatedAt });
      if (file.versions.length > MAX_VERSIONS_PER_FILE) file.versions = file.versions.slice(-MAX_VERSIONS_PER_FILE);
      file.content = nextContent;
      file.version = (file.version || 1) + 1;
      file.sha256_short = shortHash(nextContent);
      file.updatedAt = Date.now();
      writeAllWorkspaces(all);

      return {
        ok: true,
        data: {
          ...summarizeFile(file),
          dry_run: false,
          preview,
          row_count_before: rowCountBefore,
          row_count_after: rows.length,
          headers,
        },
        file,
      };
    },

    validate(fileId, { checks = 'format', sourceFileId = '', dateRange = null } = {}) {
      const file = this.get(fileId);
      if (!file) {
        return {
          ok: false,
          error: {
            code: 'NOT_FOUND',
            message: `未找到文件 ${fileId}`,
            suggestion: '请调用 list_files 核对 file_id。',
          },
        };
      }
      const sourceFile = sourceFileId ? this.get(sourceFileId) : null;
      return {
        ok: true,
        data: {
          file_id: file.id,
          filename: file.filename,
          version: file.version,
          ...validateFileContent(file, { checks, sourceFile, dateRange }),
        },
      };
    },
  };
}

function coerceCell(raw) {
  const s = String(raw ?? '').trim();
  if (s === '') return '';
  if (/^-?\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}
