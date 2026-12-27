import { getPersonalNotices, localDate, savePersonalNotices } from '../../js/site-notices.mjs';

const preferences = window.QuarkUserPreferences;
const config = window.QuarkLLMConfig;
const byId = (id) => document.getElementById(id);
const fields = [...document.querySelectorAll('[data-preference]')];
const setStatus = (id, message) => { byId(id).textContent = message; };
const isLoggedIn = () => ['github_user', 'github_code', 'qb_user'].some((key) => localStorage.getItem(key));

byId('settingLanguage').replaceChildren(...[
    ['chinese_simplified', '中文/CN'], ['english', 'English'], ['japanese', '日本語'],
    ['korean', '한국어'], ['french', 'Français'], ['german', 'Deutsch'],
    ['spanish', 'Español'], ['russian', 'Русский']
].map(([value, label]) => new Option(label, value)));
byId('settingFont').replaceChildren(...preferences.getFonts().map(({ label, id }) => new Option(label, id)));

function showRangeValue(field) {
    const value = `${field.value}%`;
    field.closest('label').querySelector('[data-range-value]').textContent = value;
    field.setAttribute('aria-valuetext', value);
}

function readField(field) {
    if (field.type === 'checkbox') return field.checked;
    return field.type === 'range' ? field.valueAsNumber : field.value;
}

function showPreferences(values) {
    for (const field of fields) {
        const value = values[field.dataset.preference];
        if (field.type === 'checkbox') field.checked = value;
        else {
            field.value = value;
            if (field.type === 'range') {
                field.disabled = !values.floatingGlassEnabled;
                showRangeValue(field);
            }
        }
    }
}

function readPreferences() {
    return Object.fromEntries(fields.map((field) => [field.dataset.preference, readField(field)]));
}

async function commit(patch, restored = false) {
    const buttons = [byId('saveSettings'), byId('resetSettings')];
    buttons.forEach((button) => { button.disabled = true; });
    try {
        await preferences.update(patch, { sync: false });
        const synced = isLoggedIn() && await preferences.syncRemote();
        setStatus('settingsStatus', restored ? '已恢复默认偏好' : synced ? '已保存并同步' :
            isLoggedIn() ? '已保存到本机，账号同步暂不可用' : '已保存到本机');
    } catch (error) {
        setStatus('settingsStatus', error.message);
    } finally {
        buttons.forEach((button) => { button.disabled = false; });
    }
}

function showSyncHint() {
    const signedIn = isLoggedIn();
    byId('saveSettings').hidden = !signedIn;
    setStatus('settingsSyncHint', signedIn ? '站点偏好' : '此浏览器的偏好');
}
showPreferences(preferences.get());
showSyncHint();
const menuLinks = [...document.querySelectorAll('.settings-menu a')];
const updateCategory = () => {
    const current = menuLinks.find((link) => link.hash === location.hash) || menuLinks[0];
    for (const link of menuLinks) {
        if (link === current) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
    }
    if (location.hash === '#ai') document.querySelector('.settings-connection').open = true;
};
updateCategory();
window.addEventListener('hashchange', updateCategory);
window.addEventListener('quark-user-updated', showSyncHint);
window.addEventListener(preferences.eventName, (event) => showPreferences(event.detail));
void preferences.loadRemote();
for (const field of fields) {
    if (field.type === 'range') field.addEventListener('input', () => showRangeValue(field));
    field.addEventListener('change', () => {
        void preferences.update({ [field.dataset.preference]: readField(field) }, { sync: false });
        setStatus('settingsStatus', isLoggedIn() ? '已在本机生效，可同步到账号' : '已保存到本机');
    });
}
byId('saveSettings').onclick = () => void commit(readPreferences());
byId('resetSettings').onclick = () => void commit(preferences.defaults, true);

