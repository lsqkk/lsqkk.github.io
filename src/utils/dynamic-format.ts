export interface DynamicMention {
  uin: string;
  nick: string;
}

const COMPLETE_MENTION_RE = /@\{uin:(\d+),nick:([^,}]+)(?:,who:\d+)?\}/g;
const TRUNCATED_MENTION_RE = /@\{uin:(\d+),nick:([^}]*?)(?:\.\.\.|…)?$/g;
const BROKEN_MENTION_TAIL_RE = /@\{uin:[^}]*$/g;
const EMOTION_TAG_RE = /\[em\]e\d+\[\/em\]/g;

export function escapeHtmlText(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 从正文提取 uin -> 完整 nick 映射，用于补全被截断的标题中的 @{uin:xxx,nick:弹...
 */
export function buildMentionMap(source: string): Map<string, string> {
  const map = new Map<string, string>();
  const text = String(source ?? "");
  let match: RegExpExecArray | null;
  COMPLETE_MENTION_RE.lastIndex = 0;
  while ((match = COMPLETE_MENTION_RE.exec(text)) !== null) {
    const uin = match[1];
    const nick = match[2].trim();
    if (uin && nick && !map.has(uin)) {
      map.set(uin, nick);
    }
  }
  return map;
}

/**
 * 将标题中的 @{uin:...,nick:...}（含截断尾巴）转为干净的纯文本，用于 <title>、aria-label 等
 */
export function formatDynamicTitlePlain(rawTitle: string, fallbackContent = ""): string {
  const source = String(rawTitle ?? "").trim();
  if (!source) return "未命名动态";
  const mentionMap = buildMentionMap(fallbackContent);

  let text = source.replace(COMPLETE_MENTION_RE, (_m, _uin, nick) => `@${String(nick).trim()}`);
  text = text.replace(TRUNCATED_MENTION_RE, (_m, uin, partialNick) => {
    const fullNick = mentionMap.get(uin);
    if (fullNick) return `@${fullNick}`;
    const cleaned = String(partialNick || "").replace(/(?:\.\.\.|…)+$/, "").trim();
    return cleaned ? `@${cleaned}…` : "";
  });
  text = text.replace(BROKEN_MENTION_TAIL_RE, "").replace(EMOTION_TAG_RE, "").trim();
  return text || "未命名动态";
}

function renderMentionChipHtml(uin: string, nick: string, interactive: boolean): string {
  const safeNick = escapeHtmlText(nick);
  if (!interactive) {
    return `<span class="dynamic-mention" data-mention-uin="${escapeHtmlText(uin)}"><span class="dynamic-mention-at" aria-hidden="true">@</span>${safeNick}</span>`;
  }
  const href = `https://user.qzone.qq.com/${encodeURIComponent(uin)}`;
  return `<a class="dynamic-mention" href="${href}" target="_blank" rel="noopener noreferrer" data-mention-uin="${escapeHtmlText(uin)}"><span class="dynamic-mention-at" aria-hidden="true">@</span>${safeNick}</a>`;
}

/**
 * 将动态标题渲染为安全的 HTML：
 * - 完整的 @{uin,nick} 渲染为精致的 .dynamic-mention 胶囊
 * - 被截断的 @{uin,nick:弹... 自动从 fallbackContent 反查补全完整昵称
 * - interactive=false 用于已经包在 <a> 里的列表卡片标题（避免嵌套 <a>）
 */
export function formatDynamicTitleHtml(
  rawTitle: string,
  fallbackContent = "",
  interactive = true
): string {
  const source = String(rawTitle ?? "").trim();
  if (!source) return "未命名动态";
  const mentionMap = buildMentionMap(fallbackContent);
  const tokens: string[] = [];

  const pushToken = (html: string) => {
    const key = `\u0000DM${tokens.length}\u0000`;
    tokens.push(html);
    return key;
  };

  let text = source.replace(COMPLETE_MENTION_RE, (_m, uin, nick) =>
    pushToken(renderMentionChipHtml(uin, String(nick).trim(), interactive))
  );
  text = text.replace(TRUNCATED_MENTION_RE, (_m, uin, partialNick) => {
    const fullNick = mentionMap.get(uin);
    if (fullNick) {
      return pushToken(renderMentionChipHtml(uin, fullNick, interactive));
    }
    const cleaned = String(partialNick || "").replace(/(?:\.\.\.|…)+$/, "").trim();
    if (!cleaned) return "";
    return pushToken(renderMentionChipHtml(uin, `${cleaned}…`, interactive));
  });
  text = text.replace(BROKEN_MENTION_TAIL_RE, "");

  let escaped = escapeHtmlText(text);
  escaped = escaped.replace(/\u0000DM(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] || "");
  return escaped;
}
