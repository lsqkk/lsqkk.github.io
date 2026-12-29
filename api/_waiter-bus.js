// Lightweight in-memory wake-up bus for long-polling on a persistent Node server.
// Safe no-op on stateless serverless runtimes (wait resolves on timeout or immediately).
const waiters = new Map();

export function notifyKey(channel) {
  const list = waiters.get(channel);
  if (!list) return;
  waiters.delete(channel);
  for (const resolve of list) {
    resolve(true);
  }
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
