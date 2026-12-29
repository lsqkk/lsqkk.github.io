// Firebase RTDB shim -> /api/db (non-realtime proxy)
// Provides a minimal subset of firebase.database() used by the site.
(function () {
  if (window.firebase && window.firebase.database) return;

  const API_BASE = '__API_BASE__';
  const POLL_INTERVAL = 15000;
  const SSE_CHANNELS = ['lyb', 'presence', 'chatrooms', 'share', 'notices', 'config', 'dynamic'];
  const sseListeners = new Map();
  let sseSource = null;
  let sseConnected = false;
  let sseRetryTimer = null;
  let sseRetryDelay = 2000;

  function pathToChannel(path) {
    const clean = String(path || '').replace(/^\/+/, '');
    if (clean === 'chatrooms/lsqkk-lyb' || clean.startsWith('chatrooms/lsqkk-lyb/')) return 'lyb';
    if (clean === 'chatrooms' || clean.startsWith('chatrooms/')) return 'chatrooms';
    if (clean === 'presence' || clean.startsWith('presence/')) return 'presence';
    if (clean === 'site_notices' || clean.startsWith('site_notices/')) return 'notices';
    if (clean === 'site_config' || clean.startsWith('site_config/')) return 'config';
    if (clean === 'dynamic_posts' || clean.startsWith('dynamic_posts/')) return 'dynamic';
    if (clean === 'rooms' || clean.startsWith('rooms/')) return 'share';
    return clean.split('/')[0] || '';
  }

  function ensureSSE() {
    if (typeof window.EventSource !== 'function') return;
    if (sseSource || sseRetryTimer) return;
    if (sseListeners.size === 0) return;
    try {
      const url = `${API_BASE}/api/events?channels=${encodeURIComponent(SSE_CHANNELS.join(','))}`;
      const es = new EventSource(url);
      sseSource = es;
      es.addEventListener('ready', () => {
        sseConnected = true;
        sseRetryDelay = 2000;
      });
      es.addEventListener('update', (evt) => {
        try {
          const payload = JSON.parse(evt.data || '{}');
          const set = sseListeners.get(payload.channel);
          if (set) set.forEach((fn) => { try { fn(payload); } catch { /* ignore */ } });
        } catch {
          // ignore malformed payload
        }
      });
      es.onerror = () => {
        sseConnected = false;
        try { es.close(); } catch { /* ignore */ }
        sseSource = null;
        if (sseListeners.size === 0) return;
        const wait = sseRetryDelay;
        sseRetryDelay = Math.min(30000, Math.round(sseRetryDelay * 1.8));
        sseRetryTimer = window.setTimeout(() => {
          sseRetryTimer = null;
          ensureSSE();
        }, wait);
      };
    } catch {
      sseConnected = false;
      sseSource = null;
    }
  }

  function subscribeSSE(channel, fn) {
    if (!channel || typeof fn !== 'function') return () => {};
    let set = sseListeners.get(channel);
    if (!set) {
      set = new Set();
      sseListeners.set(channel, set);
    }
    set.add(fn);
    ensureSSE();
    return () => {
      const cur = sseListeners.get(channel);
      if (cur) {
        cur.delete(fn);
        if (cur.size === 0) sseListeners.delete(channel);
      }
      if (sseListeners.size === 0 && sseSource) {
        try { sseSource.close(); } catch { /* ignore */ }
        sseSource = null;
        sseConnected = false;
      }
    };
  }

  window.QuarkSSE = {
    subscribe: subscribeSSE,
    isConnected: () => sseConnected,
  };
  const PUSH_CHARS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
  let lastPushTime = 0;
  const lastRandChars = [];

  function generatePushId() {
    let now = Date.now();
    const duplicateTime = now === lastPushTime;
    lastPushTime = now;

    const timeStampChars = new Array(8);
    for (let i = 7; i >= 0; i -= 1) {
      timeStampChars[i] = PUSH_CHARS.charAt(now % 64);
      now = Math.floor(now / 64);
    }
    let id = timeStampChars.join('');

    if (!duplicateTime) {
      for (let i = 0; i < 12; i += 1) {
        lastRandChars[i] = Math.floor(Math.random() * 64);
      }
    } else {
      for (let i = 11; i >= 0; i -= 1) {
        if (lastRandChars[i] !== 63) {
          lastRandChars[i] += 1;
          break;
        }
        lastRandChars[i] = 0;
      }
    }

    for (let i = 0; i < 12; i += 1) {
      id += PUSH_CHARS.charAt(lastRandChars[i]);
    }
    return id;
  }

  class Snapshot {
    constructor(value, key = null) {
      this._value = value;
      this.key = key;
    }
    exists() {
      return typeof this._value !== 'undefined' && this._value !== null;
    }
    val() {
      return this._value;
    }
    forEach(cb) {
      const value = this._value;
      if (!value || typeof value !== 'object') return false;
      return Object.keys(value).some((k) => cb(new Snapshot(value[k], k)) === true);
    }
  }

  class Ref {
    constructor(path, query = {}) {
      this._path = path.replace(/^\/+/, '');
      this._query = query;
      this._listeners = [];
    }
    get key() {
      const parts = this._path.split('/');
      return parts[parts.length - 1] || null;
    }
    child(sub) {
      const next = `${this._path}/${String(sub).replace(/^\/+/, '')}`;
      return new Ref(next, this._query);
    }
    orderByChild(key) {
      return new Ref(this._path, { ...this._query, orderByChild: key });
    }
    limitToLast(count) {
      return new Ref(this._path, { ...this._query, limitToLast: String(count) });
    }
    limitToFirst(count) {
      return new Ref(this._path, { ...this._query, limitToFirst: String(count) });
    }
    equalTo(value) {
      return new Ref(this._path, { ...this._query, equalTo: value });
    }
    startAt(value) {
      return new Ref(this._path, { ...this._query, startAt: value });
    }
    endAt(value) {
      return new Ref(this._path, { ...this._query, endAt: value });
    }
    async once() {
      const data = await fetchDb('get', this._path, { query: this._query });
      return new Snapshot(data, this._path.split('/').pop() || null);
    }
    async set(value) {
      await fetchDb('set', this._path, { value });
    }
    async update(value) {
      await fetchDb('update', this._path, { value });
    }
    async remove() {
      await fetchDb('remove', this._path, {});
    }
    push(value) {
      const key = generatePushId();
      const ref = new Ref(`${this._path}/${key}`, this._query);
      const hasValue = arguments.length > 0;
      const promise = hasValue
        ? ref.set(value).then(() => ref)
        : Promise.resolve(ref);
      ref.then = promise.then.bind(promise);
      ref.catch = promise.catch.bind(promise);
      if (typeof promise.finally === 'function') {
        ref.finally = promise.finally.bind(promise);
      }
      return ref;
    }
    async transaction(updater) {
      if (typeof updater !== 'function') return;
      const snap = await this.once();
      const current = snap.val();
      const next = updater(current);
      if (typeof next === 'undefined') return;
      await this.set(next);
    }
    on(event, callback) {
      if (event !== 'value' || typeof callback !== 'function') return;
      let stopped = false;
      let timerId = null;
      const channel = pathToChannel(this._path);
      const schedule = (delay) => {
        if (stopped) return;
        window.clearTimeout(timerId);
        timerId = window.setTimeout(() => { void tick(); }, delay);
      };
      const tick = async () => {
        if (stopped) return;
        if (document.hidden) {
          schedule(POLL_INTERVAL);
          return;
        }
        try {
          const snap = await this.once();
          callback(snap);
        } catch {
          // ignore
        }
        // SSE connected: use a slow safety poll; disconnected: fall back to 15s polling
        schedule(sseConnected ? 60000 : POLL_INTERVAL);
      };
      const unsubSSE = SSE_CHANNELS.includes(channel)
        ? subscribeSSE(channel, () => {
            if (!stopped && !document.hidden) schedule(80);
          })
        : () => {};
      const onVisibility = () => {
        if (!stopped && !document.hidden) schedule(100);
      };
      document.addEventListener('visibilitychange', onVisibility);
      const stop = () => {
        stopped = true;
        window.clearTimeout(timerId);
        unsubSSE();
        document.removeEventListener('visibilitychange', onVisibility);
      };
      this._listeners.push({ callback, stop });
      void tick();
      return callback;
    }
    off(event, callback) {
      if (event && event !== 'value') return;
      this._listeners = this._listeners.filter((item) => {
        if (callback && item.callback !== callback) return true;
        item.stop();
        return false;
      });
    }
  }

  async function fetchDb(op, path, payload = {}) {
    if (op === 'get') {
      const params = new URLSearchParams({ path });
      const query = payload.query || {};
      Object.keys(query).forEach((key) => {
        const value = query[key];
        if (typeof value !== 'undefined' && value !== null && value !== '') {
          params.set(key, String(value));
        }
      });
      const resp = await fetch(`${API_BASE}/api/db?${params.toString()}`, { credentials: 'omit' });
      if (!resp.ok) throw new Error(`DB GET ${resp.status}`);
      const data = await resp.json();
      return data && data.data ? data.data : null;
    }
    const resp = await fetch(`${API_BASE}/api/db`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      body: JSON.stringify({ op, path, ...payload })
    });
    if (!resp.ok) throw new Error(`DB ${op} ${resp.status}`);
    const data = await resp.json();
    return data || {};
  }

  window.firebase = {
    apps: [],
    initializeApp(config) {
      if (!this.apps.length) {
        this.apps.push({ options: config || {} });
      }
      return this.apps[0];
    },
    database() {
      return {
        ref(path) {
          return new Ref(path);
        }
      };
    }
  };
})();
