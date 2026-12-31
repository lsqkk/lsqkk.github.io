(() => {
    const byId = (id) => document.getElementById(id);
    const shell = byId('chatShell');
    const stream = byId('messagesContainer');
    const list = byId('messagesList');
    const input = byId('messageInput');
    const compose = byId('messageForm');
    const composeWrap = byId('composeWrap');
    const guestJoinBar = byId('guestJoinBar');
    const baseTitle = document.title;

    const PAGE_SIZE = 50;
    const IMAGE_DATA_LIMIT = 140000;
    const MANAGED_PATTERN = /^QC-[A-Z0-9_-]{12}$/;
    const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '👀'];
    const EMOJI_GROUPS = {
        '常用': ['👍', '❤️', '😂', '🎉', '👀', '🔥', '👏', '🙌', '✨', '🚀', '💯', '🤝', '🙏', '💡', '⚡', '✅'],
        '表情': ['😀', '😄', '😁', '😅', '🤣', '😊', '😉', '😍', '🥰', '😎', '🤔', '🤨', '😮', '😢', '😭', '😤', '🥳', '🤯', '😴', '🤓', '🫠', '🫡', '🥹', '🤝'],
        '协作': ['📌', '📝', '📅', '⏰', '🔔', '🔍', '💻', '🐛', '🔧', '📦', '📊', '🎯', '🏆', '☕', '🍵', '🍕']
    };
    const SLASH_COMMANDS = [
        { cmd: '/todo', desc: '发起一条协作待办', action: () => openTaskDialog() },
        { cmd: '/poll', desc: '发起实时投票卡片', action: () => openPollDialog() },
        { cmd: '/burn', desc: '切换阅后即焚私密模式', action: () => toggleBurnMode() },
        { cmd: '/shrug', desc: '插入 ¯\\_(ツ)_/¯', action: () => insertAtCursor('¯\\_(ツ)_/¯ ') },
        { cmd: '/export', desc: '导出当前房间记录为 Markdown', action: () => exportChatMarkdown() }
    ];

    const dateLabel = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' });
    const timeLabel = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
    const mobileMQ = matchMedia('(max-width: 760px)');

    // ── State ──
    const deviceId = localStorage.getItem('qc-device') || crypto.randomUUID();
    localStorage.setItem('qc-device', deviceId);

    const DEFAULT_SETTINGS = {
        theme: 'auto',
        bubbleStyle: 'modern',
        density: 'comfortable',
        fontSize: 'md',
        groupMessages: true,
        sendKey: 'enter',
        markdown: true,
        typingBroadcast: true,
        soundEnabled: true,
        desktopNotify: false,
        mentionOnly: false,
        privacyBlur: false,
        hideNotifyPreview: false
    };

    function stored(key, fallback) {
        try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
        catch { return fallback; }
    }

    let settings = { ...DEFAULT_SETTINGS, ...stored('qc-settings-v2', {}) };
    const guest = stored('qc-profile', { name: localStorage.getItem('nickname') || '', color: '#5874dd' });
    let profile = guest;

    let managed = null;
    let room = '';
    let version = 0;
    let requestVersion = 0;
    let pollTimer = null;
    let feedbackTimer = null;
    let typingThrottle = 0;
    let typingStopTimer = null;
    let databasePromise = null;
    let reference = null;
    let query = null;
    let queryListener = null;
    let connectionRef = null;
    let connectionListener = null;
    let presenceRef = null;
    let presenceListener = null;
    let presenceEntry = null;

    let online = false;
    let received = false;
    let presenceCount = null;
    let onlineMembers = [];
    let typingUsers = [];
    let recentKeys = new Set();
    let latestKey = '';
    let historyCursor = '';
    let lastRead = '';
    let unread = 0;
    let tabUnread = 0;
    let pinnedDismissed = false;

    let reply = null;
    let attachment = null;
    let taskTitle = '';
    let burnEnabled = false;
    let sending = false;
    let preparing = false;
    let suggestMode = null;
    let suggestIndex = 0;
    let suggestItems = [];
    let lastRecalledDraft = new Map();
    const burnTimers = new Map();

    const messages = new Map();
    const messageRows = new Map();
    let cloudRooms = [];

    // ── Helpers ──
    function node(tag, className, content) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (content !== undefined) el.textContent = content;
        return el;
    }

    function iconEl(cls) {
        const i = document.createElement('i');
        i.className = cls;
        i.setAttribute('aria-hidden', 'true');
        return i;
    }

    function safeAvatarUrl(value) {
        try {
            if (typeof value !== 'string' || value.length > 500) return '';
            const url = new URL(value);
            return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
        } catch { return ''; }
    }

    function safeImageSrc(value) {
        if (typeof value !== 'string') return '';
        if (value.length <= IMAGE_DATA_LIMIT && /^data:image\/(?:webp|jpeg|png);base64,[a-z\d+/]+=*$/i.test(value)) {
            return value;
        }
        try {
            if (value.length <= 500 && value.startsWith('https://')) {
                const url = new URL(value);
                if (!url.username && !url.password) return url.href;
            }
        } catch { /* ignore */ }
        return '';
    }

    function getAuthHeaders() {
        const headers = { 'Content-Type': 'application/json' };
        try {
            const qs = JSON.parse(localStorage.getItem('quark_quota_session') || 'null');
            if (qs?.token && qs.expiresAt > Date.now()) {
                headers.Authorization = `Bearer ${qs.token}`;
                return headers;
            }
            const localToken = localStorage.getItem('quark_auth_token');
            if (localToken) headers.Authorization = `Bearer ${localToken}`;
        } catch { /* ignore */ }
        return headers;
    }

    function loginUrl() {
        return `/login/?benefits=1&next=${encodeURIComponent(location.pathname + location.search + location.hash)}`;
    }

    function inform(text) {
        clearTimeout(feedbackTimer);
        const fb = byId('chatFeedback');
        fb.textContent = text;
        fb.hidden = !text;
        if (text) feedbackTimer = setTimeout(() => { fb.hidden = true; }, 4500);
    }

    function formatDate(formatter, ts) {
        const d = new Date(Number(ts));
        return ts && Number.isFinite(d.getTime()) ? formatter.format(d) : '';
    }

    function excerpt(msg) {
        if (!msg) return '';
        if (msg.recalled) return '已撤回一条消息';
        if (msg.burn?.burned) return '阅后即焚消息已销毁';
        if (msg.burn) return '[阅后即焚私密消息]';
        return String(msg.text || msg.task?.title || msg.poll?.question || (msg.image ? '[图片]' : '')).slice(0, 120);
    }

    function validRoom(name) {
        return !!name && name.length <= 64 && !/[.#$\[\]/\u0000-\u001f\u007f]/u.test(name) && name !== 'lsqkk-lyb';
    }

    function roomStorage(part, name = room) {
        return 'qc-' + part + ':' + name;
    }

    // ── Gentle Web Audio Chime (no external file needed) ──
    let audioCtx = null;
    function playNotificationSound() {
        try {
            const AudioContextCls = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextCls) return;
            audioCtx ??= new AudioContextCls();
            if (audioCtx.state === 'suspended') void audioCtx.resume();
            const now = audioCtx.currentTime;
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(740, now);
            osc.frequency.exponentialRampToValueAtTime(988, now + 0.08);
            gain.gain.setValueAtTime(0.001, now);
            gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start(now);
            osc.stop(now + 0.25);
        } catch { /* ignore */ }
    }

    // ── Settings Engine ──
    function saveSettings() {
        localStorage.setItem('qc-settings-v2', JSON.stringify(settings));
        applySettings();
    }

    function applySettings() {
        shell.dataset.density = settings.density;
        shell.dataset.bubble = settings.bubbleStyle;
        shell.dataset.fontsize = settings.fontSize;

        if (settings.theme === 'light' || settings.theme === 'dark') {
            document.documentElement.dataset.siteTheme = settings.theme;
            document.documentElement.dataset.siteResolvedTheme = settings.theme;
            document.body.classList.toggle('dark-mode', settings.theme === 'dark');
        } else {
            delete document.documentElement.dataset.siteTheme;
            const prefersDark = matchMedia('(prefers-color-scheme: dark)').matches;
            document.documentElement.dataset.siteResolvedTheme = prefersDark ? 'dark' : 'light';
            document.body.classList.toggle('dark-mode', prefersDark);
        }

        byId('sendKeyHint').textContent = settings.sendKey === 'ctrl-enter'
            ? 'Ctrl+Enter 发送 · Enter 换行'
            : 'Enter 发送 · Shift+Enter 换行';

        // Sync UI controls
        byId('setTheme').value = settings.theme;
        byId('setBubbleStyle').value = settings.bubbleStyle;
        byId('setDensity').value = settings.density;
        byId('setFontSize').value = settings.fontSize;
        byId('setGroupMessages').checked = settings.groupMessages;
        byId('setSendKey').value = settings.sendKey;
        byId('setMarkdown').checked = settings.markdown;
        byId('setTypingBroadcast').checked = settings.typingBroadcast;
        byId('setSoundEnabled').checked = settings.soundEnabled;
        byId('setDesktopNotify').checked = settings.desktopNotify && window.Notification?.permission === 'granted';
        byId('setMentionOnly').checked = settings.mentionOnly;
        byId('setPrivacyBlur').checked = settings.privacyBlur;
        byId('setHideNotifyPreview').checked = settings.hideNotifyPreview;

        updateNotificationsBtn();
    }

    function bindSettingsControls() {
        const bind = (id, key, prop = 'value', rerender = false) => {
            byId(id).addEventListener('change', (e) => {
                settings[key] = e.target[prop];
                saveSettings();
                if (rerender && room) render();
            });
        };
        bind('setTheme', 'theme');
        bind('setBubbleStyle', 'bubbleStyle');
        bind('setDensity', 'density');
        bind('setFontSize', 'fontSize');
        bind('setGroupMessages', 'groupMessages', 'checked', true);
        bind('setSendKey', 'sendKey');
        bind('setMarkdown', 'markdown', 'checked', true);
        bind('setTypingBroadcast', 'typingBroadcast', 'checked');
        bind('setSoundEnabled', 'soundEnabled', 'checked');
        bind('setMentionOnly', 'mentionOnly', 'checked');
        bind('setPrivacyBlur', 'privacyBlur', 'checked');
        bind('setHideNotifyPreview', 'hideNotifyPreview', 'checked');

        byId('setDesktopNotify').addEventListener('change', async (e) => {
            if (e.target.checked) {
                if (!window.Notification) {
                    e.target.checked = false;
                    inform('当前浏览器不支持桌面通知');
                    return;
                }
                const perm = await Notification.requestPermission();
                settings.desktopNotify = perm === 'granted';
                e.target.checked = settings.desktopNotify;
                if (!settings.desktopNotify) inform('浏览器未授予通知权限');
            } else {
                settings.desktopNotify = false;
            }
            saveSettings();
        });

        byId('testSoundBtn').onclick = () => playNotificationSound();
        byId('clearLocalDataBtn').onclick = () => {
            const keysToRemove = [];
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && (k.startsWith('qc-read:') || k.startsWith('qc-draft:') || k === 'qc-recentRooms')) {
                    keysToRemove.push(k);
                }
            }
            keysToRemove.forEach((k) => localStorage.removeItem(k));
            updateRooms();
            inform('已清理本机聊天缓存与最近房间记录');
        };

        // Settings tabs
        document.querySelectorAll('.qc-stab').forEach((tab) => {
            tab.addEventListener('click', () => {
                const target = tab.dataset.stab;
                document.querySelectorAll('.qc-stab').forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
                document.querySelectorAll('.qc-spanel').forEach((p) => { p.hidden = p.dataset.spanel !== target; });
            });
        });

        byId('openSettingsBtn').onclick = () => {
            applySettings();
            byId('settingsDialog').showModal();
        };
    }

    // Privacy blur on tab leave
    function updatePrivacyShield() {
        const shouldBlur = settings.privacyBlur && (document.hidden || !document.hasFocus()) && Boolean(room);
        stream.classList.toggle('is-privacy-blurred', shouldBlur);
        byId('privacyShield').hidden = !shouldBlur;
    }
    window.addEventListener('blur', updatePrivacyShield);
    window.addEventListener('focus', () => {
        tabUnread = 0;
        updatePageTitle();
        stream.classList.remove('is-privacy-blurred');
        byId('privacyShield').hidden = true;
        markRead();
    });
    byId('privacyShield').onclick = () => {
        stream.classList.remove('is-privacy-blurred');
        byId('privacyShield').hidden = true;
    };

    function updatePageTitle() {
        const roomLabel = managed?.title || (room ? `# ${room}` : '夸克聊天室');
        document.title = tabUnread > 0 ? `(${tabUnread}) ${roomLabel}` : (room ? `${roomLabel} · 夸克聊天室` : baseTitle);
    }

    // ── Profile & Blog Account Integration ──
    function updateProfile() {
        const account = window.QuarkUserProfile?.getProfile();
        const isLoggedIn = Boolean(account?.login && account.nickname);
        profile = isLoggedIn ? {
            name: account.nickname.slice(0, 32),
            login: account.login,
            color: account.avatarColor || guest.color,
            avatarUrl: safeAvatarUrl(account.avatarUrl),
            account: true
        } : {
            name: guest.name || '',
            login: '',
            color: guest.color || '#5874dd',
            avatarUrl: '',
            account: false
        };

        // Update rail account card
        const avatarBox = byId('railAvatar');
        avatarBox.replaceChildren();
        avatarBox.style.backgroundColor = profile.color || '#5874dd';
        if (profile.avatarUrl) {
            const img = node('img');
            img.src = profile.avatarUrl;
            img.alt = '';
            img.referrerPolicy = 'no-referrer';
            img.onerror = () => { img.remove(); avatarBox.textContent = [...(profile.name || '?')][0]; };
            avatarBox.append(img);
        } else {
            avatarBox.textContent = [...(profile.name || '?')][0];
        }

        byId('railName').textContent = profile.name || '设置昵称';
        const statusEl = byId('railStatus');
        statusEl.className = profile.account ? 'is-verified' : '';
        statusEl.textContent = profile.account ? `@${profile.login} · 博客已认证` : '访客模式 · 点击设置或登录';

        // Sync login links
        const url = loginUrl();
        byId('quickLoginLink').href = url;
        byId('dialogLoginLink').href = url;

        // Unlock account-only create options
        const opt30 = byId('retention30dOption');
        opt30.disabled = !profile.account;
        opt30.textContent = profile.account ? '30 天（已解锁 · 登录特权）' : '30 天（需登录博客账号解锁）';
        byId('createLoginOnly').disabled = !profile.account;
        if (!profile.account) byId('createLoginOnly').checked = false;
        byId('loginOnlyHint').textContent = profile.account
            ? '开启后访客无法加入，确保高信任沟通'
            : '登录博客账号后可开启“仅限登录用户”高信任模式';

        // Composer vs Guest Join Bar
        composeWrap.hidden = !room || !profile.name;
        guestJoinBar.hidden = !room || Boolean(profile.name);

        if (profile.account) void loadCloudRooms();
        else {
            cloudRooms = [];
            renderCloudRooms();
        }
    }

    function openProfile() {
        const isAcc = Boolean(profile.account);
        byId('identityAccountBanner').hidden = !isAcc;
        byId('accountProfileHint').hidden = !isAcc;
        byId('guestProfileFields').hidden = isAcc;
        byId('profileSave').hidden = isAcc;
        byId('accountProfileLink').hidden = !isAcc;

        if (isAcc) {
            byId('identityBannerName').textContent = `${profile.name} (@${profile.login})`;
            const img = byId('identityBannerAvatar');
            if (profile.avatarUrl) {
                img.src = profile.avatarUrl;
                img.hidden = false;
            } else {
                img.hidden = true;
            }
        } else {
            byId('nicknameInput').value = profile.name || '';
            byId('profileColor').value = /^#[a-f0-9]{6}$/i.test(profile.color) ? profile.color : '#5874dd';
        }
        byId('profileDialog').showModal();
    }

    byId('profileForm').onsubmit = (e) => {
        e.preventDefault();
        if (profile.account) return;
        const name = byId('nicknameInput').value.trim();
        if (!name) return;
        guest.name = name;
        guest.color = byId('profileColor').value;
        localStorage.setItem('qc-profile', JSON.stringify(guest));
        updateProfile();
        byId('profileDialog').close();
        if (room) input.focus();
    };

    byId('colorSwatches').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-color]');
        if (btn) byId('profileColor').value = btn.dataset.color;
    });

    byId('profileButton').onclick = openProfile;
    byId('quickSetNicknameBtn').onclick = openProfile;
    window.addEventListener('quark-user-updated', updateProfile);
    window.addEventListener('storage', updateProfile);

    // ── Rail & Inspector Navigation ──
    function setRail(open) {
        byId('chatRail').classList.toggle('qc-closed', !open);
        byId('mobileMenuBtn').setAttribute('aria-expanded', String(open));
        byId('railBackdrop').hidden = !(open && mobileMQ.matches);
    }
    byId('mobileMenuBtn').onclick = () => setRail(byId('chatRail').classList.contains('qc-closed'));
    byId('closeChatRail').onclick = () => setRail(false);
    byId('railBackdrop').onclick = () => setRail(false);

    function setInspector(open, tabName) {
        const panel = byId('roomInspector');
        panel.hidden = !open;
        byId('toggleInspectorBtn').setAttribute('aria-pressed', String(open));
        if (open) {
            if (tabName) selectInspectorTab(tabName);
            renderInspector();
        }
    }
    function selectInspectorTab(name) {
        document.querySelectorAll('.qc-itab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.itab === name)));
        document.querySelectorAll('.qc-ipanel').forEach((p) => { p.hidden = p.dataset.ipanel !== name; });
    }
    document.querySelectorAll('.qc-itab').forEach((t) => {
        t.addEventListener('click', () => selectInspectorTab(t.dataset.itab));
    });
    byId('toggleInspectorBtn').onclick = () => setInspector(byId('roomInspector').hidden);
    byId('closeInspectorBtn').onclick = () => setInspector(false);
    byId('securityPill').onclick = () => setInspector(true, 'info');
    byId('headerAvatarStack').onclick = () => setInspector(true, 'members');

    document.querySelectorAll('[data-close]').forEach((el) => {
        el.addEventListener('click', () => byId(el.dataset.close)?.close());
    });
    document.querySelectorAll('[data-join-room]').forEach((btn) => {
        btn.addEventListener('click', () => void join(btn.dataset.joinRoom));
    });

    // ── Room Lists (Recent + Cloud Synced) ──
    function saveRecentRoom(code, title, isPrivate) {
        const raw = stored('qc-recentRooms', stored('recentRooms', []));
        const normalized = raw.map((item) => typeof item === 'string' ? { code: item, title: item } : item)
            .filter((item) => item && validRoom(item.code) && item.code !== code);
        normalized.unshift({ code, title: title || code, private: Boolean(isPrivate) });
        localStorage.setItem('qc-recentRooms', JSON.stringify(normalized.slice(0, 14)));
        updateRooms();
    }

    function removeRecentRoom(code) {
        const raw = stored('qc-recentRooms', stored('recentRooms', []));
        const next = raw.map((item) => typeof item === 'string' ? { code: item, title: item } : item)
            .filter((item) => item && item.code !== code);
        localStorage.setItem('qc-recentRooms', JSON.stringify(next));
        updateRooms();
    }

    byId('clearRecentRooms').onclick = () => {
        localStorage.removeItem('qc-recentRooms');
        updateRooms();
        inform('已清空最近访问列表');
    };

    function buildRoomItem(entry, removable) {
        const isManaged = MANAGED_PATTERN.test(entry.code);
        const btn = node('button', 'qc-room-item');
        btn.type = 'button';
        if (entry.code === room) btn.setAttribute('aria-current', 'true');

        const iconWrap = node('span', 'qc-room-item-icon');
        iconWrap.append(iconEl(entry.private ? 'fas fa-lock' : (isManaged ? 'fas fa-shield-alt' : 'fas fa-hashtag')));

        const meta = node('span', 'qc-room-item-meta');
        meta.append(
            node('span', 'qc-room-item-title', entry.title || entry.code),
            node('span', 'qc-room-item-sub', isManaged
                ? (entry.role === 'owner' ? '加密房 · 房主' : (entry.private ? '口令加密房' : '限时加密房'))
                : '公开房间')
        );

        btn.append(iconWrap, meta);
        btn.addEventListener('click', () => void join(entry.code));

        if (removable) {
            const rm = node('span', 'qc-room-remove');
            rm.setAttribute('role', 'button');
            rm.setAttribute('title', '从列表移除');
            rm.append(iconEl('fas fa-times'));
            rm.addEventListener('click', (e) => {
                e.stopPropagation();
                removeRecentRoom(entry.code);
            });
            btn.append(rm);
        }
        return btn;
    }

    function updateRooms() {
        const raw = stored('qc-recentRooms', stored('recentRooms', []));
        const container = byId('roomList');
        container.replaceChildren();
        const items = raw.map((item) => typeof item === 'string' ? { code: item, title: item } : item)
            .filter((item) => item && typeof item.code === 'string' && validRoom(item.code));
        items.forEach((item) => container.append(buildRoomItem(item, true)));
        if (!items.length) container.append(node('p', 'qc-room-empty', '访问过的房间会自动记录在这里'));
    }

    async function loadCloudRooms() {
        try {
            const data = await api('my-rooms', {});
            cloudRooms = Array.isArray(data.rooms) ? data.rooms : [];
            renderCloudRooms();
        } catch {
            // silent
        }
    }

    function renderCloudRooms() {
        const section = byId('cloudRoomsSection');
        const container = byId('cloudRoomList');
        container.replaceChildren();
        section.hidden = !cloudRooms.length;
        byId('cloudRoomsCount').textContent = String(cloudRooms.length);
        cloudRooms.forEach((item) => container.append(buildRoomItem(item, false)));
    }

    // ── Backend API & Firebase Legacy Fallback ──
    async function api(action, payload) {
        const response = await fetch('__API_BASE__/api/db?view=chat-room', {
            method: 'POST',
            headers: getAuthHeaders(),
            credentials: 'include',
            body: JSON.stringify({ action, member: deviceId, ...payload }),
            signal: AbortSignal.timeout(18000)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw Object.assign(new Error(data.error || '聊天室服务暂不可用'), { status: response.status, ...data });
        }
        return data;
    }

    function managedCall(action, payload = {}, session = managed) {
        return api(action, { ...payload, code: session.code, token: session.token });
    }

    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.onload = resolve;
            s.onerror = () => { s.remove(); reject(new Error('Script load failed')); };
            document.head.append(s);
        });
    }

    function getDatabase() {
        if (!databasePromise) {
            databasePromise = (async () => {
                if (!window.firebase?.SDK_VERSION) await loadScript('https://www.gstatic.com/firebasejs/8.10.0/firebase-app.js');
                if (!window.firebase?.database?.ServerValue) await loadScript('https://www.gstatic.com/firebasejs/8.10.0/firebase-database.js');
                return window.QuarkFirebaseReady.ensureDatabase({ loadConfig: true });
            })().catch((err) => { databasePromise = null; throw err; });
        }
        return databasePromise;
    }

    // ── Connection & Header Status ──
    function updateConnection() {
        const label = byId('connection');
        const pill = byId('securityPill');
        const pillText = byId('securityPillText');
        const typeIcon = byId('roomTypeIcon');
        const countStr = presenceCount === null ? '连接中' : `${presenceCount} 人在线`;

        if (!room) {
            label.textContent = '选择一个房间或新建加密房间开始对话';
            pill.hidden = true;
            return;
        }
        pill.hidden = false;

        if (managed) {
            typeIcon.replaceChildren(iconEl(managed.private ? 'fas fa-lock' : 'fas fa-shield-alt'));
            pill.classList.remove('is-public');
            pillText.textContent = managed.private ? '口令加密 · AES-256' : 'AES-256 加密';
            const expStr = `${dateLabel.format(managed.expiresAt)} ${timeLabel.format(managed.expiresAt)} 到期`;
            label.textContent = !online
                ? '正在重新连接…'
                : `${countStr} · ${managed.loginOnly ? '仅登录成员 · ' : ''}${expStr}`;
        } else {
            typeIcon.replaceChildren(iconEl('fas fa-globe'));
            pill.classList.add('is-public');
            pillText.textContent = '公开频道';
            label.textContent = !online ? '正在重新连接…' : `${countStr} · 公开聊天频道`;
        }
        renderHeaderAvatarStack();
        renderPinnedBanner();
    }

    function renderHeaderAvatarStack() {
        const stack = byId('headerAvatarStack');
        stack.replaceChildren();
        onlineMembers.slice(0, 4).forEach((m) => {
            const dot = node('span', 'qc-stack-dot');
            dot.style.backgroundColor = m.color || '#5874dd';
            dot.title = m.nickname;
            if (m.avatarUrl) {
                const img = node('img');
                img.src = m.avatarUrl;
                img.alt = '';
                img.referrerPolicy = 'no-referrer';
                img.onerror = () => { img.remove(); dot.textContent = [...m.nickname][0]; };
                dot.append(img);
            } else {
                dot.textContent = [...(m.nickname || '?')][0];
            }
            stack.append(dot);
        });
    }

    function renderPinnedBanner() {
        const banner = byId('pinnedBanner');
        if (!managed || pinnedDismissed || (!managed.pinnedKey && !managed.announcement)) {
            banner.hidden = true;
            return;
        }
        banner.hidden = false;
        if (managed.pinnedKey && managed.pinnedText) {
            byId('pinnedBannerLabel').textContent = '置顶消息';
            byId('pinnedBannerText').textContent = managed.pinnedText;
            byId('pinnedBannerBtn').onclick = () => void reveal(managed.pinnedKey);
        } else {
            byId('pinnedBannerLabel').textContent = '房间公告';
            byId('pinnedBannerText').textContent = managed.announcement;
            byId('pinnedBannerBtn').onclick = () => setInspector(true, 'info');
        }
    }
    byId('dismissPinnedBanner').onclick = () => {
        pinnedDismissed = true;
        byId('pinnedBanner').hidden = true;
    };

    // ── Join, Create, Poll, Disconnect ──
    function disconnectRoom() {
        clearTimeout(pollTimer);
        if (managed) void managedCall('leave').catch(() => {});
        managed = null;
        onlineMembers = [];
        typingUsers = [];
        renderTypingIndicator();
        if (presenceRef) presenceRef.off('value', presenceListener);
        if (presenceEntry) {
            const e = presenceEntry;
            void e.remove().then(() => e.onDisconnect().cancel()).catch(() => {});
        }
        presenceRef = null;
        presenceEntry = null;
        presenceCount = null;
    }

    function openAccess(code) {
        byId('accessCode').value = code;
        byId('accessPassword').value = '';
        byId('accessError').textContent = '';
        byId('accessDialog').showModal();
    }

    async function enterManaged(code, password) {
        const active = ++requestVersion;
        try {
            const token = sessionStorage.getItem(roomStorage('token', code));
            const session = await api('join', { code, token, password });
            if (active !== requestVersion) return;
            if (byId('accessDialog').open) byId('accessDialog').close();
            sessionStorage.setItem(roomStorage('token', code), session.token);
            await join(code, session);
        } catch (err) {
            if (active !== requestVersion) return;
            if (err.requireLogin) {
                inform('该房间仅限已登录博客账号进入，正在引导登录…');
                openProfile();
                return;
            }
            if (byId('accessDialog').open) byId('accessError').textContent = err.message;
            else if (err.status === 401 || err.status === 403) openAccess(code);
            else inform(err.message || '无法加入房间');
        }
    }

    byId('accessForm').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type=submit]');
        btn.disabled = true;
        try { await enterManaged(byId('accessCode').value, byId('accessPassword').value); }
        finally { btn.disabled = false; }
    };
    byId('accessDialog').addEventListener('close', () => { requestVersion++; });

    function openCreateDialog() {
        byId('createError').textContent = '';
        byId('createDialog').showModal();
    }
    byId('createRoom').onclick = openCreateDialog;
    byId('emptyCreateBtn').onclick = openCreateDialog;

    byId('createForm').onsubmit = async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const btn = form.querySelector('button[type=submit]');
        const active = ++requestVersion;
        btn.disabled = true;
        byId('createError').textContent = '';
        try {
            const session = await api('create', {
                title: byId('createTitle').value,
                password: byId('createPassword').value,
                hours: Number(byId('createRetention').value),
                announcement: byId('createAnnouncement').value,
                loginOnly: byId('createLoginOnly').checked
            });
            if (active !== requestVersion || !byId('createDialog').open) return;
            sessionStorage.setItem(roomStorage('token', session.code), session.token);
            byId('createDialog').close();
            form.reset();
            await join(session.code, session);
            if (profile.account) void loadCloudRooms();
            inform('加密房间已创建，可点击右上角分享邀请好友');
        } catch (err) {
            byId('createError').textContent = err.message;
        } finally {
            btn.disabled = false;
        }
    };

    async function poll(session, active) {
        if (active !== version) return;
        try {
            const update = await managedCall('poll', {
                revision: session.revision || '',
                metaVersion: session.metaVersion || '',
                typingSig: typingUsers.join(','),
                profile: { nickname: profile.name || '访客', avatarUrl: profile.avatarUrl || '', color: profile.color || '#5874dd' }
            }, session);
            if (active !== version) return;
            online = true;
            presenceCount = update.online;
            onlineMembers = Array.isArray(update.members) ? update.members : [];
            typingUsers = Array.isArray(update.typing) ? update.typing : [];
            session.revision = update.revision;
            if (update.roomMeta) {
                session.title = update.roomMeta.title;
                session.announcement = update.roomMeta.announcement;
                session.pinnedKey = update.roomMeta.pinnedKey;
                session.pinnedText = update.roomMeta.pinnedText;
                session.pinnedBy = update.roomMeta.pinnedBy;
                session.loginOnly = update.roomMeta.loginOnly;
                session.metaVersion = update.roomMeta.version;
                pinnedDismissed = false;
                byId('currentRoomTitle').textContent = session.title;
                saveRecentRoom(session.code, session.title, session.private);
            }
            if (update.items) acceptMessages(update.items, active, update.hasMore);
            renderTypingIndicator();
            if (!byId('roomInspector').hidden) renderInspector();
        } catch (err) {
            if (active !== version) return;
            if ([401, 404, 410].includes(err.status)) {
                online = false;
                received = false;
                messages.clear();
                messageRows.clear();
                list.replaceChildren();
                byId('moreHistory').hidden = true;
                byId('jumpBar').hidden = true;
                byId('connection').textContent = err.message;
                composeWrap.hidden = true;
                sessionStorage.removeItem(roomStorage('token', room));
                resetComposer();
                inform(err.message);
                return;
            }
            online = false;
        }
        updateConnection();
        updateComposer();
        // Fast reconnect for long-poll (almost zero latency!)
        pollTimer = setTimeout(() => void poll(session, active), document.hidden ? 6000 : 400);
    }

    async function join(name, session) {
        if (/^QC-/i.test(name) && !session) {
            if (!MANAGED_PATTERN.test(name.toUpperCase())) {
                inform('房间号格式有误，请检查邀请链接。');
                return;
            }
            await enterManaged(name.toUpperCase());
            return;
        }
        requestVersion++;
        if (!validRoom(name)) {
            inform('请输入有效房间号（不能包含 . # $ [ ] /）。');
            return;
        }
        if (room === name && online) return;
        if (room && !managed) localStorage.setItem(roomStorage('draft'), input.value);
        disconnectRoom();
        managed = session || null;
        if (query) query.off('value', queryListener);
        if (connectionRef) connectionRef.off('value', connectionListener);

        const active = ++version;
        room = name;
        reference = null;
        query = null;
        connectionRef = null;
        received = false;
        online = false;
        pinnedDismissed = false;
        recentKeys = new Set();
        latestKey = '';
        historyCursor = '';
        unread = 0;
        tabUnread = 0;
        lastRead = managed?.private ? '' : localStorage.getItem(roomStorage('read')) || '';
        messages.clear();
        messageRows.clear();
        list.replaceChildren();
        resetComposer();

        byId('roomInput').value = '';
        input.value = managed ? '' : localStorage.getItem(roomStorage('draft')) || '';
        byId('currentRoomTitle').textContent = managed?.title || `# ${room}`;
        byId('connection').textContent = '连接中…';
        byId('chatEmpty').hidden = true;
        byId('moreHistory').hidden = true;
        byId('roomActions').hidden = false;

        const url = new URL(location.href);
        url.searchParams.set('room', room);
        history.replaceState(null, '', url);
        saveRecentRoom(room, managed?.title || room, managed?.private);
        updateProfile();
        updateConnection();
        updatePageTitle();
        updateJump();
        if (mobileMQ.matches) setRail(false);

        if (managed) {
            void poll(managed, active);
            return;
        }

        // Legacy public RTDB room
        try {
            const database = await getDatabase();
            if (active !== version) return;
            reference = database.ref('chatrooms/' + name + '/messages');
            query = reference.orderByKey().limitToLast(PAGE_SIZE);
            presenceRef = database.ref('chatrooms/' + name + '/presence');
            presenceEntry = presenceRef.child(crypto.randomUUID());
            presenceListener = (snap) => {
                if (active !== version) return;
                presenceCount = snap.numChildren();
                updateConnection();
            };
            presenceRef.on('value', presenceListener, () => { presenceCount = null; });
            connectionRef = database.ref('.info/connected');
            connectionListener = (snap) => {
                online = snap.val() === true;
                if (online) {
                    const entry = presenceEntry;
                    entry.onDisconnect().remove().then(() => {
                        if (active === version) return entry.set(true);
                        return entry.onDisconnect().cancel();
                    }).catch(() => {});
                }
                updateConnection();
                updateComposer();
            };
            connectionRef.on('value', connectionListener);
            queryListener = (snap) => {
                const items = [];
                snap.forEach((child) => { items.push([child.key, child.val()]); });
                acceptMessages(items, active);
            };
            query.on('value', queryListener, () => {
                online = false;
                byId('connection').textContent = '连接失败，请重试';
                updateComposer();
            });
        } catch {
            if (active === version) {
                online = false;
                byId('connection').textContent = '无法连接到公开房间服务';
                updateComposer();
            }
        }
    }

    byId('roomForm').onsubmit = (e) => {
        e.preventDefault();
        void join(byId('roomInput').value.trim());
    };

    // ── Messages Ingestion & Notifications ──
    function isMentioningMe(msg) {
        if (!profile.name || !msg) return false;
        if (Array.isArray(msg.mentions) && msg.mentions.includes(profile.name)) return true;
        if (typeof msg.text === 'string' && msg.text.includes('@' + profile.name)) return true;
        return false;
    }

    function acceptMessages(items, active, hasMore = items.length >= PAGE_SIZE) {
        if (active !== version) return;
        const shouldFollow = nearBottom() && !document.hidden && (!unread || !lastRead);
        const nextKeys = new Set();
        let unseen = 0;

        items.forEach(([key, value]) => {
            nextKeys.add(key);
            if (value && typeof value === 'object') {
                messages.set(key, value);
                if (received && key > latestKey && value.sender !== deviceId && !value.recalled) {
                    unseen++;
                    notifyIncoming(value);
                }
            }
        });

        const first = nextKeys.values().next().value;
        if (!historyCursor && first) historyCursor = first;
        recentKeys.forEach((key) => {
            if (!nextKeys.has(key) && (!first || key > first || !hasMore)) messages.delete(key);
        });
        recentKeys = nextKeys;
        const prevLatest = latestKey;
        latestKey = Array.from(nextKeys).at(-1) || '';
        byId('moreHistory').hidden = byId('moreHistory').dataset.exhausted === String(active) || !hasMore;

        if (!received) {
            unread = lastRead ? [...nextKeys].filter((k) => k > lastRead).length : 0;
        } else if (!shouldFollow && unseen) {
            if (!unread) lastRead = managed?.private ? prevLatest : localStorage.getItem(roomStorage('read')) || '';
            unread += unseen;
        }
        if (document.hidden && unseen) {
            tabUnread += unseen;
            updatePageTitle();
        }

        const wasReceived = received;
        received = true;
        render();
        updatePendingTaskBadge();
        if ((!wasReceived && !unread) || (wasReceived && shouldFollow)) scrollLatest();
        else if (!wasReceived && messageRows.has(lastRead)) messageRows.get(lastRead).scrollIntoView({ block: 'center' });
        updateJump();
    }

    function notifyIncoming(msg) {
        const mentioned = isMentioningMe(msg);
        if (settings.mentionOnly && !mentioned) return;
        if (settings.soundEnabled && (document.hidden || !document.hasFocus() || mentioned)) {
            playNotificationSound();
        }
        if (!document.hidden || !settings.desktopNotify || window.Notification?.permission !== 'granted') return;
        const hideBody = settings.hideNotifyPreview || managed?.private;
        const body = hideBody ? '收到一条新消息' : `${msg.nickname || '访客'}：${excerpt(msg)}`;
        const title = managed?.title ? `${managed.title} · 夸克聊天室` : `夸克聊天室 · ${room}`;
        try { new Notification(title, { body, tag: 'qc-' + room }); }
        catch { /* ignore */ }
    }

    function updateNotificationsBtn() {
        const on = settings.desktopNotify && window.Notification?.permission === 'granted';
        const btn = byId('notifications');
        btn.setAttribute('aria-pressed', String(on));
        btn.setAttribute('aria-label', on ? '关闭桌面通知' : '开启桌面通知');
        btn.replaceChildren(iconEl(on ? 'fas fa-bell' : 'far fa-bell'));
    }

    byId('notifications').onclick = async () => {
        if (!window.Notification) { inform('此浏览器不支持桌面通知'); return; }
        const perm = await Notification.requestPermission();
        settings.desktopNotify = perm === 'granted' ? !settings.desktopNotify : false;
        saveSettings();
        inform(perm === 'granted' ? (settings.desktopNotify ? '已开启桌面通知' : '已关闭桌面通知') : '浏览器未授予通知权限');
    };

    // ── Safe Rich Markdown Renderer (Pure DOM, Zero XSS) ──
    function renderInlineRich(container, text) {
        // Parse inline code `...`, bold **...**, links https://..., @mentions
        const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|https?:\/\/[^\s<>()]+|@[^\s@，。！？,.:;]+)/g;
        let lastIndex = 0;
        let match;
        while ((match = tokenRe.exec(text)) !== null) {
            if (match.index > lastIndex) {
                container.append(document.createTextNode(text.slice(lastIndex, match.index)));
            }
            const token = match[0];
            if (token.startsWith('`') && token.endsWith('`')) {
                container.append(node('code', '', token.slice(1, -1)));
            } else if (token.startsWith('**') && token.endsWith('**')) {
                container.append(node('strong', '', token.slice(2, -2)));
            } else if (token.startsWith('http://') || token.startsWith('https://')) {
                const a = node('a', '', token);
                a.href = token;
                a.target = '_blank';
                a.rel = 'noopener noreferrer nofollow';
                container.append(a);
            } else if (token.startsWith('@')) {
                container.append(node('span', 'qc-mention', token));
            } else {
                container.append(document.createTextNode(token));
            }
            lastIndex = tokenRe.lastIndex;
        }
        if (lastIndex < text.length) {
            container.append(document.createTextNode(text.slice(lastIndex)));
        }
    }

    function buildRichText(rawText) {
        const str = String(rawText || '').slice(0, 3200);
        if (!settings.markdown) return node('p', 'qc-text', str);

        const wrap = node('div', 'qc-text');
        const fenceRe = /```(\w*)\n([\s\S]*?)```/g;
        let last = 0;
        let m;
        while ((m = fenceRe.exec(str)) !== null) {
            const before = str.slice(last, m.index).trim();
            if (before) {
                const p = node('p');
                renderInlineRich(p, before);
                wrap.append(p);
            }
            const lang = m[1] || 'code';
            const codeText = m[2].replace(/\n$/, '');
            const block = node('div', 'qc-code-block');
            const head = node('div', 'qc-code-block-head');
            head.append(node('span', '', lang));
            const copyBtn = node('button', 'qc-text-btn', '复制');
            copyBtn.type = 'button';
            copyBtn.onclick = async () => {
                try { await navigator.clipboard.writeText(codeText); inform('代码已复制'); }
                catch { inform('复制失败'); }
            };
            head.append(copyBtn);
            const pre = node('pre');
            pre.append(node('code', '', codeText));
            block.append(head, pre);
            wrap.append(block);
            last = fenceRe.lastIndex;
        }
        const tail = str.slice(last);
        if (tail) renderInlineRich(wrap, tail);
        return wrap;
    }

    // ── Message Actions (Recall, React, Vote, Pin, Burn, Context Menu) ──
    function canRecall(msg) {
        if (!managed || !msg || msg.recalled) return false;
        if (managed.role === 'owner') return true;
        if (msg.sender !== deviceId) return false;
        const maxAge = profile.account ? 5 * 60_000 : 2 * 60_000;
        return Date.now() - Number(msg.timestamp || 0) <= maxAge;
    }

    async function doRecall(key, msg) {
        if (!managed) return;
        try {
            if (msg.sender === deviceId && msg.text) lastRecalledDraft.set(key, msg.text);
            const { item } = await managedCall('recall', { key, nickname: profile.name || '成员' });
            messages.set(...item);
            render();
            inform('消息已撤回');
        } catch (err) {
            inform(err.message || '撤回失败');
        }
    }

    async function doReact(key, emoji) {
        if (!managed) { inform('表情回应仅在加密房间支持'); return; }
        try {
            const { item } = await managedCall('react', { key, emoji });
            messages.set(...item);
            render();
        } catch (err) {
            inform(err.message || '回应失败');
        }
    }

    async function doVote(key, optionIndex) {
        if (!managed) { inform('实时投票仅在加密房间支持'); return; }
        try {
            const { item } = await managedCall('vote', { key, optionIndex });
            messages.set(...item);
            render();
        } catch (err) {
            inform(err.message || '投票失败');
        }
    }

    async function doPin(key) {
        if (!managed) return;
        try {
            const isSame = managed.pinnedKey === key;
            const { roomMeta } = await managedCall('pin', { key: isSame ? '' : key, nickname: profile.name || '房主' });
            managed.pinnedKey = roomMeta.pinnedKey;
            managed.pinnedText = roomMeta.pinnedText;
            managed.pinnedBy = roomMeta.pinnedBy;
            managed.metaVersion = roomMeta.version;
            pinnedDismissed = false;
            renderPinnedBanner();
            inform(isSame ? '已取消置顶' : '已置顶该消息');
        } catch (err) {
            inform(err.message || '置顶操作失败');
        }
    }

    function openContextMenu(e, key, msg) {
        e.preventDefault();
        const menu = byId('msgContextMenu');
        menu.replaceChildren();
        const addBtn = (icon, label, fn, danger = false) => {
            const b = node('button', danger ? 'is-danger' : '');
            b.type = 'button';
            b.append(iconEl(icon), node('span', '', label));
            b.onclick = () => { closeContextMenu(); fn(); };
            menu.append(b);
        };

        addBtn('fas fa-reply', '引用回复', () => startReply(key, msg));
        if (msg.text && !msg.burn) {
            addBtn('far fa-copy', '复制文本', async () => {
                try { await navigator.clipboard.writeText(msg.text); inform('已复制到剪贴板'); }
                catch { inform('无法访问剪贴板'); }
            });
        }
        if (managed) {
            menu.append(node('div', 'qc-context-sep'));
            addBtn('far fa-thumbs-up', '点赞回应 👍', () => void doReact(key, '👍'));
            if (managed.role === 'owner') {
                addBtn('fas fa-thumbtack', managed.pinnedKey === key ? '取消置顶' : '置顶消息', () => void doPin(key));
            }
            if (canRecall(msg)) {
                menu.append(node('div', 'qc-context-sep'));
                addBtn('fas fa-undo', '撤回消息', () => void doRecall(key, msg), true);
            }
        }

        menu.hidden = false;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const rect = menu.getBoundingClientRect();
        menu.style.left = Math.min(e.clientX, vw - rect.width - 10) + 'px';
        menu.style.top = Math.min(e.clientY, vh - rect.height - 10) + 'px';
    }

    function closeContextMenu() {
        byId('msgContextMenu').hidden = true;
    }
    document.addEventListener('click', (e) => {
        if (!e.target.closest('#msgContextMenu')) closeContextMenu();
        if (!e.target.closest('#emojiPopover') && !e.target.closest('#emojiBtn')) byId('emojiPopover').hidden = true;
        if (!e.target.closest('#suggestPopover') && e.target !== input) closeSuggest();
    });

    function startReply(key, msg) {
        if (!profile.name) { openProfile(); return; }
        reply = { id: key, name: String(msg.nickname || '访客').slice(0, 32), text: excerpt(msg) };
        updateComposer();
        input.focus();
    }

    // ── Build Message Row ──
    function buildRow(key, msg, isGrouped) {
        if (msg.recalled) {
            const sys = node('li', 'qc-system-msg');
            sys.dataset.message = key;
            sys.append(node('span', '', `${msg.recalledBy || msg.nickname || '成员'} 撤回了一条消息`));
            if (lastRecalledDraft.has(key)) {
                const reedit = node('button', 'qc-reedit-btn', '重新编辑');
                reedit.type = 'button';
                reedit.onclick = () => {
                    input.value = lastRecalledDraft.get(key) || '';
                    lastRecalledDraft.delete(key);
                    autoGrowTextarea();
                    input.focus();
                    render();
                };
                sys.append(reedit);
            }
            return sys;
        }

        const name = String(msg.nickname || '访客').slice(0, 32);
        const own = msg.sender === deviceId;
        const mentionedMe = !own && isMentioningMe(msg);
        const cls = ['qc-message'];
        if (own) cls.push('qc-own');
        if (isGrouped) cls.push('is-grouped');
        if (mentionedMe) cls.push('is-mentioning-me');

        const row = node('li', cls.join(' '));
        row.tabIndex = -1;
        row.dataset.message = key;
        row.addEventListener('contextmenu', (e) => openContextMenu(e, key, msg));

        // Avatar column
        const avatarCol = node('div', 'qc-avatar-col');
        const avatar = node('span', 'qc-avatar', [...name][0]);
        if (typeof msg.color === 'string' && /^#[a-f\d]{3,8}$/i.test(msg.color)) {
            avatar.style.backgroundColor = msg.color;
        }
        avatar.title = `点击 @${name}`;
        avatar.onclick = () => insertMention(name);
        const photoUrl = safeAvatarUrl(msg.avatarUrl);
        if (photoUrl) {
            const img = node('img');
            img.src = photoUrl;
            img.alt = '';
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.onerror = () => img.remove();
            avatar.append(img);
        }
        avatarCol.append(avatar);
        if (isGrouped) avatarCol.append(node('span', 'qc-group-time', formatDate(timeLabel, msg.timestamp)));

        const body = node('div', 'qc-body');
        const meta = node('div', 'qc-meta');
        const nameBtn = node('strong', 'qc-sender-name', name);
        nameBtn.onclick = () => insertMention(name);
        meta.append(nameBtn);

        if (msg.role === 'owner') {
            const ob = node('span', 'qc-badge-owner');
            ob.append(iconEl('fas fa-crown'), document.createTextNode('房主'));
            meta.append(ob);
        }
        if (msg.verified) {
            const vb = node('span', 'qc-badge-verified');
            vb.title = msg.accountLogin ? `博客认证账号 @${msg.accountLogin}` : '博客已认证账号';
            vb.append(iconEl('fas fa-check-circle'), document.createTextNode('认证'));
            meta.append(vb);
        } else if (managed) {
            meta.append(node('span', 'qc-badge-guest', '访客'));
        }
        meta.append(node('time', '', formatDate(timeLabel, msg.timestamp)));

        const bubbleWrap = node('div', 'qc-bubble-wrap');
        const bubble = node('div', 'qc-bubble');

        // Quote
        if (msg.reply?.id) {
            const q = node('button', 'qc-quote');
            q.type = 'button';
            q.append(iconEl('fas fa-reply'), node('span', '', `${msg.reply.name || '引用'}：${String(msg.reply.text || '').slice(0, 100)}`));
            q.onclick = () => void reveal(msg.reply.id);
            bubble.append(q);
        }

        // Burn-after-reading content vs regular content
        if (msg.burn) {
            if (msg.burn.burned) {
                const bt = node('p', 'qc-burned-text');
                bt.append(iconEl('fas fa-fire'), document.createTextNode('该阅后即焚消息已销毁'));
                bubble.append(bt);
            } else {
                const box = node('div', 'qc-burn-box');
                const head = node('div', 'qc-burn-head');
                head.append(node('span', '', `🔥 阅后即焚消息 (${msg.burn.seconds || 15}s)`));
                const timerSpan = node('span', '');
                head.append(timerSpan);
                box.append(head);

                const revealedContent = node('div');
                revealedContent.hidden = true;
                if (msg.text) revealedContent.append(buildRichText(msg.text));

                const revealBtn = node('button', 'qc-burn-reveal-btn', '点击查看私密内容');
                revealBtn.type = 'button';
                revealBtn.onclick = () => {
                    revealBtn.hidden = true;
                    revealedContent.hidden = false;
                    let left = Number(msg.burn.seconds) || 15;
                    timerSpan.textContent = `${left}s 后销毁`;
                    if (burnTimers.has(key)) clearInterval(burnTimers.get(key));
                    const iv = setInterval(async () => {
                        left -= 1;
                        if (left <= 0) {
                            clearInterval(iv);
                            burnTimers.delete(key);
                            if (managed) {
                                try {
                                    const { item } = await managedCall('burn', { key });
                                    messages.set(...item);
                                    render();
                                } catch { /* ignore */ }
                            } else {
                                messages.set(key, { ...msg, text: '', burn: { ...msg.burn, burned: true } });
                                render();
                            }
                        } else {
                            timerSpan.textContent = `${left}s 后销毁`;
                        }
                    }, 1000);
                    burnTimers.set(key, iv);
                };
                box.append(revealBtn, revealedContent);
                bubble.append(box);
            }
        } else {
            if (msg.text) bubble.append(buildRichText(msg.text));
            const imgSrc = safeImageSrc(msg.image);
            if (imgSrc) {
                const photoBtn = node('button', 'qc-photo');
                photoBtn.type = 'button';
                const img = node('img');
                img.src = imgSrc;
                img.alt = `查看 ${name} 发送的图片`;
                img.loading = 'lazy';
                photoBtn.append(img);
                photoBtn.onclick = () => {
                    byId('expandedImage').src = imgSrc;
                    byId('expandedImageMeta').textContent = `${name} · ${formatDate(timeLabel, msg.timestamp)}`;
                    byId('expandedImageDownload').href = imgSrc;
                    byId('imageDialog').showModal();
                };
                bubble.append(photoBtn);
            }
        }

        // Task Card
        if (msg.task?.title) {
            const done = msg.task.done === true;
            const card = node('div', done ? 'qc-task-card is-done' : 'qc-task-card');
            const chk = node('button', 'qc-task-check');
            chk.type = 'button';
            chk.setAttribute('aria-label', done ? '重新打开待办' : '标为完成');
            if (done) chk.append(iconEl('fas fa-check'));
            chk.onclick = async () => {
                if (!online || !profile.name) { inform('请先设置昵称'); return; }
                chk.disabled = true;
                try {
                    const active = version;
                    if (managed) {
                        const { item } = await managedCall('task', { key, done: !done, nickname: profile.name });
                        if (active === version) { messages.set(...item); render(); updatePendingTaskBadge(); }
                    } else if (reference) {
                        const taskRef = reference.child(key).child('task');
                        if (!recentKeys.has(key)) await taskRef.once('value');
                        await taskRef.transaction((t) => t && t.done === done ? { ...t, done: !done, by: profile.name } : undefined);
                    }
                } catch { inform('待办更新失败'); }
                finally { chk.disabled = false; }
            };
            const tb = node('div', 'qc-task-body');
            tb.append(
                node('span', 'qc-task-title', String(msg.task.title).slice(0, 160)),
                node('span', 'qc-task-meta', done ? `已完成 · ${msg.task.by || '成员'}` : '待处理 · 点击左侧勾选')
            );
            card.append(chk, tb);
            bubble.append(card);
        }

        // Poll Card
        if (msg.poll?.question && Array.isArray(msg.poll.options)) {
            const card = node('div', 'qc-poll-card');
            const title = node('div', 'qc-poll-title');
            title.append(iconEl('fas fa-chart-bar'), node('span', '', msg.poll.question));
            card.append(title);

            const votesObj = msg.poll.votes && typeof msg.poll.votes === 'object' ? msg.poll.votes : {};
            const counts = msg.poll.options.map(() => 0);
            let totalVotes = 0;
            const myActorPrefix = `m:${deviceId.slice(0, 12)}`;
            let myChoices = [];
            for (const [actor, picks] of Object.entries(votesObj)) {
                if (!Array.isArray(picks)) continue;
                picks.forEach((idx) => {
                    if (idx >= 0 && idx < counts.length) { counts[idx]++; totalVotes++; }
                });
                if (actor === myActorPrefix) myChoices = picks;
            }

            const optsWrap = node('div', 'qc-poll-options');
            msg.poll.options.forEach((optLabel, idx) => {
                const pct = totalVotes ? Math.round((counts[idx] / totalVotes) * 100) : 0;
                const optBtn = node('button', myChoices.includes(idx) ? 'qc-poll-opt is-voted' : 'qc-poll-opt');
                optBtn.type = 'button';
                const bar = node('span', 'qc-poll-bar');
                bar.style.width = pct + '%';
                optBtn.append(
                    bar,
                    node('span', 'qc-poll-opt-label', optLabel),
                    node('span', 'qc-poll-opt-count', `${counts[idx]} 票 (${pct}%)`)
                );
                optBtn.onclick = () => void doVote(key, idx);
                optsWrap.append(optBtn);
            });
            card.append(optsWrap, node('div', 'qc-poll-foot', `${totalVotes} 人次投票 · ${msg.poll.multi ? '多选' : '单选'}`));
            bubble.append(card);
        }

        // Hover Floating Glass Action Capsule
        const hoverBar = node('div', 'qc-hover-actions');
        if (managed) {
            QUICK_REACTIONS.slice(0, 3).forEach((em) => {
                const b = node('button', '', em);
                b.type = 'button';
                b.title = `回应 ${em}`;
                b.onclick = () => void doReact(key, em);
                hoverBar.append(b);
            });
            hoverBar.append(node('span', 'qc-hover-sep'));
        }
        const replyBtn = node('button');
        replyBtn.type = 'button';
        replyBtn.title = '引用回复';
        replyBtn.append(iconEl('fas fa-reply'));
        replyBtn.onclick = () => startReply(key, msg);
        hoverBar.append(replyBtn);

        if (msg.text && !msg.burn) {
            const copyBtn = node('button');
            copyBtn.type = 'button';
            copyBtn.title = '复制';
            copyBtn.append(iconEl('far fa-copy'));
            copyBtn.onclick = async () => {
                try { await navigator.clipboard.writeText(msg.text); inform('已复制'); }
                catch { inform('无法访问剪贴板'); }
            };
            hoverBar.append(copyBtn);
        }
        if (managed && managed.role === 'owner') {
            const pinBtn = node('button');
            pinBtn.type = 'button';
            pinBtn.title = managed.pinnedKey === key ? '取消置顶' : '置顶';
            pinBtn.append(iconEl('fas fa-thumbtack'));
            pinBtn.onclick = () => void doPin(key);
            hoverBar.append(pinBtn);
        }
        if (canRecall(msg)) {
            const recBtn = node('button');
            recBtn.type = 'button';
            recBtn.title = '撤回消息';
            recBtn.append(iconEl('fas fa-undo'));
            recBtn.onclick = () => void doRecall(key, msg);
            hoverBar.append(recBtn);
        }

        bubbleWrap.append(bubble, hoverBar);
        body.append(meta, bubbleWrap);

        // Reactions chips
        if (msg.reactions && typeof msg.reactions === 'object') {
            const entries = Object.entries(msg.reactions).filter(([, arr]) => Array.isArray(arr) && arr.length > 0);
            if (entries.length) {
                const reactBar = node('div', 'qc-reactions');
                const myId = `m:${deviceId.slice(0, 12)}`;
                entries.forEach(([emoji, actors]) => {
                    const chip = node('button', actors.includes(myId) ? 'qc-react-chip is-mine' : 'qc-react-chip');
                    chip.type = 'button';
                    chip.textContent = `${emoji} ${actors.length}`;
                    chip.onclick = () => void doReact(key, emoji);
                    reactBar.append(chip);
                });
                body.append(reactBar);
            }
        }

        row.append(avatarCol, body);
        return row;
    }

    function render() {
        const oldTop = stream.scrollTop;
        const fragment = document.createDocumentFragment();
        messageRows.clear();

        let prevDate = '';
        let prevSender = '';
        let prevTs = 0;
        let unreadDividerShown = false;

        [...messages.keys()].sort().forEach((key) => {
            const msg = messages.get(key);
            const dateStr = formatDate(dateLabel, msg.timestamp);
            if (dateStr && dateStr !== prevDate) {
                fragment.append(node('li', 'qc-divider', dateStr));
                prevSender = '';
            }
            prevDate = dateStr;

            if (unread && lastRead && key > lastRead && !unreadDividerShown) {
                fragment.append(node('li', 'qc-divider qc-unread', '以下是未读消息'));
                unreadDividerShown = true;
                prevSender = '';
            }

            const ts = Number(msg.timestamp || 0);
            const isGrouped = Boolean(
                settings.groupMessages &&
                !msg.recalled &&
                prevSender &&
                msg.sender === prevSender &&
                Math.abs(ts - prevTs) < 5 * 60_000
            );

            const row = buildRow(key, msg, isGrouped);
            messageRows.set(key, row);
            fragment.append(row);

            prevSender = msg.recalled ? '' : (msg.sender || '');
            prevTs = ts;
        });

        if (!fragment.children.length) {
            fragment.append(node('li', 'qc-no-messages', '这里还没有消息，发一句“你好”开启对话吧！'));
        }
        list.replaceChildren(fragment);
        stream.scrollTop = oldTop;

        if (byId('roomTasksDialog').open) renderTasksDialog();
        if (byId('searchChatDialog').open) renderSearch();
        if (!byId('roomInspector').hidden) renderInspectorMedia();
    }

    // ── Scroll, Unread & History ──
    function nearBottom() {
        return stream.scrollHeight - stream.scrollTop - stream.clientHeight < 95;
    }

    function markRead() {
        if (!room || managed?.private || !latestKey || document.hidden || !nearBottom() || (unread && lastRead)) return;
        localStorage.setItem(roomStorage('read'), latestKey);
    }

    function scrollLatest() {
        unread = 0;
        lastRead = '';
        if (list.querySelector('.qc-unread')) render();
        stream.scrollTop = stream.scrollHeight;
        updateJump();
        markRead();
    }

    function updateJump() {
        byId('jumpUnread').hidden = !unread || !lastRead;
        byId('jumpLatestText').textContent = unread ? `${unread} 条新消息` : '回到最新';
        byId('jumpBar').hidden = !received || (!unread && nearBottom());
    }

    stream.addEventListener('scroll', () => { updateJump(); markRead(); });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) { tabUnread = 0; updatePageTitle(); markRead(); }
        updatePrivacyShield();
    });
    byId('jumpLatest').onclick = scrollLatest;
    byId('jumpUnread').onclick = () => { if (lastRead) void reveal(lastRead); };

    async function loadHistory() {
        if ((!reference && !managed) || byId('moreHistory').disabled || !historyCursor) return;
        const active = version;
        const btn = byId('moreHistory');
        btn.disabled = true;
        btn.textContent = '加载中…';
        try {
            let items = [];
            let hasMore;
            if (managed) {
                ({ items, hasMore } = await managedCall('history', { before: historyCursor }));
            } else {
                const snap = await reference.orderByKey().endAt(historyCursor).limitToLast(PAGE_SIZE + 1).once('value');
                snap.forEach((c) => { if (c.key !== historyCursor) items.push([c.key, c.val()]); });
            }
            if (active !== version) return;
            items.forEach(([k, v]) => {
                if (k < historyCursor) historyCursor = k;
                if (v && typeof v === 'object') messages.set(k, v);
            });
            const oldTop = stream.scrollTop;
            const oldHeight = stream.scrollHeight;
            btn.hidden = !(hasMore ?? items.length >= PAGE_SIZE);
            if (btn.hidden) btn.dataset.exhausted = String(active);
            render();
            stream.scrollTop = oldTop + stream.scrollHeight - oldHeight;
        } catch {
            if (active === version) inform('历史消息加载失败');
        } finally {
            btn.disabled = false;
            btn.replaceChildren(iconEl('fas fa-chevron-up'), document.createTextNode(' 加载更早消息'));
        }
    }
    byId('moreHistory').onclick = loadHistory;

    async function reveal(key) {
        if (typeof key !== 'string' || !/^[-\w]{1,128}$/.test(key)) return;
        if (!messageRows.has(key) && (reference || managed)) {
            const active = version;
            try {
                if (managed) {
                    const { item } = await managedCall('read', { key });
                    if (active !== version) return;
                    messages.set(...item);
                    render();
                } else {
                    const snap = await reference.orderByKey().endAt(key).limitToLast(PAGE_SIZE).once('value');
                    if (active !== version) return;
                    snap.forEach((c) => { if (c.val() && typeof c.val() === 'object') messages.set(c.key, c.val()); });
                    render();
                }
            } catch {
                if (active === version) inform('原消息已不可用');
                return;
            }
        }
        const row = messageRows.get(key);
        if (!row) { inform('原消息已不可用'); return; }
        row.scrollIntoView({ block: 'center', behavior: 'smooth' });
        row.classList.add('is-highlighted');
        setTimeout(() => row.classList.remove('is-highlighted'), 1600);
    }

    // ── Typing Indicator ──
    function renderTypingIndicator() {
        const bar = byId('typingIndicator');
        if (!typingUsers.length) { bar.hidden = true; return; }
        bar.hidden = false;
        byId('typingText').textContent = typingUsers.length === 1
            ? `${typingUsers[0]} 正在输入…`
            : `${typingUsers.slice(0, 2).join('、')} 等 ${typingUsers.length} 人正在输入…`;
    }

    function sendTypingPulse(active) {
        if (!managed || !online || !profile.name || !settings.typingBroadcast) return;
        const now = Date.now();
        if (active && now - typingThrottle < 2400) return;
        typingThrottle = now;
        void managedCall('typing', { active, nickname: profile.name }).catch(() => {});
    }

    // ── Composer: Emoji, Slash Commands, @Mentions, Drag/Drop Image, Burn, Task, Poll ──
    function autoGrowTextarea() {
        input.style.height = 'auto';
        input.style.height = Math.min(180, Math.max(36, input.scrollHeight)) + 'px';
    }

    function insertAtCursor(str) {
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? input.value.length;
        input.value = input.value.slice(0, start) + str + input.value.slice(end);
        input.selectionStart = input.selectionEnd = start + str.length;
        autoGrowTextarea();
        input.focus();
    }

    function insertMention(name) {
        if (!room || !profile.name) return;
        insertAtCursor(`@${name} `);
    }

    function updateComposer() {
        byId('replyContext').hidden = !reply;
        byId('replyText').textContent = reply ? `回复 ${reply.name}：${reply.text}` : '';
        byId('imageContext').hidden = !attachment && !taskTitle;
        byId('imagePreview').hidden = !attachment;
        if (attachment) byId('imagePreview').src = attachment.image;
        byId('imageLabel').textContent = attachment
            ? (attachment.isR2 ? '高清原图已就绪 (R2)' : `图片 · ${Math.ceil(attachment.image.length / 1024)} KB`)
            : `协作待办：${taskTitle}`;
        byId('burnContext').hidden = !burnEnabled;
        byId('toggleBurnBtn').setAttribute('aria-pressed', String(burnEnabled));
        byId('sendMessage').disabled = !online || sending || preparing;
        byId('attachImage').disabled = preparing;
    }

    function resetComposer() {
        reply = null;
        attachment = null;
        taskTitle = '';
        burnEnabled = false;
        byId('imageFile').value = '';
        byId('imagePreview').removeAttribute('src');
        autoGrowTextarea();
        updateComposer();
    }

    function toggleBurnMode() {
        if (!managed) { inform('阅后即焚仅在受控加密房间支持'); return; }
        burnEnabled = !burnEnabled;
        updateComposer();
    }

    byId('clearReply').onclick = () => { reply = null; updateComposer(); };
    byId('clearImage').onclick = () => { attachment = null; taskTitle = ''; byId('imageFile').value = ''; updateComposer(); };
    byId('clearBurn').onclick = () => { burnEnabled = false; updateComposer(); };
    byId('toggleBurnBtn').onclick = toggleBurnMode;

    // Emoji picker
    function initEmojiPicker() {
        const tabs = byId('emojiTabs');
        const grid = byId('emojiGrid');
        const names = Object.keys(EMOJI_GROUPS);
        let activeGroup = names[0];

        const renderGroup = (group) => {
            activeGroup = group;
            tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b.textContent === group));
            grid.replaceChildren();
            EMOJI_GROUPS[group].forEach((em) => {
                const btn = node('button', '', em);
                btn.type = 'button';
                btn.onclick = () => { insertAtCursor(em); byId('emojiPopover').hidden = true; };
                grid.append(btn);
            });
        };

        names.forEach((g) => {
            const tab = node('button', '', g);
            tab.type = 'button';
            tab.onclick = () => renderGroup(g);
            tabs.append(tab);
        });
        renderGroup(activeGroup);

        byId('emojiBtn').onclick = () => {
            const pop = byId('emojiPopover');
            pop.hidden = !pop.hidden;
        };
    }

    // Slash & @Mention Suggest Popover
    function closeSuggest() {
        suggestMode = null;
        suggestItems = [];
        byId('suggestPopover').hidden = true;
    }

    function renderSuggest() {
        const pop = byId('suggestPopover');
        if (!suggestItems.length) { closeSuggest(); return; }
        pop.replaceChildren();
        suggestItems.forEach((item, idx) => {
            const btn = node('button', idx === suggestIndex ? 'qc-suggest-item is-active' : 'qc-suggest-item');
            btn.type = 'button';
            btn.append(node('strong', '', item.label), node('small', '', item.sub || ''));
            btn.onclick = () => applySuggest(idx);
            pop.append(btn);
        });
        pop.hidden = false;
    }

    function applySuggest(idx) {
        const item = suggestItems[idx];
        if (!item) return;
        const pos = input.selectionStart ?? input.value.length;
        const before = input.value.slice(0, pos);
        const after = input.value.slice(pos);
        if (suggestMode === 'slash') {
            input.value = after.trimStart();
            closeSuggest();
            autoGrowTextarea();
            item.run();
        } else if (suggestMode === 'mention') {
            const nextBefore = before.replace(/@[^\s@]*$/, `@${item.value} `);
            input.value = nextBefore + after;
            input.selectionStart = input.selectionEnd = nextBefore.length;
            closeSuggest();
            autoGrowTextarea();
            input.focus();
        }
    }

    function checkSuggest() {
        const pos = input.selectionStart ?? input.value.length;
        const before = input.value.slice(0, pos);
        if (before.startsWith('/') && !before.includes(' ')) {
            const q = before.toLowerCase();
            suggestMode = 'slash';
            suggestItems = SLASH_COMMANDS
                .filter((c) => c.cmd.startsWith(q))
                .map((c) => ({ label: c.cmd, sub: c.desc, run: c.action }));
            suggestIndex = 0;
            renderSuggest();
            return;
        }
        const m = before.match(/(?:^|\s)@([^\s@]*)$/);
        if (m) {
            const q = m[1].toLowerCase();
            const names = new Set(onlineMembers.map((u) => u.nickname));
            messages.forEach((msg) => { if (msg.nickname) names.add(msg.nickname); });
            suggestMode = 'mention';
            suggestItems = [...names]
                .filter((n) => n && n.toLowerCase().includes(q))
                .slice(0, 8)
                .map((n) => ({ label: '@' + n, sub: '点击提及', value: n }));
            suggestIndex = 0;
            renderSuggest();
            return;
        }
        closeSuggest();
    }

    // Image Upload (R2 HD for logged-in users, local WebP fallback for guests)
    byId('attachImage').onclick = () => byId('imageFile').click();
    byId('imageFile').onchange = () => {
        const file = byId('imageFile').files[0];
        byId('imageFile').value = '';
        if (file) void attachImage(file);
    };
    input.addEventListener('paste', (e) => {
        const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
        if (file) { e.preventDefault(); void attachImage(file); }
    });
    compose.addEventListener('dragover', (e) => { e.preventDefault(); compose.classList.add('is-dragover'); });
    compose.addEventListener('dragleave', () => compose.classList.remove('is-dragover'));
    compose.addEventListener('drop', (e) => {
        e.preventDefault();
        compose.classList.remove('is-dragover');
        const file = [...(e.dataTransfer?.files || [])].find((f) => f.type.startsWith('image/'));
        if (file) void attachImage(file);
    });

    async function uploadToR2(file) {
        const resp = await fetch('__API_BASE__/api/r2-presign', {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ originalName: file.name || 'chat.png', contentType: file.type, folder: 'chat-room' }),
            signal: AbortSignal.timeout(10000)
        });
        if (!resp.ok) throw new Error('presign failed');
        const { uploadUrl, publicUrl } = await resp.json();
        const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
        if (!put.ok) throw new Error('upload failed');
        return publicUrl;
    }

    async function attachImage(file) {
        if (preparing) return;
        if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) || file.size > 15 * 1024 * 1024) {
            inform('请选择 15 MB 以内的图片文件');
            return;
        }
        const active = version;
        preparing = true;
        updateComposer();
        let bitmap;
        try {
            bitmap = await createImageBitmap(file);
            if (active !== version) return;

            // Logged-in user + managed room: try HD R2 upload first
            if (profile.account && managed && file.size > 90000) {
                try {
                    const url = await uploadToR2(file);
                    if (active !== version) return;
                    attachment = { image: url, imageWidth: bitmap.width, imageHeight: bitmap.height, isR2: true };
                    taskTitle = '';
                    return;
                } catch { /* fall back to local WebP compression */ }
            }

            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            for (const maxSide of [1280, 960, 720, 520, 360]) {
                const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
                canvas.width = Math.max(1, Math.round(bitmap.width * scale));
                canvas.height = Math.max(1, Math.round(bitmap.height * scale));
                ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                const dataUrl = canvas.toDataURL('image/webp', 0.78);
                if (dataUrl.length <= IMAGE_DATA_LIMIT) {
                    attachment = { image: dataUrl, imageWidth: canvas.width, imageHeight: canvas.height };
                    taskTitle = '';
                    return;
                }
            }
            inform('图片压缩后仍然过大');
        } catch {
            if (active === version) inform('无法读取该图片');
        } finally {
            bitmap?.close();
            preparing = false;
            updateComposer();
        }
    }

    // Task & Poll Dialogs
    function openTaskDialog() {
        byId('taskInput').value = taskTitle;
        byId('taskDialog').showModal();
    }
    byId('addTask').onclick = openTaskDialog;
    byId('taskForm').onsubmit = (e) => {
        e.preventDefault();
        taskTitle = byId('taskInput').value.trim();
        if (!taskTitle) return;
        attachment = null;
        updateComposer();
        byId('taskDialog').close();
        input.focus();
    };

    function openPollDialog() {
        if (!managed) { inform('实时投票目前仅支持受控加密房间'); return; }
        byId('pollForm').reset();
        byId('pollDialog').showModal();
    }
    byId('addPoll').onclick = openPollDialog;
    byId('pollForm').onsubmit = async (e) => {
        e.preventDefault();
        const question = byId('pollQuestion').value.trim();
        const options = [...byId('pollOptionInputs').querySelectorAll('input')]
            .map((i) => i.value.trim())
            .filter(Boolean);
        if (!question || options.length < 2) { inform('请填写投票主题和至少 2 个选项'); return; }
        byId('pollDialog').close();
        await sendPayload({
            text: '',
            poll: { question, options, multi: byId('pollMulti').checked }
        });
    };

    // Input Keyboard Handling
    input.addEventListener('input', () => {
        autoGrowTextarea();
        checkSuggest();
        if (room && !managed) localStorage.setItem(roomStorage('draft'), input.value);
        if (input.value.trim()) {
            sendTypingPulse(true);
            clearTimeout(typingStopTimer);
            typingStopTimer = setTimeout(() => sendTypingPulse(false), 3500);
        } else {
            sendTypingPulse(false);
        }
    });

    input.addEventListener('keydown', (e) => {
        if (suggestMode && suggestItems.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); suggestIndex = (suggestIndex + 1) % suggestItems.length; renderSuggest(); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); suggestIndex = (suggestIndex - 1 + suggestItems.length) % suggestItems.length; renderSuggest(); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); applySuggest(suggestIndex); return; }
            if (e.key === 'Escape') { e.preventDefault(); closeSuggest(); return; }
        }
        const isSend = settings.sendKey === 'ctrl-enter'
            ? (e.key === 'Enter' && (e.ctrlKey || e.metaKey))
            : (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229);
        if (isSend) {
            e.preventDefault();
            compose.requestSubmit();
        }
    });

    async function sendPayload(extra) {
        if ((!reference && !managed) || !online || !profile.name || sending || preparing) return;
        const active = version;
        const text = extra?.text !== undefined ? extra.text : input.value.trim();
        const hasBody = Boolean(text || extra?.poll || attachment || taskTitle);
        if (!hasBody) return;

        // Extract @mentions
        const mentions = [];
        const mentionRe = /@([^\s@，。！？,.:;]+)/g;
        let mm;
        while ((mm = mentionRe.exec(text)) !== null) mentions.push(mm[1]);

        const record = {
            text,
            nickname: profile.name,
            color: profile.color,
            avatarUrl: profile.avatarUrl || '',
            sender: deviceId
        };
        if (!managed) record.timestamp = firebase.database.ServerValue.TIMESTAMP;
        if (reply) record.reply = reply;
        if (attachment) {
            record.image = attachment.image;
            record.imageWidth = attachment.imageWidth;
            record.imageHeight = attachment.imageHeight;
        }
        if (taskTitle) record.task = { title: taskTitle, done: false };
        if (extra?.poll) record.poll = extra.poll;
        if (burnEnabled && managed) record.burn = { seconds: 15 };
        if (mentions.length) record.mentions = [...new Set(mentions)];

        const draftSnapshot = input.value;
        sending = true;
        updateComposer();
        // Clear input immediately (optimistic feel)
        if (extra?.text === undefined) {
            input.value = '';
            autoGrowTextarea();
            localStorage.removeItem(roomStorage('draft'));
        }

        try {
            if (managed) {
                const { item } = await managedCall('send', { message: record });
                if (active === version) { messages.set(...item); render(); updatePendingTaskBadge(); }
            } else {
                await reference.push(record);
            }
            if (active !== version) return;
            reply = null;
            attachment = null;
            taskTitle = '';
            burnEnabled = false;
            sendTypingPulse(false);
            scrollLatest();
        } catch (err) {
            if (active === version) {
                if (extra?.text === undefined && !input.value) {
                    input.value = draftSnapshot;
                    autoGrowTextarea();
                }
                inform(err.message || '消息发送失败，内容已保留');
            }
        } finally {
            sending = false;
            updateComposer();
        }
    }

    compose.onsubmit = (e) => {
        e.preventDefault();
        void sendPayload();
    };

    // ── Inspector Rendering, Room Owner Actions & Export ──
    function renderInspector() {
        if (!room) return;
        byId('infoRoomTitle').textContent = managed?.title || `# ${room}`;
        byId('infoRoomCode').textContent = room;
        byId('infoAnnouncement').textContent = managed?.announcement || (managed ? '房主暂未设置公告' : '公开频道暂不支持公告');
        byId('editAnnouncementBtn').hidden = !(managed && managed.role === 'owner');
        byId('destroyRoomBtn').hidden = !(managed && managed.role === 'owner');

        const secList = byId('securityCardList');
        secList.replaceChildren();
        const addSec = (text) => {
            const li = node('li');
            li.append(iconEl('fas fa-check'), node('span', '', text));
            secList.append(li);
        };
        if (managed) {
            byId('securityCardTitle').textContent = 'AES-256-GCM 静态加密保护中';
            addSec('每房间独立密钥加密 + AAD 防篡改校验');
            addSec(managed.private ? 'scrypt 加盐口令保护（邀请链接不含口令）' : '随机不可预测房间号（链接访问）');
            addSec(`到期自动物理清除：${dateLabel.format(managed.expiresAt)} ${timeLabel.format(managed.expiresAt)}`);
            addSec(managed.loginOnly ? '已开启“仅限博客登录用户”准入限制' : '支持访客与博客认证用户共同参与');
            byId('securityFingerprintBox').hidden = !managed.fingerprint;
            byId('securityFingerprint').textContent = managed.fingerprint || '';
        } else {
            byId('securityCardTitle').textContent = '公开频道模式';
            addSec('任何人输入相同房名均可加入');
            addSec('不适合传输私密信息，建议新建加密房间');
            byId('securityFingerprintBox').hidden = true;
        }

        // Online members tab
        byId('inspectorMemberCount').textContent = String(onlineMembers.length || presenceCount || 0);
        const mList = byId('inspectorMemberList');
        mList.replaceChildren();
        if (onlineMembers.length) {
            onlineMembers.forEach((m) => {
                const li = node('li', 'qc-member-row');
                const av = node('span', 'qc-member-avatar', [...(m.nickname || '?')][0]);
                av.style.backgroundColor = m.color || '#5874dd';
                if (m.avatarUrl) {
                    const img = node('img');
                    img.src = m.avatarUrl;
                    img.alt = '';
                    img.referrerPolicy = 'no-referrer';
                    img.onerror = () => img.remove();
                    av.append(img);
                }
                const info = node('div', 'qc-member-info');
                const st = node('strong', '', m.nickname);
                if (m.role === 'owner') st.append(node('span', 'qc-badge-owner', '房主'));
                if (m.verified) st.append(node('span', 'qc-badge-verified', '认证'));
                info.append(st, node('small', '', m.login ? `@${m.login}` : '在线访客'));
                li.append(av, info);
                li.onclick = () => insertMention(m.nickname);
                mList.append(li);
            });
        } else {
            mList.append(node('li', 'qc-ipanel-empty', managed ? '等待同步在线成员…' : `当前约 ${presenceCount ?? 0} 个在线设备（公开频道不展示成员列表）`));
        }

        renderInspectorMedia();
    }

    function renderInspectorMedia() {
        const grid = byId('inspectorMediaGrid');
        const empty = byId('inspectorMediaEmpty');
        grid.replaceChildren();
        const imgs = [...messages.values()].filter((m) => !m.recalled && !m.burn && safeImageSrc(m.image)).reverse();
        empty.hidden = imgs.length > 0;
        imgs.forEach((m) => {
            const src = safeImageSrc(m.image);
            const btn = node('button', 'qc-media-thumb');
            btn.type = 'button';
            const img = node('img');
            img.src = src;
            img.alt = '聊天图片';
            img.loading = 'lazy';
            btn.append(img);
            btn.onclick = () => {
                byId('expandedImage').src = src;
                byId('expandedImageMeta').textContent = `${m.nickname || '成员'} · ${formatDate(timeLabel, m.timestamp)}`;
                byId('expandedImageDownload').href = src;
                byId('imageDialog').showModal();
            };
            grid.append(btn);
        });
    }

    byId('editAnnouncementBtn').onclick = () => {
        if (!managed || managed.role !== 'owner') return;
        byId('announcementInput').value = managed.announcement || '';
        byId('announcementDialog').showModal();
    };
    byId('announcementForm').onsubmit = async (e) => {
        e.preventDefault();
        try {
            const { roomMeta } = await managedCall('update-room', { announcement: byId('announcementInput').value });
            managed.announcement = roomMeta.announcement;
            managed.metaVersion = roomMeta.version;
            pinnedDismissed = false;
            byId('announcementDialog').close();
            renderPinnedBanner();
            renderInspector();
            inform('房间公告已更新');
        } catch (err) {
            inform(err.message || '更新公告失败');
        }
    };

    byId('destroyRoomBtn').onclick = async () => {
        if (!managed || managed.role !== 'owner') return;
        const ok = window.QuarkDialog?.confirm
            ? await window.QuarkDialog.confirm('确定要物理销毁此房间吗？所有聊天记录将立即永久清除且无法恢复。', { title: '销毁加密房间', confirmText: '确认销毁' })
            : confirm('确定要物理销毁此房间吗？所有聊天记录将立即永久清除且无法恢复。');
        if (!ok) return;
        try {
            await managedCall('destroy', {});
            removeRecentRoom(room);
            disconnectRoom();
            room = '';
            messages.clear();
            list.replaceChildren();
            byId('chatEmpty').hidden = false;
            byId('roomActions').hidden = true;
            composeWrap.hidden = true;
            setInspector(false);
            updateConnection();
            inform('房间已物理销毁');
            if (profile.account) void loadCloudRooms();
        } catch (err) {
            inform(err.message || '销毁失败');
        }
    };

    function exportChatMarkdown() {
        if (!room || !messages.size) { inform('当前没有可导出的消息'); return; }
        const lines = [`# ${managed?.title || room} 聊天记录`, `> 导出时间：${new Date().toLocaleString('zh-CN')}`, ''];
        [...messages.keys()].sort().forEach((k) => {
            const m = messages.get(k);
            if (!m || m.recalled) return;
            const time = formatDate(timeLabel, m.timestamp);
            const body = m.burn ? '[阅后即焚消息]' : (m.text || m.task?.title || m.poll?.question || '[图片]');
            lines.push(`- **${m.nickname || '访客'}** (${time}): ${body}`);
        });
        const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `quark-chat-${room}.md`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        inform('聊天记录已导出为 Markdown');
    }
    byId('exportChatBtn').onclick = exportChatMarkdown;

    // ── Share, Copy, Search & Tasks Dialogs ──
    byId('copyRoomCode').onclick = async () => {
        try { await navigator.clipboard.writeText(room); inform('房间号已复制'); }
        catch { inform('复制失败'); }
    };
    byId('shareRoom').onclick = () => {
        byId('shareRoomCode').textContent = room;
        byId('shareRoomUrl').value = location.href;
        byId('sharePrivacyNote').textContent = managed?.private
            ? '安全提示：该房间设有口令，邀请链接绝不包含口令，请单独告知好友。'
            : '任何获得此链接的好友均可直接加入当前房间。';
        byId('shareDialog').showModal();
    };
    byId('shareCopyCodeBtn').onclick = async () => {
        try { await navigator.clipboard.writeText(room); inform('房间号已复制'); }
        catch { inform('复制失败'); }
    };
    byId('shareCopyUrlBtn').onclick = async () => {
        try { await navigator.clipboard.writeText(location.href); inform('邀请链接已复制'); }
        catch { inform('复制失败'); }
    };

    function updatePendingTaskBadge() {
        const count = [...messages.values()].filter((m) => !m.recalled && m.task?.title && !m.task.done).length;
        const badge = byId('pendingTaskBadge');
        badge.hidden = count === 0;
        badge.textContent = String(count);
    }

    function renderTasksDialog() {
        const ul = byId('roomTasksList');
        ul.replaceChildren();
        const pending = [...messages].filter(([, m]) => !m.recalled && m.task?.title && !m.task.done).reverse();
        if (!pending.length) {
            ul.append(node('li', 'qc-ipanel-empty', '当前已加载消息中没有未完成待办。'));
            return;
        }
        pending.forEach(([key, m]) => {
            const li = node('li');
            const btn = node('button', '', `${m.task.title} · 由 ${m.nickname || '成员'} 发起`);
            btn.type = 'button';
            btn.onclick = () => { byId('roomTasksDialog').close(); void reveal(key); };
            li.append(btn);
            ul.append(li);
        });
    }
    byId('roomTasks').onclick = () => { renderTasksDialog(); byId('roomTasksDialog').showModal(); };

    const searchDialog = byId('searchChatDialog');
    const searchInput = byId('searchChatInput');
    function renderSearch() {
        const q = searchInput.value.trim().toLocaleLowerCase();
        const results = byId('searchChatResults');
        const status = byId('searchChatStatus');
        results.replaceChildren();
        if (!q) { status.textContent = '搜索当前房间已加载的消息、待办和投票。'; return; }
        const hits = [...messages]
            .sort(([a], [b]) => b.localeCompare(a))
            .filter(([, m]) => !m.recalled && !m.burn && [m.text, m.nickname, m.task?.title, m.poll?.question]
                .some((v) => String(v || '').toLocaleLowerCase().includes(q)));
        status.textContent = hits.length > 50 ? `找到 ${hits.length} 条结果，显示最近 50 条。` : `找到 ${hits.length} 条结果。`;
        hits.slice(0, 50).forEach(([key, m]) => {
            const li = node('li');
            const btn = node('button', '', `${m.nickname || '访客'} · ${excerpt(m)}`);
            btn.type = 'button';
            btn.onclick = () => { searchDialog.close(); void reveal(key); };
            li.append(btn);
            results.append(li);
        });
    }
    function openSearch() {
        if (!room) return;
        searchInput.value = '';
        renderSearch();
        searchDialog.showModal();
        searchInput.focus();
    }
    byId('searchChat').onclick = openSearch;
    searchInput.addEventListener('input', renderSearch);

    // Global Ctrl/Cmd + K shortcut
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            if (room) openSearch();
            else byId('roomInput').focus();
        }
    });

    // ── Boot ──
    initEmojiPicker();
    bindSettingsControls();
    applySettings();
    updateProfile();
    updateRooms();
    updateComposer();
    setRail(!mobileMQ.matches);

    const initialRoom = new URL(location.href).searchParams.get('room');
    if (initialRoom) void join(initialRoom);
    else setRail(true);
})();