const aiForm = byId('aiSettingsForm');
const aiBase = byId('aiBase');
const aiModel = byId('aiModel');
const aiKey = byId('aiKey');
const readConnection = () => ({ baseUrl: aiBase.value, model: aiModel.value, apiKey: aiKey.value });
function showConnection() {
    const settings = config.getSettings();
    aiBase.value = settings.baseUrl;
    aiModel.value = settings.model;
    aiKey.value = settings.apiKey;
}
showConnection();
window.addEventListener('storage', (event) => {
    if (Object.values(config.STORAGE_KEYS).includes(event.key)) showConnection();
});
byId('showAIKey').onchange = (event) => { aiKey.type = event.target.checked ? 'text' : 'password'; };
aiForm.onsubmit = (event) => {
    event.preventDefault();
    try {
        config.saveSettings(readConnection());
        showConnection();
        setStatus('aiStatus', '连接已保存在此浏览器，可用于 QAI WebUI、Quark 终端和 QuarkBot 的自定义 API 模式。');
    } catch (error) { setStatus('aiStatus', error.message); }
};
byId('testAI').onclick = async () => {
    if (!aiForm.reportValidity()) return;
    const { baseUrl, model, apiKey } = readConnection();
    if (!apiKey.trim()) { setStatus('aiStatus', '请先填写 API Key。'); return; }
    const button = byId('testAI');
    button.disabled = true;
    setStatus('aiStatus', '正在直连模型服务…');
    try {
        const result = await config.testConnection(baseUrl, apiKey.trim(), model.trim());
        setStatus('aiStatus', result.ok ? '连接成功' : `连接失败：${result.error}`);
    } finally { button.disabled = false; }
};
byId('clearAIKey').onclick = async () => {
    if (!await window.QuarkDialog.confirm({ title: '清除密钥', message: '清除本机当前密钥和所有模型预设中的密钥？', confirmLabel: '清除', danger: true }, byId('clearAIKey'))) return;
    try {
        config.clearCredentials();
        showConnection();
        setStatus('privacyStatus', '本机已保存的 AI 密钥已清除。');
    } catch (error) { setStatus('privacyStatus', error.message); }
};
byId('exportPreferences').onclick = () => {
    const selected = preferences.get();
    const exported = Object.fromEntries(Object.keys(preferences.defaults).map((key) => [key, selected[key]]));
    const url = URL.createObjectURL(new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'quark-preferences.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const noticeForm = byId('personalNoticeForm');
const schedule = byId('personalNoticeList');
let editingId;
function resetEditor() {
    editingId = undefined;
    noticeForm.reset();
    noticeForm.elements.date.value = localDate();
    byId('noticeSave').textContent = '添加提醒';
    byId('noticeCancel').hidden = true;
}
function renderSchedule() {
    schedule.replaceChildren();
    for (const notice of getPersonalNotices()) {
        const row = document.createElement('li');
        const name = document.createElement('span');
        name.textContent = `${notice.title} · ${notice.annual ? '每年 ' + notice.annual : notice.startDate}`;
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'btn ghost';
        edit.textContent = '编辑';
        edit.onclick = () => {
            editingId = notice.id;
            noticeForm.elements.title.value = notice.title;
            noticeForm.elements.content.value = notice.content;
            noticeForm.elements.date.value = notice.startDate;
            noticeForm.elements.repeat.value = notice.annual ? 'annual' : 'once';
            byId('noticeSave').textContent = '保存提醒';
            byId('noticeCancel').hidden = false;
            noticeForm.elements.title.focus();
        };
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn ghost';
        remove.textContent = '删除';
        remove.onclick = () => {
            if (editingId === notice.id) resetEditor();
            savePersonalNotices(getPersonalNotices().filter((item) => item.id !== notice.id));
            renderSchedule();
        };
        row.append(name, edit, remove);
        schedule.append(row);
    }
}
noticeForm.onsubmit = (event) => {
    event.preventDefault();
    const data = new FormData(noticeForm);
    const date = String(data.get('date'));
    const title = String(data.get('title')).trim();
    if (!title) return;
    const entry = {
        id: editingId || `personal-${config.generateId()}`, title, content: String(data.get('content')).trim(),
        kind: 'personal', popup: true, startDate: date, endDate: date
    };
    if (data.get('repeat') === 'annual') entry.annual = date.slice(5);
    savePersonalNotices([...getPersonalNotices().filter((item) => item.id !== entry.id), entry]);
    resetEditor();
    renderSchedule();
};
byId('noticeCancel').onclick = resetEditor;
resetEditor();
renderSchedule();

const browserNotifyHint = byId('browserNotifyHint');
const requestNotifyBtn = byId('requestBrowserNotify');
const testNotifyBtn = byId('testBrowserNotify');
function renderBrowserNotifyState() {
    if (!browserNotifyHint) return;
    if (!('Notification' in window)) {
        browserNotifyHint.textContent = '当前浏览器不支持系统通知 API';
        if (requestNotifyBtn) requestNotifyBtn.disabled = true;
        if (testNotifyBtn) testNotifyBtn.disabled = true;
        return;
    }
    const perm = Notification.permission;
    browserNotifyHint.textContent = perm === 'granted'
        ? '已授权 · 离开页面也能收到互动与定时提醒'
        : perm === 'denied'
            ? '已被浏览器拦截 · 请在地址栏站点设置中允许通知'
            : '尚未授权 · 点击下方按钮开启浏览器桌面通知';
}
renderBrowserNotifyState();
requestNotifyBtn?.addEventListener('click', async () => {
    const result = window.QuarkNotices?.requestPermission
        ? await window.QuarkNotices.requestPermission()
        : await Notification.requestPermission().catch(() => 'default');
    renderBrowserNotifyState();
    if (result === 'granted') {
        window.QuarkNotices?.toast?.({ title: '浏览器桌面通知已开启', content: '站内互动与定时提醒已打通。' });
    }
});
testNotifyBtn?.addEventListener('click', async () => {
    if (!window.QuarkNotices?.notifyBrowser) {
        if ('Notification' in window && Notification.permission === 'granted') {
            new Notification('奇夸克测试通知', { body: '浏览器通知工作正常！' });
        }
        return;
    }
    const ok = await window.QuarkNotices.notifyBrowser({
        title: '奇夸克测试通知',
        content: '浏览器桌面通知与站内通知中心已连通！',
        forceBrowser: true,
        action: { href: '/settings/#notifications' },
    });
    if (!ok) {
        renderBrowserNotifyState();
        window.QuarkNotices.toast?.({ title: '请先授权浏览器通知权限', content: '点击「检查/授权浏览器通知」即可开启。' });
    }
});
window.addEventListener('quark-notices-permission', renderBrowserNotifyState);
