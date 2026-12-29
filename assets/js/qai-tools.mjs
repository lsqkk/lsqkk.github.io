/**
 * Q-AI WebUI 原生 Agent 工具集 v2 (Harness Aligned)
 * 特性：
 * - 统一返回契约：{ ok, data, error?: { code, message, suggestion, candidates? }, meta?: { duration_ms, estimated_tokens, cost_hint, degraded? } }
 * - Chat / Work 双模式分层工具集（Chat 轻量快速，Work 解锁沙箱/全文件编辑/网页抓取/长任务/确认门）
 * - 渐进式披露技能工具：list_skills / load_skill
 * - 完整文件句柄与版本闭环：generate_document / list_files / read_file / patch_file / validate_artifact / delete_file
 * - 浏览器隔离沙箱：run_code (JS + Python/Pyodide)
 * - 外部读取：web_search / fetch_url
 * - 记忆读写对称：memory_list / memory_search / save_memory / memory_update / memory_forget (支持 scope)
 * - 待办读写对称：todo_read / add_session_todo / todo_complete / todo_reorder
 * - 时间与天气拆分：get_now / convert_timezone / get_weather (units/days/history/aqi/hourly/wind_chill)
 * - 增强数学与金融/统计/单位/日期计算：calculate_math
 * - 历史对话增强检索：search_past_chats / read_past_chat
 * - 长任务检查点：job_submit / job_status / job_resume
 * - 破坏性操作确认门：confirm
 * - 多模态图片元信息辅助：inspect_image
 */

import { createWorkspaceVfs, validateFileContent } from './qai-vfs.mjs';
import { executeInBrowserSandbox } from './qai-sandbox.mjs';
import { getAllAvailableSkills, findSkillByName } from './qai-skills.mjs';
import { extractDocumentFromFile } from './qai-extract.mjs';

const API_BASE = '__API_BASE__'.replace(/\/+$/, '');
const JOBS_STORAGE_KEY = 'qai_agent_jobs_v1';
const fetchUrlCache = new Map();

/* ============================================================================
 * 1. 统一返回封装 & 数学/金融/统计/单位/日期引擎
 * ============================================================================ */

function okRes(data, detail = '', meta = {}) {
  const textLen = typeof data === 'string' ? data.length : JSON.stringify(data || '').length;
  return {
    result: {
      ok: true,
      data,
      meta: {
        estimated_tokens: Math.ceil(textLen / 3),
        cost_hint: textLen > 12000 ? 'high' : textLen > 4000 ? 'medium' : 'low',
        ...meta,
      },
    },
    detail: detail || '已完成',
  };
}

function errRes(code, message, suggestion = '', extra = {}) {
  return {
    result: {
      ok: false,
      error: {
        code,
        message,
        suggestion: suggestion || '请检查参数后重试。',
        ...(extra.candidates ? { candidates: extra.candidates } : {}),
      },
      ...(extra.fallback ? { fallback: extra.fallback } : {}),
      meta: { degraded: Boolean(extra.degraded), ...(extra.meta || {}) },
    },
    detail: message.slice(0, 40),
  };
}

/**
 * 金融 / 统计 / 单位 / 日期函数库（供 calculate_math 直接调用）
 */
export const MATH_HELPERS = {
  /** 每期等额还款额 PMT(年化或每期利率 rate, 期数 nper, 本金 pv) — 若 rate=0.03/12, nper=36, pv=120000 */
  PMT(rate, nper, pv) {
    const r = Number(rate), n = Number(nper), p = Number(pv);
    if (!Number.isFinite(r) || !Number.isFinite(n) || !Number.isFinite(p) || n <= 0) throw new Error('PMT 参数无效');
    if (r === 0) return p / n;
    return (p * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
  },
  FV(rate, nper, pmt = 0, pv = 0) {
    const r = Number(rate), n = Number(nper), p = Number(pmt), v = Number(pv);
    if (r === 0) return v + p * n;
    return v * Math.pow(1 + r, n) + p * ((Math.pow(1 + r, n) - 1) / r);
  },
  PV(rate, nper, pmt = 0, fv = 0) {
    const r = Number(rate), n = Number(nper), p = Number(pmt), f = Number(fv);
    if (r === 0) return f + p * n;
    return (f / Math.pow(1 + r, n)) + p * ((1 - Math.pow(1 + r, -n)) / r);
  },
  NPV(rate, ...cfs) {
    const arr = Array.isArray(cfs[0]) ? cfs[0] : cfs;
    const r = Number(rate);
    return arr.reduce((sum, cf, idx) => sum + Number(cf) / Math.pow(1 + r, idx + 1), 0);
  },
  IRR(...cfs) {
    const arr = (Array.isArray(cfs[0]) ? cfs[0] : cfs).map(Number);
    if (arr.length < 2) throw new Error('IRR 至少需要 2 期现金流');
    let rate = 0.1;
    for (let iter = 0; iter < 100; iter++) {
      let npv = 0, dnpv = 0;
      for (let t = 0; t < arr.length; t++) {
        const denom = Math.pow(1 + rate, t);
        npv += arr[t] / denom;
        if (t > 0) dnpv -= (t * arr[t]) / Math.pow(1 + rate, t + 1);
      }
      if (Math.abs(npv) < 1e-9) return rate;
      if (Math.abs(dnpv) < 1e-12) break;
      const next = rate - npv / dnpv;
      if (!Number.isFinite(next) || next <= -0.9999) break;
      rate = next;
    }
    return rate;
  },
  CAGR(startVal, endVal, years) {
    return Math.pow(Number(endVal) / Number(startVal), 1 / Number(years)) - 1;
  },
  PCT_CHANGE(fromVal, toVal) {
    return ((Number(toVal) - Number(fromVal)) / Number(fromVal)) * 100;
  },
  SUM(...nums) {
    const arr = (Array.isArray(nums[0]) ? nums[0] : nums).map(Number);
    return arr.reduce((a, b) => a + b, 0);
  },
  MEAN(...nums) {
    const arr = (Array.isArray(nums[0]) ? nums[0] : nums).map(Number);
    return arr.reduce((a, b) => a + b, 0) / arr.length;
  },
  MEDIAN(...nums) {
    const arr = (Array.isArray(nums[0]) ? nums[0] : nums).map(Number).sort((a, b) => a - b);
    const mid = Math.floor(arr.length / 2);
    return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
  },
  VAR(...nums) {
    const arr = (Array.isArray(nums[0]) ? nums[0] : nums).map(Number);
    const m = arr.reduce((a, b) => a + b, 0) / arr.length;
    return arr.reduce((s, x) => s + (x - m) ** 2, 0) / arr.length;
  },
  STDEV(...nums) {
    return Math.sqrt(MATH_HELPERS.VAR(...nums));
  },
  LINREG(xs, ys) {
    if (!Array.isArray(xs) || !Array.isArray(ys) || xs.length !== ys.length || xs.length < 2) {
      throw new Error('LINREG 需要两个等长且长度>=2的数组');
    }
    const n = xs.length;
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - mx, dy = ys[i] - my;
      sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
    }
    const slope = sxx ? sxy / sxx : 0;
    const intercept = my - slope * mx;
    const r2 = sxx && syy ? (sxy * sxy) / (sxx * syy) : 0;
    return { slope, intercept, r2 };
  },
};

const UNIT_GROUPS = {
  length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344 },
  mass: { kg: 1, g: 0.001, mg: 1e-6, t: 1000, lb: 0.45359237, oz: 0.028349523125 },
  data: { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 },
  speed: { 'm/s': 1, 'km/h': 1 / 3.6, mph: 0.44704, knot: 0.514444 },
  area: { m2: 1, km2: 1e6, cm2: 1e-4, ha: 10000, acre: 4046.8564224, sqft: 0.09290304 },
};

export function convertUnit(value, from, to) {
  const v = Number(value);
  const f = String(from || '').trim().toLowerCase();
  const t = String(to || '').trim().toLowerCase();
  if (!Number.isFinite(v)) throw new Error('待换算数值无效');
  if (['c', 'f', 'k'].includes(f) && ['c', 'f', 'k'].includes(t)) {
    const inC = f === 'c' ? v : f === 'f' ? (v - 32) * (5 / 9) : v - 273.15;
    const out = t === 'c' ? inC : t === 'f' ? inC * (9 / 5) + 32 : inC + 273.15;
    return { value: Number(out.toFixed(6)), from: f, to: t };
  }
  for (const group of Object.values(UNIT_GROUPS)) {
    if (f in group && t in group) {
      return { value: Number(((v * group[f]) / group[t]).toFixed(8)), from: f, to: t };
    }
  }
  throw new Error(`不支持的单位换算：${from} -> ${to}`);
}

export function calcDateMath({ op, startDate, endDate, days, year, month, nth, weekday }) {
  const parse = (s) => {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) throw new Error(`无效日期：${s}`);
    return d;
  };
  if (op === 'workdays') {
    const d1 = parse(startDate), d2 = parse(endDate);
    const start = d1 <= d2 ? new Date(d1) : new Date(d2);
    const end = d1 <= d2 ? new Date(d2) : new Date(d1);
    start.setHours(0, 0, 0, 0); end.setHours(0, 0, 0, 0);
    let count = 0;
    const cur = new Date(start);
    while (cur <= end) {
      const dow = cur.getDay();
      if (dow !== 0 && dow !== 6) count++;
      cur.setDate(cur.getDate() + 1);
    }
    return { op, start_date: startDate, end_date: endDate, workdays: count, calendar_days: Math.round((end - start) / 86400000) + 1 };
  }
  if (op === 'diff') {
    const d1 = parse(startDate), d2 = parse(endDate);
    const diffDays = Math.round((d2 - d1) / 86400000);
    return { op, start_date: startDate, end_date: endDate, diff_days: diffDays };
  }
  if (op === 'add') {
    const d = parse(startDate);
    d.setDate(d.getDate() + (Number(days) || 0));
    return { op, start_date: startDate, added_days: Number(days) || 0, result_date: d.toISOString().slice(0, 10) };
  }
  if (op === 'next_workday') {
    const d = parse(startDate);
    const step = Number(days) > 0 ? Number(days) : 1;
    let moved = 0;
    while (moved < step) {
      d.setDate(d.getDate() + 1);
      const dow = d.getDay();
      if (dow !== 0 && dow !== 6) moved++;
    }
    return { op, start_date: startDate, step_workdays: step, result_date: d.toISOString().slice(0, 10) };
  }
  if (op === 'nth_weekday') {
    // year, month(1-12), nth(1-5 或 -1 表示最后一个), weekday(0=周日..6=周六)
    const y = Number(year), m = Number(month), n = Number(nth), wd = Number(weekday);
    if (!y || m < 1 || m > 12 || wd < 0 || wd > 6 || !n) throw new Error('nth_weekday 参数无效');
    if (n > 0) {
      const first = new Date(Date.UTC(y, m - 1, 1));
      const offset = (wd - first.getUTCDay() + 7) % 7;
      const day = 1 + offset + (n - 1) * 7;
      const res = new Date(Date.UTC(y, m - 1, day));
      if (res.getUTCMonth() !== m - 1) throw new Error(`${y}-${m} 不存在第 ${n} 个周 ${wd}`);
      return { op, year: y, month: m, nth: n, weekday: wd, result_date: res.toISOString().slice(0, 10) };
    }
    const last = new Date(Date.UTC(y, m, 0));
    const back = (last.getUTCDay() - wd + 7) % 7;
    last.setUTCDate(last.getUTCDate() - back);
    return { op, year: y, month: m, nth: n, weekday: wd, result_date: last.toISOString().slice(0, 10) };
  }
  throw new Error(`不支持的日期操作：${op}`);
}

