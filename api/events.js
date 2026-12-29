// /api/events.js - Lightweight Server-Sent Events (SSE) push channel
// Supports channels: lyb, presence, chatrooms, share, notices, config, dynamic
import { resolveOrigin } from './_cors.js';
import { subscribeEvents } from './_waiter-bus.js';

const ALLOWED_CHANNELS = new Set(['lyb', 'presence', 'chatrooms', 'share', 'notices', 'config', 'dynamic']);
const HEARTBEAT_MS = 25_000;
const MAX_CONNECTIONS = 300;
let activeConnections = 0;

export default function handler(req, res) {
  const origin = resolveOrigin(req);
  res.setHeader('Vary', 'Origin');
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Last-Event-ID');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  if (activeConnections >= MAX_CONNECTIONS) {
    return res.status(503).json({ error: 'Too many SSE connections' });
  }

  const rawChannels = String(req.query?.channels || 'lyb,presence,chatrooms,share,notices,config,dynamic');
  const channels = rawChannels
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => ALLOWED_CHANNELS.has(s));

  if (!channels.length) {
    return res.status(400).json({ error: 'No valid channels specified' });
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  activeConnections += 1;
  const writeEvent = (eventName, data) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  writeEvent('ready', { channels, ts: Date.now() });

  const unsubscribe = subscribeEvents(channels, (event) => {
    writeEvent('update', event);
  });

  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    res.write(': ping\n\n');
  }, HEARTBEAT_MS);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(heartbeat);
    unsubscribe();
    activeConnections = Math.max(0, activeConnections - 1);
  };

  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('close', cleanup);
}
