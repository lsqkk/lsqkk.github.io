// @ts-check

/**
 * @typedef {{ id?: string, text: string, nickname: string, avatar: string, avatarType: 'color' | 'image', timestamp: number, isMarkdown?: boolean, likes?: number, replies?: Record<string, ReplyItem> }} MessageItem
 * @typedef {{ id: string, text: string, nickname: string, avatar: string, avatarType: 'color' | 'image', timestamp: number, isMarkdown?: boolean }} ReplyItem
 */

let firebaseReadyPromise = null;

async function ensureDatabaseReady() {
    if (firebaseReadyPromise) return firebaseReadyPromise;
    if (!window.QuarkFirebaseReady) {
        throw new Error('Firebase就绪模块未加载');
    }
    firebaseReadyPromise = window.QuarkFirebaseReady.ensureDatabase({
        scriptId: 'lyb-firebase-config'
    });
    return firebaseReadyPromise;
}

// 全局变量
const BOARD_NAME = 'lsqkk-lyb';
/** @type {any} */
let messagesRef = null;
let currentPage = 1;
const PAGE_SIZE = 20;
let totalMessages = 0;
let sortMode = 'newest'; // 'newest' | 'oldest' | 'hot'
const ADMIN_TOKEN_KEY = 'lyb_admin_token';
let isAdmin = false;
let openComposer;
/** @type {'color' | 'image'} */
let userAvatarType = 'color';
let userColor = '#4a6cf7';
let userAvatarUrl = '';
let nickname = localStorage.getItem('nickname') || '';
let loginName = '';
let loginType = '';
let isLoggedUser = false;
let identityInstance = null;

// 消息缓存 + 实时监听
/** @type {MessageItem[]} */
let messagesCache = [];
/** @type {((snapshot: any) => void) | null} */
let messagesListener = null;
const categories = new Map([['general', '随手留言'], ['idea', '建议'], ['issue', '问题反馈']]);
const savedMessages = new Set(readDraft('lyb-saved', []));
const replyDrafts = new Map();
const pendingReplies = new Set();
let activeReply = '';
let publishPending = false;
let previewOpen = false;
let boardLoaded = false;
let selectedMessageId = '';
const previewDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });

function readDraft(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
}

function setStatus(id, text) {
    const status = byId(id);
    if (status) status.textContent = text;
}

function escapeHtml(value) {
    return window.CommentShared?.escapeHtml(value) ?? '';
}

function safeContent(text, markdown) {
    return window.QuarkSanitizeMarkdownHtml(window.CommentRenderShared.renderMarkdown(text, markdown), { editor: true });
}

function refreshDraft() {
    const content = /** @type {HTMLTextAreaElement} */ (byId('messageContent'));
    const markdown = /** @type {HTMLInputElement} */ (byId('useMarkdown'));
    const category = /** @type {HTMLSelectElement} */ (byId('messageCategory'));
    const preview = byId('messagePreview');
    setStatus('composeCount', content.value.length + ' / 5000');
    try { localStorage.setItem('lyb-compose-draft', JSON.stringify({ text: content.value, markdown: markdown.checked, category: category.value })); } catch {}
    byId('openComposer').lastChild.textContent = content.value.trim() ? ' 继续写' : ' 写留言';
    preview.hidden = !previewOpen;
    content.hidden = previewOpen;
    if (previewOpen) preview.innerHTML = content.value.trim() ? safeContent(content.value, markdown.checked) : '<p>写下内容后可在这里预览。</p>';
}

function initDraft() {
    const content = /** @type {HTMLTextAreaElement} */ (byId('messageContent'));
    const markdown = /** @type {HTMLInputElement} */ (byId('useMarkdown'));
    const category = /** @type {HTMLSelectElement} */ (byId('messageCategory'));
    const toggle = byId('previewToggle');
    const draft = readDraft('lyb-compose-draft', {});
    content.value = String(draft.text || '').slice(0, 5000);
    markdown.checked = draft.markdown !== false;
    category.value = categories.has(draft.category) ? draft.category : 'general';
    content.addEventListener('input', refreshDraft);
    markdown.addEventListener('change', refreshDraft);
    category.addEventListener('change', refreshDraft);
    toggle.addEventListener('click', () => {
        previewOpen = !previewOpen;
        toggle.setAttribute('aria-pressed', String(previewOpen));
        toggle.textContent = previewOpen ? '继续编辑' : '预览';
        refreshDraft();
        if (!previewOpen) content.focus();
    });
    content.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault();
            void submitMessage();
        }
    });
    byId('categoryFilter').addEventListener('change', () => {
        currentPage = 1;
        applyFiltersAndRender();
    });
    const scopeButtons = document.querySelectorAll('[data-board-scope]');
    for (const button of scopeButtons) {
        button.addEventListener('click', () => {
            onlySaved = button.getAttribute('data-board-scope') === 'saved';
            for (const option of scopeButtons) option.setAttribute('aria-pressed', String(option === button));
            byId('messageScopeLabel').textContent = onlySaved ? '我的收藏' : '全部留言';
            currentPage = 1;
            applyFiltersAndRender();
        });
    }
    refreshDraft();
}

