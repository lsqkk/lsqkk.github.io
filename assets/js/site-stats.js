// Self-hosted visitor counter client with silent Busuanzi fallback.
// Busuanzi script stays loaded in the background; its numbers are only shown if our server is unreachable.
(function () {
  const API_BASE = '__API_BASE__';
  const VID_KEY = 'quark_stats_vid';
  const TIMEOUT_MS = 4500;

  function getVisitorId() {
    try {
      let id = localStorage.getItem(VID_KEY);
      if (!id) {
        id = `v_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
        localStorage.setItem(VID_KEY, id);
      }
      return id;
    } catch {
      return '';
    }
  }

  function applyServerStats(data) {
    const siteUvEls = document.querySelectorAll('[data-stat-server="site_uv"]');
    const sitePvEls = document.querySelectorAll('[data-stat-server="site_pv"]');
    const pagePvEls = document.querySelectorAll('[data-stat-server="page_pv"]');
    const containers = document.querySelectorAll('[data-stats-container]');

    siteUvEls.forEach((el) => { el.textContent = String(data.site_uv); });
    sitePvEls.forEach((el) => { el.textContent = String(data.site_pv); });
    pagePvEls.forEach((el) => { el.textContent = String(data.page_pv); });

    containers.forEach((el) => {
      el.setAttribute('data-stats-source', 'server');
    });

    // Hide Busuanzi fallback spans once our server responds
    document.querySelectorAll('[data-stat-fallback]').forEach((el) => {
      el.hidden = true;
    });
    document.querySelectorAll('[data-stat-server]').forEach((el) => {
      el.hidden = false;
    });
  }

  function showFallback() {
    document.querySelectorAll('[data-stats-container]').forEach((el) => {
      if (!el.getAttribute('data-stats-source')) {
        el.setAttribute('data-stats-source', 'busuanzi');
      }
    });
    document.querySelectorAll('[data-stat-server]').forEach((el) => {
      el.hidden = true;
    });
    document.querySelectorAll('[data-stat-fallback]').forEach((el) => {
      el.hidden = false;
    });
  }

  async function reportAndLoad() {
    if (!document.querySelector('[data-stats-container]')) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const resp = await fetch(`${API_BASE}/api/stats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify({
          path: window.location.pathname || '/',
          vid: getVisitorId(),
          hit: true,
        }),
        signal: controller.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (!data || !data.ok) throw new Error('Invalid stats payload');
      applyServerStats(data);
    } catch {
      showFallback();
    } finally {
      clearTimeout(timer);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', reportAndLoad, { once: true });
  } else {
    reportAndLoad();
  }
})();
