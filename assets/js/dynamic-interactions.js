// @ts-check

(function () {
    if (window.__dynamicInteractionsInited) return;
    window.__dynamicInteractionsInited = true;

    const DB_ROOT = 'dynamic_posts';
    const DEVICE_ID_KEY = 'dynamic_device_id';
    const NICKNAME_KEY = 'dynamic_comment_nickname';
    const BOOKMARKS_KEY = 'quark_dynamic_bookmarks';

    const REACTION_LIST = [
        { key: 'heart', emoji: '❤️', label: '喜欢' },
        { key: 'haha', emoji: '😂', label: '乐了' },
        { key: 'fire', emoji: '🔥', label: '震撼' },
        { key: 'party', emoji: '🎉', label: '祝贺' }
    ];

    /** @type {any} */
    let rootRef = null;
    let bootPromise = null;
    let latestStatsMap = {};
    /** @type {Map<string, () => void>} */
    const cardListenerCleanupMap = new Map();
    /** @type {(() => void) | null} */
    let activeDetailCleanup = null;

    function getFirebaseHelper() {
        if (!window.QuarkFirebaseReady) {
            throw new Error('Firebase就绪模块未加载');
        }
        return window.QuarkFirebaseReady;
    }

    function waitFor(checker, timeout = 15000, interval = 120) {
        return new Promise((resolve, reject) => {
            const started = Date.now();
            const timer = window.setInterval(() => {
                try {
                    const result = checker();
                    if (result) {
                        window.clearInterval(timer);
                        resolve(result);
                        return;
                    }
                } catch {
                    // ignore checker errors while waiting
                }
                if (Date.now() - started > timeout) {
                    window.clearInterval(timer);
                    reject(new Error('等待资源超时'));
                }
            }, interval);
        });
    }

    async function waitForAppCheck() {
        return Promise.resolve();
    }

    function getDeviceId() {
        let id = localStorage.getItem(DEVICE_ID_KEY);
        if (id) return id;
        id = `u_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
        localStorage.setItem(DEVICE_ID_KEY, id);
        return id;
    }

    function readBookmarks() {
        try {
            const raw = JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || '[]');
            return Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
        } catch {
            return [];
        }
    }

    function writeBookmarks(list) {
        try {
            localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(list));
        } catch {
            // ignore storage errors
        }
        try {
            window.dispatchEvent(new CustomEvent('quark-dynamic-bookmarks-changed', { detail: { ids: list } }));
        } catch {
            // ignore
        }
    }

    function isBookmarked(id) {
        if (!id) return false;
        return readBookmarks().includes(String(id));
    }

    function toggleBookmark(id) {
        const key = String(id || '');
        if (!key) return false;
        const list = readBookmarks();
        const idx = list.indexOf(key);
        let nextState = false;
        if (idx >= 0) {
            list.splice(idx, 1);
            nextState = false;
        } else {
            list.unshift(key);
            nextState = true;
        }
        writeBookmarks(list);
        return nextState;
    }

    function escapeHtml(text) {
        return String(text ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatTime(ts) {
        const shared = window.CommentRenderShared;
        if (shared && typeof shared.formatTime === 'function') {
            return shared.formatTime(ts);
        }
        if (!ts) return '刚刚';
        const d = new Date(Number(ts));
        if (Number.isNaN(d.getTime())) return '刚刚';
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return `${y}-${m}-${day} ${hh}:${mm}`;
    }

    function renderCommentText(text) {
        const shared = window.CommentRenderShared;
        if (shared && typeof shared.renderMarkdown === 'function') {
            return shared.renderMarkdown(text, false);
        }
        return escapeHtml(text || '').replace(/\n/g, '<br>');
    }

    function renderAvatar(info) {
        const name = (info.nickname || info.login || '访客').trim();
        const shared = window.CommentShared;
        const spaceUrl = shared && typeof shared.getUserSpaceUrl === 'function'
            ? shared.getUserSpaceUrl(info.login || '', info.loginType || '')
            : '';
        let avatarHtml = '';
        if (info.avatarType === 'image' && info.avatarUrl) {
            avatarHtml = `<span class="dynamic-comment-avatar has-image" style="background-image:url('${escapeHtml(info.avatarUrl)}')"></span>`;
        } else {
            const color = info.avatarColor || '#4a6cf7';
            const letter = escapeHtml(name.slice(0, 1).toUpperCase());
            avatarHtml = `<span class="dynamic-comment-avatar" style="background:${escapeHtml(color)}">${letter}</span>`;
        }
        if (spaceUrl) {
            return `<a class="user-avatar-link" href="${escapeHtml(spaceUrl)}">${avatarHtml}</a>`;
        }
        return avatarHtml;
    }

    function getLoginProfile() {
        const shared = window.CommentShared;
        if (shared && typeof shared.getLoginProfile === 'function') {
            return shared.getLoginProfile();
        }
        const profile = window.QuarkUserProfile && typeof window.QuarkUserProfile.getProfile === 'function'
            ? window.QuarkUserProfile.getProfile()
            : null;
        let login = profile && profile.login ? profile.login : '';
        let loginType = profile && profile.loginType ? profile.loginType : '';
        if (!login) {
            const raw = localStorage.getItem('github_user');
            if (raw) {
                try {
                    const data = JSON.parse(raw);
                    login = data.login || '';
                    loginType = login ? 'github' : '';
                } catch {
                    login = '';
                }
            }
        }
        if (!login) {
            const raw = localStorage.getItem('qb_user');
            if (raw) {
                try {
                    const data = JSON.parse(raw);
                    login = data.login || data.username || '';
                    loginType = login ? 'local' : '';
                } catch {
                    login = '';
                }
            }
        }
        const isLoggedUser = Boolean(login) && Boolean(localStorage.getItem('github_code') || localStorage.getItem('github_user') || localStorage.getItem('qb_user'));
        return {
            nickname: (profile && profile.nickname) ? profile.nickname : '',
            login,
            loginType,
            isLoggedUser,
            avatarUrl: profile && profile.avatarUrl ? profile.avatarUrl : (localStorage.getItem('userAvatarUrl') || ''),
            avatarColor: profile && profile.avatarColor ? profile.avatarColor : (localStorage.getItem('userColor') || '#4a6cf7'),
            avatarType: profile && profile.avatarType ? profile.avatarType : (localStorage.getItem('avatarType') || 'color'),
            uid: window.QuarkUserProfile && typeof window.QuarkUserProfile.getUid === 'function'
                ? window.QuarkUserProfile.getUid()
                : ''
        };
    }

    function renderDisplayName(nickname, login, loginType, uid) {
        const shared = window.CommentShared;
        if (shared && typeof shared.renderDisplayName === 'function') {
            return shared.renderDisplayName(nickname || '', login || '', loginType || '', uid || '');
        }
        const base = nickname || login || '访客';
        if (login) {
            const icon = loginType === 'local'
                ? `<span class="login-icon"><img src="/assets/img/logo_blue.png" alt="qb"></span>`
                : `<i class="fab fa-github login-icon"></i>`;
            return `${escapeHtml(base)}<span class="login-badge">${icon}@${escapeHtml(login)}</span>`;
        }
        if (uid) {
            const suffix = String(uid).slice(-4);
            return `${escapeHtml(base)}<span class="login-badge guest-badge">@访客${escapeHtml(suffix)}</span>`;
        }
        return escapeHtml(base);
    }

    function getLikeCount(likesBy) {
        if (!likesBy || typeof likesBy !== 'object') return 0;
        return Object.keys(likesBy).length;
    }

    function getCommentCount(comments) {
        if (!comments || typeof comments !== 'object') return 0;
        return Object.keys(comments).length;
    }

    function getCommentsSorted(comments) {
        if (!comments || typeof comments !== 'object') return [];
        return Object.keys(comments)
            .map((id) => ({ id, ...comments[id] }))
            .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    }

    function getPreviewComments(comments) {
        return getCommentsSorted(comments)
            .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
            .slice(0, 3);
    }

    function renderCommentPreview(comment) {
        return `
            <div class="dynamic-preview-comment">
                <div class="dynamic-preview-comment-meta">
                    <strong>${renderDisplayName(comment.nickname, comment.login, comment.loginType, comment.uid)}</strong>
                    <span>${escapeHtml(formatTime(comment.timestamp))}</span>
                </div>
                <div class="dynamic-preview-comment-text">${renderCommentText(comment.text || '')}</div>
            </div>
        `;
    }

    function renderCommentPreviewList(card, previewComments) {
        if (!(card instanceof HTMLElement)) return;
        const previewEl = card.querySelector('[data-dynamic-comment-preview]');
        if (!(previewEl instanceof HTMLElement)) return;
        if (!Array.isArray(previewComments) || previewComments.length === 0) {
            previewEl.innerHTML = '<div class="dynamic-preview-empty">暂无评论，欢迎来抢沙发。</div>';
            return;
        }
        previewEl.innerHTML = previewComments.map((comment) => renderCommentPreview(comment)).join('');
    }

    /**
     * @returns {Promise<any>}
     */
    async function getRootRef() {
        if (rootRef) return rootRef;
        if (bootPromise) {
            await bootPromise;
            return rootRef;
        }

        bootPromise = (async () => {
            const db = await getFirebaseHelper().ensureDatabase({
                scriptId: 'dynamic-firebase-config-loader',
                timeout: 20000
            });
            await waitFor(() => window.firebase && window.firebase.database, 15000).catch(() => null);
            await waitForAppCheck();
            rootRef = db.ref(DB_ROOT);
        })();

        await bootPromise;
        return rootRef;
    }

    function bindCardNavigate() {
        document.querySelectorAll('[data-dynamic-id][data-dynamic-link]').forEach((card) => {
            if (!(card instanceof HTMLElement) || card.dataset.linkBound === '1') return;
            card.dataset.linkBound = '1';
            card.style.cursor = 'pointer';
            card.addEventListener('click', (event) => {
                const target = event.target;
                if (target instanceof Element && target.closest('a,button,input,textarea,select,label')) return;
                const link = card.dataset.dynamicLink;
                if (link) window.location.href = link;
            });
        });
    }

    function syncBookmarkButtons() {
        const saved = new Set(readBookmarks());
        document.querySelectorAll('[data-dynamic-bookmark-btn]').forEach((btn) => {
            if (!(btn instanceof HTMLButtonElement)) return;
            const host = btn.closest('[data-dynamic-id]');
            const id = btn.dataset.dynamicBookmarkId || (host instanceof HTMLElement ? host.dataset.dynamicId : '') || '';
            if (!id) return;
            const active = saved.has(id);
            btn.setAttribute('aria-pressed', String(active));
            const label = btn.querySelector('[data-bookmark-label]');
            if (label) label.textContent = active ? '已收藏' : '收藏';
        });
    }

    function bindBookmarkButtons() {
        document.querySelectorAll('[data-dynamic-bookmark-btn]').forEach((btn) => {
            if (!(btn instanceof HTMLButtonElement) || btn.dataset.bookmarkBound === '1') return;
            btn.dataset.bookmarkBound = '1';
            btn.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                const host = btn.closest('[data-dynamic-id]');
                const id = btn.dataset.dynamicBookmarkId || (host instanceof HTMLElement ? host.dataset.dynamicId : '') || '';
                if (!id) return;
                toggleBookmark(id);
                syncBookmarkButtons();
            });
        });
        syncBookmarkButtons();
    }

    function refreshCardStats() {
        bindCardNavigate();
        bindBookmarkButtons();
        document.querySelectorAll('[data-dynamic-id]').forEach((card) => {
            if (!(card instanceof HTMLElement)) return;
            const id = card.dataset.dynamicId || '';
            const stats = latestStatsMap[id] || { likes: 0, comments: 0, liked: false, previewComments: [] };
            const likeEl = card.querySelector('[data-dynamic-like-count]');
            const commentEl = card.querySelector('[data-dynamic-comment-count]');
            if (likeEl) likeEl.textContent = String(stats.likes);
            if (commentEl) commentEl.textContent = String(stats.comments);
            const likeBtn = card.querySelector('[data-dynamic-like-btn]');
            if (likeBtn instanceof HTMLElement) {
                likeBtn.setAttribute('aria-pressed', String(stats.liked));
            }
            renderCommentPreviewList(card, stats.previewComments);
        });
    }

    function collectDynamicIds() {
        const ids = new Set();
        document.querySelectorAll('[data-dynamic-id]').forEach((card) => {
            if (!(card instanceof HTMLElement)) return;
            const id = card.dataset.dynamicId || '';
            if (id) ids.add(id);
        });
        return ids;
    }

    function syncCardListeners() {
        const ids = collectDynamicIds();
        if (!ids.size) return;

        void getRootRef().then((dbRef) => {
            ids.forEach((id) => {
                if (cardListenerCleanupMap.has(id)) return;
                const ref = dbRef.child(id);
                const onValue = (snapshot) => {
                    const item = snapshot.val() || {};
                    latestStatsMap[id] = {
                        likes: getLikeCount(item.likesBy),
                        comments: getCommentCount(item.comments),
                        liked: Boolean(item.likesBy && item.likesBy[getDeviceId()]),
                        previewComments: getPreviewComments(item.comments)
                    };
                    refreshCardStats();
                };
                ref.on('value', onValue);
                cardListenerCleanupMap.set(id, () => ref.off('value', onValue));
            });

            Array.from(cardListenerCleanupMap.keys()).forEach((id) => {
                if (ids.has(id)) return;
                const cleanup = cardListenerCleanupMap.get(id);
                if (cleanup) cleanup();
                cardListenerCleanupMap.delete(id);
                delete latestStatsMap[id];
            });
        }).catch((error) => {
            console.error('动态计数监听失败:', error);
        });
    }

    function bindListCardLikeButtons() {
        document.querySelectorAll('[data-dynamic-id] [data-dynamic-like-btn]').forEach((btn) => {
            if (!(btn instanceof HTMLButtonElement) || btn.dataset.likeBound === '1') return;
            const card = btn.closest('[data-dynamic-id]');
            if (!(card instanceof HTMLElement)) return;
            if (card.classList.contains('dynamic-detail-card')) return;
            const dynamicId = card.dataset.dynamicId || '';
            if (!dynamicId) return;

            btn.dataset.likeBound = '1';
            btn.addEventListener('click', async (event) => {
                event.preventDefault();
                event.stopPropagation();
                try {
                    const dbRef = await getRootRef();
                    const uid = getDeviceId();
                    await dbRef.child(dynamicId).child('likesBy').transaction((likesBy) => {
                        const next = likesBy || {};
                        if (next[uid]) {
                            delete next[uid];
                        } else {
                            next[uid] = true;
                        }
                        return next;
                    });
                } catch (error) {
                    console.error('动态点赞失败:', error);
                }
            });
        });
    }

    function bindListAndHomeCounts() {
        if (document.querySelector('[data-dynamic-comments-panel]')) {
            return;
        }

        refreshCardStats();
        if (document.querySelector('[data-dynamic-id]')) {
            syncCardListeners();
            bindListCardLikeButtons();
        }

        const observedContainers = [
            document.getElementById('dynamic-entries'),
            document.getElementById('dynamic-content')
        ].filter((el) => el instanceof HTMLElement);

        if (!observedContainers.length) return;

        let rafId = 0;
        const observer = new MutationObserver(() => {
            if (rafId) return;
            rafId = window.requestAnimationFrame(() => {
                rafId = 0;
                if (!document.querySelector('[data-dynamic-id]')) return;
                refreshCardStats();
                syncCardListeners();
                bindListCardLikeButtons();
            });
        });
        observedContainers.forEach((container) => {
            observer.observe(container, { childList: true });
        });

        window.addEventListener('firebase-config-loaded', () => {
            refreshCardStats();
            syncCardListeners();
            bindListCardLikeButtons();
        });
    }

    function bindDetailInteractions() {
        if (activeDetailCleanup) {
            activeDetailCleanup();
            activeDetailCleanup = null;
        }

        const panel = document.querySelector('[data-dynamic-comments-panel]');
        if (!(panel instanceof HTMLElement)) return;

        const host = document.querySelector('.dynamic-detail-card[data-dynamic-id]') || document.querySelector('[data-dynamic-id]');
        if (!(host instanceof HTMLElement)) return;
        const dynamicId = host.dataset.dynamicId || '';
        if (!dynamicId) return;

        const likeBtn = host.querySelector('[data-dynamic-like-btn]');
        const likeCountEl = host.querySelector('[data-dynamic-like-count]');
        const commentCountEl = host.querySelector('[data-dynamic-comment-count]');
        const reactionsBar = host.querySelector('[data-dynamic-reactions]');
        const shareBtn = host.querySelector('[data-dynamic-share-btn]');
        const nicknameInput = panel.querySelector('[data-dynamic-comment-nickname]');
        const guestIdentityEl = panel.querySelector('[data-dynamic-guest-identity]');
        const loggedIdentityEl = panel.querySelector('[data-dynamic-logged-identity]');
        const guestAvatarEl = panel.querySelector('[data-dynamic-identity-avatar]');
        const textInput = panel.querySelector('[data-dynamic-comment-text]');
        const charCountEl = panel.querySelector('[data-dynamic-char-count]');
        const totalCommentsEl = panel.querySelector('[data-dynamic-comments-total]');
        const submitBtn = panel.querySelector('[data-dynamic-comment-submit]');
        const listEl = panel.querySelector('[data-dynamic-comment-list]');
        const replyStateEl = panel.querySelector('[data-dynamic-reply-state]');
        const paginationEl = panel.querySelector('[data-dynamic-comment-pagination]');

        const deviceId = getDeviceId();
        const COMMENT_PAGE_SIZE = 8;
        const COMMENT_COOLDOWN_MS = 10000;
        const ACTION_COOLDOWN_MS = 500;
        let currentPage = 1;
        let replyToCommentId = '';
        let replyToNickname = '';
        let latestComments = [];
        let postRef = null;
        let postOnValue = null;

        bindBookmarkButtons();

        // Share link button
        if (shareBtn instanceof HTMLButtonElement && shareBtn.dataset.shareBound !== '1') {
            shareBtn.dataset.shareBound = '1';
            shareBtn.addEventListener('click', async () => {
                const url = window.location.href;
                const titleText = document.title || '夸克博客动态';
                const labelEl = shareBtn.querySelector('[data-share-label]');
                try {
                    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                        await navigator.clipboard.writeText(url);
                        if (labelEl) {
                            const prev = labelEl.textContent;
                            labelEl.textContent = '已复制链接';
                            shareBtn.classList.add('is-copied');
                            window.setTimeout(() => {
                                labelEl.textContent = prev || '分享';
                                shareBtn.classList.remove('is-copied');
                            }, 1800);
                        }
                        return;
                    }
                } catch {
                    // fallback below
                }
                if (navigator.share) {
                    try {
                        await navigator.share({ title: titleText, url });
                    } catch {
                        // user cancelled
                    }
                }
            });
        }

        function getAccountState() {
            const profile = getLoginProfile();
            const isLogged = Boolean(profile.login) && Boolean(
                localStorage.getItem('github_code') || localStorage.getItem('github_user') || localStorage.getItem('qb_user')
            );
            const currentUid = isLogged
                ? (profile.uid || (window.QuarkUserProfile && typeof window.QuarkUserProfile.getUid === 'function' ? window.QuarkUserProfile.getUid() : ''))
                : (window.CommentShared && typeof window.CommentShared.getGuestUid === 'function' ? window.CommentShared.getGuestUid() : '');
            return { profile, isLogged, currentUid };
        }

        function updateGuestAvatarPreview() {
            if (!(guestAvatarEl instanceof HTMLElement)) return;
            const name = (nicknameInput instanceof HTMLInputElement ? nicknameInput.value.trim() : '') || '访';
            const profile = getLoginProfile();
            guestAvatarEl.style.background = profile.avatarColor || '#4a6cf7';
            guestAvatarEl.textContent = name.slice(0, 1).toUpperCase();
        }

        function renderIdentityBar() {
            const { profile, isLogged } = getAccountState();
            if (isLogged && loggedIdentityEl instanceof HTMLElement && guestIdentityEl instanceof HTMLElement) {
                guestIdentityEl.hidden = true;
                loggedIdentityEl.hidden = false;
                const shared = window.CommentShared;
                const spaceUrl = shared && typeof shared.getUserSpaceUrl === 'function'
                    ? shared.getUserSpaceUrl(profile.login, profile.loginType)
                    : '';
                const avatarHtml = renderAvatar(profile);
                const displayNameHtml = renderDisplayName(profile.nickname || profile.login, profile.login, profile.loginType, profile.uid);
                loggedIdentityEl.innerHTML = `
                    <div class="dynamic-logged-user">
                        ${avatarHtml}
                        <div class="dynamic-logged-meta">
                            <div class="dynamic-logged-name">${displayNameHtml}</div>
                            <span class="dynamic-logged-tip">使用站内账号身份发表评论</span>
                        </div>
                    </div>
                    <div class="dynamic-logged-links">
                        ${spaceUrl ? `<a class="dynamic-identity-link" href="${escapeHtml(spaceUrl)}">个人空间</a>` : ''}
                        <a class="dynamic-identity-link" href="/a/account/">账号设置</a>
                    </div>
                `;
            } else if (guestIdentityEl instanceof HTMLElement && loggedIdentityEl instanceof HTMLElement) {
                guestIdentityEl.hidden = false;
                loggedIdentityEl.hidden = true;
                if (nicknameInput instanceof HTMLInputElement) {
                    nicknameInput.removeAttribute('disabled');
                    if (!nicknameInput.value) {
                        nicknameInput.value = profile.nickname || (localStorage.getItem(NICKNAME_KEY) || '');
                    }
                }
                updateGuestAvatarPreview();
            }
        }

        if (nicknameInput instanceof HTMLInputElement) {
            nicknameInput.addEventListener('input', updateGuestAvatarPreview);
        }

        renderIdentityBar();
        const onUserUpdated = () => {
            renderIdentityBar();
            if (latestComments.length) renderCommentList(latestComments);
        };
        window.addEventListener('quark-user-updated', onUserUpdated);

        if (window.CommentShared && typeof window.CommentShared.loadBadges === 'function') {
            void window.CommentShared.loadBadges().then(() => {
                renderIdentityBar();
                if (latestComments.length) renderCommentList(latestComments);
            });
        }

        // Character counter & quick emoji insert
        function updateCharCount() {
            if (charCountEl instanceof HTMLElement && textInput instanceof HTMLTextAreaElement) {
                const len = textInput.value.length;
                charCountEl.textContent = `${len} / 600`;
                charCountEl.classList.toggle('is-near-limit', len >= 540);
            }
        }
        if (textInput instanceof HTMLTextAreaElement) {
            textInput.addEventListener('input', updateCharCount);
            updateCharCount();
        }

        panel.querySelectorAll('[data-insert-emoji]').forEach((btn) => {
            if (!(btn instanceof HTMLButtonElement) || btn.dataset.emojiBound === '1') return;
            btn.dataset.emojiBound = '1';
            btn.addEventListener('click', () => {
                if (!(textInput instanceof HTMLTextAreaElement)) return;
                const emoji = btn.dataset.insertEmoji || '';
                if (!emoji) return;
                const start = textInput.selectionStart ?? textInput.value.length;
                const end = textInput.selectionEnd ?? textInput.value.length;
                const next = textInput.value.slice(0, start) + emoji + textInput.value.slice(end);
                if (next.length > 600) return;
                textInput.value = next;
                const cursor = start + emoji.length;
                textInput.focus();
                textInput.setSelectionRange(cursor, cursor);
                updateCharCount();
            });
        });

        const setCommentsLoading = (message, isError = false) => {
            if (listEl instanceof HTMLElement) {
                listEl.innerHTML = `<div class="dynamic-comment-empty">${escapeHtml(message)}</div>`;
            }
            if (paginationEl instanceof HTMLElement) {
                paginationEl.innerHTML = '';
            }
            if (submitBtn instanceof HTMLButtonElement) {
                submitBtn.disabled = true;
                submitBtn.textContent = isError ? '评论不可用' : '连接中...';
            }
        };

        const setCommentsReady = () => {
            if (submitBtn instanceof HTMLButtonElement) {
                submitBtn.disabled = false;
                submitBtn.textContent = '发布评论';
            }
        };

        setCommentsLoading('评论服务连接中，请稍候...');

        function cooldownKey(suffix) {
            return `dynamic_${suffix}_${dynamicId}_${deviceId}`;
        }

        function passCooldown(key, ms) {
            const now = Date.now();
            const last = Number(localStorage.getItem(key) || 0);
            if (now - last < ms) {
                return false;
            }
            localStorage.setItem(key, String(now));
            return true;
        }

        function setReplyState() {
            if (!(replyStateEl instanceof HTMLElement)) return;
            if (!replyToCommentId) {
                replyStateEl.innerHTML = '';
                replyStateEl.hidden = true;
                return;
            }
            replyStateEl.hidden = false;
            replyStateEl.innerHTML = `正在回复 <strong>${escapeHtml(replyToNickname || '该评论')}</strong>`;
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.textContent = '取消回复';
            cancel.addEventListener('click', () => {
                replyToCommentId = '';
                replyToNickname = '';
                setReplyState();
            });
            replyStateEl.appendChild(cancel);
        }
        setReplyState();

        function renderReactions(reactionsData) {
            if (!(reactionsBar instanceof HTMLElement)) return;
            const raw = reactionsData && typeof reactionsData === 'object' ? reactionsData : {};
            reactionsBar.innerHTML = REACTION_LIST.map((item) => {
                const bucket = raw[item.key] && typeof raw[item.key] === 'object' ? raw[item.key] : {};
                const count = Object.keys(bucket).length;
                const active = Boolean(bucket[deviceId]);
                return `<button type="button" class="dynamic-reaction-btn${active ? ' is-active' : ''}" data-reaction-key="${item.key}" aria-pressed="${active}" title="${item.label}">
                    <span class="dynamic-reaction-emoji" aria-hidden="true">${item.emoji}</span>
                    ${count > 0 ? `<span class="dynamic-reaction-count">${count}</span>` : `<span class="dynamic-reaction-label">${item.label}</span>`}
                </button>`;
            }).join('');
        }

        function canDeleteEntry(entry) {
            const { currentUid } = getAccountState();
            if (entry.deviceId && entry.deviceId === deviceId) return true;
            if (currentUid && entry.uid && entry.uid === currentUid) return true;
            return false;
        }

        function getReplyLikeCount(reply) {
            return getLikeCount(reply.likesBy);
        }

        function getRepliesSorted(replies) {
            if (!replies || typeof replies !== 'object') return [];
            return Object.keys(replies)
                .map((id) => ({ id, ...replies[id] }))
                .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
        }

        function renderPagination(total) {
            if (!(paginationEl instanceof HTMLElement)) return;
            const totalPages = Math.max(1, Math.ceil(total / COMMENT_PAGE_SIZE));
            currentPage = Math.min(Math.max(1, currentPage), totalPages);
            if (totalPages <= 1) {
                paginationEl.innerHTML = '';
                return;
            }
            paginationEl.innerHTML = `
                <button class="dynamic-page-btn" data-page-action="prev" ${currentPage === 1 ? 'disabled' : ''}>上一页</button>
                <span class="dynamic-page-info">第 ${currentPage} / ${totalPages} 页</span>
                <button class="dynamic-page-btn" data-page-action="next" ${currentPage === totalPages ? 'disabled' : ''}>下一页</button>
            `;
        }

        function renderCommentList(comments) {
            if (!(listEl instanceof HTMLElement)) return;
            latestComments = comments;
            if (totalCommentsEl instanceof HTMLElement) {
                totalCommentsEl.textContent = comments.length ? `(${comments.length})` : '';
            }
            renderPagination(comments.length);

            if (!comments.length) {
                listEl.innerHTML = '<div class="dynamic-comment-empty">还没有评论，欢迎第一条留言。</div>';
                return;
            }

            const totalPages = Math.max(1, Math.ceil(comments.length / COMMENT_PAGE_SIZE));
            currentPage = Math.min(Math.max(1, currentPage), totalPages);
            const start = (currentPage - 1) * COMMENT_PAGE_SIZE;
            const pageItems = comments.slice(start, start + COMMENT_PAGE_SIZE);

            listEl.innerHTML = pageItems.map((comment) => {
                const commentLikeCount = getLikeCount(comment.likesBy);
                const commentLiked = !!(comment.likesBy && comment.likesBy[deviceId]);
                const replies = getRepliesSorted(comment.replies);
                const commentAvatar = renderAvatar(comment);
                const deletable = canDeleteEntry(comment);
                return `
                    <div class="dynamic-comment-item" data-comment-id="${escapeHtml(comment.id)}">
                        <div class="dynamic-comment-head">
                            <div class="dynamic-comment-user">
                                ${commentAvatar}
                                <div class="dynamic-comment-meta">
                                    <strong>${renderDisplayName(comment.nickname, comment.login, comment.loginType, comment.uid)}</strong>
                                    <span class="dynamic-comment-time">${escapeHtml(formatTime(comment.timestamp))}</span>
                                </div>
                            </div>
                        </div>
                        <div class="dynamic-comment-text">${renderCommentText(comment.text || '')}</div>
                        <div class="dynamic-comment-actions">
                            <button type="button" class="dynamic-comment-btn" data-action="reply">回复</button>
                            <button type="button" class="dynamic-comment-btn${commentLiked ? ' is-liked' : ''}" data-action="like-comment">
                                ${commentLiked ? '已赞' : '点赞'}${commentLikeCount ? ` · ${commentLikeCount}` : ''}
                            </button>
                            ${deletable ? '<button type="button" class="dynamic-comment-btn dynamic-comment-btn--danger" data-action="delete-comment">删除</button>' : ''}
                        </div>
                        ${replies.length ? `
                            <div class="dynamic-reply-list">
                                ${replies.map((reply) => {
                                    const replyLikeCount = getReplyLikeCount(reply);
                                    const replyLiked = !!(reply.likesBy && reply.likesBy[deviceId]);
                                    const replyAvatar = renderAvatar(reply);
                                    const replyDeletable = canDeleteEntry(reply);
                                    return `
                                        <div class="dynamic-reply-item" data-reply-id="${escapeHtml(reply.id)}">
                                            <div class="dynamic-comment-head">
                                                <div class="dynamic-comment-user">
                                                    ${replyAvatar}
                                                    <div class="dynamic-comment-meta">
                                                        <strong>${renderDisplayName(reply.nickname, reply.login, reply.loginType, reply.uid)}</strong>
                                                        <span class="dynamic-comment-time">${escapeHtml(formatTime(reply.timestamp))}</span>
                                                    </div>
                                                </div>
                                            </div>
                                            <div class="dynamic-comment-text">${renderCommentText(reply.text || '')}</div>
                                            <div class="dynamic-comment-actions">
                                                <button type="button" class="dynamic-comment-btn${replyLiked ? ' is-liked' : ''}" data-action="like-reply">
                                                    ${replyLiked ? '已赞' : '点赞'}${replyLikeCount ? ` · ${replyLikeCount}` : ''}
                                                </button>
                                                ${replyDeletable ? '<button type="button" class="dynamic-comment-btn dynamic-comment-btn--danger" data-action="delete-reply">删除</button>' : ''}
                                            </div>
                                        </div>
                                    `;
                                }).join('')}
                            </div>
                        ` : ''}
                    </div>
                `;
            }).join('');
        }

        async function handleSubmitComment() {
            if (!(textInput instanceof HTMLTextAreaElement) || !(submitBtn instanceof HTMLButtonElement) || !postRef) return;
            if (!passCooldown(cooldownKey('comment_cd'), COMMENT_COOLDOWN_MS)) {
                if (window.QuarkDialog) await window.QuarkDialog.alert('评论过于频繁，请稍后再试', submitBtn);
                return;
            }
            const text = textInput.value.trim();
            if (!text) {
                if (window.QuarkDialog) await window.QuarkDialog.alert('评论内容不能为空', submitBtn);
                return;
            }
            const { profile, isLogged, currentUid } = getAccountState();
            const nickname = isLogged
                ? (profile.nickname || profile.login || '访客')
                : (nicknameInput instanceof HTMLInputElement ? (nicknameInput.value.trim() || '访客') : '访客');
            if (!isLogged) localStorage.setItem(NICKNAME_KEY, nickname);

            const payload = {
                nickname,
                login: isLogged ? (profile.login || '') : '',
                loginType: isLogged ? (profile.loginType || '') : '',
                uid: currentUid,
                deviceId,
                avatarType: profile.avatarType || 'color',
                avatarColor: profile.avatarColor || '#4a6cf7',
                avatarUrl: profile.avatarUrl || '',
                text,
                timestamp: Date.now(),
                likesBy: {}
            };

            textInput.value = '';
            updateCharCount();

            if (replyToCommentId) {
                const targetReplyId = replyToCommentId;
                replyToCommentId = '';
                replyToNickname = '';
                setReplyState();
                await postRef.child('comments').child(targetReplyId).child('replies').push(payload);
            } else {
                await postRef.child('comments').push(payload);
            }
        }

        void getRootRef().then((dbRef) => {
            postRef = dbRef.child(dynamicId);
            setCommentsReady();
            const applySnapshot = (snapshot) => {
                const data = snapshot.val() || {};
                const likesBy = data.likesBy || {};
                const comments = getCommentsSorted(data.comments).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
                const liked = !!likesBy[deviceId];
                const likeCount = getLikeCount(likesBy);

                if (likeCountEl) likeCountEl.textContent = String(likeCount);
                if (commentCountEl) commentCountEl.textContent = String(comments.length);
                if (likeBtn instanceof HTMLElement) {
                    likeBtn.setAttribute('aria-pressed', String(liked));
                }

                renderReactions(data.reactions);
                renderCommentList(comments);
            };

            postOnValue = applySnapshot;
            postRef.on('value', postOnValue);

            if (likeBtn instanceof HTMLElement && likeBtn.dataset.detailLikeBound !== '1') {
                likeBtn.dataset.detailLikeBound = '1';
                likeBtn.addEventListener('click', async () => {
                    if (!passCooldown(cooldownKey('post_like_cd'), ACTION_COOLDOWN_MS)) return;
                    await postRef.child('likesBy').transaction((likesBy) => {
                        const next = likesBy || {};
                        if (next[deviceId]) {
                            delete next[deviceId];
                        } else {
                            next[deviceId] = true;
                        }
                        return next;
                    });
                });
            }

            if (reactionsBar instanceof HTMLElement && reactionsBar.dataset.reactionsBound !== '1') {
                reactionsBar.dataset.reactionsBound = '1';
                reactionsBar.addEventListener('click', async (event) => {
                    const target = event.target;
                    if (!(target instanceof Element)) return;
                    const btn = target.closest('[data-reaction-key]');
                    if (!(btn instanceof HTMLButtonElement)) return;
                    const key = btn.dataset.reactionKey || '';
                    if (!key || !passCooldown(cooldownKey(`react_${key}`), ACTION_COOLDOWN_MS)) return;
                    await postRef.child('reactions').child(key).transaction((bucket) => {
                        const next = bucket || {};
                        if (next[deviceId]) {
                            delete next[deviceId];
                        } else {
                            next[deviceId] = true;
                        }
                        return next;
                    });
                });
            }

            if (submitBtn instanceof HTMLElement && submitBtn.dataset.submitBound !== '1') {
                submitBtn.dataset.submitBound = '1';
                submitBtn.addEventListener('click', () => {
                    void handleSubmitComment();
                });
            }

            if (textInput instanceof HTMLTextAreaElement && textInput.dataset.hotkeyBound !== '1') {
                textInput.dataset.hotkeyBound = '1';
                textInput.addEventListener('keydown', (event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                        event.preventDefault();
                        void handleSubmitComment();
                    }
                });
            }

            if (listEl instanceof HTMLElement && listEl.dataset.listBound !== '1') {
                listEl.dataset.listBound = '1';
                listEl.addEventListener('click', async (event) => {
                    const target = event.target;
                    if (!(target instanceof HTMLElement)) return;
                    const btn = target.closest('[data-action]');
                    if (!(btn instanceof HTMLElement) || !postRef) return;
                    const action = btn.dataset.action || '';
                    const commentEl = btn.closest('[data-comment-id]');
                    if (!(commentEl instanceof HTMLElement)) return;
                    const commentId = commentEl.dataset.commentId || '';
                    if (!commentId) return;

                    if (action === 'reply') {
                        const comment = latestComments.find((item) => item.id === commentId);
                        replyToCommentId = commentId;
                        replyToNickname = comment?.nickname || '该评论';
                        setReplyState();
                        if (textInput instanceof HTMLTextAreaElement) {
                            textInput.focus();
                        }
                        return;
                    }

                    if (action === 'delete-comment') {
                        const ok = window.QuarkDialog
                            ? await window.QuarkDialog.confirm({
                                title: '删除评论',
                                message: '确定要删除这条评论吗？删除后无法恢复。',
                                confirmLabel: '确认删除',
                                cancelLabel: '取消',
                                danger: true
                            }, btn)
                            : window.confirm('确定要删除这条评论吗？');
                        if (!ok) return;
                        await postRef.child('comments').child(commentId).remove();
                        return;
                    }

                    if (action === 'delete-reply') {
                        const replyEl = btn.closest('[data-reply-id]');
                        if (!(replyEl instanceof HTMLElement)) return;
                        const replyId = replyEl.dataset.replyId || '';
                        if (!replyId) return;
                        const ok = window.QuarkDialog
                            ? await window.QuarkDialog.confirm({
                                title: '删除回复',
                                message: '确定要删除这条回复吗？',
                                confirmLabel: '确认删除',
                                cancelLabel: '取消',
                                danger: true
                            }, btn)
                            : window.confirm('确定要删除这条回复吗？');
                        if (!ok) return;
                        await postRef.child('comments').child(commentId).child('replies').child(replyId).remove();
                        return;
                    }

                    if (!passCooldown(cooldownKey('comment_like_cd'), ACTION_COOLDOWN_MS)) return;

                    if (action === 'like-comment') {
                        await postRef.child('comments').child(commentId).child('likesBy').transaction((likesBy) => {
                            const next = likesBy || {};
                            if (next[deviceId]) {
                                delete next[deviceId];
                            } else {
                                next[deviceId] = true;
                            }
                            return next;
                        });
                        return;
                    }

                    if (action === 'like-reply') {
                        const replyEl = btn.closest('[data-reply-id]');
                        if (!(replyEl instanceof HTMLElement)) return;
                        const replyId = replyEl.dataset.replyId || '';
                        if (!replyId) return;
                        await postRef
                            .child('comments')
                            .child(commentId)
                            .child('replies')
                            .child(replyId)
                            .child('likesBy')
                            .transaction((likesBy) => {
                                const next = likesBy || {};
                                if (next[deviceId]) {
                                    delete next[deviceId];
                                } else {
                                    next[deviceId] = true;
                                }
                                return next;
                            });
                    }
                });
            }

            if (paginationEl instanceof HTMLElement && paginationEl.dataset.pageBound !== '1') {
                paginationEl.dataset.pageBound = '1';
                paginationEl.addEventListener('click', (event) => {
                    const target = event.target;
                    if (!(target instanceof HTMLElement)) return;
                    const btn = target.closest('[data-page-action]');
                    if (!(btn instanceof HTMLElement)) return;
                    const action = btn.dataset.pageAction || '';
                    const totalPages = Math.max(1, Math.ceil(latestComments.length / COMMENT_PAGE_SIZE));
                    if (action === 'prev') {
                        currentPage = Math.max(1, currentPage - 1);
                    } else if (action === 'next') {
                        currentPage = Math.min(totalPages, currentPage + 1);
                    }
                    renderCommentList(latestComments);
                });
            }
        }).catch((error) => {
            console.error('动态详情交互初始化失败:', error);
            setCommentsLoading('评论服务连接失败，请稍后刷新重试。', true);
        });

        activeDetailCleanup = () => {
            window.removeEventListener('quark-user-updated', onUserUpdated);
            if (postRef && postOnValue) {
                try {
                    postRef.off('value', postOnValue);
                } catch {
                    // ignore
                }
            }
        };
    }

    window.QuarkDynamicInteractions = {
        initDetail: bindDetailInteractions,
        refreshList: () => {
            refreshCardStats();
            syncCardListeners();
            bindListCardLikeButtons();
        },
        bookmarks: {
            list: readBookmarks,
            has: isBookmarked,
            toggle: toggleBookmark
        }
    };

    document.addEventListener('DOMContentLoaded', () => {
        bindListAndHomeCounts();
        bindDetailInteractions();
    });
})();