function getGuestUid() {
    const shared = window.CommentShared;
    return shared && typeof shared.getGuestUid === 'function' ? shared.getGuestUid() : '';
}

/**
 * @param {string} id
 * @returns {HTMLElement | null}
 */
function byId(id) {
    return document.getElementById(id);
}

function getAdminToken() {
    return localStorage.getItem(ADMIN_TOKEN_KEY) || '';
}

function setAdminToken(token) {
    if (token) {
        localStorage.setItem(ADMIN_TOKEN_KEY, token);
    } else {
        localStorage.removeItem(ADMIN_TOKEN_KEY);
    }
}

async function verifyAdminSession() {
    const token = getAdminToken();
    if (!token) {
        isAdmin = false;
        updateAdminUI(false);
        return false;
    }

    try {
        const response = await fetch('__API_BASE__/api/admin?action=verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token }),
        });
        const result = await response.json();
        isAdmin = !!(response.ok && result.valid);
        if (!isAdmin) setAdminToken('');
    } catch (error) {
        console.error('校验管理员会话失败:', error);
        isAdmin = false;
    }

    updateAdminUI(false);
    return isAdmin;
}

// 设置Firebase实时监听
function setupRealtimeListener() {
    if (!messagesRef) {
        messagesRef = firebase.database().ref(`chatrooms/${BOARD_NAME}/messages`);
    }

    // 清除旧监听
    if (messagesListener) {
        messagesRef.off('value', messagesListener);
    }

    messagesListener = messagesRef.on('value', function (snapshot) {
        /** @type {MessageItem[]} */
        const messages = [];
        snapshot.forEach(function (childSnapshot) {
            const message = childSnapshot.val();
            if (!message || typeof message.text !== 'string' || typeof message.nickname !== 'string') return;
            message.id = childSnapshot.key;
            messages.push(message);
        });
        boardLoaded = true;
        setStatus('feedStatus', '');
        messagesCache = messages;
        applyFiltersAndRender();
    }, () => {
        byId('messagesContainer')?.replaceChildren();
        byId('threadContent')?.replaceChildren();
        byId('boardWorkspace').removeAttribute('data-thread-open');
        setStatus('feedStatus', '留言加载失败。');
        byId('feedRetry').hidden = false;
    });
}

// 从缓存中过滤、排序、渲染
let onlySaved = false;
function applyFiltersAndRender() {
    const searchInput = byId('searchInput');
    const term = searchInput instanceof HTMLInputElement ? searchInput.value.trim().toLowerCase() : '';
    if (!boardLoaded) return;

    const category = /** @type {HTMLSelectElement} */ (byId('categoryFilter')).value;
    let filtered = messagesCache.filter((message) =>
        (!category || (categories.has(message.category) ? message.category : 'general') === category)
        && (!onlySaved || savedMessages.has(message.id)));

    // 搜索过滤
    if (term) {
        filtered = filtered.filter(function (m) {
            return m.text.toLowerCase().includes(term) ||
                m.nickname.toLowerCase().includes(term) ||
                String(m.login || '').toLowerCase().includes(term);
        });
    }

    // 排序
    if (sortMode === 'newest') {
        filtered.sort(function (a, b) { return b.timestamp - a.timestamp; });
    } else if (sortMode === 'oldest') {
        filtered.sort(function (a, b) { return a.timestamp - b.timestamp; });
    } else if (sortMode === 'hot') {
        filtered.sort(function (a, b) { return (b.likes || 0) - (a.likes || 0) || (b.timestamp - a.timestamp); });
    }

    totalMessages = filtered.length;
    currentPage = Math.min(currentPage, Math.max(1, Math.ceil(totalMessages / PAGE_SIZE)));

    // 更新留言数
    const countEl = byId('messageCount');
    if (countEl) countEl.textContent = String(totalMessages);

    renderMessages(filtered);
    renderPagination();
}

