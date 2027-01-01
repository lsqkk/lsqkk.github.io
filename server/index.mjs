// Standalone Node.js HTTP adapter for Vercel serverless handlers in ../api
import http from 'node:http';
import live from './qai-live/gateway.mjs';
import gateway from './qai-gateway.mjs';
import admin from '../api/admin.js';
import auth from '../api/auth.js';
import db from '../api/db.js';
import email from '../api/email.js';
import events from '../api/events.js';
import firebaseConfig from '../api/firebase-config.js';
import githubUser from '../api/github-user.js';
import ip from '../api/ip.js';
import keys from '../api/keys.js';
import quarkbotFree from '../api/quarkbot-free.js';
import r2Presign from '../api/r2-presign.js';
import resources from '../api/resources.js';
import share from '../api/share.js';
import stats from '../api/stats.js';
import turnstileVerify from '../api/turnstile-verify.js';
import updates from '../api/updates.js';

const PORT = Number(process.env.PORT || 8795);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const routes = new Map([
  ['/api/qai-tasks',gateway],
  ['/api/qai-browser',live],
  ['/api/admin', admin],
  ['/api/auth', auth],
  ['/api/db', db],
  ['/api/email', email],
  ['/api/events', events],
  ['/api/firebase-config', firebaseConfig],
  ['/api/github-user', githubUser],
  ['/api/ip', ip],
  ['/api/keys', keys],
  ['/api/quarkbot-free', quarkbotFree],
  ['/api/r2-presign', r2Presign],
  ['/api/resources', resources],
  ['/api/share', share],
  ['/api/stats', stats],
  ['/api/turnstile-verify', turnstileVerify],
  ['/api/updates', updates],
]);

// Mirror vercel.json rewrites
const rewrites = new Map([
  ['/api/remote-import', { handler: resources, extraQuery: { resourceRoute: 'remote-import' } }],
  ['/api/terminal-http', { handler: resources, extraQuery: { resourceRoute: 'terminal-http' } }],
]);

function enhanceResponse(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (data) => {
    if (!res.getHeader('Content-Type')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify(data));
    return res;
  };
  res.send = (data) => {
    if (data === undefined || data === null) {
      res.end();
      return res;
    }
    if (Buffer.isBuffer(data) || data instanceof Uint8Array) {
      res.end(data);
      return res;
    }
    if (typeof data === 'object') {
      return res.json(data);
    }
    if (!res.getHeader('Content-Type')) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    }
    res.end(String(data));
    return res;
  };
  return res;
}

function readRawBody(req,limit=MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseQuery(searchParams) {
  const query = {};
  for (const [key, value] of searchParams.entries()) {
    if (Object.hasOwn(query, key)) {
      query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
    } else {
      query[key] = value;
    }
  }
  return query;
}

const server = http.createServer(async (req, res) => {
  enhanceResponse(res);
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  if (pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
    return res.status(200).json({ ok: true, service: 'quark-api-proxy', uptime: Math.floor(process.uptime()) });
  }

  let handler = routes.get(pathname);
  const query = parseQuery(url.searchParams);
  if (!handler && rewrites.has(pathname)) {
    const rw = rewrites.get(pathname);
    handler = rw.handler;
    Object.assign(query, rw.extraQuery);
  }

  if (!handler) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).json({ error: 'Not found' });
  }

  req.query = query;

  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    try {
      const bounded=handler===live || handler===gateway || (handler===resources && ['qai-field','qai-fetch'].includes(query.resourceRoute));
      if(bounded && Number(req.headers['content-length'])>18000) return res.status(413).json({error:'请求过大'});
      const raw = await readRawBody(req,bounded?18000:MAX_BODY_BYTES);
      const text = raw.toString('utf8');
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (!text) {
        req.body = undefined;
      } else if (contentType.includes('application/json')) {
        req.body = JSON.parse(text);
      } else {
        req.body = text;
      }
    } catch (error) {
      return res.status(error.status || 400).json({ error: error.status === 413 ? 'Payload too large' : 'Invalid request body' });
    }
  }

  try {
    await handler(req, res);
  } catch (error) {
    console.error(`[quark-api-proxy] Unhandled error on ${req.method} ${pathname}:`, error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[quark-api-proxy] Listening on http://${HOST}:${PORT}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  });
}