export function safeMathEval(expr) {
  const cleaned = String(expr || '').trim()
    .replace(/×/g, '*').replace(/÷/g, '/').replace(/\^/g, '**')
    .replace(/\bpi\b/gi, String(Math.PI));
  if (!/^[0-9+\-*/().,\[\]\s_a-zA-Z]+$/.test(cleaned) || cleaned.length > 400) {
    throw new Error('表达式包含不支持的字符或过长。');
  }
  const allowedMath = ['sqrt', 'abs', 'round', 'floor', 'ceil', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'log', 'log10', 'exp', 'min', 'max', 'pow'];
  const allowedCustom = Object.keys(MATH_HELPERS);
  const allowedAll = new Set([...allowedMath, ...allowedCustom, 'e', 'E']);
  const tokens = cleaned.match(/[a-zA-Z_]+/g) || [];
  for (const t of tokens) {
    if (!allowedAll.has(t)) throw new Error(`不支持的标识符：${t}`);
  }
  const fn = new Function(
    'Math', 'H',
    `"use strict";
     const {${allowedMath.join(',')}} = Math;
     const e = Math.E, E = Math.E;
     const {${allowedCustom.join(',')}} = H;
     return (${cleaned});`
  );
  const value = fn(Math, MATH_HELPERS);
  if (typeof value === 'object' && value !== null) return value;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('计算结果无效。');
  return value;
}

/* ============================================================================
 * 2. 持久化 Job 存储（长任务与检查点）
 * ============================================================================ */

export function loadJobs(storage = null) {
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return [];
  try { return JSON.parse(store.getItem(JOBS_STORAGE_KEY) || '[]'); } catch { return []; }
}

export function saveJobs(jobs, storage = null) {
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return;
  store.setItem(JOBS_STORAGE_KEY, JSON.stringify(jobs.slice(0, 40)));
}

/* ============================================================================
 * 3. 主工具集工厂
 * ============================================================================ */