// DOM加载完成后初始化
document.addEventListener('DOMContentLoaded', async function () {
    initDraft();
    byId('sortGroup').addEventListener('change', event => setSort(event.target.value));
    byId('threadBack').addEventListener('click', showThreadList);
    byId('threadPanel').addEventListener('keydown', event => {
        const back = byId('threadBack');
        if (event.key === 'Escape' && back.getClientRects().length && !event.defaultPrevented) {
            event.preventDefault();
            showThreadList();
        }
    });
    const composer = byId('composer');
    openComposer = window.QuarkDialog.bind(composer);
    byId('openComposer').addEventListener('click', () => {
        setStatus('publishStatus', '');
        setStatus('composeStatus', '');
        const needsNickname = !isLoggedUser && !byId('nickname').value.trim();
        if (needsNickname) byId('composeIdentity').open = true;
        openComposer();
        (needsNickname ? byId('nickname') : byId(previewOpen ? 'previewToggle' : 'messageContent')).focus();
    });
    byId('closeComposer').addEventListener('click', () => composer.close());

    if (window.CommentInputShared && typeof window.CommentInputShared.init === 'function') {
        identityInstance = window.CommentInputShared.init({ variant: 'lyb' });
        syncIdentityState();
    }

    // 监听搜索框输入（去抖）
    const searchInput = byId('searchInput');
    if (searchInput instanceof HTMLInputElement) {
        var debounceTimer = null;
        searchInput.addEventListener('input', function () {
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(function () {
                currentPage = 1;
                applyFiltersAndRender();
            }, 250);
        });
    }

    byId('feedRetry').addEventListener('click', () => location.reload());

    // 骨架屏：Firebase 数据到达前显示加载占位
    const msgContainer = byId('messagesContainer');
    if (msgContainer) {
        msgContainer.innerHTML = '';
        for (let i = 0; i < 4; i++) {
            const row = document.createElement('div');
            row.className = 'lyb-skeleton-row';
            row.innerHTML = '<div class="lyb-skeleton-avatar"></div><div class="lyb-skeleton-body"><div class="s-author"></div><div class="s-text"></div><div class="s-text-short"></div><div class="s-time"></div></div>';
            msgContainer.appendChild(row);
        }
    }

    // 设置实时监听（自动加载并渲染留言，会替换骨架屏）
    try {
        const database = await ensureDatabaseReady();
        messagesRef = database.ref('chatrooms/' + BOARD_NAME + '/messages');
        await messagesRef.once('value');
        setupRealtimeListener();
        void verifyAdminSession().then(() => applyFiltersAndRender());
    } catch (error) {
        firebaseReadyPromise = null;
        messagesRef = null;
        console.error('留言板 Firebase 初始化失败:', error);
        msgContainer?.replaceChildren();
        setStatus('feedStatus', '连接留言板失败。');
        byId('feedRetry').hidden = false;
    }

    syncIdentityState();
});

// ---- Admin ----

function toggleAdminPanel() {
    const panel = byId('adminPanel');
    if (!panel) return;
    const isVisible = panel.style.display !== 'none';
    panel.style.display = isVisible ? 'none' : 'flex';
    byId('adminToggle').setAttribute('aria-expanded', String(!isVisible));
}

async function adminLogin() {
    const passwordInput = byId('adminPassword');
    if (!(passwordInput instanceof HTMLInputElement)) return;
    const password = passwordInput.value.trim();
    /** @type {HTMLButtonElement | null} */
    const submitBtn = document.querySelector('.lyb-admin-btn[onclick="adminLogin()"]');
    if (!password) { await window.QuarkDialog.alert('请输入管理员密码'); return; }

    let originalText = '登录';
    if (submitBtn) { originalText = submitBtn.textContent || '登录'; submitBtn.disabled = true; submitBtn.textContent = '验证中...'; }

    try {
        const hash = await sha256(password);
        const response = await fetch('__API_BASE__/api/admin?action=auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passwordHash: hash })
        });
        const result = await response.json();
        if (response.ok && result.success && result.token) {
            isAdmin = true;
            setAdminToken(result.token);
            updateAdminUI(true);
            passwordInput.value = '';
        } else {
            await window.QuarkDialog.alert('密码错误: ' + (result.error || ''));
        }
    } catch (error) {
        console.error('登录过程出错:', error);
        await window.QuarkDialog.alert('登录失败：网络错误或验证服务异常，请稍后重试。');
    } finally {
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = originalText; }
    }
}

function logoutAdmin() {
    isAdmin = false;
    setAdminToken('');
    updateAdminUI(true);
}

