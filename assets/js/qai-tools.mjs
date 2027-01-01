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

import {
  shortHash, createWorkspaceVfs,
  validateFileContent,
  createZipBytes,
  dataUrlToBytes,
  bytesToDataUrl,
  formatByteSize,
  inferMime,
} from './qai-vfs.mjs';
import {quotaHeaders} from './quota-session.mjs';
import { inventory, review, grepText, projectJson, blockReason } from './qai-review.mjs';
import { installWorkPlugins, removeBatch, queryApi } from './qai-plugins.mjs';
import { capabilities, executeInBrowserSandbox } from './qai-sandbox.mjs';
import { getAllAvailableSkills, findSkillByName } from './qai-skills.mjs';
import { extractDocumentFromFile } from './qai-extract.mjs';

import { documentText, repairCsv, chunks, normalizedHit, searchFiles, auditQuote } from './qai-workspace.mjs';

const API_BASE = '__API_BASE__'.replace(/\/+$/, '');
const JOBS_STORAGE_KEY = 'qai_agent_jobs_v1';
const fetchUrlCache = new Map();
let cacheAccount;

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

let memoryJobsFallback = [];

export function loadJobs(storage = null) {
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return memoryJobsFallback;
  try { return JSON.parse(store.getItem(JOBS_STORAGE_KEY) || '[]'); } catch { return []; }
}

export function saveJobs(jobs, storage = null) {
  const sliced = (Array.isArray(jobs) ? jobs : []).slice(0, 40);
  const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) { memoryJobsFallback = sliced; return; }
  store.setItem(JOBS_STORAGE_KEY, JSON.stringify(sliced));
}

/* ============================================================================
 * 3. 主工具集工厂
 * ============================================================================ */

export function sandboxSummary(data) {
  return [data.stdout, ...(data.tables || []).map(t=>JSON.stringify(t)),
    ...(data.raw_artifacts || []).map(a=>a.filename+'\n'+(a.content || '[二进制]'))].filter(Boolean).join('\n').slice(0,12000);
}

