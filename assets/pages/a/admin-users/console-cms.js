// Console CMS extension: analytics charts (7d PV/UV + 24h distribution + top pages),
// dynamic_posts CRUD with char counter & preview, lyb moderation with real timestamps/sort/filter/CSV,
// R2 gallery cleanup, site_config preview & rollback, and SQLite backup download.
(function () {
  const API_BASE = '__API_BASE__';
  const ADMIN_TOKEN_KEY = 'admin_users_token';

  const getToken = () => localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtBytes = (n) => {
    const v = Number(n || 0);
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${(v / (1024 * 1024)).toFixed(2)} MB`;
  };
  const fmtTime = (ts) => {
    const num = Number(ts || 0);
    if (!num || !Number.isFinite(num)) return '时间未知';
    try {
      return new Date(num).toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    } catch { return '时间未知'; }
  };

  async function adminPost(action, body = {}) {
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

  async function notifyConfirm(message) {
    if (window.QuarkDialog && typeof window.QuarkDialog.confirm === 'function') {
      return Boolean(await window.QuarkDialog.confirm(message));
    }
    return true;
  }

  function downloadCsv(filename, rows) {
    const csv = rows.map((row) => row.map((cell) => {
      const value = cell === null || cell === undefined ? '' : String(cell);
      return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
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

  // ── SVG Chart Renderers ──
  function renderTrendSvg(series, compact = false) {
    if (!Array.isArray(series) || !series.length) {
      return '<div class="empty-state">近 7 天暂无访问数据</div>';
    }
    const maxVal = Math.max(1, ...series.map((d) => Math.max(d.pv || 0, d.uv || 0)));
    const w = compact ? 480 : 760;
    const h = compact ? 168 : 220;
    const padL = 36, padR = 16, padT = 18, padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const step = plotW / Math.max(1, series.length);

    const gridLines = [0, 0.5, 1].map((ratio) => {
      const gy = padT + plotH - Math.round(ratio * plotH);
      const val = Math.round(ratio * maxVal);
      return `<line x1="${padL}" y1="${gy}" x2="${w - padR}" y2="${gy}" stroke="var(--line-soft)" stroke-width="1"/>
        <text x="${padL - 8}" y="${gy + 4}" text-anchor="end" font-size="10.5" fill="var(--text-soft)">${val}</text>`;
    }).join('');

    const bars = series.map((d, i) => {
      const bh = Math.round(((d.pv || 0) / maxVal) * plotH);
      const bw = Math.min(compact ? 30 : 44, Math.max(12, step * 0.48));
      const x = padL + i * step + (step - bw) / 2;
      const y = padT + plotH - bh;
      return `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="var(--accent)" opacity="0.78"><title>${esc(d.date)} · PV ${d.pv} / UV ${d.uv}</title></rect>
        <text x="${x + bw / 2}" y="${h - 10}" text-anchor="middle" font-size="11" fill="var(--text-soft)">${esc(d.date.slice(5))}</text>
        ${d.pv > 0 ? `<text x="${x + bw / 2}" y="${Math.max(11, y - 5)}" text-anchor="middle" font-size="10.5" fill="var(--text-subtle)">${d.pv}</text>` : ''}`;
    }).join('');

    const uvPts = series.map((d, i) => {
      const x = padL + i * step + step * 0.5;
      const y = padT + plotH - Math.round(((d.uv || 0) / maxVal) * plotH);
      return `${x},${y}`;
    }).join(' ');
    const uvDots = series.map((d, i) => {
      const x = padL + i * step + step * 0.5;
      const y = padT + plotH - Math.round(((d.uv || 0) / maxVal) * plotH);
      return `<circle cx="${x}" cy="${y}" r="3.2" fill="var(--ok)"><title>${esc(d.date)} · UV ${d.uv}</title></circle>`;
    }).join('');

    return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;" role="img" aria-label="近7天PV与UV趋势">
      ${gridLines}
      ${bars}
      <polyline fill="none" stroke="var(--ok)" stroke-width="2" points="${uvPts}"/>
      ${uvDots}
    </svg>`;
  }

  function renderHourlySvg(hourly) {
    if (!Array.isArray(hourly) || !hourly.length) {
      return '<div class="empty-state">暂无时段数据</div>';
    }
    const maxVal = Math.max(1, ...hourly.map((d) => d.pv || 0));
    const w = 480, h = 168, padL = 28, padR = 12, padT = 16, padB = 28;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const step = plotW / 24;
    const bars = hourly.map((d, i) => {
      const bh = Math.round(((d.pv || 0) / maxVal) * plotH);
      const bw = Math.max(6, step * 0.62);
      const x = padL + i * step + (step - bw) / 2;
      const y = padT + plotH - bh;
      const showLabel = i % 3 === 0;
      return `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(d.pv ? 2 : 0, bh)}" rx="2" fill="var(--accent)" opacity="${d.pv ? 0.8 : 0.15}"><title>${String(d.hour).padStart(2, '0')}:00 · PV ${d.pv}</title></rect>
        ${showLabel ? `<text x="${x + bw / 2}" y="${h - 8}" text-anchor="middle" font-size="10.5" fill="var(--text-soft)">${String(d.hour).padStart(2, '0')}</text>` : ''}`;
    }).join('');
    return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;" role="img" aria-label="24小时访问分布">
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--line-soft)" stroke-width="1"/>
      ${bars}
    </svg>`;
  }

  function renderTopPagesHtml(topPages, limit = 10) {
    const slice = Array.isArray(topPages) ? topPages.slice(0, limit) : [];
    if (!slice.length) return '<div class="empty-state">近 7 天暂无访问记录</div>';
    const maxCount = Math.max(1, ...slice.map((p) => p.count || 0));
    return slice.map((p, idx) => {
      const pct = Math.max(4, Math.round(((p.count || 0) / maxCount) * 100));
      return `<div class="cms-row">
        <div class="cms-row-left">
          <span class="cms-rank">${idx + 1}</span>
          <span class="cms-row-main" title="${esc(p.page)}">${esc(p.page)}</span>
        </div>
        <div class="cms-bar-track"><i style="width:${pct}%"></i></div>
        <span class="cms-row-val">${p.count}</span>
      </div>`;
    }).join('');
  }

  // ── 1. 访问分析与总览聚合 ──
  let lastAnalytics = null;
  async function loadAnalytics(silent = false) {
    const chartEl = document.getElementById('analyticsChart');
    const hourlyEl = document.getElementById('analyticsHourlyChart');
    const topEl = document.getElementById('analyticsTopPages');
    const miniEl = document.getElementById('overviewMiniChart');
    const overviewTopEl = document.getElementById('overviewTopPages');
    const contentEl = document.getElementById('summaryContent');
    if (!silent && chartEl) chartEl.innerHTML = '<div class="empty-state">正在加载真实访问数据…</div>';
    try {
      const data = await adminPost('analytics');
      lastAnalytics = data;
      const { series = [], hourly = [], topPages = [], counts = {} } = data;
      if (chartEl) chartEl.innerHTML = renderTrendSvg(series, false);
      if (miniEl) miniEl.innerHTML = renderTrendSvg(series, true);
      if (hourlyEl) hourlyEl.innerHTML = renderHourlySvg(hourly);
      if (topEl) topEl.innerHTML = renderTopPagesHtml(topPages, 10);
      if (overviewTopEl) overviewTopEl.innerHTML = renderTopPagesHtml(topPages, 5);
      if (contentEl && (counts.lyb !== undefined || counts.notices !== undefined)) {
        contentEl.textContent = `${counts.lyb ?? '-'} / ${counts.notices ?? '-'}`;
      }
    } catch (e) {
      if (chartEl && !silent) chartEl.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
      if (miniEl && !silent) miniEl.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }

  // ── 2. 动态管理 ──
  function updateDynamicPreview() {
    const contentEl = document.getElementById('dynContentInput');
    const countEl = document.getElementById('dynCharCount');
    if (contentEl && countEl) {
      countEl.textContent = `${contentEl.value.length} / 4000`;
    }
    const imgsEl = document.getElementById('dynImagesInput');
    const previewEl = document.getElementById('dynImagePreview');
    if (imgsEl && previewEl) {
      const urls = imgsEl.value.split(/[\n,]+/).map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u)).slice(0, 9);
      previewEl.hidden = urls.length === 0;
      previewEl.innerHTML = urls.map((u) => `<img src="${esc(u)}" alt="预览" loading="lazy" />`).join('');
    }
  }

  async function loadDynamics() {
    const listEl = document.getElementById('dynList');
    if (!listEl) return;
    listEl.innerHTML = '<div class="empty-state">加载中…</div>';
    try {
      const { items = [] } = await adminPost('dynamic-list');
      listEl.innerHTML = items.length
        ? items.map((item) => `<div class="cms-item">
            <div class="cms-item-head">
              <div class="cms-item-author">
                <strong>${esc(item.title || '动态')}</strong>
                <span class="cms-tag">${esc(item.source || 'console')}</span>
              </div>
              <span class="cms-item-time">${esc(item.date || '')} ${item.ts ? `· ${fmtTime(item.ts)}` : ''}</span>
            </div>
            <div class="cms-item-body">${esc(item.content || '')}</div>
            <div class="cms-item-foot">
              <span class="cms-item-uid">${Array.isArray(item.images) && item.images.length ? `${item.images.length} 张图片` : esc(item.id)}</span>
              <div class="cms-item-actions">
                <button class="admin-btn ghost sm" type="button" data-dyn-edit="${esc(item.id)}">编辑</button>
                <button class="admin-btn danger-ghost sm" type="button" data-dyn-del="${esc(item.id)}">删除</button>
              </div>
            </div>
          </div>`).join('')
        : '<div class="empty-state">暂无动态</div>';
      listEl.querySelectorAll('[data-dyn-edit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-dyn-edit');
          const item = items.find((x) => x.id === id);
          if (!item) return;
          document.getElementById('dynEditId').value = item.id;
          document.getElementById('dynContentInput').value = item.content || '';
          document.getElementById('dynImagesInput').value = Array.isArray(item.images) ? item.images.join('\n') : '';
          document.getElementById('dynTip').textContent = `正在编辑 ${item.id}`;
          updateDynamicPreview();
        });
      });
      listEl.querySelectorAll('[data-dyn-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-dyn-del');
          if (!(await notifyConfirm(`确定删除动态 ${id} 吗？`))) return;
          try {
            await adminPost('dynamic-delete', { id });
            await loadDynamics();
          } catch (e) {
            document.getElementById('dynTip').textContent = e.message;
          }
        });
      });
    } catch (e) {
      listEl.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }

  async function saveDynamic() {
    const tip = document.getElementById('dynTip');
    const id = document.getElementById('dynEditId').value.trim();
    const content = document.getElementById('dynContentInput').value.trim();
    const images = document.getElementById('dynImagesInput').value.trim();
    if (!content && !images) { tip.textContent = '请输入内容或图片链接'; return; }
    try {
      tip.textContent = '保存中…';
      await adminPost('dynamic-save', { id: id || undefined, content, images });
      document.getElementById('dynEditId').value = '';
      document.getElementById('dynContentInput').value = '';
      document.getElementById('dynImagesInput').value = '';
      tip.textContent = '已发布并实时推送';
      updateDynamicPreview();
      await loadDynamics();
    } catch (e) {
      tip.textContent = e.message;
    }
  }

  // ── 3. 留言审核（真实 timestamp、排序、筛选、搜索、CSV 导出） ──
  let lybState = { items: [], banned: {} };

  function getLybTs(m) {
    return Number(m?.timestamp || m?.ts || m?.time || m?.createdAt || 0) || 0;
  }

  function renderLyb() {
    const listEl = document.getElementById('lybAdminList');
    const hintEl = document.getElementById('lybCountHint');
    if (!listEl) return;

    const query = (document.getElementById('lybSearchInput')?.value || '').trim().toLowerCase();
    const filter = document.getElementById('lybFilterSelect')?.value || 'all';
    const sort = document.getElementById('lybSortSelect')?.value || 'newest';
    const banned = lybState.banned || {};

    let list = lybState.items.filter((m) => {
      const uid = m.uid || m.authorId || '';
      const isBanned = uid && Boolean(banned[uid]);
      if (filter === 'pinned' && !m.pinned) return false;
      if (filter === 'banned' && !isBanned) return false;
      if (query) {
        const hay = `${m.nickname || m.name || ''} ${m.text || m.content || m.message || ''} ${uid}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      const ta = getLybTs(a);
      const tb = getLybTs(b);
      if (sort === 'pinned') return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (tb - ta);
      if (sort === 'oldest') return ta - tb;
      return tb - ta;
    });

    if (hintEl) hintEl.textContent = `显示 ${list.length} / 共 ${lybState.items.length} 条`;

    if (!list.length) {
      listEl.innerHTML = '<div class="empty-state">没有匹配的留言</div>';
      return;
    }

    listEl.innerHTML = list.map((m) => {
      const uid = m.uid || m.authorId || '';
      const isBanned = uid && Boolean(banned[uid]);
      const ts = getLybTs(m);
      return `<div class="cms-item">
        <div class="cms-item-head">
          <div class="cms-item-author">
            <strong>${esc(m.nickname || m.name || '匿名')}</strong>
            ${m.pinned ? '<span class="cms-tag is-pin">置顶</span>' : ''}
            ${isBanned ? '<span class="cms-tag is-ban">已封禁</span>' : ''}
          </div>
          <span class="cms-item-time">${fmtTime(ts)}</span>
        </div>
        <div class="cms-item-body">${esc(m.text || m.content || m.message || '')}</div>
        <div class="cms-item-foot">
          <span class="cms-item-uid">${uid ? `UID: ${esc(uid)}` : `ID: ${esc(m.id)}`}</span>
          <div class="cms-item-actions">
            <button class="admin-btn ghost sm" type="button" data-lyb-op="${m.pinned ? 'unpin' : 'pin'}" data-id="${esc(m.id)}">${m.pinned ? '取消置顶' : '置顶'}</button>
            <button class="admin-btn danger-ghost sm" type="button" data-lyb-op="delete" data-id="${esc(m.id)}">删除</button>
            ${uid ? `<button class="admin-btn ${isBanned ? 'ghost' : 'danger-ghost'} sm" type="button" data-lyb-op="${isBanned ? 'unban' : 'ban'}" data-uid="${esc(uid)}">${isBanned ? '解封' : '封禁'}</button>` : ''}
          </div>
        </div>
      </div>`;
    }).join('');

    listEl.querySelectorAll('[data-lyb-op]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const op = btn.getAttribute('data-lyb-op');
        const id = btn.getAttribute('data-id') || '';
        const uid = btn.getAttribute('data-uid') || '';
        if (op === 'delete' && !(await notifyConfirm('确定删除这条留言吗？'))) return;
        try {
          await adminPost('lyb-moderate', { op, id, uid });
          await loadLyb();
        } catch (e) {
          listEl.insertAdjacentHTML('afterbegin', `<div class="empty-state">${esc(e.message)}</div>`);
        }
      });
    });
  }

  async function loadLyb() {
    const listEl = document.getElementById('lybAdminList');
    if (!listEl) return;
    listEl.innerHTML = '<div class="empty-state">加载中…</div>';
    try {
      const { items = [], banned = {} } = await adminPost('lyb-list');
      lybState = { items, banned };
      renderLyb();
    } catch (e) {
      listEl.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }

  function exportLybCsv() {
    const rows = [['ID', '时间', '昵称', 'UID', '置顶', '内容']];
    for (const m of lybState.items) {
      rows.push([
        m.id,
        fmtTime(getLybTs(m)),
        m.nickname || m.name || '匿名',
        m.uid || m.authorId || '',
        m.pinned ? '是' : '否',
        m.text || m.content || m.message || '',
      ]);
    }
    downloadCsv(`lyb-messages-${new Date().toISOString().slice(0, 10)}.csv`, rows);
  }

  // ── 4. R2 图床管理 ──
  async function loadR2() {
    const listEl = document.getElementById('r2List');
    const tipEl = document.getElementById('r2Tip');
    const prefix = (document.getElementById('r2PrefixInput')?.value || '').trim();
    if (!listEl) return;
    listEl.innerHTML = '<div class="empty-state">正在读取 R2 对象列表…</div>';
    try {
      const { items = [], total = 0 } = await adminPost('r2-list', { prefix });
      if (tipEl) tipEl.textContent = `共扫描 ${total} 个对象，显示最近 ${items.length} 条`;
      listEl.innerHTML = items.length
        ? `<div class="cms-r2-grid">${items.map((item) => {
            const isImg = /\.(png|jpe?g|webp|gif|svg|avif)$/i.test(item.key);
            return `<div class="cms-r2-card">
              ${isImg && item.url ? `<img src="${esc(item.url)}" alt="${esc(item.key)}" loading="lazy" />` : `<div class="cms-r2-placeholder">${esc(item.key.split('.').pop() || 'FILE')}</div>`}
              <div class="cms-r2-meta">
                <div class="cms-r2-key" title="${esc(item.key)}">${esc(item.key)}</div>
                <div class="form-tip">${fmtBytes(item.size)} · ${esc(item.lastModified.slice(0, 10))}</div>
                <div class="cms-item-actions" style="margin-top:6px;">
                  ${item.url ? `<a class="admin-btn ghost sm" href="${esc(item.url)}" target="_blank" rel="noopener">查看</a>` : ''}
                  <button class="admin-btn danger-ghost sm" type="button" data-r2-del="${esc(item.key)}">删除</button>
                </div>
              </div>
            </div>`;
          }).join('')}</div>`
        : '<div class="empty-state">未找到匹配对象</div>';
      listEl.querySelectorAll('[data-r2-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const key = btn.getAttribute('data-r2-del');
          if (!(await notifyConfirm(`确定永久删除 R2 文件 ${key} 吗？`))) return;
          try {
            await adminPost('r2-delete', { key });
            await loadR2();
          } catch (e) {
            listEl.insertAdjacentHTML('afterbegin', `<div class="empty-state">${esc(e.message)}</div>`);
          }
        });
      });
    } catch (e) {
      listEl.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }

  // ── 5. 热配置预览与回滚 ──
  function previewConfig() {
    const box = document.getElementById('cfgPreviewBox');
    if (!box) return;
    const mood = document.getElementById('cfgMoodInput')?.value || '';
    const tagline = document.getElementById('cfgTaglineInput')?.value || '';
    const banner = document.getElementById('cfgBannerInput')?.value || '';
    const lybWelcome = document.getElementById('cfgLybWelcomeInput')?.value || '';
    box.hidden = false;
    box.innerHTML = `<strong>效果预览</strong>
      ${banner ? `<div class="cms-preview-banner">${esc(banner)}</div>` : ''}
      <div>近况：${esc(mood || '（留空不显示）')}</div>
      <div>首页副标题：${esc(tagline || '（构建默认文案）')}</div>
      <div>留言板欢迎语：${esc(lybWelcome || '（留空不显示）')}</div>`;
  }

  async function loadConfigHistory() {
    const listEl = document.getElementById('cfgHistoryList');
    if (!listEl) return;
    try {
      const { history = [] } = await adminPost('config-history');
      listEl.innerHTML = history.length
        ? history.map((h) => `<div class="cms-row">
            <div class="cms-row-left">
              <span class="cms-item-time">${fmtTime(h.savedAt)}</span>
              <span class="cms-row-main">近况：${esc(h.snapshot?.mood || '空')} / 横幅：${esc(h.snapshot?.banner || '空')}</span>
            </div>
            <button class="admin-btn ghost sm" type="button" data-cfg-rb="${esc(h.id)}">回滚</button>
          </div>`).join('')
        : '<div class="empty-state">暂无历史快照</div>';
      listEl.querySelectorAll('[data-cfg-rb]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-cfg-rb');
          if (!(await notifyConfirm('确定回滚到该历史配置快照吗？'))) return;
          try {
            const { config } = await adminPost('config-rollback', { id });
            if (document.getElementById('cfgMoodInput')) document.getElementById('cfgMoodInput').value = config.mood || '';
            if (document.getElementById('cfgTaglineInput')) document.getElementById('cfgTaglineInput').value = config.tagline || '';
            if (document.getElementById('cfgBannerInput')) document.getElementById('cfgBannerInput').value = config.banner || '';
            if (document.getElementById('cfgLybWelcomeInput')) document.getElementById('cfgLybWelcomeInput').value = config.lybWelcome || '';
            document.getElementById('cfgTip').textContent = '已回滚并实时生效';
          } catch (e) {
            document.getElementById('cfgTip').textContent = e.message;
          }
        });
      });
    } catch (e) {
      listEl.innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
    }
  }

  // ── 6. 一键 SQLite 备份下载 ──
  function downloadBackup() {
    const token = getToken();
    if (!token) {
      const tip = document.getElementById('serverTip');
      if (tip) tip.textContent = '请先验证管理员密码';
      return;
    }
    const url = `${API_BASE}/api/admin?action=backup&token=${encodeURIComponent(token)}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rtdb-backup.sqlite';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // ── 7. QQ 空间扫码续期与手动同步 ──
  let qzonePollTimer = null;
  async function loadQzoneStatus() {
    const tip = document.getElementById('qzoneStatusTip');
    if (!tip) return;
    try {
      const data = await adminPost('qzone-status');
      tip.textContent = data.hasCookie
        ? `已登录 QQ ${data.uin || '-'} · 更新于 ${fmtTime(data.updatedAt)}`
        : '尚未登录 QQ 空间，请扫码授权';
    } catch (e) {
      tip.textContent = e.message;
    }
  }

  async function startQzoneQr() {
    const box = document.getElementById('qzoneQrBox');
    const img = document.getElementById('qzoneQrImg');
    const tip = document.getElementById('qzoneQrTip');
    if (!box || !img || !tip) return;
    if (qzonePollTimer) { clearInterval(qzonePollTimer); qzonePollTimer = null; }
    box.hidden = false;
    tip.textContent = '正在获取二维码…';
    try {
      const { qrId, image } = await adminPost('qzone-qr');
      img.src = image;
      tip.textContent = '请使用手机 QQ 扫描二维码';
      qzonePollTimer = setInterval(async () => {
        try {
          const res = await adminPost('qzone-qr-check', { qrId });
          tip.textContent = res.message || res.status;
          if (res.status === 'success' || res.status === 'expired' || res.status === 'error') {
            clearInterval(qzonePollTimer);
            qzonePollTimer = null;
            if (res.status === 'success') {
              setTimeout(() => { box.hidden = true; }, 1800);
              await loadQzoneStatus();
            }
          }
        } catch (err) {
          tip.textContent = err.message;
          clearInterval(qzonePollTimer);
          qzonePollTimer = null;
        }
      }, 2500);
    } catch (e) {
      tip.textContent = e.message;
    }
  }

  async function triggerQzoneSync() {
    const tip = document.getElementById('qzoneStatusTip');
    if (!tip) return;
    tip.textContent = '正在同步 QQ 空间动态…';
    try {
      const { output } = await adminPost('qzone-sync');
      tip.textContent = output || '同步完成';
      await loadDynamics();
    } catch (e) {
      tip.textContent = `同步失败：${e.message}`;
    }
  }

  function bind() {
    document.getElementById('qzoneQrBtn')?.addEventListener('click', startQzoneQr);
    document.getElementById('qzoneSyncBtn')?.addEventListener('click', triggerQzoneSync);
    document.getElementById('analyticsRefreshBtn')?.addEventListener('click', () => {
      if (window.QuarkConsoleOps?.loadAnalytics) void window.QuarkConsoleOps.loadAnalytics();
      else void loadAnalytics(false);
    });
    document.getElementById('dynRefreshBtn')?.addEventListener('click', loadDynamics);
    document.getElementById('dynSaveBtn')?.addEventListener('click', saveDynamic);
    document.getElementById('dynContentInput')?.addEventListener('input', updateDynamicPreview);
    document.getElementById('dynImagesInput')?.addEventListener('input', updateDynamicPreview);
    document.getElementById('dynClearBtn')?.addEventListener('click', () => {
      document.getElementById('dynEditId').value = '';
      document.getElementById('dynContentInput').value = '';
      document.getElementById('dynImagesInput').value = '';
      document.getElementById('dynTip').textContent = '';
      updateDynamicPreview();
    });

    document.getElementById('lybRefreshBtn')?.addEventListener('click', loadLyb);
    document.getElementById('lybSearchInput')?.addEventListener('input', renderLyb);
    document.getElementById('lybFilterSelect')?.addEventListener('change', renderLyb);
    document.getElementById('lybSortSelect')?.addEventListener('change', renderLyb);
    document.getElementById('lybExportBtn')?.addEventListener('click', exportLybCsv);

    document.getElementById('r2RefreshBtn')?.addEventListener('click', loadR2);
    document.getElementById('cfgPreviewBtn')?.addEventListener('click', previewConfig);
    document.getElementById('cfgHistoryBtn')?.addEventListener('click', loadConfigHistory);
    document.getElementById('serverBackupBtn')?.addEventListener('click', downloadBackup);

    // Quick jump buttons in overview
    document.querySelectorAll('[data-goto-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-goto-tab');
        if (!target) return;
        const navBtn = document.querySelector(`.console-nav .nav-tab[data-tab="${target}"]`);
        if (navBtn instanceof HTMLElement) navBtn.click();
      });
    });

    // Expose CMS helpers for admin-users.js (single save path, overview sync)
    window.QuarkConsoleCMS = {
      loadAnalytics: () => window.QuarkConsoleOps?.loadAnalytics ? window.QuarkConsoleOps.loadAnalytics() : loadAnalytics(true),
      loadConfigHistory,
      adminPost,
      refreshActiveTab(name) {
        if (!getToken()) return;
        if (name === 'overview' || name === 'analytics') {
          if (window.QuarkConsoleOps?.loadAnalytics) void window.QuarkConsoleOps.loadAnalytics();
          else void loadAnalytics(true);
        }
        if (name === 'dynamic') { void loadDynamics(); void loadQzoneStatus(); }
        if (name === 'lyb') void loadLyb();
        if (name === 'r2') void loadR2();
        if (name === 'config') void loadConfigHistory();
      },
    };

    // Lazy-load tab contents on click
    document.querySelectorAll('.console-nav .nav-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const name = tab.getAttribute('data-tab');
        if (name) window.QuarkConsoleCMS?.refreshActiveTab(name);
      });
    });

    // Auto-load overview analytics if already authenticated
    if (getToken()) {
      setTimeout(() => { void loadAnalytics(true); }, 350);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