function updateAdminUI(reloadMessages) {
    const loginForm = byId('adminLoginForm');
    const adminActions = byId('adminActions');
    if (!(loginForm instanceof HTMLElement) || !(adminActions instanceof HTMLElement)) return;
    loginForm.style.display = isAdmin ? 'none' : 'flex';
    adminActions.style.display = isAdmin ? 'flex' : 'none';
    // 不需要重新加载，如果数据变化监听器会自动更新
    if (reloadMessages) applyFiltersAndRender();
}

// ---- Sort ----

/**
 * @param {string} mode
 */
function setSort(mode) {
    sortMode = mode;
    currentPage = 1;
    applyFiltersAndRender();
}

// ---- Submit Message ----

async function submitMessage() {
    const nicknameInput = byId('nickname');
    const contentInput = byId('messageContent');
    const markdownInput = byId('useMarkdown');
    if (!(nicknameInput instanceof HTMLInputElement) ||
        !(contentInput instanceof HTMLTextAreaElement) ||
        !(markdownInput instanceof HTMLInputElement)) return;

    if (identityInstance && typeof identityInstance.refreshFromInputs === 'function') {
        identityInstance.refreshFromInputs();
        syncIdentityState();
    }
    const currentNickname = isLoggedUser ? (nickname || loginName || '已登录') : nicknameInput.value.trim();
    const content = contentInput.value.trim();
    const useMarkdown = markdownInput.checked;
    if (publishPending) return;
    if (!currentNickname || !content) {
        setStatus('composeStatus', !currentNickname ? '请填写昵称。' : '请填写留言内容。');
        if (!currentNickname) {
            byId('composeIdentity').open = true;
            nicknameInput.focus();
        } else {
            if (previewOpen) byId('previewToggle').click();
            contentInput.focus();
        }
        return;
    }
    if (!messagesRef) { setStatus('composeStatus', '留言板尚未连接，草稿已保留'); return; }
    const category = /** @type {HTMLSelectElement} */ (byId('messageCategory')).value;
    const publish = /** @type {HTMLButtonElement} */ (byId('publishMessage'));
    const submittedValue = contentInput.value;
    publishPending = true;
    publish.disabled = true;
    setStatus('composeStatus', '发布中…');

    const message = {
        text: content,
        category: categories.has(category) ? category : 'general',
        nickname: currentNickname,
        login: loginName || '',
        loginType: isLoggedUser ? (loginType || localStorage.getItem('quark_login_type') || '') : '',
        uid: isLoggedUser ? (window.QuarkUserProfile && typeof window.QuarkUserProfile.getUid === 'function'
            ? window.QuarkUserProfile.getUid() : '') : getGuestUid(),
        avatar: userAvatarType === 'color' ? userColor : userAvatarUrl,
        avatarType: userAvatarType,
        timestamp: Date.now(),
        isMarkdown: useMarkdown,
        likes: 0
    };

    try {
        const entry = messagesRef.push();
        await entry.set(message);
        if (contentInput.value === submittedValue) contentInput.value = '';
        if (previewOpen) byId('previewToggle').click();
        refreshDraft();
        if (sortMode === 'newest') currentPage = 1;
        applyFiltersAndRender();
        setStatus('publishStatus', '留言已发布');
        setStatus('composeStatus', '留言已发布');
        if (!contentInput.value.trim()) byId('composer').close();
    } catch (error) {
        console.error('提交留言失败:', error);
        setStatus('composeStatus', '发布失败，草稿已保留');
    } finally {
        publishPending = false;
        publish.disabled = false;
    }
}

function syncIdentityState() {
    if (!identityInstance || typeof identityInstance.getState !== 'function') return;
    const state = identityInstance.getState();
    nickname = state.nickname || '';
    loginName = state.login || '';
    loginType = state.loginType || '';
    isLoggedUser = Boolean(state.isLoggedUser);
    userAvatarType = state.avatarType || userAvatarType;
    userColor = state.avatarColor || userColor;
    userAvatarUrl = state.avatarUrl || userAvatarUrl;
}

// ---- Render Messages ----

/**
 * @param {MessageItem[]} messages
 */