export function createQaiAgentTools({
  mode = 'work', // 'chat' | 'work'
  workspaceId = 'default',
  onArtifactGenerated,
  onFileChanged,
  onTableOutput,
  onImageOutput,
  onSandboxFallback,
  getMemoriesList,
  saveMemoriesList,
  getTodosList,
  saveTodosList,
  getUserSkills,
  getAttachments,
  getSessionMessages,
  onConfirmRequest,
  onJobUpdated,
  webSearchFn,
  signal,
} = {}) {
  const vfs = createWorkspaceVfs({ workspaceId });

  const tools = [];

  // --- 0. 渐进式披露技能工具 (Chat + Work) ---
  tools.push(
    {
      definition: {
        type: 'function',
        function: {
          name: 'list_skills',
          description: '列出所有内置及用户自定义的领域技能目录（含 skill_id 与简短说明），用于按需加载详细操作手册。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
      activity: '正在查看可用技能…',
      async run() {
        const skills = getAllAvailableSkills(getUserSkills?.() || []).map(({ id, name, summary, source }) => ({ id, name, summary, source }));
        return okRes({ skills }, `${skills.length} 项技能`);
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'load_skill',
          description: '按需读取某项内置或自定义技能的完整操作指南（如 doc-workflow、data-sandbox、web-research、dsui-visuals、batch-jobs、ui-from-image）。',
          parameters: {
            type: 'object',
            properties: { name: { type: 'string', description: '技能 ID 或名称，例如 data-sandbox' } },
            required: ['name'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在读取技能指南…',
      async run(args) {
        const hit = findSkillByName(args.name, getUserSkills?.() || []);
        if (!hit) {
          const all = getAllAvailableSkills(getUserSkills?.() || []).map((s) => s.id);
          return errRes('NOT_FOUND', `未找到技能「${args.name}」`, `可用技能 ID：${all.join(', ')}`);
        }
        return okRes({ id: hit.id, name: hit.name, content: hit.content }, hit.id);
      },
    }
  );

  // --- 1. 文件句柄与编辑闭环 ---
  tools.push(
    {
      mutating: true,
      definition: {
        type: 'function',
        function: {
          name: 'generate_document',
          description: '创建或幂等更新可下载交付的文件卡片（支持任意后缀：md/word/html/csv/json/txt/svg 及 js/py/ts/sql 等代码脚本）。同名文件自动复用 file_id 并递增 version。',
          parameters: {
            type: 'object',
            properties: {
              filename: { type: 'string', description: '带真实扩展名的文件名，如 quotation.md、sales.csv、fibonacci.js' },
              format: { type: 'string', enum: ['md', 'word', 'html', 'csv', 'json', 'txt', 'code', 'svg'], description: '可选交付格式（代码脚本会自动按后缀识别为 code）' },
              title: { type: 'string', description: '文档或脚本标题' },
              content: { type: 'string', description: '完整文件内容' },
            },
            required: ['filename', 'content'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在生成交付文件…',
      async run(args) {
        const { file, summary, reused, unchanged } = vfs.upsert({
          filename: args.filename,
          content: args.content,
          format: args.format,
          title: args.title,
          source: 'agent',
        });
        const artifact = {
          id: file.id,
          file_id: file.id,
          baseName: file.baseName,
          filename: file.filename,
          title: file.title,
          format: file.format,
          version: file.version,
          content: file.content,
          createdAt: file.updatedAt,
        };
        onArtifactGenerated?.(artifact);
        onFileChanged?.(summary);
        return okRes({
          ...summary,
          reused,
          unchanged,
          message: reused
            ? `已幂等更新 ${file.filename} 至 v${file.version}（file_id: ${file.id}），后续局部修改请使用 patch_file。`
            : `已创建 ${file.filename} v${file.version}（file_id: ${file.id}），交付卡片已挂载。`,
        }, `${file.filename} v${file.version}`);
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'list_files',
          description: '列出当前会话工作区中的所有文件（含 Agent 生成的文档、沙箱产物及用户上传的附件）及其 file_id 和版本号。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
      activity: '正在盘点工作区文件…',
      async run() {
        const files = vfs.list();
        return okRes({ count: files.length, files }, `${files.length} 个文件`);
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'read_file',
          description: '按 file_id 读取工作区文件内容，支持 start_line / end_line 行号范围读取，防止 token 过载。',
          parameters: {
            type: 'object',
            properties: {
              file_id: { type: 'string', description: '文件 ID 或文件名' },
              start_line: { type: 'number', description: '起始行号（从 1 开始，默认 1）' },
              end_line: { type: 'number', description: '结束行号（可选，单次最多返回 400 行）' },
            },
            required: ['file_id'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在读取工作区文件…',
      async run(args) {
        const res = vfs.read(args.file_id, { startLine: args.start_line, endLine: args.end_line });
        if (!res.ok) return { result: res, detail: '读取失败' };
        return okRes(res.data, `${res.data.filename} L${res.data.start_line}-${res.data.end_line}`);
      },
    }
  );

  // Work 模式专属编辑、抽取、表格、校验、删除工具
  if (mode === 'work') {
    tools.push(
      {
        definition: {
          type: 'function',
          function: {
            name: 'extract_document',
            description: '把工作区中的 PDF / Word(.docx) / Excel(.xlsx) / PPT(.pptx) / CSV / JSON / 图片抽取为结构化 Markdown 正文 + 二维数组表格 tables，供后续计算与引用。',
            parameters: {
              type: 'object',
              properties: {
                file_id: { type: 'string', description: '工作区 file_id 或文件名' },
                format: { type: 'string', enum: ['auto', 'md', 'tables', 'text'], description: '默认 auto' },
                pages: { type: 'string', description: '可选页码范围，如 "1-5,8"（仅 PDF/PPTX）' },
                max_chars: { type: 'number', description: '最大返回字符数，默认 20000' },
                ocr: { type: 'boolean', description: '默认 true' },
              },
              required: ['file_id'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在抽取文档结构…',
        async run(args) {
          const target = vfs.get(args.file_id);
          if (!target) return errRes('NOT_FOUND', `未找到文件 ${args.file_id}`, '请先调用 list_files 核对 file_id。');
          try {
            const res = await extractDocumentFromFile(target, {
              format: args.format || 'auto',
              pages: args.pages || '',
              maxChars: args.max_chars || 20000,
            });
            if (!res.ok) return { result: res, detail: res.error?.code || '抽取失败' };
            return okRes(res.data, `${target.filename} (${res.data.tables?.length || 0} 表)`, res.meta || {});
          } catch (err) {
            return errRes('UNSUPPORTED_FORMAT', `文档抽取失败：${err.message}`, '请确认文件格式未损坏，或让用户转换为 CSV/MD/TXT 后上传。');
          }
        },
      },
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'patch_file',
            description: '对已有文件做精准局部替换：支持精确原文锚点 (old_text -> new_text)，或按行号区间替换 (start_line + end_line -> new_text)，递增版本号而不整篇重写。',
            parameters: {
              type: 'object',
              properties: {
                file_id: { type: 'string', description: '目标 file_id 或文件名' },
                old_text: { type: 'string', description: '要替换的精确原文片段（与 start_line/end_line 二选一）' },
                new_text: { type: 'string', description: '替换后的新文本' },
                start_line: { type: 'number', description: '可选起始行号（1-based，找不到锚点时的兜底）' },
                end_line: { type: 'number', description: '可选结束行号（1-based，含）' },
                replace_all: { type: 'boolean', description: '是否替换全部匹配项（默认 false）' },
              },
              required: ['file_id', 'new_text'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在精准修改文件…',
        async run(args) {
          const res = vfs.patch(args.file_id, {
            oldText: args.old_text,
            newText: args.new_text,
            startLine: args.start_line,
            endLine: args.end_line,
            replaceAll: Boolean(args.replace_all),
          });
          if (!res.ok) return { result: res, detail: res.error.code };
          const f = res.file;
          onArtifactGenerated?.({
            id: f.id,
            file_id: f.id,
            baseName: f.baseName,
            filename: f.filename,
            title: f.title,
            format: f.format,
            version: f.version,
            content: f.content,
            createdAt: f.updatedAt,
          });
          onFileChanged?.(res.data);
          return okRes(res.data, `${f.filename} v${f.version}`);
        },
      },
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'edit_table',
            description: '对 CSV / JSON 表格做结构化原地编辑（set_col/add_col/drop_col/rename_col/drop_rows/filter/sort），支持 dry_run 返回前 20 条 before/after 变更预览，避免整表重写。',
            parameters: {
              type: 'object',
              properties: {
                file_id: { type: 'string', description: '目标 CSV/JSON 文件 ID' },
                ops: {
                  type: 'array',
                  description: '操作序列，如 [{op:"add_col",col:"含税金额",expr:"round(金额 * 1.13, 2)"}]',
                  items: { type: 'object' },
                },
                dry_run: { type: 'boolean', description: '设为 true 仅预览变更不落盘，可配合 confirm 表格 diff 审核' },
              },
              required: ['file_id', 'ops'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在结构化编辑表格…',
        async run(args) {
          const res = vfs.editTable(args.file_id, { ops: args.ops, dryRun: Boolean(args.dry_run) });
          if (!res.ok) return { result: res, detail: res.error?.code || '编辑失败' };
          if (!args.dry_run && res.file) {
            const f = res.file;
            onArtifactGenerated?.({
              id: f.id, file_id: f.id, baseName: f.baseName, filename: f.filename,
              title: f.title, format: f.format, version: f.version, content: f.content, createdAt: f.updatedAt,
            });
            onFileChanged?.(res.data);
          }
          return okRes(res.data, args.dry_run ? `预览 ${res.data.preview.length} 处变更` : `${res.file.filename} v${res.file.version}`);
        },
      },
      {
        definition: {
          type: 'function',
          function: {
            name: 'validate_artifact',
            description: '打开并校验工作区文件质量：支持格式级校验（CSV 列数、MD 围栏、HTML/dsui 语法与外链、JSON）及内容级核验（比对 source_file_id 数字一致性与 date_range 日期区间）。',
            parameters: {
              type: 'object',
              properties: {
                file_id: { type: 'string', description: '要校验的 file_id 或文件名' },
                checks: { type: 'string', enum: ['format', 'content', 'all'], description: '默认 format' },
                source_file_id: { type: 'string', description: '可选源数据文件 ID，用于核对关键数字一致性' },
                date_range: { type: 'array', items: { type: 'string' }, description: '可选日期区间 ["YYYY-MM-DD", "YYYY-MM-DD"]' },
              },
              required: ['file_id'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在校验产物质量…',
        async run(args) {
          const res = vfs.validate(args.file_id, {
            checks: args.checks || 'format',
            sourceFileId: args.source_file_id || '',
            dateRange: Array.isArray(args.date_range) ? args.date_range : null,
          });
          if (!res.ok) return { result: res, detail: '校验失败' };
          return okRes(res.data, res.data.valid ? `通过 (${res.data.score}分)` : `${res.data.issues.length} 个问题`);
        },
      },
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'delete_file',
            description: '删除工作区指定文件（破坏性操作，自动弹出用户确认门）。',
            parameters: {
              type: 'object',
              properties: {
                file_id: { type: 'string', description: '要删除的 file_id' },
                reason: { type: 'string', description: '删除原因，将展示在确认弹窗中' },
              },
              required: ['file_id'],
              additionalProperties: false,
            },
          },
        },
        activity: '等待用户确认删除文件…',
        async run(args) {
          const target = vfs.get(args.file_id);
          if (!target) return errRes('NOT_FOUND', `未找到文件 ${args.file_id}`, '请先调用 list_files 确认文件是否存在。');
          if (typeof onConfirmRequest === 'function') {
            const decision = await onConfirmRequest({
              action: `删除工作区文件：${target.filename}`,
              preview: `文件 ID: ${target.id}\n版本: v${target.version}\n大小: ${target.content.length} 字符\n原因: ${args.reason || '清理工作区文件'}`,
              editable: false,
              danger: true,
            });
            if (!decision?.approved) {
              return errRes('USER_REJECTED', '用户取消了删除文件操作。', '保留该文件，继续其他任务或询问用户意图。');
            }
          }
          const res = vfs.remove(target.id);
          if (!res.ok) return { result: res, detail: '删除失败' };
          return okRes(res.data, `已删除 ${target.filename}`);
        },
      }
    );
  }

  // --- 2. 浏览器代码沙箱 + 图表渲染 + dsui 校验 (Work 模式) ---
  if (mode === 'work') {
    tools.push(
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'run_code',
            description: '在浏览器隔离 Web Worker 沙箱中无网执行 JavaScript 或 Python(Pyodide) 代码。支持挂载 files、write_back 原地回写已有 file_id、自动将 pandas DataFrame / outputTable 转为富表格、自动捕获 matplotlib 图表为图片卡片。',
            parameters: {
              type: 'object',
              properties: {
                language: { type: 'string', enum: ['js', 'python'], description: '运行语言（轻量任务首选 js，需 numpy/pandas/matplotlib 用 python）' },
                code: { type: 'string', description: '要执行的完整代码' },
                stdin: { type: 'string', description: '可选标准输入文本' },
                files: { type: 'array', items: { type: 'string' }, description: '可选，要挂载进沙箱的工作区 file_id 列表' },
                write_back: {
                  type: 'array',
                  description: '可选，将沙箱内指定路径产物原地回写到已有 file_id 并递增版本',
                  items: {
                    type: 'object',
                    properties: {
                      file_id: { type: 'string' },
                      path: { type: 'string' },
                      mode: { type: 'string', enum: ['replace', 'patch'] },
                    },
                    required: ['file_id', 'path'],
                  },
                },
                packages: { type: 'array', items: { type: 'string' }, description: 'Python 模式下预加载的内置科学包（如 numpy, pandas, matplotlib）' },
                timeout_ms: { type: 'number', description: '代码执行超时毫秒（默认 js 15000 / python 30000，上限 45000；Pyodide 加载单独计时）' },
                on_sandbox_unavailable: { type: 'string', enum: ['error', 'fallback_js', 'fallback_math'], description: '沙箱不可用时的降级提示偏好' },
              },
              required: ['language', 'code'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在浏览器沙箱运行代码…',
        async run(args) {
          const mounted = {};
          for (const fid of Array.isArray(args.files) ? args.files : []) {
            const f = vfs.get(fid);
            if (f) mounted[f.filename] = f.content;
          }
          const execRes = await executeInBrowserSandbox({
            language: args.language,
            code: args.code,
            stdin: args.stdin || '',
            files: mounted,
            packages: args.packages || [],
            timeoutMs: args.timeout_ms,
            signal,
          });

          if (!execRes.ok) {
            if (execRes.fallback) onSandboxFallback?.(execRes.fallback);
            if (execRes.error?.code === 'SANDBOX_UNAVAILABLE' && args.on_sandbox_unavailable && args.on_sandbox_unavailable !== 'error') {
              execRes.error.suggestion += `（建议降级策略：${args.on_sandbox_unavailable === 'fallback_js' ? '立即改用 language:"js" 重写执行' : '改用 calculate_math 完成基础数值计算'}）`;
            }
            return { result: execRes, detail: execRes.error?.code || '运行失败' };
          }

          const wbMap = new Map();
          for (const wb of Array.isArray(args.write_back) ? args.write_back : []) {
            if (wb?.path && wb?.file_id) wbMap.set(String(wb.path).replace(/^\/+/, ''), wb);
          }

          const artifactIds = [];
          const writtenBack = [];
          for (const rawArt of execRes.data.raw_artifacts || []) {
            const wb = wbMap.get(rawArt.filename);
            const targetFile = wb ? vfs.get(wb.file_id) : null;
            const { file, summary } = vfs.upsert({
              filename: targetFile ? targetFile.filename : rawArt.filename,
              content: rawArt.content,
              source: 'sandbox',
              ...(targetFile ? { fileIdOverride: targetFile.id } : {}),
            });
            if (targetFile) writtenBack.push({ file_id: file.id, filename: file.filename, version: file.version });
            else artifactIds.push(summary);
            onArtifactGenerated?.({
              id: file.id, file_id: file.id, baseName: file.baseName, filename: file.filename,
              title: file.title, format: file.format, version: file.version, content: file.content, createdAt: file.updatedAt,
            });
          }

          // 自动将 matplotlib / PNG / SVG 图像产物存入 VFS 并直接呈现在对话中
          const imageArtifacts = [];
          for (const img of execRes.data.images || []) {
            const { file, summary } = vfs.upsert({
              filename: img.filename,
              content: '',
              format: img.mime === 'image/svg+xml' ? 'svg' : 'image',
              mime: img.mime,
              dataUrl: img.data_url,
              kind: 'image',
              source: 'sandbox',
            });
            imageArtifacts.push({ file_id: file.id, filename: file.filename, mime: img.mime });
            onImageOutput?.({ ...img, file_id: file.id, version: summary.version });
          }

          if (execRes.data.tables?.length) onTableOutput?.(execRes.data.tables);

          const cleanData = {
            language: execRes.data.language,
            exit_code: execRes.data.exit_code,
            stdout: execRes.data.stdout,
            stderr: execRes.data.stderr,
            truncated: execRes.data.truncated,
            tables: execRes.data.tables,
            artifacts: artifactIds,
            written_back: writtenBack,
            images: imageArtifacts,
            duration_ms: execRes.data.duration_ms,
          };
          return {
            result: { ok: true, data: cleanData, meta: execRes.meta },
            detail: `${cleanData.language} · ${cleanData.duration_ms}ms${writtenBack.length ? ` · 回写 ${writtenBack.length}` : ''}${imageArtifacts.length ? ` · ${imageArtifacts.length} 图` : ''}`,
          };
        },
      },
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'render_chart',
            description: '快速生成零外链、高颜值 SVG 数据图表（bar/line/pie）并直接渲染为对话内图片卡片 + 保存为工作区文件，无需启动 Python。',
            parameters: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['bar', 'line', 'pie'], description: '图表类型' },
                title: { type: 'string', description: '图表标题' },
                labels: { type: 'array', items: { type: 'string' }, description: 'X 轴标签或分类名' },
                values: { type: 'array', items: { type: 'number' }, description: '对应数值数组' },
                unit: { type: 'string', description: '可选单位，如 万元、%' },
              },
              required: ['type', 'title', 'labels', 'values'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在生成可视化图表…',
        async run(args) {
          const labels = Array.isArray(args.labels) ? args.labels.slice(0, 20) : [];
          const values = Array.isArray(args.values) ? args.values.slice(0, labels.length).map(Number) : [];
          if (!labels.length || !values.length) return errRes('INVALID_ARGS', 'labels 与 values 不能为空');
          const svg = buildSimpleSvgChart({ type: args.type, title: args.title, labels, values, unit: args.unit || '' });
          const safeSlug = String(args.title || 'chart').replace(/[^\w\u4e00-\u9fa5-]+/g, '-').slice(0, 40) || 'chart';
          const filename = `${safeSlug}.svg`;
          const dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
          const { file, summary } = vfs.upsert({ filename, content: svg, format: 'svg', title: args.title, mime: 'image/svg+xml', dataUrl, kind: 'image', source: 'agent' });
          onImageOutput?.({ filename: file.filename, mime: 'image/svg+xml', data_url: dataUrl, file_id: file.id, version: summary.version });
          return okRes({ ...summary, rendered: true }, `${args.title} (${args.type})`);
        },
      },
      {
        definition: {
          type: 'function',
          function: {
            name: 'preview_dsui',
            description: '在交付复杂 dsui 交互组件前进行静态与 JS 语法预检（检查外链禁用、内联 script 语法、深色主题变量与标签闭合）。',
            parameters: {
              type: 'object',
              properties: { code: { type: 'string', description: '完整的 dsui HTML 代码' } },
              required: ['code'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在校验 dsui 组件…',
        async run(args) {
          const check = validateFileContent({ filename: 'widget.html', format: 'dsui', content: String(args.code || '') });
          return okRes(check, check.valid ? `通过 (${check.score}分)` : `${check.issues.length} 个问题`);
        },
      }
    );
  }

  // --- 3. 外部读取：web_search + fetch_url + fetch_urls ---
  if (typeof webSearchFn === 'function') {
    tools.push({
      definition: {
        type: 'function',
        function: {
          name: 'web_search',
          description: '实时联网搜索公开资料，返回带标题、URL、摘要和日期的结果列表；支持自动去重与权威来源优先排序。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '简洁精准的搜索关键词' },
              freshness: { type: 'string', enum: ['day', 'week', 'month', 'year'], description: '可选，时效性过滤' },
              domains: { type: 'array', items: { type: 'string' }, description: '可选，限定检索域名列表' },
              k: { type: 'number', description: '返回条数（1~10，默认 6）' },
              dedupe: { type: 'boolean', description: '是否按规范 URL 和标题去重（默认 true）' },
              prefer_authoritative: { type: 'boolean', description: '是否优先排序权威来源（.gov/.edu/.org/官方文档/百科）' },
            },
            required: ['query'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在联网搜索…',
      async run(args) {
        const q = String(args.query || '').trim();
        if (!q) return errRes('INVALID_ARGS', '搜索关键词不能为空', '请提供明确的检索词。');
        let hits = await webSearchFn({
          query: q,
          freshness: args.freshness,
          domains: Array.isArray(args.domains) ? args.domains : [],
          k: Math.max(1, Math.min(10, Number(args.k) || 6)),
        });
        if (args.dedupe !== false) {
          const seen = new Set();
          hits = hits.filter((h) => {
            const key = String(h.url || '').replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        }
        if (args.prefer_authoritative) {
          const authScore = (u) => {
            try {
              const host = new URL(u).hostname.toLowerCase();
              if (/\.(gov|edu)(\.[a-z]{2})?$/.test(host)) return 3;
              if (/(wikipedia\.org|github\.com|developer\.mozilla\.org|docs\.|arxiv\.org|nature\.com|w3\.org|rfc-editor\.org)/.test(host)) return 2;
              if (/\.org$/.test(host)) return 1;
            } catch {}
            return 0;
          };
          hits = [...hits].sort((a, b) => authScore(b.url) - authScore(a.url));
        }
        return okRes({ query: q, count: hits.length, results: hits }, `${hits.length} 条结果`);
      },
    });
  }

  async function doFetchSingleUrl({ rawUrl, maxChars = 12000, grep = '', selector = '', contextLines = 2, retry = 1, cacheTtl = 0 }) {
    if (!/^https:\/\/.+/i.test(rawUrl)) {
      return { ok: false, code: 'INVALID_ARGS', error: '仅支持抓取公网 https:// 网址' };
    }
    const cacheKey = `${rawUrl}|${maxChars}|${grep}|${selector}|${contextLines}`;
    if (cacheTtl > 0 && fetchUrlCache.has(cacheKey)) {
      const hit = fetchUrlCache.get(cacheKey);
      if (Date.now() < hit.expiresAt) return { ok: true, data: { ...hit.data, from_cache: true } };
      fetchUrlCache.delete(cacheKey);
    }
    const base = API_BASE.startsWith('http') ? API_BASE : '';
    const qs = new URLSearchParams({ resourceRoute: 'qai-fetch', url: rawUrl, max_chars: String(maxChars) });
    if (grep) qs.set('grep', grep);
    if (selector) qs.set('selector', selector);
    if (contextLines !== 2) qs.set('context_lines', String(contextLines));
    const endpoint = `${base}/api/resources?${qs.toString()}`;
    const attempts = Math.max(1, Math.min(3, (Number(retry) || 0) + 1));
    let lastErr = null;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fetch(endpoint, { signal: signal || AbortSignal.timeout(15000), credentials: 'include' });
        const data = await res.json().catch(() => ({}));
        if (res.ok && !data.error) {
          if (cacheTtl > 0) fetchUrlCache.set(cacheKey, { data, expiresAt: Date.now() + Math.min(600, cacheTtl) * 1000 });
          return { ok: true, data };
        }
        lastErr = { code: res.status === 429 ? 'QUOTA_EXCEEDED' : 'FETCH_FAILED', error: data.error || `HTTP ${res.status}` };
        if (res.status === 400 || res.status === 404 || res.status === 415 || res.status === 429) break;
      } catch (err) {
        lastErr = { code: 'FETCH_FAILED', error: err.message || '网络异常' };
      }
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 400));
    }
    return { ok: false, ...(lastErr || { code: 'FETCH_FAILED', error: '抓取失败' }) };
  }

  if (mode === 'work') {
    tools.push(
      {
        definition: {
          type: 'function',
          function: {
            name: 'fetch_url',
            description: '抓取公网 HTTPS 网页并抽取干净 Markdown 正文、元信息与表格；支持 grep 正则精准定位片段、selector 区域过滤、重试与缓存。',
            parameters: {
              type: 'object',
              properties: {
                url: { type: 'string', description: '公网 https:// 网址' },
                max_chars: { type: 'number', description: '最大正文字符数（默认 12000，上限 32000）' },
                grep: { type: 'string', description: '可选正则或关键词，仅返回命中片段 ±context_lines 行，大幅省 token' },
                selector: { type: 'string', description: '可选简单 CSS 选择器（如 main、#pricing、.article）' },
                context_lines: { type: 'number', description: 'grep 上下文行数，默认 2' },
                retry: { type: 'number', description: '失败重试次数（0~2，默认 1）' },
                cache_ttl: { type: 'number', description: '缓存秒数（默认 60）' },
              },
              required: ['url'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在抓取网页正文…',
        async run(args) {
          const out = await doFetchSingleUrl({
            rawUrl: String(args.url || '').trim(),
            maxChars: Math.max(1000, Math.min(32000, Number(args.max_chars) || 12000)),
            grep: String(args.grep || '').trim(),
            selector: String(args.selector || '').trim(),
            contextLines: Number(args.context_lines) || 2,
            retry: args.retry ?? 1,
            cacheTtl: args.cache_ttl ?? 60,
          });
          if (!out.ok) {
            return errRes(out.code, out.error, '该站点可能限制抓取或非公开网页；请改用 web_search 搜索其他来源，切勿猜测未读取的内容。', { degraded: true });
          }
          const data = out.data;
          return okRes(data, `${data.title?.slice(0, 22) || '已抓取'}${data.matches?.length ? ` · ${data.matches.length}处命中` : ''}`, {
            estimated_tokens: data.estimated_tokens,
            cost_hint: (data.estimated_tokens || 0) > 4000 ? 'high' : 'medium',
          });
        },
      },
      {
        definition: {
          type: 'function',
          function: {
            name: 'fetch_urls',
            description: '并发批量抓取多个公网 HTTPS 网页（上限 20），单页失败不阻塞整体，适合竞品调研与多源核验。',
            parameters: {
              type: 'object',
              properties: {
                urls: { type: 'array', items: { type: 'string' }, description: '要抓取的 URL 列表（上限 20）' },
                max_chars: { type: 'number', description: '单页最大字符数，默认 6000' },
                concurrency: { type: 'number', description: '并发数（1~5，默认 3）' },
                grep: { type: 'string', description: '可选正则，对每页只抽取命中片段' },
              },
              required: ['urls'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在批量抓取网页…',
        async run(args) {
          const urls = (Array.isArray(args.urls) ? args.urls : []).slice(0, 20).map((u) => String(u || '').trim()).filter(Boolean);
          if (!urls.length) return errRes('INVALID_ARGS', 'urls 列表不能为空');
          const conc = Math.max(1, Math.min(5, Number(args.concurrency) || 3));
          const maxChars = Math.max(1000, Math.min(16000, Number(args.max_chars) || 6000));
          const grep = String(args.grep || '').trim();
          const results = new Array(urls.length);
          let cursor = 0;
          const worker = async () => {
            while (cursor < urls.length) {
              const i = cursor++;
              const r = await doFetchSingleUrl({ rawUrl: urls[i], maxChars, grep, retry: 1, cacheTtl: 60 });
              results[i] = r.ok
                ? { url: urls[i], ok: true, title: r.data.title, date: r.data.published_date || '', content_md: r.data.content_md, matches: r.data.matches || [], tables: r.data.tables || [] }
                : { url: urls[i], ok: false, error: r.error };
            }
          };
          await Promise.all(Array.from({ length: Math.min(conc, urls.length) }, worker));
          const okCount = results.filter((r) => r.ok).length;
          return okRes({ total: urls.length, succeeded: okCount, failed: urls.length - okCount, results }, `${okCount}/${urls.length} 成功`);
        },
      }
    );
  }

  // --- 4. 长期记忆读写对称 (Chat + Work) ---
  tools.push(
    {
      definition: {
        type: 'function',
        function: {
          name: 'memory_list',
          description: '列出已保存的长期记忆，可按 scope (user/workspace/session) 筛选，避免重复保存或前后矛盾。',
          parameters: {
            type: 'object',
            properties: { scope: { type: 'string', enum: ['all', 'user', 'workspace', 'session'] } },
            additionalProperties: false,
          },
        },
      },
      activity: '正在读取长期记忆…',
      async run(args) {
        const list = getMemoriesList?.() || [];
        const scope = args.scope && args.scope !== 'all' ? args.scope : null;
        const items = scope ? list.filter((m) => (m.scope || 'user') === scope) : list;
        return okRes({ count: items.length, memories: items.slice(0, 50) }, `${items.length} 条记忆`);
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'memory_search',
          description: '按关键词检索已保存的长期记忆。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '检索关键词' },
              scope: { type: 'string', enum: ['all', 'user', 'workspace', 'session'] },
            },
            required: ['query'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在检索长期记忆…',
      async run(args) {
        const q = String(args.query || '').trim().toLowerCase();
        const list = getMemoriesList?.() || [];
        const scope = args.scope && args.scope !== 'all' ? args.scope : null;
        const matches = list.filter((m) => {
          if (scope && (m.scope || 'user') !== scope) return false;
          return String(m.text || '').toLowerCase().includes(q);
        });
        return okRes({ total: matches.length, matches: matches.slice(0, 20) }, `${matches.length} 条命中`);
      },
    },
    {
      mutating: true,
      definition: {
        type: 'function',
        function: {
          name: 'save_memory',
          description: '保存一条长期记忆（带去重检测和 scope 标记），返回 memory_id。',
          parameters: {
            type: 'object',
            properties: {
              fact: { type: 'string', description: '简洁的一句话记忆' },
              scope: { type: 'string', enum: ['user', 'workspace', 'session'], description: '作用域，默认 user' },
            },
            required: ['fact'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在写入长期记忆…',
      async run(args) {
        const fact = String(args.fact || '').trim().slice(0, 240);
        if (!fact) return errRes('INVALID_ARGS', '记忆内容不能为空');
        const scope = ['user', 'workspace', 'session'].includes(args.scope) ? args.scope : 'user';
        const list = [...(getMemoriesList?.() || [])];
        const dup = list.find((m) => m.text.trim().toLowerCase() === fact.toLowerCase());
        if (dup) {
          return okRes({ memory_id: dup.id, saved: dup.text, scope: dup.scope || 'user', deduplicated: true }, '已存在相同记忆');
        }
        const entry = {
          id: 'mem_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
          text: fact,
          scope,
          sourceWorkspace: workspaceId,
          createdAt: new Date().toISOString(),
        };
        list.unshift(entry);
        saveMemoriesList?.(list);
        return okRes({ memory_id: entry.id, saved: entry.text, scope }, '已记住');
      },
    },
    {
      mutating: true,
      definition: {
        type: 'function',
        function: {
          name: 'memory_update',
          description: '根据 memory_id 更新一条已有记忆的内容或 scope。',
          parameters: {
            type: 'object',
            properties: {
              memory_id: { type: 'string', description: '记忆 ID' },
              fact: { type: 'string', description: '更新后的内容' },
              scope: { type: 'string', enum: ['user', 'workspace', 'session'] },
            },
            required: ['memory_id', 'fact'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在更新长期记忆…',
      async run(args) {
        const list = [...(getMemoriesList?.() || [])];
        const hit = list.find((m) => m.id === args.memory_id);
        if (!hit) return errRes('NOT_FOUND', `未找到记忆 ${args.memory_id}`, '请先调用 memory_list 或 memory_search 获取正确的 memory_id。');
        hit.text = String(args.fact || '').trim().slice(0, 240);
        if (args.scope) hit.scope = args.scope;
        hit.updatedAt = new Date().toISOString();
        saveMemoriesList?.(list);
        return okRes({ memory_id: hit.id, text: hit.text, scope: hit.scope || 'user' }, '已更新');
      },
    },
    {
      mutating: true,
      definition: {
        type: 'function',
        function: {
          name: 'memory_forget',
          description: '根据 memory_id 删除一条长期记忆（会弹出用户确认门以防误删）。',
          parameters: {
            type: 'object',
            properties: { memory_id: { type: 'string', description: '要删除的记忆 ID' } },
            required: ['memory_id'],
            additionalProperties: false,
          },
        },
      },
      activity: '等待确认删除记忆…',
      async run(args) {
        const list = [...(getMemoriesList?.() || [])];
        const idx = list.findIndex((m) => m.id === args.memory_id);
        if (idx < 0) return errRes('NOT_FOUND', `未找到记忆 ${args.memory_id}`, '请先调用 memory_list 核对 ID。');
        const target = list[idx];
        if (typeof onConfirmRequest === 'function') {
          const decision = await onConfirmRequest({
            action: '删除长期记忆',
            preview: `[${target.scope || 'user'}] ${target.text}`,
            editable: false,
            danger: true,
          });
          if (!decision?.approved) return errRes('USER_REJECTED', '用户取消了删除记忆。', '保留该条记忆。');
        }
        list.splice(idx, 1);
        saveMemoriesList?.(list);
        return okRes({ deleted_id: target.id, text: target.text }, '已遗忘');
      },
    },
    {
      mutating: true,
      definition: {
        type: 'function',
        function: {
          name: 'memory_summarize_session',
          description: '从当前会话中批量保存提炼出的长期偏好/背景条目（自动去重），用于跨会话自动沉淀。',
          parameters: {
            type: 'object',
            properties: {
              facts: { type: 'array', items: { type: 'string' }, description: '提炼出的简洁偏好/事实条目（最多 5 条）' },
              scope: { type: 'string', enum: ['user', 'workspace', 'session'], description: '默认 user' },
            },
            required: ['facts'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在沉淀会话长期记忆…',
      async run(args) {
        const incoming = (Array.isArray(args.facts) ? args.facts : []).map((s) => String(s || '').trim().slice(0, 240)).filter(Boolean).slice(0, 5);
        if (!incoming.length) return errRes('INVALID_ARGS', 'facts 不能为空');
        const scope = ['user', 'workspace', 'session'].includes(args.scope) ? args.scope : 'user';
        const list = [...(getMemoriesList?.() || [])];
        const added = [];
        for (const fact of incoming) {
          if (list.some((m) => m.text.trim().toLowerCase() === fact.toLowerCase())) continue;
          const entry = {
            id: 'mem_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
            text: fact,
            scope,
            sourceWorkspace: workspaceId,
            createdAt: new Date().toISOString(),
          };
          list.unshift(entry);
          added.push(entry);
        }
        saveMemoriesList?.(list);
        return okRes({ added_count: added.length, added }, `沉淀 ${added.length} 条记忆`);
      },
    }
  );

  // --- 5. 待办清单读写对称 (Chat + Work) ---
  tools.push(
    {
      definition: {
        type: 'function',
        function: {
          name: 'todo_read',
          description: '读取当前会话的结构化待办清单（含 todo_id、完成状态、优先级和截止时间）。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
      activity: '正在读取待办清单…',
      async run() {
        const items = getTodosList?.() || [];
        return okRes({ total: items.length, pending: items.filter((t) => !t.done).length, items }, `${items.length} 项待办`);
      },
    },
    {
      mutating: true,
      definition: {
        type: 'function',
        function: {
          name: 'add_session_todo',
          description: '向当前会话待办清单添加一项带优先级与可选截止时间的待办事项。',
          parameters: {
            type: 'object',
            properties: {
              item: { type: 'string', description: '待办事项内容' },
              priority: { type: 'string', enum: ['high', 'medium', 'low'], description: '优先级，默认 medium' },
              due: { type: 'string', description: '可选截止日期，如 2026-12-31' },
            },
            required: ['item'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在添加待办…',
      async run(args) {
        const text = String(args.item || '').trim().slice(0, 240);
        if (!text) return errRes('INVALID_ARGS', '待办内容不能为空');
        const list = [...(getTodosList?.() || [])];
        const entry = {
          id: 'todo_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
          text,
          done: false,
          priority: ['high', 'medium', 'low'].includes(args.priority) ? args.priority : 'medium',
          due: args.due ? String(args.due).slice(0, 32) : '',
          createdAt: new Date().toISOString(),
        };
        list.push(entry);
        saveTodosList?.(list);
        return okRes(entry, text.slice(0, 24));
      },
    },
    {
      mutating: true,
      definition: {
        type: 'function',
        function: {
          name: 'todo_complete',
          description: '将指定 todo_id 标记为已完成（或取消完成）。',
          parameters: {
            type: 'object',
            properties: {
              todo_id: { type: 'string', description: '待办 ID' },
              done: { type: 'boolean', description: '默认 true' },
            },
            required: ['todo_id'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在更新待办状态…',
      async run(args) {
        const list = [...(getTodosList?.() || [])];
        const hit = list.find((t) => t.id === args.todo_id);
        if (!hit) return errRes('NOT_FOUND', `未找到待办 ${args.todo_id}`, '请先调用 todo_read 查看当前待办 ID。');
        hit.done = args.done !== false;
        hit.completedAt = hit.done ? new Date().toISOString() : '';
        saveTodosList?.(list);
        return okRes(hit, hit.done ? '已完成' : '已重开');
      },
    },
    {
      mutating: true,
      definition: {
        type: 'function',
        function: {
          name: 'todo_reorder',
          description: '按给定 todo_ids 顺序重新排列当前会话待办清单，或按优先级自动排序。',
          parameters: {
            type: 'object',
            properties: {
              todo_ids: { type: 'array', items: { type: 'string' }, description: '新的顺序 ID 数组（留空则按未完成+高优先级自动排序）' },
            },
            additionalProperties: false,
          },
        },
      },
      activity: '正在重排待办清单…',
      async run(args) {
        const list = [...(getTodosList?.() || [])];
        if (Array.isArray(args.todo_ids) && args.todo_ids.length) {
          const byId = new Map(list.map((t) => [t.id, t]));
          const ordered = [];
          for (const id of args.todo_ids) {
            if (byId.has(id)) { ordered.push(byId.get(id)); byId.delete(id); }
          }
          ordered.push(...byId.values());
          saveTodosList?.(ordered);
          return okRes({ items: ordered }, '已重排');
        }
        const rank = { high: 0, medium: 1, low: 2 };
        list.sort((a, b) => Number(a.done) - Number(b.done) || (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1));
        saveTodosList?.(list);
        return okRes({ items: list }, '已按优先级排序');
      },
    }
  );

  // --- 6. 时间、时区换算与天气拆分 (Chat + Work) ---
  tools.push(
    {
      definition: {
        type: 'function',
        function: {
          name: 'get_now',
          description: '获取当前本地或指定 IANA 时区的精确日期、时间、星期和 Unix 时间戳。',
          parameters: {
            type: 'object',
            properties: { timezone: { type: 'string', description: '可选 IANA 时区，如 Asia/Shanghai、America/New_York' } },
            additionalProperties: false,
          },
        },
      },
      activity: '正在获取当前时间…',
      async run(args) {
        const now = new Date();
        const tz = String(args.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai');
        try {
          const formatted = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, dateStyle: 'full', timeStyle: 'long' }).format(now);
          return okRes({ iso: now.toISOString(), unix: Math.floor(now.getTime() / 1000), timezone: tz, formatted }, tz);
        } catch {
          return errRes('INVALID_ARGS', `无效的时区：${tz}`, '请使用标准 IANA 时区名，如 America/New_York、Europe/London、Asia/Tokyo。');
        }
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'convert_timezone',
          description: '将一个日期时间从源时区精确换算到目标时区（例如“纽约现在几点”或“明天北京 9 点对应伦敦几点”）。',
          parameters: {
            type: 'object',
            properties: {
              datetime: { type: 'string', description: 'ISO 时间或 "now"，如 2026-12-29T09:00:00+08:00 或 now' },
              to_tz: { type: 'string', description: '目标 IANA 时区，如 America/New_York' },
              from_tz: { type: 'string', description: '可选，说明源时区' },
            },
            required: ['to_tz'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在换算时区…',
      async run(args) {
        const raw = String(args.datetime || 'now').trim();
        const d = raw.toLowerCase() === 'now' ? new Date() : new Date(raw);
        if (Number.isNaN(d.getTime())) {
          return errRes('INVALID_ARGS', `无法解析日期时间：${raw}`, '请传入标准 ISO 8601 格式（如 2026-12-29T09:00:00+08:00）或 "now"。');
        }
        try {
          const converted = new Intl.DateTimeFormat('zh-CN', { timeZone: args.to_tz, dateStyle: 'full', timeStyle: 'long' }).format(d);
          return okRes({ input_iso: d.toISOString(), from_tz: args.from_tz || 'auto', to_tz: args.to_tz, converted }, args.to_tz);
        } catch {
          return errRes('INVALID_ARGS', `无效的目标时区：${args.to_tz}`, '请使用标准 IANA 时区名。');
        }
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'get_weather',
          description: '查询城市实时天气、多日预报、逐小时预报（含风寒体感 wind_chill）、空气质量 (AQI) 或历史天气（Open-Meteo）。',
          parameters: {
            type: 'object',
            properties: {
              city: { type: 'string', description: '城市名，如 北京、Shanghai、New York' },
              units: { type: 'string', enum: ['c', 'f'], description: '温度单位，默认 c' },
              days: { type: 'number', description: '预报天数 1~7，默认 3' },
              hourly: { type: 'boolean', description: '是否返回未来 24 小时逐小时温度与降水概率' },
              aqi: { type: 'boolean', description: '是否查询空气质量 (US AQI / PM2.5)' },
              history_date: { type: 'string', description: '可选历史日期 YYYY-MM-DD（查询该日历史天气）' },
            },
            required: ['city'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在查询天气数据…',
      async run(args) {
        const city = String(args.city || '').trim();
        if (!city) return errRes('INVALID_ARGS', '城市名不能为空');
        const units = args.units === 'f' ? 'fahrenheit' : 'celsius';
        const days = Math.max(1, Math.min(7, Number(args.days) || 3));
        try {
          const geo = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`, { signal: signal || AbortSignal.timeout(8000) }).then((r) => r.json());
          const place = geo?.results?.[0];
          if (!place) return errRes('NOT_FOUND', `未找到城市「${city}」`, '请尝试使用标准中文或英文城市名（如 Beijing / 上海）。');

          if (args.history_date && /^\d{4}-\d{2}-\d{2}$/.test(args.history_date)) {
            const histUrl = `https://archive-api.open-meteo.com/v1/archive?latitude=${place.latitude}&longitude=${place.longitude}&start_date=${args.history_date}&end_date=${args.history_date}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max&temperature_unit=${units}&timezone=auto`;
            const hist = await fetch(histUrl, { signal: signal || AbortSignal.timeout(8000) }).then((r) => r.json());
            return okRes({ city: place.name, country: place.country, unit: args.units === 'f' ? '°F' : '°C', history_date: args.history_date, daily: hist.daily }, `${place.name} ${args.history_date}`);
          }

          const wxUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code${args.hourly ? '&hourly=temperature_2m,apparent_temperature,precipitation_probability,wind_speed_10m' : ''}&temperature_unit=${units}&timezone=auto&forecast_days=${days}`;
          const wx = await fetch(wxUrl, { signal: signal || AbortSignal.timeout(8000) }).then((r) => r.json());
          const curT = Number(wx.current?.temperature_2m);
          const curW = Number(wx.current?.wind_speed_10m);
          const tempC = units === 'fahrenheit' ? (curT - 32) * (5 / 9) : curT;
          // 派生风寒体感温度 (Wind Chill, 仅低温有风时有物理意义，否则取 apparent_temperature)
          const windChillC = (tempC <= 10 && curW >= 4.8)
            ? Number((13.12 + 0.6215 * tempC - 11.37 * Math.pow(curW, 0.16) + 0.3965 * tempC * Math.pow(curW, 0.16)).toFixed(1))
            : Number(wx.current?.apparent_temperature ?? curT);

          const out = {
            city: place.name,
            country: place.country,
            timezone: wx.timezone,
            unit: args.units === 'f' ? '°F' : '°C',
            current: { ...wx.current, wind_chill: windChillC },
            daily: wx.daily,
          };
          if (args.hourly && wx.hourly?.time) {
            out.hourly_next_24h = wx.hourly.time.slice(0, 24).map((t, i) => ({
              time: t,
              temp: wx.hourly.temperature_2m?.[i],
              feels_like: wx.hourly.apparent_temperature?.[i],
              precip_prob: wx.hourly.precipitation_probability?.[i],
              wind_kmh: wx.hourly.wind_speed_10m?.[i],
            }));
          }
          if (args.aqi) {
            try {
              const aqiUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${place.latitude}&longitude=${place.longitude}&current=us_aqi,pm2_5,pm10`;
              const aqiData = await fetch(aqiUrl, { signal: signal || AbortSignal.timeout(8000) }).then((r) => r.json());
              out.aqi = aqiData.current || null;
            } catch {}
          }
          return okRes(out, `${place.name} ${Math.round(curT)}${out.unit}`);
        } catch (err) {
          return errRes('FETCH_FAILED', `天气接口请求失败：${err.message}`, '请稍后重试或使用 web_search 查询实时天气。', { degraded: true });
        }
      },
    }
  );

  // --- 7. 增强数学 / 金融 / 统计 / 单位 / 日期计算 (Chat + Work) ---
  tools.push({
    definition: {
      type: 'function',
      function: {
        name: 'calculate_math',
        description: '精确计算：支持四则/科学表达式、金融函数 PMT(r,n,pv)/NPV/IRR/FV/PV/CAGR/PCT_CHANGE、统计 MEAN/MEDIAN/VAR/STDEV/LINREG、单位换算 (unit_convert)、日期算术 (date_math: workdays/diff/add) 及实时汇率 (fx)。',
        parameters: {
          type: 'object',
          properties: {
            expression: { type: 'string', description: '表达式，例如 PMT(0.03/12, 36, 120000) 或 PCT_CHANGE(8, 11.5)' },
            unit_convert: {
              type: 'object',
              properties: { value: { type: 'number' }, from: { type: 'string' }, to: { type: 'string' } },
              required: ['value', 'from', 'to'],
            },
            date_math: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['workdays', 'diff', 'add', 'next_workday', 'nth_weekday'] },
                start_date: { type: 'string' },
                end_date: { type: 'string' },
                days: { type: 'number' },
                year: { type: 'number', description: 'nth_weekday 专用年份' },
                month: { type: 'number', description: 'nth_weekday 专用月份 1-12' },
                nth: { type: 'number', description: 'nth_weekday 第几个（1-5 或 -1 表示最后一个）' },
                weekday: { type: 'number', description: 'nth_weekday 星期几（0=周日..6=周六）' },
              },
              required: ['op'],
            },
            fx: {
              type: 'object',
              description: '可选汇率换算（免 Key 实时参考汇率）',
              properties: { amount: { type: 'number' }, from: { type: 'string' }, to: { type: 'string' } },
              required: ['amount', 'from', 'to'],
            },
          },
          additionalProperties: false,
        },
      },
    },
    activity: '正在精确计算…',
    async run(args) {
      try {
        if (args.unit_convert) {
          const out = convertUnit(args.unit_convert.value, args.unit_convert.from, args.unit_convert.to);
          return okRes(out, `${out.value} ${out.to}`);
        }
        if (args.date_math) {
          const out = calcDateMath({
            op: args.date_math.op,
            startDate: args.date_math.start_date,
            endDate: args.date_math.end_date,
            days: args.date_math.days,
            year: args.date_math.year,
            month: args.date_math.month,
            nth: args.date_math.nth,
            weekday: args.date_math.weekday,
          });
          return okRes(out, out.workdays !== undefined ? `${out.workdays} 工作日` : (out.result_date || `${out.diff_days} 天`));
        }
        if (args.fx) {
          const from = String(args.fx.from || '').toUpperCase();
          const to = String(args.fx.to || '').toUpperCase();
          const amount = Number(args.fx.amount);
          const r = await fetch(`https://api.frankfurter.app/latest?amount=${encodeURIComponent(amount)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { signal: signal || AbortSignal.timeout(8000) });
          if (!r.ok) throw new Error(`汇率服务返回 HTTP ${r.status}`);
          const d = await r.json();
          return okRes({ amount, from, to, date: d.date, converted: d.rates?.[to], source: 'ECB / frankfurter.app' }, `${d.rates?.[to]} ${to}`);
        }
        if (!args.expression) return errRes('INVALID_ARGS', '请提供 expression、unit_convert、date_math 或 fx 之一');
        const value = safeMathEval(args.expression);
        const detail = typeof value === 'number' ? `= ${Number(value.toFixed(6))}` : '计算完成';
        return okRes({ expression: args.expression, value }, detail);
      } catch (err) {
        return errRes('CALC_ERROR', err.message || '计算失败', '若逻辑较复杂（如多步骤表格或循环），在 Work 模式下可直接改用 run_code 执行。');
      }
    },
  });

  // --- 8. 历史对话检索增强 (Chat + Work) ---
  tools.push(
    {
      definition: {
        type: 'function',
        function: {
          name: 'search_past_chats',
          description: '搜索本机历史对话，支持关键词、日期范围 (date_from/date_to)、是否带附件筛选，直接返回带日期和上下文摘录的结果。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '搜索关键词（可留空仅按日期/附件筛选）' },
              date_from: { type: 'string', description: '起始日期 YYYY-MM-DD' },
              date_to: { type: 'string', description: '截止日期 YYYY-MM-DD' },
              has_attachment: { type: 'boolean', description: '是否仅筛选包含附件的会话' },
              limit: { type: 'number', description: '最多返回条数（1~20，默认 8）' },
            },
            additionalProperties: false,
          },
        },
      },
      activity: '正在检索历史对话…',
      async run(args) {
        const q = String(args.query || '').trim().toLowerCase();
        const fromTs = args.date_from ? new Date(args.date_from).getTime() : null;
        const toTs = args.date_to ? new Date(args.date_to + 'T23:59:59').getTime() : null;
        const limit = Math.max(1, Math.min(20, Number(args.limit) || 8));
        const chats = typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem('deepseekChats') || '[]') : [];
        const matches = [];
        chats.forEach((chat, index) => {
          const ts = chat.createdAt ? new Date(chat.createdAt).getTime() : 0;
          if (fromTs && ts < fromTs) return;
          if (toTs && ts > toTs) return;
          const hasAtt = (chat.messages || []).some((m) => Array.isArray(m.attachments) && m.attachments.length > 0);
          if (args.has_attachment === true && !hasAtt) return;
          if (args.has_attachment === false && hasAtt) return;

          const matchedMsgs = (chat.messages || []).filter((m) => !q || String(m.content || '').toLowerCase().includes(q));
          const titleHit = !q || String(chat.title || '').toLowerCase().includes(q);
          if (!titleHit && !matchedMsgs.length) return;

          const snippets = (matchedMsgs.length ? matchedMsgs : (chat.messages || []).slice(0, 1)).slice(0, 2).map((m) => {
            const text = String(m.content || '');
            const pos = q ? text.toLowerCase().indexOf(q) : 0;
            const start = Math.max(0, pos - 60);
            return `${m.role === 'user' ? '用户' : 'AI'}: ${text.slice(start, start + 220)}`;
          });
          matches.push({
            index,
            title: chat.title || '未命名会话',
            date: chat.createdAt ? String(chat.createdAt).slice(0, 10) : '',
            message_count: chat.messages?.length || 0,
            has_attachment: hasAtt,
            snippets,
          });
        });
        return okRes({ total: matches.length, matches: matches.slice(0, limit) }, `${matches.length} 条命中`);
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'read_past_chat',
          description: '读取指定历史对话的指定消息区间，并可将其保存为工作区摘录文件供当前任务引用。',
          parameters: {
            type: 'object',
            properties: {
              index: { type: 'number', description: '会话索引号' },
              start_msg: { type: 'number', description: '起始消息索引（默认从最后 12 条开始）' },
              count: { type: 'number', description: '读取条数（默认 12，上限 30）' },
              save_excerpt_as: { type: 'string', description: '可选，将摘录保存为工作区文件名，便于后续引用' },
            },
            required: ['index'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在读取历史对话…',
      async run(args) {
        const chats = typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem('deepseekChats') || '[]') : [];
        const chat = chats[Number(args.index)];
        if (!chat) return errRes('NOT_FOUND', `未找到索引为 ${args.index} 的历史对话`, '请先调用 search_past_chats 获取有效 index。');
        const all = chat.messages || [];
        const count = Math.max(1, Math.min(30, Number(args.count) || 12));
        const start = args.start_msg !== undefined ? Math.max(0, Number(args.start_msg)) : Math.max(0, all.length - count);
        const slice = all.slice(start, start + count).map((m, i) => ({
          msg_index: start + i,
          role: m.role,
          content: String(m.content || '').slice(0, 1500),
        }));
        let excerptFile = null;
        if (args.save_excerpt_as) {
          const md = `# 历史会话摘录：${chat.title}\n\n` + slice.map((m) => `### ${m.role}\n${m.content}`).join('\n\n');
          excerptFile = vfs.upsert({ filename: args.save_excerpt_as, content: md, format: 'md', source: 'agent' }).summary;
        }
        return okRes({
          title: chat.title,
          created_at: chat.createdAt,
          total_messages: all.length,
          messages: slice,
          ...(excerptFile ? { excerpt_file: excerptFile } : {}),
        }, chat.title);
      },
    }
  );

  // --- 9. 长任务与检查点 + 人类确认门 + 图片元信息 (Work 模式) ---
  if (mode === 'work') {
    tools.push(
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'job_submit',
            description: '提交一个跨轮次长任务并建立持久化检查点，拆分为可执行 steps，适合批处理、调研与多阶段交付。',
            parameters: {
              type: 'object',
              properties: {
                goal: { type: 'string', description: '长任务总目标' },
                plan: { type: 'string', description: '执行策略简述' },
                steps: { type: 'array', items: { type: 'string' }, description: '有序步骤列表' },
              },
              required: ['goal', 'steps'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在创建长任务检查点…',
        async run(args) {
          const steps = (Array.isArray(args.steps) ? args.steps : []).map((s, i) => ({
            index: i,
            title: String(s).slice(0, 160),
            status: i === 0 ? 'running' : 'pending',
            note: '',
          }));
          if (!steps.length) return errRes('INVALID_ARGS', 'steps 至少需要 1 个步骤');
          const jobs = loadJobs();
          const job = {
            id: 'job_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
            workspaceId,
            goal: String(args.goal || '').slice(0, 200),
            plan: String(args.plan || '').slice(0, 400),
            status: 'running',
            progress: `0/${steps.length}`,
            steps,
            artifacts: [],
            updatedAt: new Date().toISOString(),
          };
          jobs.unshift(job);
          saveJobs(jobs);
          onJobUpdated?.(job);
          return okRes(job, `已建任务 ${job.id}`);
        },
      },
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'job_status',
            description: '查看或更新长任务检查点进度（可标记步骤状态、记录中间进度文案如 "137/200" 和产物 file_id）。',
            parameters: {
              type: 'object',
              properties: {
                job_id: { type: 'string', description: '任务 ID（留空则返回当前工作区最新任务列表）' },
                step_index: { type: 'number', description: '可选，要更新的步骤下标' },
                step_status: { type: 'string', enum: ['pending', 'running', 'done', 'paused', 'failed'] },
                note: { type: 'string', description: '步骤备注或进度说明' },
                progress_label: { type: 'string', description: '如 "137/200"' },
                artifact_id: { type: 'string', description: '关联的中间产物 file_id' },
              },
              additionalProperties: false,
            },
          },
        },
        activity: '正在更新任务检查点…',
        async run(args) {
          const jobs = loadJobs();
          if (!args.job_id) {
            const list = jobs.filter((j) => j.workspaceId === workspaceId).slice(0, 10);
            return okRes({ count: list.length, jobs: list }, `${list.length} 个任务`);
          }
          const job = jobs.find((j) => j.id === args.job_id);
          if (!job) return errRes('NOT_FOUND', `未找到任务 ${args.job_id}`, '请调用 job_status() 不带参数查看当前任务列表。');
          if (args.step_index !== undefined && job.steps[args.step_index]) {
            if (args.step_status) job.steps[args.step_index].status = args.step_status;
            if (args.note !== undefined) job.steps[args.step_index].note = String(args.note).slice(0, 240);
          }
          if (args.artifact_id && !job.artifacts.includes(args.artifact_id)) job.artifacts.push(args.artifact_id);
          const doneCount = job.steps.filter((s) => s.status === 'done').length;
          job.progress = args.progress_label || `${doneCount}/${job.steps.length}`;
          if (doneCount === job.steps.length) job.status = 'done';
          else if (job.steps.some((s) => s.status === 'paused')) job.status = 'paused';
          else if (job.steps.some((s) => s.status === 'failed')) job.status = 'failed';
          else job.status = 'running';
          job.updatedAt = new Date().toISOString();
          saveJobs(jobs);
          onJobUpdated?.(job);
          return okRes(job, `${job.progress} (${job.status})`);
        },
      },
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'job_resume',
            description: '从检查点恢复一个暂停或未完成的长任务，返回已完成摘要、关联产物与下一个待执行步骤。',
            parameters: {
              type: 'object',
              properties: { job_id: { type: 'string', description: '任务 ID' } },
              required: ['job_id'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在恢复长任务检查点…',
        async run(args) {
          const jobs = loadJobs();
          const job = jobs.find((j) => j.id === args.job_id);
          if (!job) return errRes('NOT_FOUND', `未找到任务 ${args.job_id}`, '请调用 job_status() 查看已有任务。');
          const nextStep = job.steps.find((s) => s.status !== 'done') || null;
          if (nextStep) nextStep.status = 'running';
          job.status = nextStep ? 'running' : 'done';
          job.updatedAt = new Date().toISOString();
          saveJobs(jobs);
          onJobUpdated?.(job);
          return okRes({ job, next_step: nextStep }, nextStep ? `恢复至步骤 ${nextStep.index + 1}` : '任务已全部完成');
        },
      },
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'confirm',
            description: '破坏性操作、对外发送或批量修改前弹出人工确认门，支持纯文本预览、可编辑文本以及 diff_rows 表格高亮 diff 审核。',
            parameters: {
              type: 'object',
              properties: {
                action: { type: 'string', description: '将要执行的操作标题' },
                preview: { type: 'string', description: '展示给用户审核的预览内容或摘要' },
                diff_rows: {
                  type: 'array',
                  description: '可选表格变更 diff（可直接传 edit_table dry_run 返回的 preview）',
                  items: {
                    type: 'object',
                    properties: { row: { type: 'number' }, col: { type: 'string' }, before: {}, after: {} },
                  },
                },
                editable: { type: 'boolean', description: '是否允许用户在弹窗中直接编辑预览文本（默认 false）' },
                danger: { type: 'boolean', description: '是否为高风险/不可逆操作' },
              },
              required: ['action', 'preview'],
              additionalProperties: false,
            },
          },
        },
        activity: '等待用户确认操作…',
        async run(args) {
          if (typeof onConfirmRequest !== 'function') {
            return errRes('CONFIRM_UNAVAILABLE', '当前界面不支持交互式确认弹窗', '请在回复中清晰列出变更预览，等待用户手动回复确认后再执行。', { degraded: true });
          }
          const decision = await onConfirmRequest({
            action: String(args.action || '确认操作'),
            preview: String(args.preview || ''),
            diffRows: Array.isArray(args.diff_rows) ? args.diff_rows : [],
            editable: Boolean(args.editable),
            danger: Boolean(args.danger),
          });
          if (!decision?.approved) {
            return okRes({ approved: false, user_note: decision?.user_note || '用户拒绝执行' }, '用户已拒绝');
          }
          return okRes({
            approved: true,
            edited_content: decision.edited_content,
            user_note: decision.user_note || '',
          }, '用户已批准');
        },
      },
      {
        definition: {
          type: 'function',
          function: {
            name: 'inspect_image',
            description: '读取当前会话中用户上传的图片附件元信息（尺寸、宽高比、主色调），辅助截图还原页面与表格抽取。',
            parameters: { type: 'object', properties: {}, additionalProperties: false },
          },
        },
        activity: '正在读取图片元信息…',
        async run() {
          const atts = (getAttachments?.() || []).filter((a) => a.kind === 'image' && a.dataUrl);
          if (!atts.length) {
            return errRes('NOT_FOUND', '当前会话未检测到图片附件', '请提示用户上传或 Ctrl+V 粘贴截图/表格图片。');
          }
          const results = [];
          for (const att of atts.slice(0, 4)) {
            const meta = await inspectImageDataUrl(att.dataUrl);
            results.push({ name: att.name, size: att.size, ...meta });
          }
          return okRes({ count: results.length, images: results }, `${results.length} 张图片`);
        },
      }
    );
  }

  return tools;
}

async function inspectImageDataUrl(dataUrl) {
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    return { width: 0, height: 0, dominant_colors: [] };
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const colors = [];
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        const buckets = new Map();
        for (let i = 0; i < data.length; i += 4) {
          const r = Math.round(data[i] / 32) * 32;
          const g = Math.round(data[i + 1] / 32) * 32;
          const b = Math.round(data[i + 2] / 32) * 32;
          const hex = '#' + [r, g, b].map((v) => Math.min(255, v).toString(16).padStart(2, '0')).join('');
          buckets.set(hex, (buckets.get(hex) || 0) + 1);
        }
        colors.push(...[...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([hex]) => hex));
      } catch {}
      resolve({ width: w, height: h, aspect_ratio: h ? Number((w / h).toFixed(2)) : 0, dominant_colors: colors });
    };
    img.onerror = () => resolve({ width: 0, height: 0, dominant_colors: [] });
    img.src = dataUrl;
  });
}

/* ============================================================================
 * 4. 交付卡片 & 沙箱富表格渲染
 * ============================================================================ */

function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function mdToStyledHtml(markdown, title = '文档') {
  const body = typeof window.QuarkSafeMarkdown === 'function'
    ? window.QuarkSafeMarkdown(markdown)
    : String(markdown || '').replace(/</g, '&lt;');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${String(title).replace(/</g, '&lt;')}</title><style>
    :root{color-scheme:light dark}
    body{font-family:"Microsoft YaHei UI","Microsoft YaHei",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.78;max-width:780px;margin:36px auto;padding:0 24px;color:#18181b;background:#fff}
    h1,h2,h3{letter-spacing:-.015em;margin:1.3em 0 .5em;line-height:1.35}
    h1{font-size:1.7em;border-bottom:1px solid #e5e7eb;padding-bottom:.3em}
    table{border-collapse:collapse;width:100%;margin:16px 0;font-size:14px}
    th,td{border:1px solid #e5e7eb;padding:9px 12px;text-align:left}
    th{background:#f4f5f7;font-weight:600}
    pre{background:#181a20;color:#e6e9ef;padding:14px 16px;border-radius:10px;overflow-x:auto;font-size:13px}
    code{font-family:ui-monospace,Consolas,monospace;font-size:.9em}
    blockquote{border-left:3px solid #cbd5e1;margin:12px 0;padding:4px 14px;color:#52525b}
    @media (prefers-color-scheme:dark){body{background:#1c1d21;color:#eef0f5}th{background:#2d3038}th,td,h1{border-color:#383c46}blockquote{color:#b5bac6;border-color:#4b5563}}
  </style></head><body>${body}</body></html>`;
}

function mdToWordDoc(markdown, title = '文档') {
  const body = typeof window.QuarkSafeMarkdown === 'function'
    ? window.QuarkSafeMarkdown(markdown)
    : String(markdown || '').replace(/</g, '&lt;');
  return `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>${String(title).replace(/</g, '&lt;')}</title>
<style>body{font-family:"Microsoft YaHei",SimSun,serif;font-size:11pt;line-height:1.65;color:#111}h1{font-size:18pt;margin:14pt 0 8pt}h2{font-size:14pt;margin:12pt 0 6pt}table{border-collapse:collapse;width:100%;margin:10pt 0}th,td{border:1px solid #999;padding:6pt 8pt}th{background:#f0f2f5}</style>
</head><body>${body}</body></html>`;
}

function buildSimpleSvgChart({ type = 'bar', title = '', labels = [], values = [], unit = '' }) {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const W = 640, H = 340;
  const palette = ['#2563eb', '#16a34a', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#ea580c', '#4f46e5'];
  const maxVal = Math.max(...values.map((v) => Math.abs(Number(v) || 0)), 1);

  if (type === 'pie') {
    const sum = values.reduce((a, b) => a + Math.max(0, Number(b) || 0), 0) || 1;
    let angle = -Math.PI / 2;
    const cx = 190, cy = 185, r = 105;
    const slices = [];
    const legends = [];
    values.forEach((v, i) => {
      const val = Math.max(0, Number(v) || 0);
      const frac = val / sum;
      const next = angle + frac * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(next), y2 = cy + r * Math.sin(next);
      const large = frac > 0.5 ? 1 : 0;
      const color = palette[i % palette.length];
      slices.push(`<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${color}"/>`);
      const ly = 72 + i * 24;
      if (i < 10) {
        legends.push(`<rect x="340" y="${ly - 10}" width="12" height="12" rx="3" fill="${color}"/><text x="358" y="${ly}" font-size="12" fill="currentColor">${esc(labels[i])} · ${val}${esc(unit)} (${(frac * 100).toFixed(1)}%)</text>`);
      }
      angle = next;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;font-family:'Microsoft YaHei UI',sans-serif;color:#18181b;background:#ffffff;border-radius:10px"><text x="24" y="34" font-size="16" font-weight="700" fill="currentColor">${esc(title)}</text>${slices.join('')}${legends.join('')}</svg>`;
  }

  const padL = 56, padR = 24, padT = 56, padB = 52;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const stepX = plotW / Math.max(1, labels.length);
  const grid = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const y = padT + plotH * (1 - t);
    const val = (maxVal * t).toFixed(maxVal >= 100 ? 0 : 1);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#e5e7eb" stroke-dasharray="3,3"/><text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#6b7280">${val}</text>`;
  }).join('');

  let series = '';
  if (type === 'line') {
    const pts = values.map((v, i) => {
      const x = padL + stepX * (i + 0.5);
      const y = padT + plotH * (1 - (Math.max(0, Number(v) || 0) / maxVal));
      return { x, y, v };
    });
    const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const dots = pts.map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="#2563eb"/><text x="${p.x.toFixed(1)}" y="${(p.y - 8).toFixed(1)}" text-anchor="middle" font-size="11" fill="#18181b">${p.v}${esc(unit)}</text>`).join('');
    series = `<polyline fill="none" stroke="#2563eb" stroke-width="2.5" points="${poly}"/>${dots}`;
  } else {
    const barW = Math.max(12, Math.min(44, stepX * 0.58));
    series = values.map((v, i) => {
      const num = Math.max(0, Number(v) || 0);
      const h = (num / maxVal) * plotH;
      const x = padL + stepX * i + (stepX - barW) / 2;
      const y = padT + plotH - h;
      const color = palette[i % palette.length];
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="${color}"/><text x="${(x + barW / 2).toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle" font-size="11" fill="#18181b">${num}${esc(unit)}</text>`;
    }).join('');
  }

  const xLabels = labels.map((l, i) => `<text x="${(padL + stepX * (i + 0.5)).toFixed(1)}" y="${H - 22}" text-anchor="middle" font-size="11.5" fill="#52525b">${esc(String(l).slice(0, 10))}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;font-family:'Microsoft YaHei UI',sans-serif;color:#18181b;background:#ffffff;border-radius:10px"><text x="24" y="34" font-size="16" font-weight="700" fill="currentColor">${esc(title)}${unit ? ` (${esc(unit)})` : ''}</text>${grid}${series}${xLabels}</svg>`;
}

export function renderImageArtifactCard(img, { onPreview } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'qai-chart-card';
  const head = document.createElement('div');
  head.className = 'qai-sandbox-table-head';
  const title = document.createElement('strong');
  title.textContent = `${img.filename || 'chart.png'}${img.file_id ? ` · ${img.file_id}` : ''}`;
  const dlBtn = document.createElement('button');
  dlBtn.type = 'button';
  dlBtn.className = 'qai-file-fmt-btn';
  dlBtn.textContent = '下载图片';
  dlBtn.onclick = () => {
    const a = document.createElement('a');
    a.href = img.data_url;
    a.download = img.filename || 'chart.png';
    a.click();
  };
  head.append(title, dlBtn);

  const imgEl = document.createElement('img');
  imgEl.src = img.data_url;
  imgEl.alt = img.filename || '图表';
  imgEl.className = 'qai-chart-img';
  if (typeof onPreview === 'function') imgEl.onclick = () => onPreview(img.data_url);
  wrap.append(head, imgEl);
  return wrap;
}

export function renderDeliverableCard(artifact, { onPreviewArtifact } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'qai-file-card';

  const top = document.createElement('div');
  top.className = 'qai-file-card-main';
  top.innerHTML = `<span class="qai-file-card-icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg></span><div class="qai-file-card-info"><strong></strong><span></span></div>`;
  const rawFilename = artifact.filename || `${artifact.baseName || 'document'}.${artifact.format === 'word' ? 'doc' : (artifact.format || 'md')}`;
  const ext = (rawFilename.split('.').pop() || '').toLowerCase();
  const ver = artifact.version ? ` v${artifact.version}` : '';
  top.querySelector('strong').textContent = `${rawFilename}${ver}`;
  top.querySelector('span:last-child').textContent = `${artifact.title || '交付文件'} · ${artifact.file_id || artifact.id} · ${(artifact.content || '').length} 字`;

  const row = document.createElement('div');
  row.className = 'qai-file-card-actions';

  const isDocLike = artifact.format === 'md' || artifact.format === 'word' || ['md', 'markdown', 'doc'].includes(ext);
  const isCsv = artifact.format === 'csv' || ext === 'csv' || ext === 'tsv';
  const isHtml = artifact.format === 'html' || ext === 'html' || ext === 'htm';
  const isSvg = artifact.format === 'svg' || ext === 'svg';

  const addBtn = (label, handler) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qai-file-fmt-btn';
    b.textContent = label;
    b.onclick = handler;
    row.append(b);
    return b;
  };

  if (isCsv) {
    addBtn('下载 CSV', () => downloadBlob('\uFEFF' + artifact.content, rawFilename, 'text/csv;charset=utf-8'));
  } else if (isDocLike) {
    const base = artifact.baseName || rawFilename.replace(/\.[^.]+$/, '');
    addBtn('Word (.doc)', () => downloadBlob(mdToWordDoc(artifact.content, artifact.title), `${base}.doc`, 'application/msword;charset=utf-8'));
    addBtn('Markdown (.md)', () => downloadBlob(artifact.content, `${base}.md`, 'text/markdown;charset=utf-8'));
    addBtn('HTML', () => downloadBlob(mdToStyledHtml(artifact.content, artifact.title), `${base}.html`, 'text/html;charset=utf-8'));
  } else if (isHtml || isSvg) {
    const mime = isSvg ? 'image/svg+xml;charset=utf-8' : 'text/html;charset=utf-8';
    addBtn(`下载 .${ext}`, () => downloadBlob(artifact.content, rawFilename, mime));
    if (typeof onPreviewArtifact === 'function') {
      addBtn('分屏预览', () => onPreviewArtifact({ title: artifact.title || rawFilename, code: artifact.content }));
    }
  } else {
    // 代码脚本 (.js / .py / .ts / .sql / .sh 等)、JSON、TXT 等：直接下载原后缀文件！
    const mime = ext === 'json' ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8';
    addBtn(`下载 ${rawFilename}`, () => downloadBlob(artifact.content, rawFilename, mime));
  }

  const copyBtn = addBtn('复制内容', () => {
    navigator.clipboard?.writeText(artifact.content || '').then(() => {
      copyBtn.textContent = '已复制 ✓';
      setTimeout(() => { copyBtn.textContent = '复制内容'; }, 1400);
    });
  });

  wrap.append(top, row);
  return wrap;
}

export function renderSandboxTableCard(table) {
  const wrap = document.createElement('div');
  wrap.className = 'qai-sandbox-table-card';
  const head = document.createElement('div');
  head.className = 'qai-sandbox-table-head';
  const title = document.createElement('strong');
  title.textContent = `${table.title || '数据表'}（${table.total_rows ?? table.rows?.length ?? 0} 行${table.truncated ? '，已预览前 50 行' : ''}）`;
  const csvBtn = document.createElement('button');
  csvBtn.type = 'button';
  csvBtn.className = 'qai-file-fmt-btn';
  csvBtn.textContent = '导出 CSV';
  csvBtn.onclick = () => {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      (table.columns || []).map(esc).join(','),
      ...(table.rows || []).map((r) => r.map(esc).join(',')),
    ];
    downloadBlob('\uFEFF' + lines.join('\n'), `${(table.title || 'table').replace(/[^\w\u4e00-\u9fa5-]+/g, '-')}.csv`, 'text/csv;charset=utf-8');
  };
  head.append(title, csvBtn);

  const scroller = document.createElement('div');
  scroller.className = 'qai-sandbox-table-scroll';
  const tbl = document.createElement('table');
  const thead = document.createElement('thead');
  const trH = document.createElement('tr');
  for (const col of table.columns || []) {
    const th = document.createElement('th');
    th.textContent = String(col);
    trH.append(th);
  }
  thead.append(trH);
  const tbody = document.createElement('tbody');
  for (const row of table.rows || []) {
    const tr = document.createElement('tr');
    for (const cell of row) {
      const td = document.createElement('td');
      td.textContent = cell === null || cell === undefined ? '' : String(cell);
      tr.append(td);
    }
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  scroller.append(tbl);
  wrap.append(head, scroller);
  return wrap;
}
