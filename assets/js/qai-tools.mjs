/**
 * Q-AI WebUI 原生 Agent 工具集 (供 llm-harness.mjs 调用)
 * 让 Q-AI 真正成为能交付文件、检索历史对话、计算、查时间天气、画图、记笔记的实用 Agent
 */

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
    img{max-width:100%;height:auto;border-radius:10px}
    @media (prefers-color-scheme:dark){body{background:#1c1d21;color:#eef0f5}th{background:#2d3038}th,td,h1{border-color:#383c46}blockquote{color:#b5bac6;border-color:#4b5563}}
  </style></head><body>${body}</body></html>`;
}

function mdToWordDoc(markdown, title = '文档') {
  const body = typeof window.QuarkSafeMarkdown === 'function'
    ? window.QuarkSafeMarkdown(markdown)
    : String(markdown || '').replace(/</g, '&lt;');
  return `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>${String(title).replace(/</g, '&lt;')}</title>
<style>body{font-family:"Microsoft YaHei",SimSun,serif;font-size:11pt;line-height:1.65;color:#111}h1{font-size:18pt;margin:14pt 0 8pt}h2{font-size:14pt;margin:12pt 0 6pt}table{border-collapse:collapse;width:100%;margin:10pt 0}th,td{border:1px solid #999;padding:6pt 8pt}th{background:#f0f2f5}blockquote{border-left:3pt solid #666;padding-left:10pt;color:#444}pre{background:#f4f4f5;padding:8pt;font-family:Consolas,monospace;font-size:9.5pt}</style>
</head><body>${body}</body></html>`;
}

function safeMathEval(expr) {
  const cleaned = String(expr || '').trim()
    .replace(/×/g, '*').replace(/÷/g, '/').replace(/\^/g, '**')
    .replace(/\bpi\b/gi, String(Math.PI)).replace(/\be\b/g, String(Math.E));
  if (!/^[0-9+\-*/().,\s_a-zA-Z]+$/.test(cleaned) || cleaned.length > 200) {
    throw new Error('表达式包含不支持的字符。');
  }
  const allowedFns = new Set(['sqrt', 'abs', 'round', 'floor', 'ceil', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'log', 'log10', 'exp', 'min', 'max', 'pow']);
  const tokens = cleaned.match(/[a-zA-Z_]+/g) || [];
  for (const t of tokens) {
    if (!allowedFns.has(t)) throw new Error(`不支持的标识符：${t}`);
  }
  const fn = new Function('Math', `"use strict"; const {sqrt,abs,round,floor,ceil,sin,cos,tan,asin,acos,atan,log,log10,exp,min,max,pow}=Math; return (${cleaned});`);
  const value = fn(Math);
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('计算结果无效。');
  return value;
}

export function createQaiAgentTools({ onArtifactGenerated, onMemoryAdded, onTodoAdded }) {
  return [
    {
      definition: {
        type: 'function',
        function: {
          name: 'generate_document',
          description: '生成可下载交付的文件卡片（支持 md、word(.doc)、html、csv）。当用户需要导出文档、报告、方案、表格或可打印文章时主动调用此工具。',
          parameters: {
            type: 'object',
            properties: {
              filename: { type: 'string', description: '不含后缀或含后缀的文件名，如 project-plan.md' },
              format: { type: 'string', enum: ['md', 'word', 'html', 'csv'], description: '默认交付格式' },
              title: { type: 'string', description: '文档标题' },
              content: { type: 'string', description: '完整 Markdown 或 CSV 内容' },
            },
            required: ['filename', 'content'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在生成交付文件…',
      async run(args) {
        const format = ['md', 'word', 'html', 'csv'].includes(args.format) ? args.format : 'md';
        const baseName = String(args.filename || 'document').replace(/[\\/:*?"<>|]+/g, '-').replace(/\.(md|doc|docx|html|csv)$/i, '');
        const title = String(args.title || baseName);
        const content = String(args.content || '');
        const artifact = { id: 'doc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), baseName, title, format, content, createdAt: Date.now() };
        onArtifactGenerated?.(artifact);
        return {
          result: { ok: true, filename: `${baseName}.${format === 'word' ? 'doc' : format}`, message: '文件卡片已挂载到回复下方，用户可一键下载 Markdown / Word / HTML / CSV。' },
          detail: `${baseName}.${format === 'word' ? 'doc' : format}`,
        };
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'search_past_chats',
          description: '搜索用户本机保存的历史对话记录，用于回忆之前讨论过的方案、结论、代码或笔记。',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string', description: '搜索关键词' } },
            required: ['query'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在检索历史对话…',
      async run(args) {
        const q = String(args.query || '').trim().toLowerCase();
        const chats = JSON.parse(localStorage.getItem('deepseekChats') || '[]');
        const matches = [];
        chats.forEach((chat, index) => {
          const hit = (chat.title || '').toLowerCase().includes(q) ||
            (chat.messages || []).some((m) => (m.content || '').toLowerCase().includes(q));
          if (hit) {
            const snippetMsg = (chat.messages || []).find((m) => (m.content || '').toLowerCase().includes(q)) || chat.messages?.[0];
            matches.push({ index, title: chat.title || '未命名会话', messageCount: chat.messages?.length || 0, createdAt: chat.createdAt, snippet: String(snippetMsg?.content || '').slice(0, 180) });
          }
        });
        return { result: { total: matches.length, matches: matches.slice(0, 8) }, detail: `${matches.length} 条命中` };
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'read_past_chat',
          description: '根据 search_past_chats 返回的 index 读取指定历史对话的摘要内容。',
          parameters: {
            type: 'object',
            properties: { index: { type: 'number', description: '会话索引号' } },
            required: ['index'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在读取历史对话…',
      async run(args) {
        const chats = JSON.parse(localStorage.getItem('deepseekChats') || '[]');
        const chat = chats[Number(args.index)];
        if (!chat) return { result: { error: '未找到该索引对应的会话。' }, detail: '未找到' };
        return {
          result: {
            title: chat.title,
            createdAt: chat.createdAt,
            messages: (chat.messages || []).slice(-16).map((m) => ({ role: m.role, content: String(m.content || '').slice(0, 1200) })),
          },
          detail: chat.title,
        };
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'calculate_math',
          description: '精确计算数学表达式（支持四则运算、乘方、sqrt/sin/cos/tan/log/log10/exp/abs/round/min/max/pi/e）。',
          parameters: {
            type: 'object',
            properties: { expression: { type: 'string', description: '例如：(1 + 0.08)^10 * 10000' } },
            required: ['expression'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在精确计算…',
      async run(args) {
        const value = safeMathEval(args.expression);
        return { result: { expression: args.expression, value }, detail: `= ${value}` };
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'get_time_and_weather',
          description: '获取用户当前本地日期时间与时区；若传入城市名，同时查询该城市实时天气（Open-Meteo）。',
          parameters: {
            type: 'object',
            properties: { city: { type: 'string', description: '可选，城市名如 北京、西安、Shanghai' } },
            additionalProperties: false,
          },
        },
      },
      activity: '正在获取时间与天气…',
      async run(args) {
        const now = new Date();
        const out = {
          iso: now.toISOString(),
          local: now.toLocaleString('zh-CN', { dateStyle: 'full', timeStyle: 'medium' }),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
        const city = String(args.city || '').trim();
        if (city) {
          try {
            const geo = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
            const place = geo?.results?.[0];
            if (place) {
              const wx = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=3`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
              out.weather = { city: place.name, current: wx.current, daily: wx.daily };
            }
          } catch {}
        }
        return { result: out, detail: city ? `${city} 天气与时间` : '本地时间' };
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'save_memory',
          description: '当用户明确表达长期偏好、身份背景或希望 AI 记住某条事实时，将其保存到用户的跨会话长期记忆中。',
          parameters: {
            type: 'object',
            properties: { fact: { type: 'string', description: '简洁的一句话记忆条目' } },
            required: ['fact'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在写入长期记忆…',
      async run(args) {
        const fact = String(args.fact || '').trim().slice(0, 240);
        if (!fact) return { result: { error: '记忆内容不能为空。' } };
        onMemoryAdded?.(fact);
        return { result: { ok: true, saved: fact }, detail: '已记住' };
      },
    },
    {
      definition: {
        type: 'function',
        function: {
          name: 'add_session_todo',
          description: '向当前会话的任务清单（Checkpoint）追加一条待办事项，辅助项目与办公规划。',
          parameters: {
            type: 'object',
            properties: { item: { type: 'string', description: '简洁具体的待办事项' } },
            required: ['item'],
            additionalProperties: false,
          },
        },
      },
      activity: '正在添加任务待办…',
      async run(args) {
        const item = String(args.item || '').trim().slice(0, 240);
        if (!item) return { result: { error: '待办内容不能为空。' } };
        onTodoAdded?.(item);
        return { result: { ok: true, added: item }, detail: item.slice(0, 24) };
      },
    },
  ];
}