function renderMessages(messages) {
    const container = byId('messagesContainer');
    if (!(container instanceof HTMLElement)) return;
    const sharedList = window.CommentListShared;
    const pageMessages = sharedList && typeof sharedList.paginate === 'function'
        ? sharedList.paginate(messages, currentPage, PAGE_SIZE)
        : messages.slice((currentPage - 1) * PAGE_SIZE, Math.min(currentPage * PAGE_SIZE, messages.length));

    const focused = document.activeElement;
    const focusedId = focused?.getAttribute('data-thread-id');
    const focusedAction = focused?.getAttribute('data-lyb-action');
    const hadThreadFocus = byId('threadContent').contains(focused);
    const selection = focused instanceof HTMLTextAreaElement && hadThreadFocus
        ? [focused.selectionStart, focused.selectionEnd] : null;
    const selected = pageMessages.find(message => message.id === selectedMessageId) || pageMessages[0];
    const replacedSelection = selected?.id !== selectedMessageId;
    selectedMessageId = selected?.id || '';
    if (replacedSelection) {
        activeReply = '';
        byId('boardWorkspace').removeAttribute('data-thread-open');
        byId('threadPanel').scrollTop = 0;
    }

    const previews = pageMessages.map(createThreadPreview);
    container.replaceChildren(...previews);
    if (!previews.length) {
        const empty = document.createElement('p');
        empty.className = 'empty-state';
        empty.textContent = onlySaved && !savedMessages.size ? '收藏过的留言会显示在这里' :
            messagesCache.length ? '没有匹配的留言' : '暂无留言';
        container.append(empty);
    }
    renderThread(selected);
    if (focusedId) {
        (previews.find(preview => preview.dataset.threadId === focusedId) || byId('messagesTitle')).focus({ preventScroll: true });
    } else if (replacedSelection && hadThreadFocus) {
        byId('messagesTitle').focus({ preventScroll: true });
    } else if (selection && activeReply) {
        const replacement = byId('threadContent').querySelector('.reply-inline textarea');
        replacement?.focus({ preventScroll: true });
        replacement?.setSelectionRange(selection[0], selection[1]);
    } else if (focusedAction && hadThreadFocus) {
        byId('threadContent').querySelector('[data-lyb-action="' + CSS.escape(focusedAction) + '"]')?.focus({ preventScroll: true });
    }
}

function showThreadList() {
    byId('boardWorkspace').removeAttribute('data-thread-open');
    (byId('messagesContainer').querySelector('[aria-current="true"]') || byId('messagesTitle')).focus();
}

function renderThread(message) {
    const content = byId('threadContent');
    if (message) {
        content.replaceChildren(createMessageElement(message));
    } else {
        const empty = document.createElement('p');
        empty.className = 'empty-state';
        empty.textContent = '没有可显示的留言';
        content.replaceChildren(empty);
    }
}

function createThreadPreview(message) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lyb-preview-row';
    button.dataset.threadId = message.id;
    button.setAttribute('aria-controls', 'threadPanel');
    if (selectedMessageId === message.id) button.setAttribute('aria-current', 'true');
    const timestamp = new Date(Number(message.timestamp));
    const date = Number.isFinite(timestamp.getTime()) ? previewDate.format(timestamp) : '';
    const excerpt = message.text.trim().replace(/\s+/g, ' ').slice(0, 160);
    const replyCount = messageReplies(message).length;
    button.innerHTML = renderAvatar(message, 'lyb-index-avatar') +
        '<span class="lyb-preview-copy"><span class="lyb-preview-heading"><strong>' +
        escapeHtml(message.nickname) + '</strong><span>' + escapeHtml(date) + '</span></span>' +
        '<span class="lyb-preview-text">' + escapeHtml(excerpt) + '</span></span>' +
        (replyCount ? '<span class="lyb-preview-replies">' + replyCount + '<i class="fa-regular fa-comment" aria-hidden="true"></i><span class="lyb-sr">条回复</span></span>' : '');
    button.addEventListener('click', () => {
        if (selectedMessageId !== message.id) {
            selectedMessageId = message.id;
            activeReply = '';
            byId('messagesContainer').querySelector('[aria-current]')?.removeAttribute('aria-current');
            button.setAttribute('aria-current', 'true');
            renderThread(message);
            byId('threadPanel').scrollTop = 0;
        }
        byId('boardWorkspace').setAttribute('data-thread-open', '');
        if (byId('threadBack').getClientRects().length) {
            byId('message-' + message.id).focus({ preventScroll: true });
            byId('threadPanel').scrollIntoView({ block: 'nearest' });
        }
    });
    button.addEventListener('keydown', event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const next = event.key === 'ArrowDown' ? button.nextElementSibling : button.previousElementSibling;
        if (next instanceof HTMLButtonElement) next.focus();
    });
    return button;
}

function messageReplies(message) {
    return Object.entries(message.replies || {}).filter(([, value]) => value && typeof value.text === 'string');
}

