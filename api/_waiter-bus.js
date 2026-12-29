// Lightweight in-memory wake-up & SSE pub/sub bus for persistent Node server.
// Safe no-op on stateless serverless runtimes (wait resolves on timeout or immediately).
const waiters = new Map();
const subscribers = new Map(); // channel -> Set<fn>

export function notifyKey(channel) {
  const list = waiters.get(channel);
  if (list) {
    waiters.delete(channel);
    for (const resolve of list) {
      resolve(true);
    }
  }
  publishEvent('share', { type: 'signal', key: channel, ts: Date.now() });
}

export function waitForKey(channel, timeoutMs, signal) {
  if (process.env.QUARK_API_SERVER !== '1' || timeoutMs <= 0) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (woken) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const list = waiters.get(channel);
      if (list) {
        const next = list.filter((fn) => fn !== onWake);
        if (next.length) waiters.set(channel, next);
        else waiters.delete(channel);
      }
      resolve(woken);
    };
    const onWake = () => done(true);
    const onAbort = () => done(false);
    const timer = setTimeout(() => done(false), timeoutMs);
    if (signal?.aborted) {
      done(false);
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    const list = waiters.get(channel) || [];
    list.push(onWake);
    waiters.set(channel, list);
  });
}

export function dbPathToChannel(path) {
  const clean = String(path || '').replace(/^\/+/, '');
  if (clean === 'chatrooms/lsqkk-lyb' || clean.startsWith('chatrooms/lsqkk-lyb/')) return 'lyb';
  if (clean === 'chatrooms' || clean.startsWith('chatrooms/')) return 'chatrooms';
  if (clean === 'presence' || clean.startsWith('presence/')) return 'presence';
  if (clean === 'site_notices' || clean.startsWith('site_notices/')) return 'notices';
  if (clean === 'site_config' || clean.startsWith('site_config/')) return 'config';
  if (clean === 'dynamic_posts' || clean.startsWith('dynamic_posts/')) return 'dynamic';
  if (clean === 'cms_dynamics' || clean.startsWith('cms_dynamics/')) return 'dynamic';
  if (clean === 'rooms' || clean.startsWith('rooms/')) return 'share';
  return clean.split('/')[0] || 'default';
}

export function publishEvent(channel, payload = {}) {
  const set = subscribers.get(channel);
  if (!set || set.size === 0) return 0;
  const event = { channel, ts: Date.now(), ...payload };
  for (const fn of set) {
    try { fn(event); } catch { /* ignore broken listener */ }
  }
  return set.size;
}

export function subscribeEvents(channels, listener) {
  const list = Array.from(new Set(channels.filter(Boolean)));
  for (const ch of list) {
    let set = subscribers.get(ch);
    if (!set) {
      set = new Set();
      subscribers.set(ch, set);
    }
    set.add(listener);
  }
  return () => {
    for (const ch of list) {
      const set = subscribers.get(ch);
      if (set) {
        set.delete(listener);
        if (set.size === 0) subscribers.delete(ch);
      }
    }
  };
}
