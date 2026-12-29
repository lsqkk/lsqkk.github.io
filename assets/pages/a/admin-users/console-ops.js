// Console Ops extension:
// - Human-readable page title resolver for Analytics & Live Presence
// - Upgraded Analytics (7/30d, geo, self-hosted leaderboard, Busuanzi sync, manual override, CSV)
// - AI 用量与风控中心 (hot-configurable limits, kill switch, model override, IP/account overrides, client leaderboard)
// - Server Health Probe, Read-only SQLite Node Inspector, Admin Audit Log
// - Ctrl+K Command Palette
(function () {
  const API_BASE = '__API_BASE__';
  const ADMIN_TOKEN_KEY = 'admin_users_token';
  const getToken = () => localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function adminPost(action, body = {}) {
    if (window.QuarkConsoleCMS?.adminPost) return window.QuarkConsoleCMS.adminPost(action, body);
    const token = getToken();
    if (!token) throw new Error('请先验证管理员密码');
    const resp = await fetch(`${API_BASE}/api/admin?action=${encodeURIComponent(action)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
    return data;
  }

  function normPath(raw) {
    let p = String(raw || '/').split('?')[0].split('#')[0].trim();
    if (!p.startsWith('/')) p = `/${p}`;
    p = p.replace(/\/index\.html$/i, '/');
    if (p !== '/' && p.endsWith('/')) p = p.slice(0, -1);
    return p || '/';
  }

  function fmtTime(ts) {
    const n = Number(ts || 0);
    if (!n) return '-';
    try {
      return new Date(n).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    } catch { return '-'; }
  }

  function fmtAgo(ts) {
    const sec = Math.max(0, Math.floor((Date.now() - Number(ts || 0)) / 1000));
    if (sec < 60) return `${sec}s 前`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m 前`;
    return `${Math.floor(sec / 3600)}h 前`;
  }

  // ── Human-readable Page Title Resolver ──
  let titleMapPromise = null;
  function getTitleMap() {
    if (titleMapPromise) return titleMapPromise;
    titleMapPromise = (async () => {
      const map = new Map([
        ['/', '首页'],
        ['/posts', '全部文章'],
        ['/tool', '工具箱'],
        ['/games', '游戏中心'],
        ['/a', '实验室'],
        ['/blog', '更多'],
        ['/blog/dt', '动态'],
        ['/blog/lyb', '留言板'],
        ['/blog/log', '更新日志'],
        ['/settings', '网站设置'],
        ['/search', '站内搜索'],
        ['/desk', '拾页阅读台'],
        ['/space', '个人主页'],
        ['/login', '登录'],
        ['/a/console', '控制台'],
      ]);
      const safeJson = async (url) => {
        try {
          const r = await fetch(url, { credentials: 'omit' });
          return r.ok ? await r.json() : null;
        } catch { return null; }
      };
      const [posts, pages, registry] = await Promise.all([
        safeJson('/json/posts.json'),
        safeJson('/json/site-pages.json'),
        safeJson('/assets/data/features.json'),
      ]);
      (Array.isArray(posts) ? posts : []).forEach((p) => {
        if (p?.file && p?.title) {
          const k = normPath(`/posts/${String(p.file).replace(/\.md$/i, '')}`);
          map.set(k, String(p.title).trim());
        }
      });
      (Array.isArray(pages) ? pages : []).forEach((p) => {
        if (p?.path && p?.title) {
          const k = normPath(`/${p.path}`);
          if (!map.has(k)) {
            map.set(k, String(p.title).replace(/\s*[-|]\s*奇夸克.*$/, '').trim());
          }
        }
      });
      if (registry?.features && typeof registry.features === 'object') {
        Object.values(registry.features).forEach((f) => {
          if (f?.href && f?.name && !/^https?:/.test(f.href)) {
            map.set(normPath(f.href), String(f.name).trim());
          }
        });
      }
      return map;
    })();
    return titleMapPromise;
  }

  function resolveTitle(map, path) {
    const k = normPath(path);
    return map.get(k) || map.get(k.toLowerCase()) || '';
  }

  // ── SVG Chart Helpers ──
  function renderDualChart(series, { barKey, lineKey, barLabel, lineLabel, compact = false }) {
    if (!Array.isArray(series) || !series.length) {
      return '<div class="empty-state">暂无数据</div>';
    }
    const maxBar = Math.max(1, ...series.map((d) => Number(d[barKey]) || 0));
    const maxLine = Math.max(1, ...series.map((d) => Number(d[lineKey]) || 0));
    const w = compact ? 520 : 820;
    const h = compact ? 176 : 230;
    const padL = 40, padR = 38, padT = 18, padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const step = plotW / Math.max(1, series.length);
    const labelEvery = series.length > 14 ? 4 : 1;

    const grid = [0, 0.5, 1].map((ratio) => {
      const gy = padT + plotH - Math.round(ratio * plotH);
      return `<line x1="${padL}" y1="${gy}" x2="${w - padR}" y2="${gy}" stroke="var(--line-soft)" stroke-width="1"/>
        <text x="${padL - 8}" y="${gy + 4}" text-anchor="end" font-size="10.5" fill="var(--text-soft)">${Math.round(ratio * maxBar)}</text>
        <text x="${w - padR + 6}" y="${gy + 4}" text-anchor="start" font-size="10.5" fill="var(--ok)">${Math.round(ratio * maxLine)}</text>`;
    }).join('');

    const bars = series.map((d, i) => {
      const val = Number(d[barKey]) || 0;
      const lval = Number(d[lineKey]) || 0;
      const bh = Math.round((val / maxBar) * plotH);
      const bw = Math.min(compact ? 30 : 38, Math.max(8, step * 0.52));
      const x = padL + i * step + (step - bw) / 2;
      const y = padT + plotH - bh;
      const dateStr = String(d.date || d.day || '');
      const showLbl = i % labelEvery === 0 || i === series.length - 1;
      return `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(val ? 2 : 0, bh)}" rx="3" fill="var(--accent)" opacity="0.78"><title>${esc(dateStr)} · ${barLabel} ${val} / ${lineLabel} ${lval}</title></rect>
        ${showLbl ? `<text x="${x + bw / 2}" y="${h - 10}" text-anchor="middle" font-size="10.5" fill="var(--text-soft)">${esc(dateStr.slice(5))}</text>` : ''}`;
    }).join('');

    const pts = series.map((d, i) => {
      const x = padL + i * step + step * 0.5;
      const y = padT + plotH - Math.round(((Number(d[lineKey]) || 0) / maxLine) * plotH);
      return `${x},${y}`;
    }).join(' ');

    const dots = series.map((d, i) => {
      const val = Number(d[lineKey]) || 0;
      const x = padL + i * step + step * 0.5;
      const y = padT + plotH - Math.round((val / maxLine) * plotH);
      const dateStr = String(d.date || d.day || '');
      return `<circle cx="${x}" cy="${y}" r="3" fill="var(--ok)"><title>${esc(dateStr)} · ${lineLabel} ${val}</title></circle>`;
    }).join('');

    return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;">
      ${grid}${bars}<polyline fill="none" stroke="var(--ok)" stroke-width="2" points="${pts}"/>${dots}
    </svg>`;
  }

  function renderHourlySvg(hourly) {
    if (!Array.isArray(hourly) || !hourly.length) return '<div class="empty-state">暂无时段数据</div>';
    const maxVal = Math.max(1, ...hourly.map((d) => d.pv || 0));
    const w = 500, h = 168, padL = 28, padR = 12, padT = 16, padB = 28;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const step = plotW / 24;
    const bars = hourly.map((d, i) => {
      const bh = Math.round(((d.pv || 0) / maxVal) * plotH);
      const bw = Math.max(6, step * 0.62);
      const x = padL + i * step + (step - bw) / 2;
      const y = padT + plotH - bh;
      return `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(d.pv ? 2 : 0, bh)}" rx="2" fill="var(--accent)" opacity="${d.pv ? 0.8 : 0.16}"><title>${String(d.hour).padStart(2, '0')}:00 · PV ${d.pv}</title></rect>
        ${i % 3 === 0 ? `<text x="${x + bw / 2}" y="${h - 8}" text-anchor="middle" font-size="10.5" fill="var(--text-soft)">${String(d.hour).padStart(2, '0')}</text>` : ''}`;
    }).join('');
    return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;">
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--line-soft)" stroke-width="1"/>
      ${bars}
    </svg>`;
  }

  function renderTitledPages(items, titleMap, { countKey = 'count', pathKey = 'page', limit = 15, showSource = false, showEdit = false } = {}) {
    const slice = Array.isArray(items) ? items.slice(0, limit) : [];
    if (!slice.length) return '<div class="empty-state">暂无页面访问数据</div>';
    const maxVal = Math.max(1, ...slice.map((p) => Number(p[countKey]) || 0));
    return slice.map((p, idx) => {
      const path = normPath(p[pathKey] || '/');
      const title = resolveTitle(titleMap, path);
      const count = Number(p[countKey]) || 0;
      const pct = Math.max(4, Math.round((count / maxVal) * 100));
      const srcBadge = showSource
        ? `<span class="src-pill ${esc(p.seededFrom || 'server')}">${p.seededFrom === 'busuanzi' ? '不蒜子' : p.seededFrom === 'manual' ? '手动' : '自建'}</span>`
        : '';
      const editBtn = showEdit
        ? `<button class="inline-mini-btn" type="button" data-pick-path="${esc(path)}" data-pick-pv="${count}" title="填入右侧校准">校</button>`
        : '';
      return `<div class="cms-row rich">
        <div class="cms-row-left">
          <span class="cms-rank">${idx + 1}</span>
          <a class="cms-page-meta" href="${esc(path)}" target="_blank" rel="noopener" title="${esc(title || path)}">
            <strong>${esc(title || path)}</strong>
            <span>${esc(path)}</span>
          </a>
        </div>
        <div class="cms-row-right">
          ${srcBadge}
          <div class="cms-bar-track"><i style="width:${pct}%"></i></div>
          <span class="cms-row-val">${count}</span>
          ${editBtn}
        </div>
      </div>`;
    }).join('');
  }

  function downloadCsv(filename, rows) {
    const csv = rows.map((row) => row.map((cell) => {
      const v = cell === null || cell === undefined ? '' : String(cell);
      return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    }).join(',')).join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ── 1. Upgraded Analytics ──
  let currentRange = 7;
  let lastAnalyticsData = null;

  async function loadEnhancedAnalytics(range = currentRange) {
    currentRange = range === 30 ? 30 : 7;
    document.querySelectorAll('[data-an-range]').forEach((b) => {
      b.classList.toggle('is-active', Number(b.getAttribute('data-an-range')) === currentRange);
    });
    const trendTitle = document.getElementById('analyticsTrendTitle');
    if (trendTitle) trendTitle.textContent = `近 ${currentRange} 天 PV / UV 趋势`;
    const topHint = document.getElementById('analyticsTopHint');
    if (topHint) topHint.textContent = `近 ${currentRange} 天 · 已匹配页面标题`;

    const chartEl = document.getElementById('analyticsChart');
    const miniEl = document.getElementById('overviewMiniChart');
    if (chartEl && !lastAnalyticsData) chartEl.innerHTML = '<div class="empty-state">正在加载访问数据…</div>';

    try {
      const [data, titleMap] = await Promise.all([
        adminPost('analytics', { range: currentRange }),
        getTitleMap(),
      ]);
      lastAnalyticsData = data;
      const { series = [], hourly = [], topPages = [], geo = [], totals = {}, trackedPages = [], livePresence = [], counts = {} } = data;
      const rangePv = series.reduce((s, d) => s + (Number(d.pv) || 0), 0);
      const rangeUv = series.reduce((s, d) => s + (Number(d.uv) || 0), 0);

      const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
      setText('anTotalPv', totals.site_pv ?? 0);
      setText('anTotalUv', totals.site_uv ?? 0);
      setText('anRangePv', rangePv);
      setText('anRangeUv', rangeUv);
      setText('anOnlineNow', livePresence.length);
      setText('anTrackedCount', counts.trackedPages ?? trackedPages.length);
      setText('anTotalsSourceBadge', `来源：${totals.seededFrom === 'busuanzi' ? '不蒜子基线 + 自建' : totals.seededFrom === 'manual' ? '手动校准 + 自建' : '自建 SQLite'}`);
      if (counts.lyb !== undefined || counts.notices !== undefined) {
        setText('summaryContent', `${counts.lyb ?? '-'} / ${counts.notices ?? '-'}`);
      }

      const ovPv = document.getElementById('anOverridePv');
      const ovUv = document.getElementById('anOverrideUv');
      if (ovPv && !ovPv.value) ovPv.value = String(totals.site_pv ?? 0);
      if (ovUv && !ovUv.value) ovUv.value = String(totals.site_uv ?? 0);

      if (chartEl) chartEl.innerHTML = renderDualChart(series, { barKey: 'pv', lineKey: 'uv', barLabel: 'PV', lineLabel: 'UV', compact: false });
      if (miniEl) miniEl.innerHTML = renderDualChart(series.slice(-7), { barKey: 'pv', lineKey: 'uv', barLabel: 'PV', lineLabel: 'UV', compact: true });

      const hourlyEl = document.getElementById('analyticsHourlyChart');
      if (hourlyEl) hourlyEl.innerHTML = renderHourlySvg(hourly);

      const geoEl = document.getElementById('analyticsGeoList');
      if (geoEl) {
        if (!geo.length) geoEl.innerHTML = '<div class="empty-state">暂无地域数据</div>';
        else {
          const maxGeo = Math.max(1, ...geo.map((g) => g.count));
          geoEl.innerHTML = geo.map((g, i) => `
            <div class="cms-row">
              <div class="cms-row-left"><span class="cms-rank">${i + 1}</span><span class="cms-row-main">${esc(g.name)}</span></div>
              <div class="cms-bar-track"><i style="width:${Math.max(5, Math.round((g.count / maxGeo) * 100))}%"></i></div>
              <span class="cms-row-val">${g.count}</span>
            </div>`).join('');
        }
      }

      const topEl = document.getElementById('analyticsTopPages');
      if (topEl) topEl.innerHTML = renderTitledPages(topPages, titleMap, { countKey: 'count', pathKey: 'page', limit: 20 });

      const overviewTopEl = document.getElementById('overviewTopPages');
      if (overviewTopEl) overviewTopEl.innerHTML = renderTitledPages(topPages, titleMap, { countKey: 'count', pathKey: 'page', limit: 5 });

      const trackedEl = document.getElementById('anTrackedPagesList');
      if (trackedEl) {
        trackedEl.innerHTML = renderTitledPages(trackedPages, titleMap, { countKey: 'pv', pathKey: 'path', limit: 50, showSource: true, showEdit: true });
        trackedEl.querySelectorAll('[data-pick-path]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const pathInput = document.getElementById('anSyncPathInput');
            const pvInput = document.getElementById('anOverridePagePv');
            if (pathInput) pathInput.value = btn.getAttribute('data-pick-path') || '/';
            if (pvInput) pvInput.value = btn.getAttribute('data-pick-pv') || '';
            const tip = document.getElementById('anSyncTip');
            if (tip) tip.textContent = `已填入 ${pathInput?.value}，可探测不蒜子或直接覆盖 PV`;
          });
        });
      }

      const liveEl = document.getElementById('anLivePresenceList');
      if (liveEl) {
        if (!livePresence.length) liveEl.innerHTML = '<div class="empty-state">当前 15 分钟内暂无在线访客</div>';
        else {
          liveEl.innerHTML = livePresence.map((p) => {
            const title = resolveTitle(titleMap, p.path);
            return `<div class="live-row">
              <span class="live-dot" aria-hidden="true"></span>
              <div class="live-main">
                <strong>${esc(p.name)}${p.city ? ` <small>· ${esc(p.city)}</small>` : ''}</strong>
                <a href="${esc(p.path)}" target="_blank" rel="noopener">${esc(title || p.path)}</a>
              </div>
              <span class="live-time">${fmtAgo(p.lastSeen)}</span>
            </div>`;
          }).join('');
        }
      }
    } catch (e) {
      if (chartEl) chartEl.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }

  async function saveTotalsOverride() {
    const tip = document.getElementById('anTotalsTip');
    const pv = document.getElementById('anOverridePv')?.value?.trim();
    const uv = document.getElementById('anOverrideUv')?.value?.trim();
    try {
      tip.textContent = '保存中…';
      await adminPost('stats-override', { target: 'totals', site_pv: Number(pv), site_uv: Number(uv) });
      tip.textContent = '已更新全站统计';
      await loadEnhancedAnalytics(currentRange);
    } catch (e) {
      tip.textContent = e.message;
    }
  }

  async function syncBusuanzi(apply) {
    const tip = document.getElementById('anSyncTip');
    const path = document.getElementById('anSyncPathInput')?.value?.trim() || '/';
    try {
      tip.textContent = apply ? '正在从不蒜子同步并覆盖…' : '正在探测不蒜子…';
      const data = await adminPost('stats-sync-busuanzi', { path, apply, syncTotals: path === '/' });
      const b = data.busuanzi || {};
      tip.textContent = apply
        ? `已同步 ${data.path}：页面 PV ${b.page_pv}，全站 PV ${b.site_pv} / UV ${b.site_uv}`
        : `不蒜子返回 ${data.path}：页面 PV ${b.page_pv}，全站 PV ${b.site_pv} / UV ${b.site_uv}（未覆盖）`;
      if (apply) await loadEnhancedAnalytics(currentRange);
    } catch (e) {
      tip.textContent = e.message;
    }
  }

  async function savePagePvOverride() {
    const tip = document.getElementById('anSyncTip');
    const path = document.getElementById('anSyncPathInput')?.value?.trim() || '/';
    const pvRaw = document.getElementById('anOverridePagePv')?.value?.trim();
    if (pvRaw === '') { tip.textContent = '请输入要设置的 PV 数值'; return; }
    try {
      tip.textContent = '正在覆盖单页 PV…';
      await adminPost('stats-override', { target: 'page', path, pv: Number(pvRaw) });
      tip.textContent = `已覆盖 ${path} 的 PV 为 ${Number(pvRaw)}`;
      await loadEnhancedAnalytics(currentRange);
    } catch (e) {
      tip.textContent = e.message;
    }
  }

  function exportAnalyticsCsv() {
    if (!lastAnalyticsData) return;
    const rows = [['类型', '日期/路径', 'PV', 'UV/来源']];
    (lastAnalyticsData.series || []).forEach((d) => rows.push(['趋势', d.date, d.pv, d.uv]));
    (lastAnalyticsData.trackedPages || []).forEach((p) => rows.push(['自建页面榜', p.path, p.pv, p.seededFrom]));
    downloadCsv(`quark-analytics-${new Date().toISOString().slice(0, 10)}.csv`, rows);
  }

  // ── 2. AI 用量与风控中心 ──
  let aiOverrides = [];

  function renderAiOverrides() {
    const el = document.getElementById('aiOverridesList');
    if (!el) return;
    if (!aiOverrides.length) {
      el.innerHTML = '<div class="empty-state">暂无定向规则</div>';
      return;
    }
    el.innerHTML = aiOverrides.map((o, idx) => `
      <div class="cms-row compact-row">
        <div class="cms-row-left">
          <span class="src-pill ${o.limit === 0 ? 'manual' : 'server'}">${o.type === 'account' ? '账号' : 'IP'}</span>
          <strong class="mono-sm">${esc(o.target)}</strong>
          ${o.note ? `<span class="muted-note">${esc(o.note)}</span>` : ''}
        </div>
        <div class="cms-row-right">
          <span class="cms-row-val">${o.limit === 0 ? '封禁' : `${o.limit}/天`}</span>
          <button class="inline-mini-btn danger" type="button" data-ov-del="${idx}">删</button>
        </div>
      </div>`).join('');
    el.querySelectorAll('[data-ov-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        aiOverrides.splice(Number(btn.getAttribute('data-ov-del')), 1);
        renderAiOverrides();
      });
    });
  }

  async function loadAiDashboard() {
    const chartEl = document.getElementById('aiTrendChart');
    try {
      const data = await adminPost('ai-dashboard');
      const { config = {}, usage7d = [], clients = [], quotaUsedToday = 0, activeRpm = {}, envModel = '' } = data;
      const todayRow = usage7d[usage7d.length - 1] || {};
      const remain = Math.max(0, (Number(config.siteLimit) || 0) - quotaUsedToday);

      const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
      setText('aiKpiReq', todayRow.requests ?? 0);
      setText('aiKpiTokens', todayRow.estTokens ?? 0);
      setText('aiKpiBlocked', todayRow.blocked ?? 0);
      setText('aiKpiRemain', `${remain} / ${config.siteLimit ?? 0}`);
      setText('aiKpiRpm', activeRpm.totalLastMinute ?? 0);
      setText('aiKpiState', config.enabled === false ? '维护中' : '运行中');
      setText('aiEnvModelHint', `默认模型：${envModel}`);

      const chk = document.getElementById('aiEnabledToggle');
      if (chk) chk.checked = config.enabled !== false;
      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v ?? ''); };
      setVal('aiDisabledNotice', config.disabledNotice || '');
      setVal('aiGuestLimit', config.guestLimit ?? 5);
      setVal('aiAccountLimit', config.accountLimit ?? 40);
      setVal('aiSiteLimit', config.siteLimit ?? 120);
      setVal('aiMaxTokens', config.maxTokens ?? 1000);
      setVal('aiRpmLimit', config.rpmLimit ?? 20);
      setVal('aiMaxPromptChars', config.maxPromptChars ?? 12000);
      setVal('aiModelOverride', config.modelOverride || '');
      setVal('aiBlockedKeywords', (config.blockedKeywords || []).join('\n'));
      setVal('aiBlockedIps', (config.blockedIps || []).join('\n'));

      aiOverrides = Array.isArray(config.overrides) ? [...config.overrides] : [];
      renderAiOverrides();

      if (chartEl) {
        chartEl.innerHTML = renderDualChart(usage7d, { barKey: 'requests', lineKey: 'estTokens', barLabel: '调用', lineLabel: '估算Token', compact: true });
      }

      const clientsEl = document.getElementById('aiClientsList');
      if (clientsEl) {
        if (!clients.length) clientsEl.innerHTML = '<div class="empty-state">今日暂无调用记录</div>';
        else {
          clientsEl.innerHTML = clients.map((c) => `
            <div class="cms-row rich">
              <div class="cms-row-left">
                <span class="src-pill ${c.type === 'account' ? 'busuanzi' : 'server'}">${c.type === 'account' ? '账号' : 'IP'}</span>
                <div class="cms-page-meta">
                  <strong class="mono-sm">${esc(c.label)}</strong>
                  <span>调用 ${c.count || 0} · 拦截 ${c.blocked || 0} · 约 ${c.tokens || 0} tok</span>
                </div>
              </div>
              <div class="cms-row-right">
                <button class="inline-mini-btn" type="button" data-ai-boost="${esc(c.label)}" data-ai-type="${esc(c.type)}">放宽</button>
                <button class="inline-mini-btn danger" type="button" data-ai-block="${esc(c.label)}" data-ai-type="${esc(c.type)}">拉黑</button>
              </div>
            </div>`).join('');
          clientsEl.querySelectorAll('[data-ai-boost],[data-ai-block]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const isBlock = btn.hasAttribute('data-ai-block');
              const target = btn.getAttribute(isBlock ? 'data-ai-block' : 'data-ai-boost') || '';
              const type = btn.getAttribute('data-ai-type') === 'account' ? 'account' : 'ip';
              if (!target) return;
              aiOverrides = aiOverrides.filter((o) => !(o.type === type && o.target === target));
              aiOverrides.unshift({ type, target, limit: isBlock ? 0 : 200, note: isBlock ? '客户端榜拉黑' : '客户端榜放宽', createdAt: Date.now() });
              renderAiOverrides();
              const tip = document.getElementById('aiConfigTip');
              if (tip) tip.textContent = `已添加「${target}」${isBlock ? '拉黑' : '放宽(200/天)'}规则，点击「保存并热生效」提交`;
            });
          });
        }
      }
    } catch (e) {
      if (chartEl) chartEl.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }

  async function saveAiConfig() {
    const tip = document.getElementById('aiConfigTip');
    try {
      tip.textContent = '保存中…';
      const payload = {
        enabled: Boolean(document.getElementById('aiEnabledToggle')?.checked),
        disabledNotice: document.getElementById('aiDisabledNotice')?.value || '',
        guestLimit: Number(document.getElementById('aiGuestLimit')?.value),
        accountLimit: Number(document.getElementById('aiAccountLimit')?.value),
        siteLimit: Number(document.getElementById('aiSiteLimit')?.value),
        maxTokens: Number(document.getElementById('aiMaxTokens')?.value),
        rpmLimit: Number(document.getElementById('aiRpmLimit')?.value),
        maxPromptChars: Number(document.getElementById('aiMaxPromptChars')?.value),
        modelOverride: document.getElementById('aiModelOverride')?.value || '',
        blockedKeywords: document.getElementById('aiBlockedKeywords')?.value || '',
        blockedIps: document.getElementById('aiBlockedIps')?.value || '',
        overrides: aiOverrides,
      };
      await adminPost('ai-config-save', payload);
      tip.textContent = '已保存并热生效（最多 10 秒内全节点生效）';
      await loadAiDashboard();
    } catch (e) {
      tip.textContent = `保存失败：${e.message}`;
    }
  }

  // ── 3. Server Ops: Health Probe, DB Inspector, Audit Log ──
  async function runHealthProbe() {
    const grid = document.getElementById('healthProbeGrid');
    if (!grid) return;
    grid.innerHTML = '<div class="form-tip">正在并发探测各依赖服务延迟…</div>';
    try {
      const data = await adminPost('health-probe');
      const probes = data.probes || [];
      grid.innerHTML = probes.map((p) => `
        <div class="probe-card ${p.ok ? 'is-ok' : 'is-bad'}">
          <div class="probe-head">
            <strong>${esc(p.name)}</strong>
            <span class="probe-latency">${p.latencyMs} ms</span>
          </div>
          <div class="probe-detail">${esc(p.detail || (p.ok ? '正常' : '异常'))}</div>
        </div>`).join('');
    } catch (e) {
      grid.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }

  async function inspectNode(pathOverride) {
    const input = document.getElementById('dbInspectPath');
    const out = document.getElementById('dbInspectOutput');
    if (pathOverride && input) input.value = pathOverride;
    const path = input?.value?.trim() || 'site_stats/totals';
    if (!out) return;
    out.textContent = '读取中…';
    try {
      const data = await adminPost('db-inspect', { path });
      out.textContent = data.preview || 'null';
    } catch (e) {
      out.textContent = `错误：${e.message}`;
    }
  }

  async function loadAuditLog() {
    const el = document.getElementById('auditLogList');
    if (!el) return;
    try {
      const { items = [] } = await adminPost('audit-log');
      if (!items.length) el.innerHTML = '<div class="empty-state">暂无审计记录</div>';
      else {
        el.innerHTML = items.map((it) => `
          <div class="audit-row">
            <span class="src-pill server">${esc(it.action)}</span>
            <span class="audit-summary">${esc(it.summary)}</span>
            <span class="live-time">${fmtTime(it.ts)}</span>
          </div>`).join('');
      }
    } catch (e) {
      el.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }

  // ── 4. Ctrl+K Command Palette ──
  const commands = [
    { label: '前往 · 总览', hint: 'overview', run: () => clickTab('overview') },
    { label: '前往 · 访问分析', hint: 'analytics / PV / UV', run: () => clickTab('analytics') },
    { label: '前往 · 动态管理', hint: 'dynamic / QQ空间', run: () => clickTab('dynamic') },
    { label: '前往 · 留言审核', hint: 'lyb', run: () => clickTab('lyb') },
    { label: '前往 · 公告中心', hint: 'notices', run: () => clickTab('notices') },
    { label: '前往 · 用户与注册', hint: 'users', run: () => clickTab('users') },
    { label: '前往 · 徽章管理', hint: 'badges', run: () => clickTab('badges') },
    { label: '前往 · 图床管理', hint: 'r2', run: () => clickTab('r2') },
    { label: '前往 · 站点热配置', hint: 'config / 横幅', run: () => clickTab('config') },
    { label: '前往 · AI 与风控', hint: 'quota / token / 限额', run: () => clickTab('ai') },
    { label: '前往 · 服务器诊断', hint: 'server / 探针 / 审计', run: () => clickTab('server') },
    { label: '操作 · 运行全链路健康探针', hint: 'probe', run: () => { clickTab('server'); setTimeout(runHealthProbe, 100); } },
    { label: '操作 · 导出 SQLite 备份', hint: 'backup', run: () => document.getElementById('serverBackupBtn')?.click() },
    { label: '操作 · 刷新访问分析', hint: 'refresh analytics', run: () => { clickTab('analytics'); void loadEnhancedAnalytics(currentRange); } },
    { label: '操作 · 切换深色 / 浅色模式', hint: 'theme', run: () => {
      const prefs = window.QuarkUserPreferences;
      if (prefs?.get && prefs?.update) {
        const next = prefs.get().theme === 'dark' ? 'light' : 'dark';
        void prefs.update({ theme: next }, { sync: false });
      }
    }},
  ];

  function clickTab(name) {
    const btn = document.querySelector(`.console-nav .nav-tab[data-tab="${name}"]`);
    if (btn instanceof HTMLElement) btn.click();
  }

  function openCmdPalette() {
    const bd = document.getElementById('cmdPaletteBackdrop');
    const input = document.getElementById('cmdPaletteInput');
    if (!bd || !input) return;
    bd.hidden = false;
    input.value = '';
    renderCmdList('');
    setTimeout(() => input.focus(), 10);
  }

  function closeCmdPalette() {
    const bd = document.getElementById('cmdPaletteBackdrop');
    if (bd) bd.hidden = true;
  }

  function renderCmdList(query) {
    const list = document.getElementById('cmdPaletteList');
    if (!list) return;
    const q = String(query || '').trim().toLowerCase();
    const matched = commands.filter((c) => !q || `${c.label} ${c.hint}`.toLowerCase().includes(q));
    if (!matched.length) {
      list.innerHTML = '<div class="empty-state">无匹配指令</div>';
      return;
    }
    list.innerHTML = matched.map((c, i) => `
      <button class="cmd-item" type="button" data-cmd-idx="${i}">
        <span>${esc(c.label)}</span>
        <small>${esc(c.hint)}</small>
      </button>`).join('');
    list.querySelectorAll('[data-cmd-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cmd = matched[Number(btn.getAttribute('data-cmd-idx'))];
        closeCmdPalette();
        cmd?.run();
      });
    });
  }

  function bind() {
    // Analytics bindings
    document.querySelectorAll('[data-an-range]').forEach((btn) => {
      btn.addEventListener('click', () => void loadEnhancedAnalytics(Number(btn.getAttribute('data-an-range'))));
    });
    document.getElementById('analyticsRefreshBtn')?.addEventListener('click', () => void loadEnhancedAnalytics(currentRange));
    document.getElementById('anExportCsvBtn')?.addEventListener('click', exportAnalyticsCsv);
    document.getElementById('anSaveTotalsBtn')?.addEventListener('click', () => void saveTotalsOverride());
    document.getElementById('anSyncBszPreviewBtn')?.addEventListener('click', () => void syncBusuanzi(false));
    document.getElementById('anSyncBszApplyBtn')?.addEventListener('click', () => void syncBusuanzi(true));
    document.getElementById('anSavePagePvBtn')?.addEventListener('click', () => void savePagePvOverride());

    // AI bindings
    document.getElementById('aiRefreshBtn')?.addEventListener('click', () => void loadAiDashboard());
    document.getElementById('aiConfigSaveBtn')?.addEventListener('click', () => void saveAiConfig());
    document.getElementById('aiConfigSaveBtn2')?.addEventListener('click', () => void saveAiConfig());
    document.getElementById('aiAddOverrideBtn')?.addEventListener('click', () => {
      const type = document.getElementById('aiOverrideType')?.value === 'account' ? 'account' : 'ip';
      const target = document.getElementById('aiOverrideTarget')?.value?.trim();
      const limit = Number(document.getElementById('aiOverrideLimit')?.value ?? 100);
      const note = document.getElementById('aiOverrideNote')?.value?.trim() || '';
      if (!target) return;
      aiOverrides = aiOverrides.filter((o) => !(o.type === type && o.target === target));
      aiOverrides.unshift({ type, target, limit: Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 100, note, createdAt: Date.now() });
      document.getElementById('aiOverrideTarget').value = '';
      document.getElementById('aiOverrideNote').value = '';
      renderAiOverrides();
    });

    // Server Ops bindings
    document.getElementById('healthProbeBtn')?.addEventListener('click', () => void runHealthProbe());
    document.getElementById('dbInspectBtn')?.addEventListener('click', () => void inspectNode());
    document.getElementById('dbInspectCopyBtn')?.addEventListener('click', async () => {
      const text = document.getElementById('dbInspectOutput')?.textContent || '';
      try { await navigator.clipboard.writeText(text); } catch { /* ignore */ }
    });
    document.querySelectorAll('[data-db-preset]').forEach((btn) => {
      btn.addEventListener('click', () => void inspectNode(btn.getAttribute('data-db-preset')));
    });
    document.getElementById('auditRefreshBtn')?.addEventListener('click', () => void loadAuditLog());

    // Tab lazy hooks
    document.querySelectorAll('.console-nav .nav-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        if (!getToken()) return;
        const name = tab.getAttribute('data-tab');
        if (name === 'analytics' || name === 'overview') void loadEnhancedAnalytics(currentRange);
        if (name === 'ai') void loadAiDashboard();
        if (name === 'server') { void loadAuditLog(); }
      });
    });

    // Command palette
    document.getElementById('cmdPaletteTrigger')?.addEventListener('click', openCmdPalette);
    document.getElementById('cmdPaletteBackdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeCmdPalette();
    });
    document.getElementById('cmdPaletteInput')?.addEventListener('input', (e) => renderCmdList(e.target.value));
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openCmdPalette();
      } else if (e.key === 'Escape') {
        closeCmdPalette();
      }
    });

    // Auto-hydrate enhanced overview analytics after auth
    window.QuarkConsoleOps = {
      loadAnalytics: () => loadEnhancedAnalytics(currentRange),
      loadAiDashboard,
      runHealthProbe,
      loadAuditLog,
    };

    if (getToken()) {
      setTimeout(() => { void loadEnhancedAnalytics(7); }, 450);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