/**
 * @param {MessageItem} message
 * @returns {HTMLElement}
 */
function createMessageElement(message) {
    const row = document.createElement('article');
    row.className = 'message-row';
    row.id = 'message-' + message.id;
    row.tabIndex = -1;
    row.setAttribute('aria-label', message.nickname + '的留言');
    const category = categories.get(message.category);
    const markedSaved = savedMessages.has(message.id);
    const isReplying = activeReply === message.id;
    row.innerHTML =
        '<div class="message-header">' + renderIdentity(message, 'message-avatar') +
            (category && message.category !== 'general' ? '<span class="lyb-category">' + category + '</span>' : '') +
        '</div>' +
        '<div class="message-content">' + safeContent(message.text, message.isMarkdown) + '</div>' +
        '<div class="message-actions lyb-message-toolbar">' +
            '<button class="action-btn" data-lyb-action="like"><i class="fas fa-heart" aria-hidden="true"></i> 赞 <span>' + (Number(message.likes) || 0) + '</span></button>' +
            '<button class="action-btn" data-lyb-action="reply" aria-expanded="' + isReplying + '"><i class="fa-regular fa-comment" aria-hidden="true"></i>回复</button>' +
            '<button class="action-btn" data-lyb-action="save" aria-pressed="' + markedSaved + '"><i class="fa-' + (markedSaved ? 'solid' : 'regular') + ' fa-bookmark" aria-hidden="true"></i>' + (markedSaved ? '已收藏' : '收藏') + '</button>' +
            (isAdmin ? '<button class="delete-btn" data-lyb-action="delete">删除</button>' : '') +
        '</div>';

    const replies = messageReplies(message);
    if (replies.length) {
        const thread = document.createElement('div');
        thread.className = 'replies';
        const heading = document.createElement('p');
        heading.className = 'lyb-thread-title';
        heading.textContent = `${replies.length} 条回复`;
        thread.append(heading);
        replies.sort(([, a], [, b]) => Number(a.timestamp) - Number(b.timestamp));
        for (const [key, reply] of replies) {
            const replyRow = document.createElement('div');
            replyRow.className = 'reply-row';
            replyRow.innerHTML = '<div class="reply-header">' + renderIdentity(reply, 'reply-avatar') +
                (isAdmin ? '<button class="delete-btn">删除</button>' : '') +
                '</div><div class="message-content">' + safeContent(reply.text, reply.isMarkdown) + '</div>';
            replyRow.querySelector('.delete-btn')?.addEventListener('click', () => void deleteReply(message.id, key));
            thread.append(replyRow);
        }
        row.append(thread);
    }

    const actions = {
        like: () => void likeMessage(message.id),
        reply: () => toggleReplyForm(message.id),
        save: () => {
            if (savedMessages.has(message.id)) savedMessages.delete(message.id);
            else savedMessages.add(message.id);
            localStorage.setItem('lyb-saved', JSON.stringify([...savedMessages]));
            applyFiltersAndRender();
            const focus = byId(row.id)?.querySelector('button[data-lyb-action="save"]') || byId('messagesTitle');
            focus?.focus({ preventScroll: true });
        },
        delete: () => void deleteMessage(message.id)
    };
    for (const button of row.querySelectorAll('button[data-lyb-action]')) {
        button.addEventListener('click', actions[button.getAttribute('data-lyb-action')]);
    }
    if (isReplying) row.append(createReplyForm(message.id));
    return row;
}

function renderIdentity(person, avatarClass) {
    const name = String(person.nickname || '访客');
    const time = window.CommentRenderShared.formatTime(person.timestamp);
    const displayName = window.CommentListShared.getDisplayName(name, person.login, person.loginType, person.uid);
    const spaceUrl = window.CommentShared.getUserSpaceUrl(person.login, person.loginType);
    let avatar = renderAvatar(person, avatarClass);
    if (spaceUrl) avatar = '<a class="user-avatar-link" href="' + escapeHtml(spaceUrl) + '" aria-label="' + escapeHtml(name) + ' 的空间">' + avatar + '</a>';
    return avatar + '<div class="message-info"><div class="message-author">' + displayName + '</div><div class="message-time">' + escapeHtml(time) + '</div></div>';
}

