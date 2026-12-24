// The web window: localhost only. Requests whose Host is not this machine are refused
// (blocks DNS-rebinding pages from talking to the app).

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repairRoute } from '../repair/routes.js';
import { reasonKey, TELEGRAM_SECRET } from '../core/push.js';
import { runningProof } from '../core/running.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

// The page loads only its own files; nothing else may frame it.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

// The window's key (src/core/home.js windowToken): asked on every /api call except the two the page
// needs before it has the key and the one a second start asks (src/core/running.js). The shortcut opens /?t=<key>; the page keeps it for its tab and
// sends it as this header (src/web/public/key.js), as scripts do.
export const KEY_HEADER = 'x-release6-token';
const OPEN_API = new Set(['/api/health', '/api/ui', '/api/running']);

export function keyMatches(given, key) {
  if (typeof given !== 'string' || typeof key !== 'string' || !key) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': CSP, 'referrer-policy': 'no-referrer' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readJson(req, limit = 1 << 20) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error('bad json'), { status: 400 });
  }
}

export function hostAllowed(hostHeader) {
  if (!hostHeader) return false;
  const host = hostHeader.replace(/:\d+$/, '');
  return LOCAL_HOSTS.has(host);
}

function isJsonContentType(req) {
  const ct = req.headers['content-type'] || '';
  return /^application\/json\b/i.test(ct);
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

// State-changing requests must be JSON and same-origin when Origin is present (blocks cross-site forms).
function allowStateChange(req, res) {
  if (!isJsonContentType(req) || !originAllowed(req)) {
    send(res, 403, { error: 'forbidden' });
    return false;
  }
  return true;
}

function keySet(home, name) {
  return fs.existsSync(path.join(home, 'secrets', `${name}.key`));
}

function providerList(map, home, lang) {
  return [...map.values()].map((p) => ({
    name: p.name,
    label: p.label[lang] || p.label.en,
    needsKey: p.needsKey,
    defaultModel: p.defaultModel,
    defaultBaseUrl: p.defaultBaseUrl,
    keySet: keySet(home, p.name),
  }));
}

function knownSecretName(app, name) {
  return app.providers.has(name) || app.searchProviders.has(name) || name === TELEGRAM_SECRET;
}

export function createServer(app) {
  const { settings, exit } = app;
  const server = http.createServer(async (req, res) => {
    try {
      if (!hostAllowed(req.headers.host)) return send(res, 403, { error: 'forbidden host' });
      const url = new URL(req.url, 'http://localhost');
      const p = url.pathname;
      if (p.startsWith('/api/') && !OPEN_API.has(p)) {
        const given = req.headers[KEY_HEADER];
        if (!keyMatches(given, app.windowToken)) return send(res, 401, { error: exit.t('error.window_locked'), locked: true });
      }

      if (req.method === 'GET' && p === '/api/health') {
        return send(res, 200, { ok: true, language: settings.get('core.language') });
      }
      if (req.method === 'GET' && p === '/api/running') {
        const nonce = url.searchParams.get('nonce') || '';
        if (!/^[0-9a-f]{32}$/.test(nonce)) return send(res, 400, { error: 'nonce' });
        return send(res, 200, { proof: runningProof(app.windowToken, req.socket.localPort, nonce) });
      }
      if (req.method === 'GET' && p === '/api/ui') return send(res, 200, exit.uiStrings());
      if (req.method === 'GET' && p === '/api/settings') {
        const out = [];
        for (const [key, k] of app.registry.knobs) {
          out.push({ key, type: k.type, enum: k.enum, min: k.min, max: k.max, label: k.label[exit.lang()], value: settings.get(key) });
        }
        return send(res, 200, { settings: out });
      }
      if (req.method === 'PUT' && p.startsWith('/api/settings/')) {
        if (!allowStateChange(req, res)) return;
        const key = decodeURIComponent(p.slice('/api/settings/'.length));
        if (!app.registry.knobs.has(key)) return send(res, 404, { error: exit.t('error.unknown_setting', { key }) });
        const { value } = await readJson(req);
        try {
          const r = settings.set(key, value);
          app.ledger.append('settings.changed', { key });
          return send(res, 200, { ok: true, restart: r.restart });
        } catch (e) {
          return send(res, 400, { error: exit.t('error.bad_value', { detail: e.message }) });
        }
      }

      if (req.method === 'POST' && p === '/api/requests') {
        if (!allowStateChange(req, res)) return;
        const { text } = await readJson(req);
        try {
          return send(res, 202, app.chief.submit({ text, origin: 'user' }));
        } catch (e) {
          if (e.key) return send(res, 400, { error: exit.t(e.key, e.params || {}) });
          throw e;
        }
      }
      if (req.method === 'POST' && p === '/api/conversation/new') {
        if (!allowStateChange(req, res)) return;
        app.chief.newConversation();
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && p === '/api/requests') {
        return send(res, 200, { jobs: app.chief.list() });
      }
      if (req.method === 'GET' && p.startsWith('/api/requests/')) {
        const id = decodeURIComponent(p.slice('/api/requests/'.length));
        if (id.includes('/')) return send(res, 404, { error: 'not found' });
        const job = app.chief.get(id);
        if (!job) return send(res, 404, { error: 'not found' });
        return send(res, 200, job);
      }
      if (req.method === 'POST' && /^\/api\/requests\/[^/]+\/answer$/.test(p)) {
        if (!allowStateChange(req, res)) return;
        const id = decodeURIComponent(p.slice('/api/requests/'.length, p.length - '/answer'.length));
        const { value } = await readJson(req);
        try {
          const job = app.chief.answer(id, value);
          if (!job) return send(res, 404, { error: 'not found' });
          return send(res, 200, job);
        } catch (e) {
          if (e.key) return send(res, 400, { error: exit.t(e.key, e.params || {}) });
          throw e;
        }
      }

      if (req.method === 'GET' && p === '/api/notifications') {
        const after = Number(url.searchParams.get('after') || 0) || 0;
        return send(res, 200, { notes: app.chief.notifications({ after }) });
      }

      // The table: who sits at it (the running modules) and what is under way outside a request
      // (a change being drafted or tested). Requests themselves carry their minutes (job.trace).
      if (req.method === 'GET' && p === '/api/table') {
        const busy = [];
        for (const c of app.repair ? app.repair.list() : []) {
          if (c.status === 'drafting' || c.status === 'gating') busy.push({ who: 'repair', what: c.status, title: String(c.title || '').slice(0, 120) });
        }
        return send(res, 200, { seats: app.host ? app.host.seats() : [], busy });
      }

      if (await repairRoute({ app, req, res, path: p, readJson, send, allowStateChange })) return;

      if (req.method === 'GET' && p === '/api/providers') {
        const lang = exit.lang();
        return send(res, 200, {
          model: providerList(app.providers, app.home, lang),
          search: providerList(app.searchProviders, app.home, lang),
          push: { telegram: { keySet: keySet(app.home, TELEGRAM_SECRET) } },
        });
      }

      // Sends one test line to the phone now and says what happened (not kept as a note).
      if (req.method === 'POST' && p === '/api/push/test') {
        if (!allowStateChange(req, res)) return;
        const r = await app.push.send({ text: exit.t('push.test') }, { record: false });
        if (r.sent) return send(res, 200, r);
        const k = reasonKey(r.reason);
        return send(res, 200, { ...r, say: exit.t(k.key, k.params || {}) });
      }

      if (req.method === 'PUT' && p.startsWith('/api/secrets/')) {
        if (!allowStateChange(req, res)) return;
        const name = decodeURIComponent(p.slice('/api/secrets/'.length));
        if (!knownSecretName(app, name)) return send(res, 404, { error: 'not found' });
        const { value } = await readJson(req);
        const file = path.join(app.home, 'secrets', `${name}.key`);
        if (typeof value !== 'string' || !value) {
          if (fs.existsSync(file)) fs.unlinkSync(file);
        } else {
          fs.writeFileSync(file, value, { mode: 0o600 });
        }
        return send(res, 200, { ok: true });
      }

      if (req.method === 'GET' && (p === '/' || /^\/[\w.-]+\.(html|js|css)$/.test(p))) {
        const file = path.join(PUBLIC, p === '/' ? 'index.html' : p.slice(1));
        if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) return send(res, 404, { error: 'not found' });
        return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      if (e.key) return send(res, 400, { error: exit.t(e.key, e.params || {}) });
      if (!e.status) console.error(`[web] ${req.method} ${req.url}: ${e.stack || e}`); // a 500 is never silent
      return send(res, e.status || 500, { error: e.status ? e.message : 'internal error' });
    }
  });
  return {
    // fallback: when the port is taken or reserved (Windows reserves port ranges, e.g. after
    // Hyper-V or Sandbox is turned on), take any free port instead of failing. Errors are returned.
    listen(port, { fallback = false } = {}) {
      const once = (p) =>
        new Promise((resolve, reject) => {
          const fail = (e) => reject(e);
          server.once('error', fail);
          server.listen(p, '127.0.0.1', () => {
            server.off('error', fail);
            resolve(server.address().port);
          });
        });
      return once(port).catch((e) => {
        if (!fallback || !['EADDRINUSE', 'EACCES'].includes(e.code)) throw e;
        return once(0);
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
