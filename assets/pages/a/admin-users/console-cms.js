// Console CMS extension: analytics chart, dynamic_posts CRUD, lyb moderation,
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
    if (!ts) return '-';
    try { return new Date(ts).toLocaleString('zh-CN', { hour12: false }); } catch { return '-'; }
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

  // ── 1. 访问分析（SVG 柱状 + 折线图） ──
  async function loadAnalytics() {
    const chartEl = document.getElementById('analyticsChart');
    const topEl = document.getElementById('analyticsTopPages');
    if (!chartEl || !topEl) return;
    chartEl.innerHTML = '<div class="form-tip">正在聚合近 7 天真实 SQLite 数据...</div>';
    try {
      const { series = [], topPages = [] } = await adminPost('analytics');
      const maxVal = Math.max(1, ...series.map((d) => Math.max(d.pv || 0, d.uv || 0)));
      const w = 520, h = 210, padL = 36, padR = 16, padT = 20, padB = 34;
      const plotW = w - padL - padR, plotH = h - padT - padB;
      const step = plotW / Math.max(1, series.length);
      const bars = series.map((d, i) => {
        const bh = Math.round(((d.pv || 0) / maxVal) * plotH);
        const x = padL + i * step + step * 0.2;
        const y = padT + plotH - bh;
        const bw = Math.max(12, step * 0.6);
        return `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="4" fill="var(--accent)" opacity="0.82"><title>${esc(d.date)} PV: ${d.pv} / UV: ${d.uv}</title></rect>
          <text x="${x + bw / 2}" y="${h - 12}" text-anchor="middle" font-size="11" fill="var(--text-muted)">${esc(d.date.slice(5))}</text>
          <text x="${x + bw / 2}" y="${Math.max(12, y - 5)}" text-anchor="middle" font-size="10" fill="var(--text-secondary)">${d.pv}</text>`;
      }).join('');
      const uvPts = series.map((d, i) => {
        const x = padL + i * step + step * 0.5;
        const y = padT + plotH - Math.round(((d.uv || 0) / maxVal) * plotH);
        return `${x},${y}`;
      }).join(' ');
      const uvDots = series.map((d, i) => {
        const x = padL + i * step + step * 0.5;
        const y = padT + plotH - Math.round(((d.uv || 0) / maxVal) * plotH);
        return `<circle cx="${x}" cy="${y}" r="3.5" fill="var(--success)"><title>UV: ${d.uv}</title></circle>`;
      }).join('');
      chartEl.innerHTML = `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;" role="img" aria-label="近7天PV与UV">
        <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--border-strong)" stroke-width="1"/>
        ${bars}
        <polyline fill="none" stroke="var(--success)" stroke-width="2" points="${uvPts}"/>
        ${uvDots}
      </svg>
      <div class="form-tip" style="margin-top:8px;">柱状：PV（浏览量） · 绿线：UV（独立访客）</div>`;

      topEl.innerHTML = topPages.length
        ? topPages.map((p, idx) => `<div class="cms-row">
            <span class="cms-rank">${idx + 1}</span>
            <span class="cms-row-main" title="${esc(p.page)}">${esc(p.page)}</span>
            <strong>${p.count}</strong>
          </div>`).join('')
        : '<div class="form-tip">近 7 天暂无访问记录</div>';
    } catch (e) {
      chartEl.innerHTML = `<div class="form-tip">${esc(e.message)}</div>`;
    }
  }

  // ── 2. 动态管理 ──
  async function loadDynamics() {
    const listEl = document.getElementById('dynList');
    if (!listEl) return;
    listEl.innerHTML = '<div class="form-tip">加载中...</div>';
    try {
      const { items = [] } = await adminPost('dynamic-list');
      listEl.innerHTML = items.length
        ? items.map((item) => `<div class="cms-item">
            <div class="cms-item-meta">
              <span>${esc(item.source || 'console')}${item.date ? ` · ${esc(item.date)}` : ''}</span>
              <span>${fmtTime(item.ts || item.createdAt)}</span>
            </div>
            ${item.title ? `<div style="font-weight:600;font-size:13px;margin-bottom:4px;">${esc(item.title)}</div>` : ''}
            <div class="cms-item-body">${esc(item.content || '')}</div>
            ${Array.isArray(item.images) && item.images.length ? `<div class="form-tip">附带 ${item.images.length} 张图片</div>` : ''}
            <div class="cms-item-actions">
              <button class="admin-btn ghost sm" data-dyn-edit="${esc(item.id)}">编辑</button>
              <button class="admin-btn danger-ghost sm" data-dyn-del="${esc(item.id)}">删除</button>
            </div>
          </div>`).join('')
        : '<div class="form-tip">暂无动态</div>';
      listEl.querySelectorAll('[data-dyn-edit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-dyn-edit');
          const item = items.find((x) => x.id === id);
          if (!item) return;
          document.getElementById('dynEditId').value = item.id;
          document.getElementById('dynContentInput').value = item.content || '';
          document.getElementById('dynImagesInput').value = Array.isArray(item.images) ? item.images.join('\n') : '';
          document.getElementById('dynTip').textContent = `正在编辑 ${item.id}`;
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
      listEl.innerHTML = `<div class="form-tip">${esc(e.message)}</div>`;
    }
  }

  async function saveDynamic() {
    const tip = document.getElementById('dynTip');
    const id = document.getElementById('dynEditId').value.trim();
    const content = document.getElementById('dynContentInput').value.trim();
    const images = document.getElementById('dynImagesInput').value.trim();
    if (!content) { tip.textContent = '请输入动态内容'; return; }
    try {
      tip.textContent = '发布中...';
      await adminPost('dynamic-save', { id: id || undefined, content, images });
      document.getElementById('dynEditId').value = '';
      document.getElementById('dynContentInput').value = '';
      document.getElementById('dynImagesInput').value = '';
      tip.textContent = '已保存并实时推送';
      await loadDynamics();
    } catch (e) {
      tip.textContent = e.message;
    }
  }

  // ── 3. 留言审核 ──
  async function loadLyb() {
    const listEl = document.getElementById('lybAdminList');
    if (!listEl) return;
    listEl.innerHTML = '<div class="form-tip">加载中...</div>';
    try {
      const { items = [], banned = {} } = await adminPost('lyb-list');
      listEl.innerHTML = items.length
        ? items.map((m) => {
            const uid = m.uid || m.authorId || '';
            const isBanned = uid && Boolean(banned[uid]);
            return `<div class="cms-item">
              <div class="cms-item-meta">
                <strong>${esc(m.nickname || m.name || '匿名')}${m.pinned ? ' · [置顶]' : ''}${isBanned ? ' · [已封禁]' : ''}</strong>
                <span>${fmtTime(m.ts || m.time)}</span>
              </div>
              <div class="cms-item-body">${esc(m.text || m.content || m.message || '')}</div>
              <div class="cms-item-actions">
                <button class="admin-btn ghost sm" data-lyb-op="${m.pinned ? 'unpin' : 'pin'}" data-id="${esc(m.id)}">${m.pinned ? '取消置顶' : '置顶'}</button>
                <button class="admin-btn danger-ghost sm" data-lyb-op="delete" data-id="${esc(m.id)}">删除</button>
                ${uid ? `<button class="admin-btn ${isBanned ? 'ghost' : 'danger-ghost'} sm" data-lyb-op="${isBanned ? 'unban' : 'ban'}" data-uid="${esc(uid)}">${isBanned ? '解封' : '封禁'}</button>` : ''}
              </div>
            </div>`;
          }).join('')
        : '<div class="form-tip">暂无留言</div>';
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
            listEl.insertAdjacentHTML('afterbegin', `<div class="form-tip">${esc(e.message)}</div>`);
          }
        });
      });
    } catch (e) {
      listEl.innerHTML = `<div class="form-tip">${esc(e.message)}</div>`;
    }
  }

  // ── 4. R2 图床管理 ──
  async function loadR2() {
    const listEl = document.getElementById('r2List');
    const prefix = (document.getElementById('r2PrefixInput')?.value || '').trim();
    if (!listEl) return;
    listEl.innerHTML = '<div class="form-tip">正在读取 R2 对象列表...</div>';
    try {
      const { items = [], total = 0 } = await adminPost('r2-list', { prefix });
      listEl.innerHTML = items.length
        ? `<div class="form-tip" style="margin-bottom:10px;">共扫描到 ${total} 个对象，显示最近 ${items.length} 条</div>` +
          `<div class="cms-r2-grid">${items.map((item) => {
            const isImg = /\.(png|jpe?g|webp|gif|svg|avif)$/i.test(item.key);
            return `<div class="cms-r2-card">
              ${isImg && item.url ? `<img src="${esc(item.url)}" alt="${esc(item.key)}" loading="lazy" />` : `<div class="cms-r2-placeholder">${esc(item.key.split('.').pop() || 'FILE')}</div>`}
              <div class="cms-r2-meta">
                <div class="cms-r2-key" title="${esc(item.key)}">${esc(item.key)}</div>
                <div class="form-tip">${fmtBytes(item.size)} · ${esc(item.lastModified.slice(0, 10))}</div>
                <div class="cms-item-actions">
                  ${item.url ? `<a class="admin-btn ghost sm" href="${esc(item.url)}" target="_blank" rel="noopener">查看</a>` : ''}
                  <button class="admin-btn danger-ghost sm" data-r2-del="${esc(item.key)}">删除</button>
                </div>
              </div>
            </div>`;
          }).join('')}</div>`
        : '<div class="form-tip">未找到匹配对象</div>';
      listEl.querySelectorAll('[data-r2-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const key = btn.getAttribute('data-r2-del');
          if (!(await notifyConfirm(`确定永久删除 R2 文件 ${key} 吗？`))) return;
          try {
            await adminPost('r2-delete', { key });
            await loadR2();
          } catch (e) {
            listEl.insertAdjacentHTML('afterbegin', `<div class="form-tip">${esc(e.message)}</div>`);
          }
        });
      });
    } catch (e) {
      listEl.innerHTML = `<div class="form-tip">${esc(e.message)}</div>`;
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
    box.style.display = 'block';
    box.innerHTML = `<strong>实时预览</strong>
      ${banner ? `<div class="cms-preview-banner">${esc(banner)}</div>` : ''}
      <div>Mood：${esc(mood || '（默认）')}</div>
      <div>副标题：${esc(tagline || '（默认）')}</div>
      <div>留言板欢迎语：${esc(lybWelcome || '（默认）')}</div>`;
  }

  async function loadConfigHistory() {
    const listEl = document.getElementById('cfgHistoryList');
    if (!listEl) return;
    try {
      const { history = [] } = await adminPost('config-history');
      listEl.innerHTML = history.length
        ? history.map((h) => `<div class="cms-row">
            <span class="cms-row-main">${fmtTime(h.savedAt)} · Mood: ${esc(h.snapshot?.mood || '空')} · Banner: ${esc(h.snapshot?.banner || '空')}</span>
            <button class="admin-btn ghost sm" data-cfg-rb="${esc(h.id)}">一键回滚</button>
          </div>`).join('')
        : '<div class="form-tip">暂无历史快照</div>';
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
            document.getElementById('cfgTip').textContent = '已回滚并实时推送';
          } catch (e) {
            document.getElementById('cfgTip').textContent = e.message;
          }
        });
      });
    } catch (e) {
      listEl.innerHTML = `<div class="form-tip">${esc(e.message)}</div>`;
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
    a.download = `rtdb-backup.sqlite`;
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
        ? `当前已登录 QQ ${data.uin || '-'} · Cookie 更新于 ${fmtTime(data.updatedAt)}`
        : '尚未登录 QQ 空间，请点击「扫码登录 / 续期」';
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
    box.style.display = 'flex';
    tip.textContent = '正在获取二维码...';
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
              setTimeout(() => { box.style.display = 'none'; }, 1800);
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
    tip.textContent = '正在同步 QQ 空间动态...';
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
    document.getElementById('analyticsRefreshBtn')?.addEventListener('click', loadAnalytics);
    document.getElementById('dynRefreshBtn')?.addEventListener('click', loadDynamics);
    document.getElementById('dynSaveBtn')?.addEventListener('click', saveDynamic);
    document.getElementById('dynClearBtn')?.addEventListener('click', () => {
      document.getElementById('dynEditId').value = '';
      document.getElementById('dynContentInput').value = '';
      document.getElementById('dynImagesInput').value = '';
      document.getElementById('dynTip').textContent = '';
    });
    document.getElementById('lybRefreshBtn')?.addEventListener('click', loadLyb);
    document.getElementById('r2RefreshBtn')?.addEventListener('click', loadR2);
    document.getElementById('cfgPreviewBtn')?.addEventListener('click', previewConfig);
    document.getElementById('cfgHistoryBtn')?.addEventListener('click', loadConfigHistory);
    document.getElementById('serverBackupBtn')?.addEventListener('click', downloadBackup);

    // Hook into existing cfgSaveBtn to also push snapshot history
    document.getElementById('cfgSaveBtn')?.addEventListener('click', async () => {
      try {
        await adminPost('config-save', {
          mood: document.getElementById('cfgMoodInput')?.value || '',
          tagline: document.getElementById('cfgTaglineInput')?.value || '',
          banner: document.getElementById('cfgBannerInput')?.value || '',
          lybWelcome: document.getElementById('cfgLybWelcomeInput')?.value || '',
        });
        await loadConfigHistory();
      } catch { /* fallback handled by admin-users.js */ }
    });

    // Lazy-load tab contents on click
    document.querySelectorAll('.console-nav .nav-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const name = tab.getAttribute('data-tab');
        if (!getToken()) return;
        if (name === 'analytics') loadAnalytics();
        if (name === 'dynamic') { loadDynamics(); loadQzoneStatus(); }
        if (name === 'lyb') loadLyb();
        if (name === 'r2') loadR2();
        if (name === 'config') loadConfigHistory();
      });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