function renderAvatar(person, avatarClass) {
    const name = String(person.nickname || '访客');
    let avatar = '<span>' + escapeHtml([...name][0]) + '</span>';
    let style = '';
    if (person.avatarType === 'image') {
        try {
            const url = new URL(person.avatar, location.href);
            if (['https:', 'http:'].includes(url.protocol)) avatar = '<img src="' + escapeHtml(url.href) + '" alt="" loading="lazy" referrerpolicy="no-referrer">';
        } catch { /* Fall back to initials. */ }
    } else if (/^(#[0-9a-f]{3,8}|rgb\([\d ,]+\))$/i.test(person.avatar || person.color || '')) {
        style = ' style="background-color:' + (person.avatar || person.color) + '"';
    }
    return '<span class="' + avatarClass + '" aria-hidden="true"' + style + '>' + avatar + '</span>';
}

function createReplyForm(id) {
    const form = document.createElement('form');
    form.className = 'reply-inline';
    form.innerHTML = '<textarea rows="3" maxlength="5000" aria-label="回复内容" placeholder="写下你的回复…"></textarea>' +
        '<div class="reply-inline-footer"><label class="markdown-toggle"><input type="checkbox"> Markdown</label>' +
        '<div class="reply-inline-actions"><button class="cancel-btn" type="button">取消</button>' +
        '<button class="lyb-submit" type="submit">发布回复</button></div></div><p class="lyb-reply-status" role="status"></p>';
    const input = form.querySelector('textarea');
    const markdown = form.querySelector('input');
    const draft = replyDrafts.get(id) || { text: '', markdown: true };
    input.value = draft.text;
    markdown.checked = draft.markdown;
    form.querySelector('.lyb-submit').disabled = pendingReplies.has(id);
    function updateDraft() { replyDrafts.set(id, { text: input.value, markdown: markdown.checked }); }
    input.addEventListener('input', updateDraft);
    markdown.addEventListener('change', updateDraft);
    form.querySelector('.cancel-btn').addEventListener('click', () => toggleReplyForm(id));
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        void submitReply(id, input.value.trim(), markdown.checked);
    });
    return form;
}

function toggleReplyForm(messageId) {
    activeReply = activeReply === messageId ? '' : messageId;
    applyFiltersAndRender();
    if (activeReply) byId('message-' + messageId)?.querySelector('textarea')?.focus();
    else byId('message-' + messageId)?.querySelector('button[data-lyb-action="reply"]')?.focus();
}

async function submitReply(messageId, content, markdown) {
    if (pendingReplies.has(messageId) || !messagesRef) return;
    const nicknameInput = /** @type {HTMLInputElement} */ (byId('nickname'));
    identityInstance?.refreshFromInputs();
    syncIdentityState();
    const currentNickname = isLoggedUser ? (nickname || loginName || '已登录') : nicknameInput.value.trim();
    const status = () => byId('message-' + messageId)?.querySelector('.lyb-reply-status');
    if (!currentNickname || !content) {
        const feedback = status();
        if (feedback) feedback.textContent = '请填写昵称和回复内容';
        if (!currentNickname) {
            byId('composeIdentity').open = true;
            openComposer();
            setStatus('composeStatus', '请先填写回复使用的昵称，再返回留言。');
            nicknameInput.focus();
        }
        return;
    }
    const draft = replyDrafts.get(messageId);
    const replyRef = messagesRef.child(messageId).child('replies').push();
    pendingReplies.add(messageId);
    const publish = () => byId('message-' + messageId)?.querySelector('form .lyb-submit');
    if (publish()) publish().disabled = true;
    try {
        await replyRef.set({
            id: replyRef.key,
            text: content,
            nickname: currentNickname,
            login: loginName || '',
            loginType: isLoggedUser ? (loginType || localStorage.getItem('quark_login_type') || '') : '',
            uid: isLoggedUser ? (window.QuarkUserProfile?.getUid() || '') : getGuestUid(),
            avatar: userAvatarType === 'color' ? userColor : userAvatarUrl,
            avatarType: userAvatarType,
            timestamp: Date.now(),
            isMarkdown: markdown
        });
        if (replyDrafts.get(messageId) === draft) {
            replyDrafts.delete(messageId);
            if (activeReply === messageId) activeReply = '';
        }
        applyFiltersAndRender();
    } catch {
        const feedback = status();
        if (feedback) feedback.textContent = '回复发布失败，草稿已保留';
    } finally {
        pendingReplies.delete(messageId);
        if (publish()) publish().disabled = false;
    }
}
// ---- Pagination ----

