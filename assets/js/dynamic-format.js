// @ts-check

(function () {
    if (window.DynamicFormat) return;

    const COMPLETE_MENTION_RE = /@\{uin:(\d+),nick:([^,}]+)(?:,who:\d+)?\}/g;
    const TRUNCATED_MENTION_RE = /@\{uin:(\d+),nick:([^}]*?)(?:\.\.\.|…)?$/g;
    const BROKEN_MENTION_TAIL_RE = /@\{uin:[^}]*$/g;
    const EMOTION_TAG_RE = /\[em\]e\d+\[\/em\]/g;

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * @param {string} source
     * @returns {Map<string, string>}
     */
    function buildMentionMap(source) {
        const map = new Map();
        const text = String(source ?? '');
        COMPLETE_MENTION_RE.lastIndex = 0;
        let match;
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
     * @param {string} uin
     * @param {string} nick
     * @param {boolean} interactive
     */
    function renderMentionChip(uin, nick, interactive) {
        const safeNick = escapeHtml(nick);
        const safeUin = escapeHtml(uin);
        if (!interactive) {
            return `<span class="dynamic-mention" data-mention-uin="${safeUin}"><span class="dynamic-mention-at" aria-hidden="true">@</span>${safeNick}</span>`;
        }
        const href = `https://user.qzone.qq.com/${encodeURIComponent(uin)}`;
        return `<a class="dynamic-mention" href="${href}" target="_blank" rel="noopener noreferrer" data-mention-uin="${safeUin}"><span class="dynamic-mention-at" aria-hidden="true">@</span>${safeNick}</a>`;
    }

    /**
     * Clean plain title (for document.title, search, aria-label)
     * @param {string} rawTitle
     * @param {string} [fallbackContent]
     */
    function formatTitlePlain(rawTitle, fallbackContent) {
        const source = String(rawTitle ?? '').trim();
        if (!source) return '未命名动态';
        const mentionMap = buildMentionMap(fallbackContent || '');
        let text = source.replace(COMPLETE_MENTION_RE, (_m, _uin, nick) => `@${String(nick).trim()}`);
        text = text.replace(TRUNCATED_MENTION_RE, (_m, uin, partialNick) => {
            const fullNick = mentionMap.get(uin);
            if (fullNick) return `@${fullNick}`;
            const cleaned = String(partialNick || '').replace(/(?:\.\.\.|…)+$/, '').trim();
            return cleaned ? `@${cleaned}…` : '';
        });
        text = text.replace(BROKEN_MENTION_TAIL_RE, '').replace(EMOTION_TAG_RE, '').trim();
        return text || '未命名动态';
    }

    /**
     * Render title to safe HTML with styled @mention chips and optional QQ emotion icons.
     * @param {string} rawTitle
     * @param {string} [fallbackContent]
     * @param {{ interactive?: boolean, emotionParser?: any }} [options]
     */
    function formatTitleHtml(rawTitle, fallbackContent, options) {
        const opts = options || {};
        const interactive = opts.interactive !== false;
        const source = String(rawTitle ?? '').trim();
        if (!source) return '未命名动态';

        const mentionMap = buildMentionMap(fallbackContent || '');
        /** @type {string[]} */
        const tokens = [];
        const pushToken = (html) => {
            const key = `\u0000DM${tokens.length}\u0000`;
            tokens.push(html);
            return key;
        };

        let text = source.replace(COMPLETE_MENTION_RE, (_m, uin, nick) =>
            pushToken(renderMentionChip(uin, String(nick).trim(), interactive))
        );
        text = text.replace(TRUNCATED_MENTION_RE, (_m, uin, partialNick) => {
            const fullNick = mentionMap.get(uin);
            if (fullNick) {
                return pushToken(renderMentionChip(uin, fullNick, interactive));
            }
            const cleaned = String(partialNick || '').replace(/(?:\.\.\.|…)+$/, '').trim();
            if (!cleaned) return '';
            return pushToken(renderMentionChip(uin, `${cleaned}…`, interactive));
        });
        text = text.replace(BROKEN_MENTION_TAIL_RE, '');

        let escaped = escapeHtml(text);
        if (opts.emotionParser && typeof opts.emotionParser.parse === 'function') {
            escaped = opts.emotionParser.parse(escaped);
        }
        return escaped.replace(/\u0000DM(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] || '');
    }

    /**
     * Render dynamic markdown content with styled @mention chips and QQ emotions.
     * @param {string} rawContent
     * @param {{ emotionParser?: any }} [options]
     */
    function formatContentHtml(rawContent, options) {
        const opts = options || {};
        const contentText = String(rawContent ?? '');
        if (!contentText.trim()) return '';

        /** @type {string[]} */
        const tokens = [];
        let parsed = contentText.replace(COMPLETE_MENTION_RE, (_m, uin, nick) => {
            const key = `QUARKMENTIONTOKEN${tokens.length}END`;
            tokens.push(renderMentionChip(uin, String(nick).trim(), true));
            return key;
        });

        if (opts.emotionParser && typeof opts.emotionParser.parse === 'function') {
            parsed = opts.emotionParser.parse(parsed);
        }

        let html = '';
        if (window.marked && typeof window.marked.parse === 'function') {
            html = window.marked.parse(parsed, { breaks: true, gfm: true });
        } else {
            html = `<p>${escapeHtml(parsed).replace(/\n/g, '<br>')}</p>`;
        }

        return html.replace(/QUARKMENTIONTOKEN(\d+)END/g, (_m, idx) => tokens[Number(idx)] || '');
    }

    /**
     * Bind click handler on @mention links to stop propagation to parent dynamic card.
     * @param {ParentNode} root
     */
    function bindMentionLinks(root) {
        if (!root) return;
        root.querySelectorAll('a.dynamic-mention, a[href*="user.qzone.qq.com"]').forEach((link) => {
            if (!(link instanceof HTMLAnchorElement) || link.dataset.mentionBound === '1') return;
            link.dataset.mentionBound = '1';
            link.classList.add('dynamic-mention');
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.addEventListener('click', (event) => {
                event.stopPropagation();
            });
        });
    }

    /**
     * Check whether an entry contains any @mention.
     * @param {{ title?: string, content?: string }} entry
     */
    function hasMention(entry) {
        const combined = `${entry?.title || ''}\n${entry?.content || ''}`;
        return /@\{uin:\d+,nick:/.test(combined);
    }

    window.DynamicFormat = {
        escapeHtml,
        buildMentionMap,
        formatTitlePlain,
        formatTitleHtml,
        formatContentHtml,
        bindMentionLinks,
        hasMention
    };
})();