export function createQaiAgentTools({
  mode = 'work', // 'chat' | 'work'
  workspaceId = 'default',
  workspace,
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
  browserSession,
  onConfirmRequest,
  onJobUpdated,
  webSearchFn,
  signal,
} = {}) {
  const vfs = workspace?.vfs || createWorkspaceVfs({ workspaceId });
  const record = item => workspace?.record('ledger', { ...item, at:Date.now() });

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
              content: { type: 'string', description: '文件内容，长文分段使用 append 追加' },
              append: { type:'boolean', description:'追加到同名文本末尾，自带所需换行' },
              newline: { type:'string', enum:['auto','literal','decode'], description:'纯文本换行策略，保留反斜杠选 literal' },
            },
            required: ['filename', 'content'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在生成交付文件…',
      async run(args) {
        const prior = args.append && vfs.get(args.filename);
        if (prior?.dataUrl) return errRes('INVALID_ARGS','只能追加文本');
        const body = documentText(args.filename,args.content,args.newline,args.format);
        const { file, summary, reused, unchanged } = vfs.upsert({
          filename: args.filename,
          content: (prior?.content || '') + body,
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
          reused, normalized_newlines: body !== args.content,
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
          parameters: {type:'object',properties:{pattern:{type:'string'},limit:{type:'integer'},offset:{type:'integer'},summary:{type:'boolean'}},additionalProperties:false},
        },
      },
      activity: '正在盘点工作区文件…',
      async run(args) {
        const list=inventory(vfs,args);
        return okRes(list, list.count+' 个文件');
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'read_file',
          description: '按 file_id 读取工作区文件内容。文本文件支持 start_line / end_line 行号范围读取；二进制文件自动返回 MIME/大小元数据（传 encoding: "base64" 可读取 base64）。',
          parameters: {
            type: 'object',
            properties: {
              file_id: { type: 'string', description: '文件 ID 或文件名' },
              offset: {type:'integer', description:'按字符偏移读取8000字符，可传 chunks.start 读取超长单行'},
              start_line: { type: 'number', description: '起始行号（从 1 开始，默认 1）' },
              end_line: { type: 'number', description: '结束行号（可选，单次最多返回 400 行）' },
              encoding: { type: 'string', enum: ['utf8', 'base64'], description: '可选，读取二进制文件时传 base64 获取编码内容' },
            },
            required: ['file_id'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在读取工作区文件…',
      async run(args) {
        if (Number.isInteger(args.offset) && args.offset >= 0) {
          const f = vfs.get(args.file_id);
          if (f && !f.dataUrl) return okRes({file_id:f.id,version:f.version,offset:args.offset,
            raw_content:f.content.slice(args.offset,args.offset+8000),truncated:args.offset+8000<f.content.length});
        }
        const res = vfs.read(args.file_id, { startLine: args.start_line, endLine: args.end_line, encoding: args.encoding || 'utf8' });
        if (!res.ok) return { result: res, detail: '读取失败' };
        const d = res.data;
        return okRes(d, d.is_binary ? `${d.filename} (${d.size_label})` : `${d.filename} L${d.start_line}-${d.end_line}`);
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
            description: '对 CSV / JSON 表格做结构化原地编辑（set_cell 行号 row 从1开始不含表头，col 列名，value 新值；set_col/add_col/drop_col/rename_col/drop_rows/filter/sort），支持 dry_run 返回前 20 条 before/after 变更预览，避免整表重写。',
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
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'validate_artifact',
            description: '打开并校验工作区文件质量：支持格式级校验（CSV 列数、MD 围栏、HTML/dsui 语法与外链、JSON）及内容级核验（比对 source_file_id 数字一致性与 date_range 日期区间）。',
            parameters: {
              type: 'object',
              properties: {
                file_id: { type: 'string', description: '要校验的 file_id 或文件名' },
                autofix: {type:'boolean', description:'仅对 CSV 短行补尾部空列，保留历史版本，不删行'},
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
          const file = vfs.get(args.file_id);
          const fix = args.autofix && file?.format === 'csv' && repairCsv(file);
          if (fix) {
            const saved = vfs.upsert({filename:file.filename, content:fix.content, format:'csv'});
            onArtifactGenerated?.({...saved.summary, content:fix.content, id:file.id});
          }
          const res = vfs.validate(args.file_id, {
            checks: args.checks || 'format',
            sourceFileId: args.source_file_id || '',
            dateRange: Array.isArray(args.date_range) ? args.date_range : null,
          });
          if (!res.ok) return { result: res, detail: '校验失败' };
          res.data.applied_fixes = fix?.fixed || [];
          res.data.quotes = (workspace?.state.ledger || []).filter(x => x.quote && x.report === file.id).map(x => auditQuote(vfs,x));
          if (file.content && /^(md|txt|word)$/.test(file.format)) {
            res.data.coverage=review(file,res.data.quotes);
            if (res.data.coverage.missing) res.data.citation_notice='有未绑定数字，请补引文或说明计算过程。格式通过不代表事实已核实。';
          }
          if (res.data.quotes.some(x => !x.found)) {
            res.data.valid = false;
            res.data.ok = false;
            res.data.score = Math.min(res.data.score, 60);
            res.data.issues.push({severity:'error',message:'部分证据原文已缺失，请重新核对引用'});
          }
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
                file_id: {type:'string'}, file_ids:{type:'array',items:{type:'string'},maxItems:200},
                reason: { type: 'string', description: '删除原因，将展示在确认弹窗中' },
              },
              additionalProperties: false,
            },
          },
        },
        activity: '等待用户确认删除文件…',
        async run(args) {
          return removeBatch({vfs,onConfirmRequest,okRes,errRes},args.file_ids ?? [args.file_id],args.reason);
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
            name: 'bundle_files',
            description: '将工作区中的多个文件（支持文本与二进制）一键打包为标准 .zip 压缩包并生成下载交付卡片。',
            parameters: {
              type: 'object',
              properties: {
                file_ids: {
                  type: 'array',
                  items: { type: 'string' },
                  description: '要打包的 file_id 或文件名列表（留空则自动打包当前工作区全部非 zip 文件）',
                },
                filename: { type: 'string', description: '输出 zip 文件名，默认 bundle.zip' },
                title: { type: 'string', description: '可选交付标题' },
              },
              additionalProperties: false,
            },
          },
        },
        activity: '正在打包 ZIP 交付物…',
        async run(args) {
          const requestedIds = Array.isArray(args.file_ids) && args.file_ids.length
            ? args.file_ids
            : vfs.list().filter((f) => f.format !== 'zip').map((f) => f.file_id);
          const entries = [];
          const missing = [];
          const enc = new TextEncoder();
          const seenNames = new Set();
          for (const fid of requestedIds.slice(0, 40)) {
            const f = vfs.get(fid);
            if (!f) { missing.push(fid); continue; }
            let name = f.filename;
            if (seenNames.has(name)) name = `${f.id}_${name}`;
            seenNames.add(name);
            const isBin = Boolean(f.kind === 'binary' || (f.dataUrl && f.format !== 'svg' && !f.content));
            const bytes = isBin && f.dataUrl ? dataUrlToBytes(f.dataUrl) : enc.encode(f.content || '');
            entries.push({ name, bytes });
          }
          if (!entries.length) {
            return errRes('NOT_FOUND', '没有可打包的有效文件', '请先生成文件或用 list_files 核对 file_ids。');
          }
          const zipBytes = createZipBytes(entries);
          let outName = String(args.filename || 'bundle.zip').trim() || 'bundle.zip';
          if (!/\.zip$/i.test(outName)) outName += '.zip';
          const { file, summary } = vfs.upsert({
            filename: outName,
            format: 'zip',
            title: args.title || `打包交付 (${entries.length} 个文件)`,
            mime: 'application/zip',
            bytes: zipBytes,
            kind: 'binary',
            source: 'agent',
          });
          onArtifactGenerated?.({
            id: file.id,
            file_id: file.id,
            baseName: file.baseName,
            filename: file.filename,
            title: file.title,
            format: file.format,
            mime: file.mime,
            is_binary: true,
            byteLength: file.byteLength,
            size_label: summary.size_label,
            dataUrl: file.dataUrl,
            version: file.version,
            content: '',
            createdAt: file.updatedAt,
          });
          onFileChanged?.(summary);
          return okRes({
            ...summary,
            bundled_count: entries.length,
            bundled_files: entries.map((e) => e.name),
            ...(missing.length ? { missing } : {}),
          }, `${file.filename} (${entries.length} 文件 · ${summary.size_label})`);
        },
      },
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'run_code',
            description: '在浏览器隔离 Web Worker 沙箱中执行 JS 或 Python(Pyodide) 代码。离线，默认挂载最近24份，files优先，共16MiB。文本400万字符，二进制4MiB。探索用 artifacts:none；交付用 explicit。能力见 .capabilities.json。文件挂载到 JS fs 与 Python /work；JS 内置 fs（无需 require），文件名不加 /work/。用 outputFile(name,data) 或已写入的 outputFile(name)；Python 用 output_file(name,data) 或 output_file("/work/name")。支持 outputChart(render_chart)、micropip 白名单文档库 (openpyxl/python-docx/pypdf/reportlab/scikit-learn 等)、matplotlib 中文字体及 write_back 原地回写。',
            parameters: {
              type: 'object',
              properties: {
                language: { type: 'string', enum: ['js', 'python'], description: '运行语言（轻量任务首选 js，需 numpy/pandas/matplotlib/openpyxl/pypdf 用 python）' },
                code: { type: 'string', description: '要执行的完整代码' },
                artifacts:{type:'string',enum:['none','explicit','auto'],description:'none 无文件回传；explicit 仅 outputFile/outputChart/output_file 和 write_back；auto 回传全部写入；未指定策略时超过12份不写入'},
                stdin: { type: 'string', description: '可选标准输入文本' },
                files: { type: 'array', items: { type: 'string' }, description: '可选，优先挂载的工作区 file_id 列表（其余工作区文件也会自动挂载）' },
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
                data_engine: { type:'string', enum:['sqlite'], description:'Python 加载 sqlite3，可用内存数据库' },
                packages: { type: 'array', items: { type: 'string' }, description: 'Python 模式下预加载的科学包或白名单文档库（如 numpy, pandas, matplotlib, scikit-learn, openpyxl, python-docx, pypdf, reportlab）' },
                timeout_ms: { type: 'number', description: '代码执行超时毫秒（默认 js 15000 / python 30000，上限 45000；Pyodide 与包加载单独计时）' },
                on_sandbox_unavailable: { type: 'string', enum: ['error', 'fallback_js', 'fallback_math'], description: '沙箱不可用时的降级提示偏好' },
              },
              required: ['language', 'code'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在浏览器沙箱运行代码…',
        async run(args) {
          // 统一工作区 VFS 自动挂载：优先挂载 args.files，再自动补齐当前工作区其余文件（支持文本与二进制双向互通）
          if (args.artifacts && !capabilities.artifacts.includes(args.artifacts)) return errRes('INVALID_ARGS','未知产物策略');
          if (args.artifacts==='none' && args.write_back?.length) return errRes('INVALID_ARGS','探索模式不可回写文件');
          const mounted = Object.create(null);
          let mountedBytes = 0;
          const MAX_MOUNT_BYTES = 16 * 1024 * 1024;
          const mountOne = (f) => {
            if (!f || Object.prototype.hasOwnProperty.call(mounted, f.filename)) return;
            const isBin = Boolean(f.kind === 'binary' || (f.dataUrl && f.format !== 'svg' && !f.content));
            const size = f.byteLength || new TextEncoder().encode(f.content||'').length;
            if (mountedBytes + size > MAX_MOUNT_BYTES) return;
            mountedBytes += size;
            if (isBin && f.dataUrl) {
              const b64 = f.dataUrl.includes(',') ? f.dataUrl.split(',')[1] : f.dataUrl;
              mounted[f.filename] = { is_binary: true, base64: b64, mime: f.mime || inferMime(f.filename) };
            } else {
              mounted[f.filename] = { is_binary: false, content: f.content || '', mime: f.mime || inferMime(f.filename) };
            }
          };
          for (const fid of Array.isArray(args.files) ? args.files : []) {
            const requested=vfs.get(fid);
            mountOne(requested);
            if (!requested || !mounted[requested.filename]) return errRes('MOUNT_FAILED','文件不存在或超过挂载上限 '+fid);
          }
          for (const summary of vfs.list().slice(0, 24)) {
            mountOne(vfs.get(summary.file_id));
          }

          const execRes = await executeInBrowserSandbox({
            language: args.language,
            code: args.code,
            stdin: args.stdin || '',
            files: mounted, artifacts:args.artifacts,
            paths:(args.write_back||[]).map(w=>String(w.path).replace(/^\/+/,'')),
            packages: [...(args.packages || []), ...(args.data_engine === 'sqlite' ? ['sqlite3'] : [])],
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

          if (!args.artifacts && new Set([...execRes.data.raw_artifacts,...execRes.data.images].map(a=>a.filename)).size>12) {
            return errRes('BULK_OUTPUT','单次生成超过 12 份文件，未写入工作区','探索用 artifacts:none，指定输出用 explicit；确需批量生成时显式传 auto');
          }
          const inputs = Object.keys(mounted).map(name => {
            const f = vfs.get(name);
            return {name,id:f.id,version:f.version};
          });
          const wbMap = new Map();
          for (const wb of Array.isArray(args.write_back) ? args.write_back : []) {
            if (wb?.path && wb?.file_id) wbMap.set(String(wb.path).replace(/^\/+/, ''), wb);
          }

          const artifactIds = [];
          const writtenBack = [];
          for (const rawArt of execRes.data.raw_artifacts || []) {
            const wb = wbMap.get(rawArt.filename);
            const targetFile = wb ? vfs.get(wb.file_id) : null;
            const isBin = Boolean(rawArt.is_binary);
            const { file, summary } = vfs.upsert({
              filename: targetFile ? targetFile.filename : rawArt.filename,
              content: isBin ? '' : (rawArt.content ?? ''),
              ...(isBin ? { dataUrl: rawArt.data_url, kind: 'binary' } : {}),
              mime: rawArt.mime || '',
              source: 'sandbox',
              ...(targetFile ? { fileIdOverride: targetFile.id } : {}),
            });
            if (targetFile) writtenBack.push({ file_id: file.id, filename: file.filename, version: file.version });
            else artifactIds.push(summary);
            onArtifactGenerated?.({
              id: file.id,
              file_id: file.id,
              baseName: file.baseName,
              filename: file.filename,
              title: file.title,
              format: file.format,
              mime: file.mime,
              is_binary: summary.is_binary,
              byteLength: summary.byte_length,
              size_label: summary.size_label,
              ...(file.dataUrl ? { dataUrl: file.dataUrl } : {}),
              version: file.version,
              content: file.content,
              createdAt: file.updatedAt,
            });
          }

          // 自动将 matplotlib / PNG / SVG 图像产物存入 VFS 并直接呈现在对话中
          const imageArtifacts = [];
          for (const img of execRes.data.images || []) {
            const isSvg = img.mime === 'image/svg+xml';
            const existingSvg = isSvg ? vfs.get(img.filename) : null;
            const { file, summary } = vfs.upsert({
              filename: img.filename,
              content: existingSvg?.content || '',
              format: isSvg ? 'svg' : 'image',
              mime: img.mime,
              dataUrl: img.data_url,
              kind: 'image',
              source: 'sandbox',
            });
            imageArtifacts.push({ file_id: file.id, filename: file.filename, mime: img.mime, byte_length: summary.byte_length });
            onImageOutput?.({ ...img, file_id: file.id, version: summary.version });
          }

          if (execRes.data.tables?.length) onTableOutput?.(execRes.data.tables);

          const baseline = sandboxSummary(execRes.data);
          workspace?.record('recipes', { artifacts:args.artifacts||'auto',paths:[...wbMap.keys()],stdout:execRes.data.stdout,language:args.language, code:args.code, stdin:args.stdin || '',
            packages:args.packages || [], data_engine:args.data_engine, inputs, baseline, at:Date.now() });
          const cleanData = {
            runtime: { ...capabilities, cjk_font_loaded:execRes.data.cjk_font_loaded??null },
            language: execRes.data.language,
            exit_code: execRes.data.exit_code,
            stdout: execRes.data.stdout,
            stderr: execRes.data.stderr,
            truncated: execRes.data.truncated,
            tables: execRes.data.tables,
            artifacts: artifactIds,
            written_back: writtenBack,
            images: imageArtifacts,
            mounted_files: Object.keys(mounted),
            ...(execRes.data.cjk_font_loaded !== undefined ? { cjk_font_loaded: execRes.data.cjk_font_loaded } : {}),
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
              prefer_official: {type:'array', items:{type:'string'}, description:'优先域名列表，包括子域名'},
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
        hits = hits.map(h=>normalizedHit(h,args.prefer_official || [])).filter(Boolean);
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
        hits.sort((a,b)=>Number(b.preferred)-Number(a.preferred));
        for (const h of hits) record({ type:'search',url:h.url,title:h.title,date:h.date });
        return okRes({ query: q, count: hits.length, results: hits }, `${hits.length} 条结果`);
      },
    });
  }

  async function doFetchSingleUrl({ rawUrl, raw = false, maxChars = 12000, grep = '', selector = '', contextLines = 2, retry = 1, cacheTtl = 0 }) {
    if (!/^https:\/\/.+/i.test(rawUrl)) {
      return { ok: false, code: 'INVALID_ARGS', error: '仅支持抓取公网 https:// 网址' };
    }
    const headers=quotaHeaders();
    if (typeof document!=='undefined'&&!headers.Authorization) return {ok:false,code:'LOGIN_REQUIRED',error:'请通过工作区登录后读取公网网页'};
    if(cacheAccount!==headers.Authorization){
      fetchUrlCache.clear();
      cacheAccount=headers.Authorization;
    }
    const cacheKey = `${raw}|${rawUrl}|${maxChars}|${grep}|${selector}|${contextLines}`;
    if (cacheTtl > 0 && fetchUrlCache.has(cacheKey)) {
      const hit = fetchUrlCache.get(cacheKey);
      if (Date.now() < hit.expiresAt) return { ok: true, data: { ...hit.data, from_cache: true } };
      fetchUrlCache.delete(cacheKey);
    }
    const base = API_BASE.startsWith('http') ? API_BASE : '';
    const qs = new URLSearchParams({ resourceRoute: 'qai-fetch', url: rawUrl, max_chars: String(maxChars) });
    if (raw) qs.set('raw','1');
    if (grep) qs.set('grep', grep);
    if (selector) qs.set('selector', selector);
    if (contextLines !== 2) qs.set('context_lines', String(contextLines));
    const endpoint = `${base}/api/resources?${qs.toString()}`;
    const attempts = Math.max(1, Math.min(3, (Number(retry) || 0) + 1));
    let lastErr = null;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fetch(endpoint, { headers, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000), credentials: 'omit' });
        if (res.status===401||res.status===403) return {ok:false,code:'LOGIN_REQUIRED',error:'请重新登录后读取网页'};
        const data = await res.json().catch(() => ({}));
        if(headers.Authorization!==quotaHeaders().Authorization)return {ok:false,code:'LOGIN_REQUIRED',error:'登录已变更'};
        if (res.ok && !data.error && typeof (raw ? data.content : data.content_md) === 'string') {
          if (fetchUrlCache.size>=24) fetchUrlCache.delete(fetchUrlCache.keys().next().value);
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
    if (raw || signal?.aborted || ['QUOTA_EXCEEDED','INVALID_ARGS'].includes(lastErr?.code)) return { ok:false, ...lastErr };
    // 兜底：若主代理网络不可达或临时异常，尝试 Jina Reader 公开正文抽取
    try {
      const jinaRes = await fetch(`https://r.jina.ai/${rawUrl}`, {
        headers: { Accept: 'text/plain' },
        credentials: 'omit',
        signal: signal ? AbortSignal.any([signal,AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
      });
      if (jinaRes.ok) {
        const rawText = await jinaRes.text();
        if (rawText && rawText.trim().length > 40) {
          const title = rawText.match(/^Title:\s*(.+)$/m)?.[1]?.trim() || rawUrl;
          const body = rawText.replace(/^Title:.*\n(?:URL Source:.*\n)?(?:Markdown Content:\n)?/m, '').trim();
          const content_md = body.slice(0, maxChars);
          const data = {
            title,
            author: '',
            published_date: '',
            canonical_url: rawUrl,
            content_md,
            tables: [],
            matches: [],
            truncated: body.length > maxChars,
            total_chars: body.length,
            estimated_tokens: Math.ceil(content_md.length / 3),
            via: 'jina-fallback',
          };
          if (cacheTtl > 0) fetchUrlCache.set(cacheKey, { data, expiresAt: Date.now() + Math.min(600, cacheTtl) * 1000 });
          return { ok: true, data };
        }
      }
    } catch {}
    return { ok: false, ...(lastErr || { code: 'FETCH_FAILED', error: '抓取失败' }) };
  }

  if (mode === 'work') {
    tools.push(
      {
        mutating:true,
        definition: {
          type: 'function',
          function: {
            name: 'fetch_url',
            description: '抓取公网 HTTPS 网页并抽取干净 Markdown 正文、元信息与表格；支持 grep 字面关键词精准定位片段、selector 区域过滤、重试与缓存。',
            parameters: {
              type: 'object',
              properties: {
                url: { type: 'string', description: '公网 https:// 网址' },
                mode: {type:'string',enum:['article','raw','json','tables']},
                method:{type:'string',enum:['GET','POST'],description:'POST 或指定 headers 走浏览器直连，需用户确认与 CORS，仅 raw/json；不支持凭证'},
                headers:{type:'object',properties:{Accept:{type:'string'},'Accept-Language':{type:'string'}},additionalProperties:false},
                body:{type:'string',description:'POST 的 JSON 字符串，禁止凭证或隐私数据'},
                json_path:{type:'string',description:'点分路径，如 data.items.0'},fields:{type:'array',items:{type:'string'},maxItems:30},
                save_raw:{type:'boolean',description:'保存原始 HTML 或文本，之后用 html_parse 离线提取'},
                save_to_workspace:{type:'boolean',description:'保存全文供沙箱直接读取，仅返回预览、分块和文件 ID'},
                filename:{type:'string'}, chunk:{type:'boolean'},
                max_chars: { type: 'number', description: '最大正文字符数（默认 12000，上限 32000）' },
                offset: { type: 'number', description: '可选字符起始偏移量（用于分段续读被截断的长网页，默认 0）' },
                grep: { type: 'string', description: '可选字面关键词，仅返回命中片段 ±context_lines 行，大幅省 token' },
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
          if(args.save_raw) args={...args,mode:'raw',save_to_workspace:true};
          const raw = ['raw','json'].includes(args.mode);
          const reqOffset = Math.max(0, Math.floor(Number(args.offset) || 0));
          const reqMaxChars = Math.max(100, Math.min(32000, Number(args.max_chars) || 12000));
          const direct=args.headers||args.body!=null||(args.method&&args.method!=='GET');
          if(direct&&!raw) return errRes('INVALID_ARGS','直连请求仅支持 raw 或 json');
          const out = direct?await queryApi(args,onConfirmRequest,signal):await doFetchSingleUrl({
            raw,
            rawUrl: String(args.url || '').trim(),
            maxChars: args.save_to_workspace || args.grep || args.mode==='json' ? 300000 : Math.min(300000, reqOffset + reqMaxChars),
            selector: String(args.selector || '').trim(),
            contextLines: Number(args.context_lines) || 2,
            retry: args.retry ?? 1,
            cacheTtl: args.cache_ttl ?? 60,
          });
          if (!out.ok) {
            if(out.code==='LOGIN_REQUIRED') return errRes(out.code,out.error,'打开工作区登录，或手动摘录');
            if(direct) return errRes(out.code,out.error,'请勿自动重发，尤其是 POST。');
            return errRes(out.code, out.error, '该站点可能限制抓取或非公开网页；请改用 web_search 搜索其他来源，切勿猜测未读取的内容。', { degraded: true });
          }
          const data = {...out.data};
          let text = raw ? data.content : data.content_md;
          const reason=blockReason(text,data.title);
          if (reason && !data.tables?.length) {
            return errRes('BLOCKED','无法可靠读取网页 · '+reason,'请在工作区摘录可见原文，或改用其他来源',{degraded:true,meta:{block_reason:reason}});
          }
          data.degraded=!!data.via;
          if (args.mode === 'json') {
            if (data.truncated) return errRes('TRUNCATED_JSON','源响应超出代理上限','请在 API URL 中指定分页或字段');
            try { text=projectJson(text,args.json_path,args.fields); }
            catch(e) { return errRes('INVALID_JSON','无法解析 JSON 或路径：'+e.message.slice(0,120)); }
            data.total_chars=text.length;
          }
          const sourceHash=shortHash(text);
          const sourceTruncated=!!data.truncated;
          if (!args.save_to_workspace && args.mode!=='tables') {
            if (args.grep?.trim()) {
              data.matches=grepText(text,args.grep.trim(),args.context_lines);
              text=data.matches.map(m=>'[L'+m.line+'] '+m.context).join('\n---\n');
              data.source_truncated=!!data.truncated;
              data.total_chars=text.length;
              data.truncated=false;
              if(!text) data.suggestion='当前已读取范围无命中，请换关键词';
            }
            data.total_chars=Number(data.total_chars)||text.length;
            text=text.slice(reqOffset,reqOffset+reqMaxChars);
            data.offset=reqOffset;
            data.truncated=!!data.truncated || reqOffset+text.length<data.total_chars;
            if (!raw) data.content_md=text;
          }
          if (args.mode === 'tables') {
            if (!data.tables?.length) return errRes('NO_TABLES','未提取到静态表格');
            text = JSON.stringify(data.tables,null,2);
            data.table_limits = '提取预览，每表至多60行、单元格160字符。完整数据请用 raw。';
          }
          if (args.save_to_workspace) {
            const ext = ['tables','json'].includes(args.mode) ? 'json' : raw ? 'txt' : 'md';
            const filename = args.filename && args.filename !== 'auto' ? args.filename : 'source-'+Date.now()+'.'+ext;
            if (!/^[^./\\:*?"<>|][^/\\:*?"<>|]{0,119}$/.test(filename) || filename.trim()!==filename)
              return errRes('INVALID_ARGS','请输入不含路径的文件名，最多120字');
            const prior = vfs.get(filename);
            if (prior && prior.source !== 'web') return errRes('NAME_CONFLICT','目标不是网页快照，请另选文件名');
            const {summary} = vfs.upsert({filename,content:text,source:'web'});
            Object.assign(data,summary);
            delete data.content;
            delete data.tables;
            data.content_md = text.slice(0,600);
            data.preview_only = text.length > 600;
            data.returned_chars = data.content_md.length;
            data.total_chars = Number(data.total_chars) || text.length;
            if (data.preview_only) {
              data.truncation_notice = `[预览截断：全文共 ${text.length} 字符已保存至工作区文件 ${summary.filename} (file_id=${summary.file_id})，此处仅展示前 ${data.content_md.length} 字符预览。切勿引用未读取部分的数据；请使用 workspace_search 或 read_file(file_id="${summary.file_id}", offset=...) 分段读取。]`;
            }
            if (args.grep) data.matches = grepText(text,args.grep,args.context_lines);
            if (data.truncated) data.warning = '源文件被代理截断，不能作为完整数据集';
          } else if (raw) {
            data.content = text;
            data.returned_chars = (text || '').length;
          } else if (args.mode === 'tables') {
            delete data.content_md;
          } else {
            data.returned_chars = (data.content_md || '').length;
          }
          if (!args.save_to_workspace && data.truncated) {
            const total = Number(data.total_chars) || data.returned_chars || 0;
            const nextOffset = reqOffset + (data.returned_chars || 0);
            data.next_offset = text.length && nextOffset < total && (direct||nextOffset<300000) ? nextOffset : null;
            data.truncation_notice = `[内容已截断：当前返回 ${reqOffset}~${nextOffset} 字符（共约 ${total} 字符）。严禁引用或猜测未展示部分的数字与事实！如需继续阅读，请传 offset=${nextOffset}、grep="关键词" 或 save_to_workspace:true 后在工作区检索。]`;
          }
          if(data.truncated && !args.save_to_workspace && !data.next_offset) data.truncation_notice='已到可读取边界，不能推断余下内容。请改用源站分页或缩小范围。';
          if (args.chunk || args.save_to_workspace) data.chunks = chunks(text);
          record({type:'fetch',checksum:sourceHash,source_truncated:sourceTruncated,url:args.url,title:data.title,file_id:data.file_id,version:data.version,truncated:data.truncated});
          return okRes(data, `${data.title?.slice(0, 22) || '已抓取'}${data.truncated || data.preview_only ? ' · 已截断' : ''}${data.matches?.length ? ` · ${data.matches.length}处命中` : ''}`, {
            degraded:data.degraded,estimated_tokens:Math.ceil(JSON.stringify(data).length/3),
            cost_hint: (data.estimated_tokens || 0) > 4000 ? 'high' : 'medium',
          });
        },
      },
      {
        definition: {
          type: 'function',
          function: {
            name: 'fetch_urls',
            description: '并发批量抓取多个公网 HTTPS 网页（去重后上限 60），单页失败不阻塞整体，适合竞品调研与多源核验。',
            parameters: {
              type: 'object',
              properties: {
                urls: { type: 'array', items: { type: 'string' }, description: '要抓取的 URL 列表（去重后上限 60）' },
                max_chars: { type: 'number', description: '单页最大字符数，默认 6000' },
                concurrency: { type: 'number', description: '并发数（1~5，默认 3）' },
                grep: { type: 'string', description: '可选关键词，对每页只抽取命中片段' },
              },
              required: ['urls'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在批量抓取网页…',
        async run(args) {
          const urls = [...new Set((Array.isArray(args.urls)?args.urls:[]).map(u=>String(u).trim()).filter(Boolean))];
          if (urls.length>60) return errRes('INVALID_ARGS','去重后最多60个 URL');
          if (!urls.length) return errRes('INVALID_ARGS', 'urls 列表不能为空');
          const conc = Math.max(1, Math.min(5, Number(args.concurrency) || 3));
          const maxChars = Math.max(500, Math.min(16000, Math.floor(120000/urls.length), Number(args.max_chars) || 6000));
          const grep = String(args.grep || '').trim();
          const results = new Array(urls.length);
          let cursor = 0;
          const worker = async () => {
            while (cursor < urls.length) {
              const i = cursor++;
              const r = await doFetchSingleUrl({ rawUrl: urls[i], maxChars:grep?300000:maxChars, retry: 1, cacheTtl: 60 });
              if (r.ok) {
                const reason=blockReason(r.data.content_md,r.data.title);
                if (reason) { results[i]={url:urls[i],ok:false,block_reason:reason,degraded:true}; continue; }
                if (grep) {
                  r.data.matches=grepText(r.data.content_md,grep).slice(0,Math.max(1,Math.floor(maxChars/900)));
                  r.data.content_md=r.data.matches.map(m=>m.context).join('\n').slice(0,maxChars);
                }
              }
              if (r.ok) record({type:'fetch',url:urls[i],title:r.data.title,truncated:r.data.truncated});
              results[i] = r.ok
                ? {
                  url: urls[i], ok: true, title: r.data.title, date: r.data.published_date || '',
                  content_md: r.data.content_md, matches: r.data.matches || [], tables: r.data.tables || [],
                  truncated: Boolean(r.data.truncated),
                  returned_chars: (r.data.content_md || '').length,
                  total_chars: Number(r.data.total_chars) || (r.data.content_md || '').length,
                  ...(r.data.truncated ? { truncation_notice: `[已截断：仅返回前 ${(r.data.content_md || '').length}/${r.data.total_chars || '?'} 字符，切勿引用未展示部分；需精读请单独调用 fetch_url]` } : {}),
                }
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
          description: '保存一条跨会话长期记忆（带模糊去重检测和 scope 标记）。当用户主动提及或在对话中自然透露稳定的长期身份、技术栈、偏好习惯、持续项目目标时可主动调用；切勿保存一次性临时任务或闲聊。',
          parameters: {
            type: 'object',
            properties: {
              fact: { type: 'string', description: '简洁的一句话长期事实或偏好（第三人称或第一人称均可，不超过 120 字）' },
              scope: { type: 'string', enum: ['user', 'workspace', 'session'], description: '作用域：跨会话通用偏好用 user（默认），当前项目专用用 workspace' },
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
        const norm = (s) => String(s || '').toLowerCase().replace(/[\s，。、,.!！?？:：;；"'""''()（）\-_]/g, '');
        const nf = norm(fact);
        const dup = list.find((m) => {
          const nm = norm(m.text);
          return nm === nf || (nf.length >= 8 && (nm.includes(nf) || nf.includes(nm)));
        });
        if (dup) {
          return okRes({ memory_id: dup.id, saved: dup.text, scope: dup.scope || 'user', deduplicated: true }, '已存在相近记忆');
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

  // --- 8.5. 奇夸克站内知识库与工作台联动工具 (默认注册，由模型按用户提示词自主触发) ---
  tools.push(
    {
      definition: {
        type: 'function',
        function: {
          name: 'site_query_catalog',
          description: '查询奇夸克博客站内结构化目录与统计：支持文章索引 (posts)、工具箱 (tools)、小游戏 (games)、实验室 (labs)、博客板块 (blog)、更新日志 (log)、站长动态 (dynamics) 与实时访问量 (stats)。仅在用户询问本站内容时按需调用。',
          parameters: {
            type: 'object',
            properties: {
              category: {
                type: 'string',
                enum: ['posts', 'tools', 'games', 'labs', 'blog', 'log', 'dynamics', 'stats'],
                description: '要查询的站内类别',
              },
              keyword: { type: 'string', description: '可选关键词（用于 posts/tools/games/labs 筛选）' },
              tag: { type: 'string', description: '可选标签或专栏名（仅 posts）' },
              limit: { type: 'number', description: '返回数量上限（默认 8，最大 20）' },
            },
            required: ['category'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在查阅站内目录…',
      async run(args) {
        const cat = String(args.category || 'posts').toLowerCase();
        const limit = Math.max(1, Math.min(20, Number(args.limit) || 8));
        const kw = String(args.keyword || '').trim().toLowerCase();
        const origin = typeof location !== 'undefined' ? location.origin : '';
        const fetchJson = async (url) => {
          const r = await fetch(url, { credentials: 'omit', signal: signal || AbortSignal.timeout(8000) });
          return r.ok ? r.json() : null;
        };
        try {
          if (cat === 'stats') {
            const base = API_BASE.startsWith('http') ? API_BASE : '';
            const data = await fetchJson(`${base}/api/stats?path=${encodeURIComponent(typeof location !== 'undefined' ? location.pathname : '/')}`);
            if (!data || !data.ok) return errRes('FETCH_FAILED', '暂时无法读取站点统计服务', '稍后重试或改查其他站内目录。', { degraded: true });
            return okRes({ site_pv: data.site_pv, site_uv: data.site_uv, page_pv: data.page_pv, path: data.path }, `PV ${data.site_pv} · UV ${data.site_uv}`);
          }
          if (cat === 'log') {
            const data = await fetchJson('/assets/data/log.json');
            const items = Array.isArray(data) ? data.slice(0, limit) : [];
            return okRes({ category: 'log', total: Array.isArray(data) ? data.length : 0, items }, `${items.length} 条更新日志`);
          }
          if (cat === 'dynamics') {
            const data = await fetchJson('/assets/data/dt.json');
            const list = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
            const items = list.slice(0, limit).map((d) => ({
              date: d.date || d.time || '',
              content: String(d.content || d.text || d.title || '').replace(/\s+/g, ' ').slice(0, 220),
              ...(d.id && origin ? { href: new URL(`/blog/dt/${d.id}`, origin).href } : {}),
            }));
            return okRes({ category: 'dynamics', total: list.length, items }, `${items.length} 条动态`);
          }
          if (cat === 'posts') {
            const data = await fetchJson('/json/posts.json');
            const list = Array.isArray(data) ? data : [];
            const tag = String(args.tag || '').trim().toLowerCase();
            const filtered = list.filter((p) => {
              const tags = (p.tags || []).map((t) => String(t).toLowerCase());
              const cols = (p.columns || []).map((c) => String(c).toLowerCase());
              if (tag && !tags.some((t) => t.includes(tag)) && !cols.some((c) => c.includes(tag))) return false;
              if (kw) {
                const hay = `${p.title || ''} ${p.description || ''} ${p.summary || ''} ${tags.join(' ')} ${cols.join(' ')}`.toLowerCase();
                if (!hay.includes(kw)) return false;
              }
              return true;
            }).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
            const items = filtered.slice(0, limit).map((p) => ({
              title: p.title,
              slug: p.file ? p.file.replace(/\.md$/, '') : '',
              date: p.date || '',
              tags: p.tags || [],
              wordCount: p.wordCount || 0,
              desc: String(p.description || p.summary || '').slice(0, 140),
              href: p.file && origin ? new URL(`/posts/${p.file.replace(/\.md$/, '')}`, origin).href : `/posts/${p.file ? p.file.replace(/\.md$/, '') : ''}`,
            }));
            return okRes({ category: 'posts', total: list.length, matched: filtered.length, items }, `匹配 ${filtered.length} 篇文章`);
          }
          // tools / games / labs / blog -> 统一读取 feature-catalog
          const { loadFeatureRegistry, getFeatureGroups } = await import('./feature-catalog.mjs');
          const registry = await loadFeatureRegistry();
          const dirMap = { tools: 'tool', games: 'games', labs: 'a', blog: 'blog' };
          const dir = dirMap[cat] || 'tool';
          let items = getFeatureGroups(registry, dir).flatMap((group) =>
            group.items.map((item) => ({
              name: item.name,
              desc: item.description || '',
              group: group.name,
              tags: item.tags || [],
              href: /^https?:/.test(item.href) ? item.href : (origin ? new URL(item.href, origin).href : item.href),
            }))
          );
          if (kw) {
            items = items.filter((it) => `${it.name} ${it.desc} ${it.group} ${it.tags.join(' ')}`.toLowerCase().includes(kw));
          }
          return okRes({ category: cat, total: items.length, items: items.slice(0, limit) }, `${items.length} 项`);
        } catch (err) {
          return errRes('FETCH_FAILED', `站内目录查询失败：${err.message}`, '请改用 search_site 检索或稍后重试。', { degraded: true });
        }
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'site_read_post',
          description: '精读奇夸克博客中的指定文章（返回标题、章节大纲、字数、正文与代码块），可选 save_to_workspace=true 直接导入当前 Q-AI 工作区进行深度分析、翻译或代码复现。',
          parameters: {
            type: 'object',
            properties: {
              url_or_slug: { type: 'string', description: '站内文章 slug 或站内路径/URL，如 "/posts/xxx" 或从 search_site / site_query_catalog 获得的链接' },
              save_to_workspace: { type: 'boolean', description: '是否同时保存为工作区 Markdown 文件以便 run_code / patch_file 深度处理（默认 false）' },
              max_chars: { type: 'number', description: '最大返回正文字符数（默认 14000，上限 32000）' },
            },
            required: ['url_or_slug'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在读取站内文章…',
      async run(args) {
        const raw = String(args.url_or_slug || '').trim();
        if (!raw) return errRes('INVALID_ARGS', '请提供文章 slug 或站内路径');
        let targetPath = raw;
        if (/^https?:\/\//i.test(raw)) {
          try {
            const u = new URL(raw);
            if (typeof location !== 'undefined' && u.origin !== location.origin) {
              return errRes('INVALID_ARGS', 'site_read_post 仅读取本站文章，外站网页请使用 fetch_url');
            }
            targetPath = u.pathname;
          } catch {
            return errRes('INVALID_ARGS', '无效的文章路径');
          }
        } else if (!targetPath.startsWith('/')) {
          targetPath = `/posts/${targetPath.replace(/^posts\//, '').replace(/\.md$/, '')}`;
        }
        try {
          const resp = await fetch(targetPath, { credentials: 'omit', signal: signal || AbortSignal.timeout(10000) });
          if (!resp.ok) return errRes('NOT_FOUND', `文章页面返回 HTTP ${resp.status}`, '请先调用 site_query_catalog(category="posts") 或 search_site 核对文章路径。');
          const html = await resp.text();
          let title = targetPath;
          let headings = [];
          let bodyText = '';
          if (typeof DOMParser !== 'undefined') {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            title = (doc.querySelector('h1')?.textContent || doc.title || targetPath).trim();
            const root = doc.querySelector('.post-content') || doc.querySelector('article') || doc.querySelector('main') || doc.body;
            root?.querySelectorAll('script,style,nav,.toc').forEach((el) => el.remove());
            headings = [...(root?.querySelectorAll('h2,h3,h4') || [])].slice(0, 24).map((h) => h.textContent.trim()).filter(Boolean);
            bodyText = (root?.innerText || root?.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
          } else {
            title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || targetPath;
            bodyText = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          }
          const limit = Math.max(1000, Math.min(32000, Number(args.max_chars) || 14000));
          const content = bodyText.slice(0, limit);
          let workspaceFile = null;
          if (args.save_to_workspace) {
            const slug = targetPath.split('/').filter(Boolean).pop() || 'post';
            const md = `# ${title}\n\n来源：${targetPath}\n\n${bodyText}`;
            const { file, summary } = vfs.upsert({ filename: `${slug}.md`, title, content: md, format: 'md', source: 'site' });
            workspaceFile = summary;
            onArtifactGenerated?.({
              id: file.id, file_id: file.id, baseName: file.baseName, filename: file.filename,
              title: file.title, format: file.format, version: file.version, content: file.content, createdAt: file.updatedAt,
            });
          }
          const isTruncated = bodyText.length > limit;
          return okRes({
            title,
            path: targetPath,
            headings,
            returned_chars: content.length,
            total_chars: bodyText.length,
            truncated: isTruncated,
            ...(isTruncated ? { truncation_notice: `[内容已截断：仅返回前 ${content.length}/${bodyText.length} 字符。如需分析全文请设 save_to_workspace:true 后在工作区用 read_file/workspace_search 分段读取。]` } : {}),
            content,
            ...(workspaceFile ? { workspace_file: workspaceFile } : {}),
          }, `${title.slice(0, 22)}${isTruncated ? ' · 已截断' : ''}${workspaceFile ? ' · 已入工作区' : ''}`);
        } catch (err) {
          return errRes('FETCH_FAILED', `读取文章失败：${err.message}`, '请确认文章路径存在，或先用 search_site 检索。');
        }
      },
    },
    {
      mutating: true,
      definition: {
        type: 'function',
        function: {
          name: 'site_desk_bridge',
          description: '联动奇夸克「拾页阅读台」(/desk/)：读取用户的本机待读清单与摘录 (read_queue)，或在用户要求时批量把推荐的站内文章加入待读清单 (add_to_queue)。',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['read_queue', 'add_to_queue'], description: '操作类型' },
              items: {
                type: 'array',
                description: 'add_to_queue 时传入的文章列表 [{ title, url, minutes? }]',
                items: {
                  type: 'object',
                  properties: {
                    title: { type: 'string' },
                    url: { type: 'string' },
                    minutes: { type: 'number' },
                  },
                  required: ['title', 'url'],
                },
              },
            },
            required: ['action'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在联动拾页阅读台…',
      async run(args) {
        try {
          const { readDesk, createDesk } = await import('./reading-desk-store.mjs');
          if (args.action === 'read_queue') {
            const desk = readDesk(undefined, true);
            const pending = (desk.queue || []).filter((it) => !it.completed);
            const completed = (desk.queue || []).filter((it) => it.completed);
            return okRes({
              desk_url: '/desk/',
              pending_count: pending.length,
              completed_count: completed.length,
              notes_count: (desk.notes || []).length,
              pending: pending.slice(0, 15).map((it) => ({ title: it.title, url: it.url, minutes: it.minutes, tags: it.tags || [] })),
            }, `待读 ${pending.length} 篇`);
          }
          if (args.action === 'add_to_queue') {
            const incoming = (Array.isArray(args.items) ? args.items : []).slice(0, 8).map((it) => ({
              title: String(it.title || '').trim().slice(0, 120),
              url: String(it.url || '').trim(),
              minutes: Math.max(1, Math.min(180, Number(it.minutes) || 5)),
            })).filter((it) => it.title && it.url);
            if (!incoming.length) return errRes('INVALID_ARGS', 'items 不能为空，每项需包含 title 和 url');
            const desk = createDesk();
            const ok = desk.add(incoming);
            if (!ok) return errRes('DESK_ERROR', desk.error || '写入拾页待读失败');
            return okRes({ added: incoming.length, desk_url: '/desk/', items: incoming }, `已加入 ${incoming.length} 篇待读`);
          }
          return errRes('INVALID_ARGS', `未知操作：${args.action}`);
        } catch (err) {
          return errRes('DESK_UNAVAILABLE', `拾页阅读台暂不可用：${err.message}`, '可引导用户直接访问 /desk/ 查看。', { degraded: true });
        }
      },
    }
  );

  // --- 9. 长任务与检查点 (支持 DAG depends_on) + 人类确认门 + 图片元信息 (Work 模式) ---
  function computeJobDagState(job) {
    const doneIds = new Set(job.steps.filter((s) => s.status === 'done').map((s) => s.id));
    const ready = [];
    const blocked = [];
    for (const s of job.steps) {
      if (s.status !== 'pending' && s.status !== 'running') continue;
      const deps = Array.isArray(s.depends_on) ? s.depends_on : [];
      const unmet = deps.filter((d) => !doneIds.has(d));
      if (unmet.length) blocked.push({ id: s.id, index: s.index, title: s.title, waiting_for: unmet });
      else ready.push({ id: s.id, index: s.index, title: s.title, status: s.status });
    }
    return { ready_steps: ready, blocked_steps: blocked };
  }

  if (mode === 'work') {
    tools.push(
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'job_submit',
            description: '提交一个跨轮次长任务并建立持久化检查点，拆分为可执行 steps（支持字符串数组，或含 id / title / depends_on 的 DAG 依赖图对象数组）。',
            parameters: {
              type: 'object',
              properties: {
                goal: { type: 'string', description: '长任务总目标' },
                plan: { type: 'string', description: '执行策略简述' },
                steps: {
                  type: 'array',
                  description: '步骤列表：字符串（线性）或对象 { id?, title, depends_on?: string[] }（DAG 依赖图）',
                  items: {
                    oneOf: [
                      { type: 'string' },
                      {
                        type: 'object',
                        properties: {
                          id: { type: 'string' },
                          title: { type: 'string' },
                          depends_on: { type: 'array', items: { type: 'string' } },
                        },
                        required: ['title'],
                      },
                    ],
                  },
                },
              },
              required: ['goal', 'steps'],
              additionalProperties: false,
            },
          },
        },
        activity: '正在创建长任务检查点…',
        async run(args) {
          const rawSteps = Array.isArray(args.steps) ? args.steps : [];
          const hasDag = rawSteps.some((s) => s && typeof s === 'object' && Array.isArray(s.depends_on) && s.depends_on.length > 0);
          const steps = rawSteps.map((s, i) => {
            if (s && typeof s === 'object') {
              const deps = Array.isArray(s.depends_on) ? s.depends_on.map(String) : [];
              return {
                id: String(s.id || `step_${i + 1}`),
                index: i,
                title: String(s.title || `步骤 ${i + 1}`).slice(0, 160),
                depends_on: deps,
                status: (!hasDag && i === 0) || (hasDag && deps.length === 0) ? 'running' : 'pending',
                note: '',
              };
            }
            return {
              id: `step_${i + 1}`,
              index: i,
              title: String(s).slice(0, 160),
              depends_on: [],
              status: i === 0 ? 'running' : 'pending',
              note: '',
            };
          });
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
          return okRes({ ...job, ...computeJobDagState(job) }, `已建任务 ${job.id}`);
        },
      },
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'job_status',
            description: '查看或更新长任务检查点进度（支持按 step_index 或 step_id 更新状态、记录进度文案和产物 file_id，并自动返回 DAG ready_steps）。',
            parameters: {
              type: 'object',
              properties: {
                job_id: { type: 'string', description: '任务 ID（留空则返回当前工作区最新任务列表）' },
                step_index: { type: 'number', description: '可选，要更新的步骤下标' },
                step_id: { type: 'string', description: '可选，要更新的步骤 ID（DAG 模式推荐）' },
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
          const targetStep = args.step_id
            ? job.steps.find((s) => s.id === args.step_id)
            : (args.step_index !== undefined ? job.steps[args.step_index] : null);
          if (targetStep) {
            if (args.step_status) targetStep.status = args.step_status;
            if (args.note !== undefined) targetStep.note = String(args.note).slice(0, 240);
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
          return okRes({ ...job, ...computeJobDagState(job) }, `${job.progress} (${job.status})`);
        },
      },
      {
        mutating: true,
        definition: {
          type: 'function',
          function: {
            name: 'job_resume',
            description: '从检查点恢复一个暂停或未完成的长任务，返回已完成摘要、关联产物及 DAG 就绪步骤 ready_steps。',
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
          const dag = computeJobDagState(job);
          const nextReady = dag.ready_steps[0] ? job.steps[dag.ready_steps[0].index] : (job.steps.find((s) => s.status !== 'done') || null);
          if (nextReady) nextReady.status = 'running';
          job.status = nextReady ? 'running' : 'done';
          job.updatedAt = new Date().toISOString();
          saveJobs(jobs);
          onJobUpdated?.(job);
          return okRes({ job, next_step: nextReady, ...computeJobDagState(job) }, nextReady ? `恢复至步骤 ${nextReady.index + 1}` : '任务已全部完成');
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

  if (mode === 'work') {
    const add = (name, description, properties, required, run, mutating = false) => tools.push({
      definition:{type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}},
      run, mutating,
    });
    const str = { type:'string' };
    installWorkPlugins({add,browserSession,vfs,workspace,getUserSkills,onConfirmRequest,okRes,errRes,signal});
    if (typeof document !== 'undefined') add('teach_local','隐私文本二分类。用户在本机示范、纠错、下载逐行结果，仅返回经确认的类别名和汇总，不要让用户把原文发到聊天。',{labels:{type:'array',items:str,minItems:2,maxItems:2}},['labels'],async args=>{
      const {teach}=await import('./qai-teach.mjs');
      const stats=await teach(args,signal);
      return stats ? okRes(stats,stats.total+' 行 · '+stats.unresolved+' 待判断') : errRes('CANCELLED','用户未分享汇总，请勿自动重试');
    },true);
    if(typeof document!=='undefined')add('collect_readings','用户要实际采集一组或多组数据时，按任务组织读数表。number 手填数值，timer 人工计时，sound 相对振幅，motion 振动。已有照片或读数时直接分析，不为单次读数要求重新测量。',{
      channel:{type:'string',enum:['number','timer','motion','sound']},question:str,labels:{type:'array',items:str,minItems:1,maxItems:6},
      unit:str,seconds:{type:'integer',minimum:2,maximum:8}
    },['channel','question','labels'],async args=>{
      const {hostField,readingPlan}=await import('./qai-field.mjs');
      const result=await hostField(readingPlan(args),signal);
      if(!result)return errRes('CANCELLED','用户已停止，不自动重新采集');
      const {summary,file}=vfs.upsert({filename:'readings-'+Date.now()+'.json',content:JSON.stringify(result,null,2),source:'field'});
      onArtifactGenerated?.({...summary,id:file.id,content:file.content});
      return okRes({...summary,summary:result.summary,count:result.answers.length},result.plan.options.length+' 项读数');
    },true);
    if (typeof document !== 'undefined') add('field_experiment','仅在需要多人随机盲选时发起扫码实验。采集数据优先 collect_readings。仅提交问题与两个候选文本/场景，需用户审核。等待真人回传，结果保存为 JSON。不可用作专业测量。',{
      mode:{type:'string',enum:['blind','sound','motion']},question:str,options:{type:'array',items:str,minItems:2,maxItems:2}
    },['mode','question','options'],async args=>{
      const {hostField}=await import('./qai-field.mjs');
      const result=await hostField(args,signal);
      if (!result) return errRes('CANCELLED','用户取消采样，请勿再次自动发起');
      const {summary,file}=vfs.upsert({filename:'field-'+Date.now()+'.json',content:JSON.stringify(result,null,2),source:'field'});
      onArtifactGenerated?.({...summary,id:file.id,content:file.content});
      return okRes({...summary,plan:result.plan,summary:result.summary,count:result.answers.length},result.answers.length+' 份实测');
    },true);
    add('workspace_search','跨工作区内所有文本做字面检索，返回版本、行号和上下文。',{query:str,file_id:str},['query'],async args => {
      const matches = searchFiles(vfs,args.query,args.file_id);
      return okRes({matches}, matches.length+' 处命中');
    });
    add('version_diff','比较历史版本和当前文本，返回前40处逐行差异。',{file_id:str,version:{type:'integer'}},['file_id'],async args=>{
      const f=vfs.get(args.file_id);
      const old=f?.versions.find(v=>v.version===(args.version || f.version-1));
      if (!old || f.dataUrl || old.dataUrl) return errRes('NO_VERSION','没有可比较的历史文本');
      const a=old.content.split('\n'),b=f.content.split('\n'),changes=[];
      for(let i=0;i<Math.max(a.length,b.length)&&changes.length<40;i++) {
        if(a[i]!==b[i]) changes.push({line:i+1,before:a[i]?.slice(0,220),after:b[i]?.slice(0,220)});
      }
      return okRes({from:old.version,to:f.version,changes},f.filename+' · '+changes.length+' 行差异');
    });
    add('cite_evidence','把报告依据绑定到源文件中的精确引文。报告校验会检查引文是否仍然存在，不能代替事实判断。',{file_id:str,quote:str,claim:str,report_id:str,replace_quote:{type:'string',description:'修订报告后，指定同一源文件、同一报告中的已失效旧引文以替换绑定'}},['file_id','quote','claim','report_id'],async args => {
      const source = vfs.get(args.file_id), report = vfs.get(args.report_id);
      if (!source || !report || source.id === report.id || !args.quote?.trim()) return errRes('INVALID_ARGS','需两个不同文件和非空原文');
      const item = auditQuote(vfs,{type:'quote',file_id:source.id,version:source.version,report:report.id,quote:args.quote,claim:args.claim});
      if (!item.found) return errRes('QUOTE_NOT_FOUND','未找到逐字引文，请先 workspace_search');
      if (workspace) {
        const ledger=workspace.state.ledger;
        const index=ledger.findIndex(x=>x.report===item.report && x.file_id===source.id &&
          ((x.quote===item.quote && x.claim===item.claim) || (args.replace_quote && x.quote===args.replace_quote && !auditQuote(vfs,x).found)));
        if (args.replace_quote && index<0) return errRes('QUOTE_NOT_FOUND','找不到对应的失效引用');
        if (index>=0) ledger.splice(index,1);
      }
      record(item);
      return okRes(item,source.filename+' L'+item.line);
    },true);
    add('evidence_list','检查当前会话搜索、抓取和精确引文记录。',{},[],async () => okRes({
      entries:(workspace?.state.ledger || []).slice(0,40).map(item=>item.quote ? auditQuote(vfs,item) : item),
    }));
  }
  for (const tool of tools) {
    if (['read_past_chat','site_read_post','web_search','fetch_urls'].includes(tool.definition.function.name)) tool.mutating=true;
  }
  if (workspace) for (const tool of tools) {
    if (!tool.mutating) continue;
    const run = tool.run;
    tool.run = async args => {
      const out = await run(args);
      const data = out.result?.data;
      const changed=new Set([data?.file_id,data?.deleted_file_id,...(data?.deleted_file_ids||[]),
        ...(data?.written_back||[]).map(f=>f.file_id),...(data?.artifacts||[]).map(f=>f.file_id)].filter(Boolean));
      if (changed.size && !data.dry_run) {
        const affected = workspace.state.ledger.filter(x=>x.quote && changed.has(x.file_id))
          .map(x=>auditQuote(vfs,x)).filter(x=>!x.found);
        if (affected.length) {
          data.invalidated_quotes = affected;
          out.detail += ' · '+affected.length+' 处引用失效';
        }
      }
      return out;
    };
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

function downloadArtifact(artifact) {
  const rawFilename = artifact.filename || `${artifact.baseName || 'document'}.${artifact.format === 'word' ? 'doc' : (artifact.format || 'md')}`;
  const ext = (rawFilename.split('.').pop() || '').toLowerCase();
  if (artifact.is_binary || (artifact.dataUrl && ext !== 'svg')) {
    const bytes = dataUrlToBytes(artifact.dataUrl || '');
    downloadBlob(bytes, rawFilename, artifact.mime || inferMime(rawFilename));
    return;
  }
  if (artifact.format === 'csv' || ext === 'csv' || ext === 'tsv') {
    downloadBlob('\uFEFF' + String(artifact.content || '').replace(/^\uFEFF+/,''), rawFilename, 'text/csv;charset=utf-8');
    return;
  }
  downloadBlob(artifact.content || '', rawFilename, artifact.mime || inferMime(rawFilename));
}

export function renderImageGallery(images, { onPreview } = {}) {
  const list = Array.isArray(images) ? images : [];
  if (list.length <= 1) {
    return list[0] ? renderImageArtifactCard(list[0], { onPreview }) : document.createDocumentFragment();
  }
  const grid = document.createElement('div');
  grid.className = 'qai-chart-grid';
  for (const img of list) grid.append(renderImageArtifactCard(img, { onPreview }));
  return grid;
}

export function renderDeliverableCard(artifact, { onPreviewArtifact, compact = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = compact ? 'qai-file-row-compact' : 'qai-file-card';

  const rawFilename = artifact.filename || `${artifact.baseName || 'document'}.${artifact.format === 'word' ? 'doc' : (artifact.format || 'md')}`;
  const ext = (rawFilename.split('.').pop() || '').toLowerCase();
  const ver = artifact.version ? ` v${artifact.version}` : '';
  const isBinary = Boolean(artifact.is_binary || (artifact.dataUrl && ext !== 'svg' && !artifact.content));
  const sizeText = artifact.size_label || (isBinary ? formatByteSize(artifact.byteLength || 0) : `${(artifact.content || '').length} 字`);

  const top = document.createElement('div');
  top.className = 'qai-file-card-main';
  top.innerHTML = `<span class="qai-file-card-icon"><svg viewBox="0 0 24 24" width="${compact ? 15 : 17}" height="${compact ? 15 : 17}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg></span><div class="qai-file-card-info"><strong></strong><span></span></div>`;
  top.querySelector('strong').textContent = `${rawFilename}${ver}`;
  top.querySelector('span:last-child').textContent = compact
    ? `${(artifact.format || ext || 'file').toUpperCase()} · ${sizeText}`
    : `${artifact.title || '交付文件'} · ${(artifact.format || ext || 'file').toUpperCase()} · ${sizeText}`;

  const row = document.createElement('div');
  row.className = 'qai-file-card-actions';

  const isDocLike = !isBinary && (artifact.format === 'md' || artifact.format === 'word' || ['md', 'markdown', 'doc'].includes(ext));
  const isCsv = !isBinary && (artifact.format === 'csv' || ext === 'csv' || ext === 'tsv');
  const isHtml = !isBinary && (artifact.format === 'html' || ext === 'html' || ext === 'htm');
  const isSvg = !isBinary && (artifact.format === 'svg' || ext === 'svg');

  const addBtn = (label, handler) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qai-file-fmt-btn';
    b.textContent = label;
    b.onclick = handler;
    row.append(b);
    return b;
  };

  if (isBinary) {
    addBtn(compact ? '下载' : `下载 ${rawFilename}`, () => downloadArtifact(artifact));
  } else if (isCsv) {
    addBtn(compact ? '下载' : '下载 CSV', () => downloadArtifact(artifact));
  } else if (isDocLike && !compact) {
    const base = artifact.baseName || rawFilename.replace(/\.[^.]+$/, '');
    addBtn('Word', () => downloadBlob(mdToWordDoc(artifact.content, artifact.title), `${base}.doc`, 'application/msword;charset=utf-8'));
    addBtn('MD', () => downloadBlob(artifact.content, `${base}.md`, 'text/markdown;charset=utf-8'));
    addBtn('HTML', () => downloadBlob(mdToStyledHtml(artifact.content, artifact.title), `${base}.html`, 'text/html;charset=utf-8'));
  } else if (isHtml || isSvg) {
    addBtn(compact ? '下载' : `下载 .${ext}`, () => downloadArtifact(artifact));
    if (typeof onPreviewArtifact === 'function') {
      addBtn('预览', () => onPreviewArtifact({ title: artifact.title || rawFilename, code: artifact.content }));
    }
  } else {
    addBtn(compact ? '下载' : `下载 ${rawFilename}`, () => downloadArtifact(artifact));
  }

  if (!isBinary) {
    const copyBtn = addBtn(compact ? '复制' : '复制内容', () => {
      navigator.clipboard?.writeText(artifact.content || '').then(() => {
        copyBtn.textContent = '已复制 ✓';
        setTimeout(() => { copyBtn.textContent = compact ? '复制' : '复制内容'; }, 1400);
      });
    });
  }

  wrap.append(top, row);
  return wrap;
}

/**
 * 紧凑多文件交付停靠区：1 个文件展示精简卡片；>=2 个文件展示可折叠聚合面板 + 一键打包下载 ZIP
 */
export function renderDeliverablesDock(artifacts, { onPreviewArtifact } = {}) {
  const list = Array.isArray(artifacts) ? artifacts : [];
  if (!list.length) return document.createDocumentFragment();
  if (list.length === 1) {
    return renderDeliverableCard(list[0], { onPreviewArtifact, compact: false });
  }

  const dock = document.createElement('div');
  dock.className = 'qai-deliverables-dock';

  const head = document.createElement('div');
  head.className = 'qai-deliverables-dock-head';

  const left = document.createElement('div');
  left.className = 'qai-deliverables-dock-title';
  left.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg><strong></strong>`;
  left.querySelector('strong').textContent = `产出文件 (${list.length})`;

  const actions = document.createElement('div');
  actions.className = 'qai-deliverables-dock-actions';

  const zipBtn = document.createElement('button');
  zipBtn.type = 'button';
  zipBtn.className = 'qai-file-fmt-btn qai-dock-zip-btn';
  zipBtn.textContent = '打包下载 .zip';
  zipBtn.onclick = () => {
    const enc = new TextEncoder();
    const seen = new Set();
    const entries = list.map((art, idx) => {
      let name = art.filename || `file_${idx + 1}.txt`;
      if (seen.has(name)) name = `${idx + 1}_${name}`;
      seen.add(name);
      const ext = (name.split('.').pop() || '').toLowerCase();
      const isBin = Boolean(art.is_binary || (art.dataUrl && ext !== 'svg' && !art.content));
      const bytes = isBin && art.dataUrl ? dataUrlToBytes(art.dataUrl) : enc.encode(art.content || '');
      return { name, bytes };
    });
    const zipBytes = createZipBytes(entries);
    downloadBlob(zipBytes, `qai-deliverables-${new Date().toISOString().slice(0, 10)}.zip`, 'application/zip');
  };
  actions.append(zipBtn);

  const MAX_VISIBLE = 3;
  let expanded = list.length <= MAX_VISIBLE;
  let toggleBtn = null;
  if (list.length > MAX_VISIBLE) {
    toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'qai-file-fmt-btn';
    toggleBtn.textContent = `展开全部 (${list.length})`;
    actions.append(toggleBtn);
  }

  head.append(left, actions);

  const body = document.createElement('div');
  body.className = 'qai-deliverables-dock-list';

  const renderRows = () => {
    body.innerHTML = '';
    const shown = expanded ? list : list.slice(0, MAX_VISIBLE);
    for (const art of shown) {
      body.append(renderDeliverableCard(art, { onPreviewArtifact, compact: true }));
    }
    if (toggleBtn) {
      toggleBtn.textContent = expanded ? '收起' : `展开其余 ${list.length - MAX_VISIBLE} 个`;
    }
  };

  if (toggleBtn) {
    toggleBtn.onclick = () => {
      expanded = !expanded;
      renderRows();
    };
  }

  renderRows();
  dock.append(head, body);
  return dock;
}

/**
 * 沙箱多表格标签页容器：1 张表直接渲染；>=2 张表合并为可切换标签页，避免垂直刷屏
 */
export function renderSandboxTablesGroup(tables) {
  const list = Array.isArray(tables) ? tables : [];
  if (!list.length) return document.createDocumentFragment();
  if (list.length === 1) return renderSandboxTableCard(list[0]);

  const wrap = document.createElement('div');
  wrap.className = 'qai-tables-tabs-wrap';

  const tabBar = document.createElement('div');
  tabBar.className = 'qai-tables-tabbar';
  const stage = document.createElement('div');
  stage.className = 'qai-tables-stage';

  let activeIdx = 0;
  const renderActive = () => {
    tabBar.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', i === activeIdx));
    stage.innerHTML = '';
    stage.append(renderSandboxTableCard(list[activeIdx]));
  };

  list.forEach((tbl, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qai-tables-tab';
    const label = typeof tbl.title === 'string' && tbl.title.trim() ? tbl.title.trim() : `表格 ${idx + 1}`;
    btn.textContent = `${label.slice(0, 20)} (${tbl.total_rows ?? tbl.rows?.length ?? 0})`;
    btn.onclick = () => { activeIdx = idx; renderActive(); };
    tabBar.append(btn);
  });

  renderActive();
  wrap.append(tabBar, stage);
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
