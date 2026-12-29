import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { allowOrigin, SITE_ORIGINS } from './_cors.js';
import { requestIp, reserveDailyQuota } from './_daily-quota.js';
import { quotaAccount } from './_quota-session.js';
import {
  checkRpm,
  estimateTokens,
  findBlockedKeyword,
  loadAiConfig,
  recordAiUsage,
  resolveOverrideLimit,
} from './_ai-config.js';

const defaultGateway = 'https://ai-gateway.vercel.sh/v1/chat/completions';
const defaultModel = 'alibaba/qwen3.5-flash';
const maxRequestBytes = 48 * 1024;

function resolveUpstream(req, modelOverride = '') {
  const customKey = String(process.env.QUARKBOT_API_KEY || '').trim();
  if (customKey) {
    const baseUrl = String(process.env.QUARKBOT_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').trim().replace(/\/+$/, '');
    const model = modelOverride || String(process.env.QUARKBOT_MODEL || 'qwen-flash').trim();
    const url = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
    return { token: customKey, url, model, isCustom: true };
  }
  const token = process.env.VERCEL === '1' ? req.headers['x-vercel-oidc-token'] : process.env.VERCEL_OIDC_TOKEN;
  return { token, url: defaultGateway, model: modelOverride || defaultModel, isCustom: false };
}

function chatPayload(body, model, { includeReasoning = true, maxTokens = 1000, systemPromptExtra = '' } = {}) {
  const { messages, tools } = body || {};
  if (!Array.isArray(messages) || messages.length > 24 || !messages.some((message) => message?.role === 'user')) return null;
  if (!messages.every((message) => message && ['system', 'user', 'assistant', 'tool'].includes(message.role)
    && (typeof message.content === 'string' || (message.role === 'assistant' && message.content === null)))) return null;
  if (tools !== undefined && (!Array.isArray(tools) || tools.length > 8 || !tools.every((tool) =>
    tool?.type === 'function' && typeof tool.function?.name === 'string'))) return null;

  const finalMessages = messages.map(({ role, content, tool_calls, tool_call_id }) => ({
    role, content,
    ...(role === 'assistant' && tool_calls ? { tool_calls } : {}),
    ...(role === 'tool' ? { tool_call_id } : {})
  }));
  if (systemPromptExtra) {
    finalMessages.unshift({ role: 'system', content: systemPromptExtra });
  }
  const promptChars = finalMessages.reduce((sum, m) => sum + String(m.content || '').length, 0);
  const payload = JSON.stringify({
    model,
    messages: finalMessages,
    ...(tools?.length ? { tools } : {}),
    ...(includeReasoning ? { reasoning: { effort: 'none' } } : {}),
    max_tokens: maxTokens,
    stream: true
  });
  return { payload, promptChars, messages: finalMessages };
}

export default async function handler(req, res) {
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (!allowOrigin(req, res, SITE_ORIGINS)) return res.status(403).json({ error: '来源不受支持。' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: '仅支持 POST。' });

  const ip = requestIp(req);
  const account = quotaAccount(req);
  const aiConfig = await loadAiConfig();

  if (!aiConfig.enabled) {
    void recordAiUsage({ ip, account, status: 'blocked' });
    return res.status(503).json({ error: aiConfig.disabledNotice });
  }

  if (ip && aiConfig.blockedIps.includes(ip)) {
    void recordAiUsage({ ip, account, status: 'blocked' });
    return res.status(403).json({ error: '当前网络已被限制使用站点免费 AI。' });
  }

  const upstream = resolveUpstream(req, aiConfig.modelOverride);
  if (!upstream.token || !ip) {
    return res.status(503).json({ error: '站点免费 AI 暂不可用，可以使用站内搜索或切换到自定义 API。' });
  }

  const rpm = checkRpm(ip, aiConfig.rpmLimit);
  if (!rpm.allowed) {
    void recordAiUsage({ ip, account, status: 'blocked' });
    return res.status(429).json({ error: '请求过于频繁，请稍候一分钟再试。' });
  }

  let parsed;
  try {
    parsed = chatPayload(
      typeof req.body === 'string' ? JSON.parse(req.body) : req.body,
      upstream.model,
      { includeReasoning: !upstream.isCustom, maxTokens: aiConfig.maxTokens, systemPromptExtra: aiConfig.systemPromptExtra },
    );
  } catch { /* malformed request */ }
  if (!parsed) return res.status(400).json({ error: '无效的对话请求。' });
  if (Buffer.byteLength(parsed.payload) > maxRequestBytes || parsed.promptChars > aiConfig.maxPromptChars) {
    void recordAiUsage({ ip, account, status: 'blocked' });
    return res.status(413).json({ error: '免费模式的上下文过长，请清空对话或缩短输入后重试。' });
  }

  const blockedKw = findBlockedKeyword(aiConfig, parsed.messages);
  if (blockedKw) {
    void recordAiUsage({ ip, account, status: 'blocked' });
    return res.status(400).json({ error: '输入包含站点风控限制词，请调整内容后重试。' });
  }

  const overrideLimit = resolveOverrideLimit(aiConfig, ip, account);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40000)]);
  res.once('close', () => controller.abort());

  try {
    const quotaError = await reserveDailyQuota(req, 'quarkbot_free_quota', {
      guestLimit: aiConfig.guestLimit,
      accountLimit: aiConfig.accountLimit,
      siteLimit: aiConfig.siteLimit,
      overrideLimit,
    });
    if (quotaError) {
      void recordAiUsage({ ip, account, status: 'blocked' });
      return res.status(quotaError.code === 'QUOTA_SESSION_REQUIRED' ? 401 : 429).json(quotaError);
    }

    const response = await fetch(upstream.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${upstream.token}`, 'Content-Type': 'application/json' },
      body: parsed.payload,
      redirect: 'error',
      signal
    });
    const contentType = response.headers.get('content-type');
    if (!response.ok || !contentType?.includes('text/event-stream') || !response.body) {
      await response.body?.cancel();
      void recordAiUsage({ ip, account, status: 'error' });
      if (response.status === 402) return res.status(402).json({ error: '站点的免费 AI 余额已用完，可以使用站内搜索或切换到自定义 API。' });
      if (response.status === 429) return res.status(429).json({ error: '免费模型暂时繁忙，请稍后再试。' });
      return res.status(503).json({ error: '免费模型暂不可用，可以使用站内搜索或切换到自定义 API。' });
    }

    const startedAt = Date.now();
    let completionChars = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let sseBuf = '';
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        sseBuf += chunk.toString('utf8');
        const lines = sseBuf.split('\n');
        sseBuf = lines.pop() || '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          try {
            const json = JSON.parse(data);
            const delta = json.choices?.[0]?.delta;
            if (delta?.content) completionChars += String(delta.content).length;
            if (delta?.reasoning_content) completionChars += String(delta.reasoning_content).length;
            if (json.usage) {
              if (Number(json.usage.prompt_tokens) > 0) promptTokens = Number(json.usage.prompt_tokens);
              if (Number(json.usage.completion_tokens) > 0) completionTokens = Number(json.usage.completion_tokens);
            }
          } catch { /* ignore partial chunk */ }
        }
        cb(null, chunk);
      },
      flush(cb) {
        void recordAiUsage({
          ip,
          account,
          status: 'ok',
          model: upstream.model,
          durationMs: Date.now() - startedAt,
          promptChars: parsed.promptChars,
          completionChars,
          promptTokens: promptTokens || estimateTokens(parsed.messages.map((m) => m.content || '').join('')),
          completionTokens,
        });
        cb();
      },
    });

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    await pipeline(Readable.fromWeb(response.body), meter, res, { signal });
  } catch {
    if (!res.headersSent && !res.destroyed) {
      void recordAiUsage({ ip, account, status: 'error' });
      res.status(503).json({ error: '站点免费 AI 暂不可用，可以使用站内搜索或切换到自定义 API。' });
    }
  }
}
