(() => {
    const get = id => document.getElementById(id);
    const input = get('room-code-input-remote');
    const project = get('projector-view');
    const controller = get('controller-view');
    const controls = [...document.querySelectorAll('[data-command]')];
    const confirmAction = window.QuarkDialog.bindConfirmation(get('remote-confirm'));
    const labels = new Map(controls.map(button => [button.dataset.command, button.textContent.trim().replace(/^[‹›]\s*/, '')]));
    let session;
    let database;
    let elapsed = 0;
    let startedAt = null;

    function status(id, text, tone = '') {
        const element = get(id);
        element.textContent = text;
        element.dataset.tone = tone;
    }

    function log(message) {
        const row = document.createElement('div');
        const time = document.createElement('time');
        time.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
        row.append(time, document.createTextNode(String(message)));
        const records = get('status-remote');
        records.prepend(row);
        if (records.children.length > 30) records.lastElementChild.remove();
    }

    function setRole(role) {
        document.body.dataset.remoteRole = role;
        document.querySelectorAll('[data-role]').forEach(button =>
            button.setAttribute('aria-pressed', String(button.dataset.role === role)));
        get('remote-start').hidden = role !== 'projector';
        get('remote-join').hidden = role !== 'controller';
        status('remote-lobby-status', '');
    }

    function show(view) {
        get('join-section-remote').hidden = view !== 'lobby';
        project.hidden = view !== 'projector';
        controller.hidden = view !== 'controller';
        get('remote-back').hidden = view === 'lobby';
        get('remote-diagnostics').hidden = view === 'lobby';
        get('remote-title').textContent = { lobby: 'PPT 遥控', projector: '电脑放映端', controller: '手机遥控器' }[view];
        get('remote-title').focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }

    function openSession(role, code) {
        try {
            if (!database) {
                if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
                database = firebase.database();
            }
            session = { role, code, ref: database.ref('rooms/' + code + '/command'), socket: null, listener: null, ready: false };
        } catch {
            status('remote-lobby-status', '连接服务暂不可用，请刷新后再试。', 'error');
            return null;
        }
        get('status-remote').replaceChildren();
        show(role);
        log('房间 ' + code + ' · ' + (role === 'projector' ? '电脑放映' : '手机遥控'));
        return session;
    }

    function unplug(connection) {
        if (connection.listener) connection.ref.off('value', connection.listener);
        connection.listener = null;
        const socket = connection.socket;
        connection.socket = null;
        if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    }

    function showBridge(connection) {
        unplug(connection);
        get('remote-retry').hidden = true;
        status('local-bridge-status', '正在连接');
        status('firebase-listen-status', '等待桥接');
        let socket;
        const failure = () => {
            if (session !== connection || connection.socket !== socket) return;
            unplug(connection);
            status('local-bridge-status', '桥接未连接', 'error');
            status('firebase-listen-status', '未启用');
            get('remote-retry').hidden = false;
            log('请确认桥接组件正在电脑上运行。');
        };
        try {
            socket = new WebSocket('ws://localhost:8080');
            connection.socket = socket;
        } catch {
            connection.socket = undefined;
            failure();
            return;
        }
        socket.addEventListener('error', failure);
        socket.addEventListener('close', failure);
        socket.addEventListener('open', () => {
            if (session !== connection || connection.socket !== socket) return;
            status('local-bridge-status', '已连接', 'ok');
            socket.send(JSON.stringify({ type: 'CONNECT_ROOM', code: connection.code }));
            let previousCommand;
            let subscribed = false;
            connection.listener = snapshot => {
                if (session !== connection || connection.socket !== socket) return;
                status('firebase-listen-status', '正在监听', 'ok');
                const command = snapshot.val();
                if (!subscribed) {
                    subscribed = true;
                    previousCommand = command;
                    return;
                }
                if (!labels.has(command?.action) || !Number.isFinite(command.timestamp) || socket.readyState !== WebSocket.OPEN ||
                    (command.timestamp === previousCommand?.timestamp && command.action === previousCommand.action)) return;
                previousCommand = command;
                socket.send(JSON.stringify({ type: 'EXECUTE', action: command.action, timestamp: command.timestamp }));
                log('已交给桥接 · ' + labels.get(command.action));
            };
            connection.ref.on('value', connection.listener, () => {
                if (session !== connection || connection.socket !== socket) return;
                status('firebase-listen-status', '通道不可用', 'error');
                get('remote-retry').hidden = false;
            });
            log('本机桥接已连接');
        });
        socket.addEventListener('message', event => {
            try {
                const data = JSON.parse(event.data);
                log(data.message || data.status || event.data);
            } catch { log(event.data); }
        });
    }

    function controllerReady(ready) {
        controls.forEach(button => { button.disabled = !ready; });
    }

    async function sendCommand(action, opener) {
        const connection = session;
        if (connection?.role !== 'controller' || !connection.ready || !labels.has(action)) return;
        if (action === 'endshow') {
            const accepted = await confirmAction({
                title: '退出 PowerPoint 放映？',
                message: '已配对的电脑将退出全屏放映。',
                confirmLabel: '退出放映',
                cancelLabel: '继续放映',
            }, opener);
            if (!accepted || session !== connection || !connection.ready) return;
        }
        const timestamp = Math.max(Date.now(), (connection.lastSent || 0) + 1);
        connection.lastSent = timestamp;
        status('command-status', '正在发送 · ' + labels.get(action));
        try {
            await connection.ref.set({ action, timestamp });
            if (session === connection && connection.lastSent === timestamp) status('command-status', '已发送 · ' + labels.get(action), 'ok');
            if (session === connection) log('已发送 · ' + labels.get(action));
        } catch {
            if (session === connection && connection.lastSent === timestamp) status('command-status', '发送失败，请重试。', 'error');
        }
    }

    function drawClock() {
        const seconds = Math.floor((elapsed + (startedAt === null ? 0 : Date.now() - startedAt)) / 1000);
        get('remote-clock').textContent = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
    }

    document.querySelectorAll('[data-role]').forEach(button => button.addEventListener('click', () => {
        setRole(button.dataset.role);
        if (button.dataset.role === 'controller') input.focus();
    }));
    controls.forEach(button => button.addEventListener('click', () => void sendCommand(button.dataset.command, button)));
    document.addEventListener('keydown', event => {
        if (session?.role !== 'controller' || event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey ||
            event.altKey || document.querySelector('dialog:modal') ||
            event.target.closest?.('input,textarea,select,[contenteditable]')) return;
        const action = { ArrowLeft: 'prev', ArrowRight: 'next' }[event.key];
        if (!action) return;
        event.preventDefault();
        void sendCommand(action);
    });

    get('start-projector-btn').addEventListener('click', () => {
        const custom = get('projector-code-input');
        if (!custom.checkValidity()) {
            custom.closest('details').open = true;
            custom.reportValidity();
            return;
        }
        const code = custom.value.toUpperCase() || Array.from(crypto.getRandomValues(new Uint32Array(3)),
            value => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[value % 26]).join('');
        const connection = openSession('projector', code);
        if (!connection) return;
        get('projector-code-display').textContent = code;
        status('remote-copy-status', '');
        showBridge(connection);
    });
    get('remote-retry').addEventListener('click', () => {
        if (session?.role === 'projector') showBridge(session);
    });
    get('remote-join').addEventListener('submit', async event => {
        event.preventDefault();
        const code = input.value.trim().toUpperCase();
        if (!/^[A-Z]{3}$/.test(code)) return;
        const connection = openSession('controller', code);
        if (!connection) return;
        controllerReady(false);
        get('controller-code-display').textContent = code;
        status('command-status', '正在检查指令通道…');
        const notice = setTimeout(() => {
            if (session === connection && !connection.ready) status('command-status', '连接响应较慢，可返回配对后重试。');
        }, 8000);
        try {
            await connection.ref.once('value');
            if (session !== connection) return;
            connection.ready = true;
            controllerReady(true);
            status('command-status', '可发送指令 · 请确认电脑已连接桥接');
        } catch {
            if (session === connection) status('command-status', '指令通道不可用，请返回配对后重试。', 'error');
        } finally {
            clearTimeout(notice);
        }
    });
    get('remote-back').addEventListener('click', () => {
        const old = session;
        session = null;
        if (old) unplug(old);
        elapsed = 0;
        startedAt = null;
        drawClock();
        get('remote-clock-toggle').textContent = '开始计时';
        show('lobby');
    });
    for (const [id, shareLink] of [['remote-copy-code', false], ['remote-copy-link', true]]) {
        get(id).addEventListener('click', async () => {
            if (session?.role !== 'projector') return;
            const url = new URL(location.pathname, location.origin);
            url.searchParams.set('room', session.code);
            try {
                await navigator.clipboard.writeText(shareLink ? url.href : session.code);
                status('remote-copy-status', shareLink ? '链接已复制' : '连接码已复制');
            } catch { status('remote-copy-status', '复制失败，可在手机上手动输入连接码。'); }
        });
    }
    get('remote-clock-toggle').addEventListener('click', () => {
        if (startedAt === null) {
            startedAt = Date.now();
            get('remote-clock-toggle').textContent = '暂停计时';
        } else {
            elapsed += Date.now() - startedAt;
            startedAt = null;
            get('remote-clock-toggle').textContent = '继续计时';
        }
        drawClock();
    });
    window.setInterval(() => { if (startedAt !== null) drawClock(); }, 500);
    const code = new URLSearchParams(location.search).get('room')?.toUpperCase();
    if (/^[A-Z]{3}$/.test(code || '')) {
        input.value = code;
        setRole('controller');
    }
})();