export function renderDeliverableCard(artifact) {
  const wrap = document.createElement('div');
  wrap.className = 'qai-file-card';

  const top = document.createElement('div');
  top.className = 'qai-file-card-main';
  top.innerHTML = `<span class="qai-file-card-icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg></span><div class="qai-file-card-info"><strong></strong><span></span></div>`;
  const ext = artifact.format === 'word' ? 'doc' : artifact.format;
  top.querySelector('strong').textContent = `${artifact.baseName}.${ext}`;
  top.querySelector('span:last-child').textContent = `${artifact.title || '交付文档'} · 点击下方格式一键下载`;

  const row = document.createElement('div');
  row.className = 'qai-file-card-actions';

  const buttons = artifact.format === 'csv'
    ? [['csv', 'CSV']]
    : [['word', 'Word'], ['md', 'Markdown'], ['html', 'HTML']];

  for (const [fmt, label] of buttons) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qai-file-fmt-btn';
    b.textContent = label;
    b.onclick = () => {
      if (fmt === 'md') downloadBlob(artifact.content, `${artifact.baseName}.md`, 'text/markdown;charset=utf-8');
      else if (fmt === 'csv') downloadBlob('\uFEFF' + artifact.content, `${artifact.baseName}.csv`, 'text/csv;charset=utf-8');
      else if (fmt === 'word') downloadBlob(mdToWordDoc(artifact.content, artifact.title), `${artifact.baseName}.doc`, 'application/msword;charset=utf-8');
      else downloadBlob(mdToStyledHtml(artifact.content, artifact.title), `${artifact.baseName}.html`, 'text/html;charset=utf-8');
    };
    row.append(b);
  }

  wrap.append(top, row);
  return wrap;
}