function renderPagination() {
    window.QuarkPagination.render(byId('pagination'), {
        total: totalMessages,
        pageSize: PAGE_SIZE,
        current: currentPage,
        panel: byId('messagesContainer'),
        onChange: page => {
            currentPage = page;
            byId('messagesContainer').scrollTop = 0;
            applyFiltersAndRender();
            const title = byId('messagesTitle');
            title.focus({ preventScroll: true });
            title.scrollIntoView({ block: 'start' });
        }
    });
}

// ---- Like ----

async function likeMessage(messageId) {
    if (!messagesRef) return;
    const msgRef = messagesRef.child(messageId);
    const sharedList = window.CommentListShared;
    try {
        if (sharedList && typeof sharedList.incrementLike === 'function') {
            await sharedList.incrementLike(msgRef.child('likes'));
        } else {
            await msgRef.transaction(function (message) {
                if (message) { message.likes = (message.likes || 0) + 1; }
                return message;
            });
        }
    } catch (error) {
        console.error('点赞失败:', error);
        setStatus('feedStatus', '点赞失败，请重试。');
    }
    // 实时监听自动更新
}

// ---- Admin Delete ----

async function deleteMessage(messageId) {
    if (!isAdmin) { await window.QuarkDialog.alert('无权限删除留言'); return; }
    if (messagesRef && await window.QuarkDialog.confirm({ title: '删除留言', message: '确定要删除这条留言吗？', confirmLabel: '删除', danger: true })) {
        try {
            await messagesRef.child(messageId).remove();
        } catch (error) {
            console.error('删除留言失败:', error);
            setStatus('feedStatus', '删除留言失败，请重试。');
        }
        // 实时监听自动更新
    }
}

async function deleteReply(messageId, replyId) {
    if (!isAdmin || !messagesRef || !await window.QuarkDialog.confirm({ title: '删除回复', message: '确定要删除这条回复吗？', confirmLabel: '删除', danger: true })) return;
    try {
        await messagesRef.child(messageId).child('replies').child(replyId).remove();
    } catch (error) {
        console.error('删除回复失败:', error);
        setStatus('feedStatus', '删除回复失败，请重试。');
    }
}
// ---- SHA256 ----

/**
 * @param {string} message
 * @returns {Promise<string>}
 */
function sha256(message) {
    const crypto = window.crypto;
    const encoder = new TextEncoder();
    const data = encoder.encode(message);
    return crypto.subtle.digest('SHA-256', data).then(function (hash) {
        return Array.from(new Uint8Array(hash))
            .map(function (b) { return b.toString(16).padStart(2, '0'); })
            .join('');
    });
}

// Live guestbook welcome message from Console site_config (dismissible)
document.addEventListener('DOMContentLoaded', function () {
    const apiBase = '__API_BASE__';
    if (!apiBase || !/^https?:\/\//i.test(apiBase)) return;
    fetch(`${apiBase}/api/db?path=site_config`, { signal: AbortSignal.timeout(6000) })
        .then((r) => (r.ok ? r.json() : null))
        .then((payload) => {
            const text = String(payload?.data?.lybWelcome || '').trim();
            if (!text || document.getElementById('quark-live-lyb-welcome')) return;
            let dismissed = '';
            try { dismissed = localStorage.getItem('quark_dismissed_lyb_welcome') || ''; } catch {}
            if (dismissed === text) return;
            const host = document.querySelector('main, .lyb-container, .container');
            if (!host) return;
            const el = document.createElement('div');
            el.id = 'quark-live-lyb-welcome';
            el.className = 'lyb-live-welcome';
            el.style.cssText = 'position:relative;display:flex;align-items:center;justify-content:center;gap:12px;margin:0 auto 14px;max-width:960px;padding:9px 36px 9px 14px;border-radius:var(--radius-lg, 8px);background:var(--surface-strong, var(--surface));border:1px solid var(--line, #e4e7ec);color:var(--text-subtle, inherit);font-size:13.5px;line-height:1.5;text-align:center;';
            const span = document.createElement('span');
            span.textContent = text;
            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.setAttribute('aria-label', '关闭欢迎语');
            closeBtn.textContent = '×';
            closeBtn.style.cssText = 'position:absolute;right:8px;top:50%;transform:translateY(-50%);width:24px;height:24px;padding:0;border:0;border-radius:var(--radius-sm, 4px);background:transparent;color:var(--text-soft, #6b7280);font-size:16px;line-height:1;cursor:pointer;display:grid;place-items:center;';
            closeBtn.addEventListener('click', () => {
                try { localStorage.setItem('quark_dismissed_lyb_welcome', text); } catch {}
                el.remove();
            });
            el.append(span, closeBtn);
            host.prepend(el);
        })
        .catch(() => {});
});
