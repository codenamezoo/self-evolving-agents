// The one door modules use to reach the web (ctx.fetch). Public addresses only:
//   - http/https only; localhost, *.local and private / loopback / link-local / reserved IPs refused
//   - every name is resolved first and refused if ANY address it gives is not public
//   - redirects are followed by hand (at most 5) and each hop is checked the same way
//   - the body is capped (MAX_BYTES) and the whole call has a time limit
//   - the connection itself checks the address it connects to (pinnedFetch): a name that answers with
//     a public address for our check and a private one for the connection (DNS rebinding) is refused
//     at connect time

import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { pipeline, Readable } from 'node:stream';
import zlib from 'node:zlib';

export const MAX_REDIRECTS = 5;
export const MAX_BYTES = 2 * 1024 * 1024;
export const TIMEOUT_MS = 15_000;

export function parseIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((n) => n > 255)) return null;
  return parts;
}

function privateIpv4([a, b]) {
  if (a === 0) return true; // "this network" (0.0.0.0 reaches the local machine)
  if (a === 127) return true; // loopback
  if (a === 10) return true; // private
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 169 && b === 254) return true; // link-local
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking (often used inside networks)
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 protocol assignments (and 192.0.2.0/24 docs)
  if (a >= 224) return true; // multicast and reserved
  return false;
}

function expandIpv6(addr) {
  let s = addr.toLowerCase().split('%')[0];
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const v4tail = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4tail) {
    const v4 = parseIpv4(v4tail[2]);
    if (!v4) return null;
    const hex = v4.map((n) => n.toString(16).padStart(2, '0'));
    s = `${v4tail[1]}${hex[0]}${hex[1]}:${hex[2]}${hex[3]}`;
  }
  if (s.includes('::')) {
    const [left, right] = s.split('::');
    const L = left ? left.split(':') : [];
    const R = right ? right.split(':') : [];
    const missing = 8 - (L.length + R.length);
    if (missing < 0) return null;
    s = [...L, ...Array(missing).fill('0'), ...R].join(':');
  }
  const parts = s.split(':');
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  return parts.map((p) => parseInt(p, 16));
}

function privateIpv6(host) {
  const p = expandIpv6(host);
  if (!p) return true; // cannot read it -> do not trust it
  if (p.slice(0, 7).every((x) => x === 0) && p[7] <= 1) return true; // :: and ::1
  if ((p[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((p[0] & 0xfe00) === 0xfc00) return true; // unique local
  if ((p[0] & 0xff00) === 0xff00) return true; // multicast
  if ((p[0] & 0xffc0) === 0xfec0) return true; // site-local (deprecated, still routed inside networks)
  const v4 = (hi, lo) => privateIpv4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
  if (p[0] === 0x64 && p[1] === 0xff9b && p.slice(2, 6).every((x) => x === 0)) return v4(p[6], p[7]); // NAT64
  if (p[0] === 0x2002) return v4(p[1], p[2]); // 6to4 carries an IPv4 address
  if (p.slice(0, 5).every((x) => x === 0) && (p[5] === 0xffff || p[5] === 0)) {
    // IPv4-mapped / IPv4-compatible
    return privateIpv4([p[6] >> 8, p[6] & 0xff, p[7] >> 8, p[7] & 0xff]);
  }
  if ((p[0] & 0xe000) !== 0x2000) return true; // everything public is inside 2000::/3
  if (p[0] === 0x2001 && (p[1] === 0 || p[1] === 0xdb8)) return true; // Teredo tunnels, documentation
  return false;
}

// An address (no brackets) that is not public.
export function addressIsPrivate(address) {
  const v4 = parseIpv4(address);
  if (v4) return privateIpv4(v4);
  return privateIpv6(address);
}

function bareHost(hostname) {
  let host = String(hostname).toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host.replace(/\.$/, '');
}

// Checks that need no lookup. -> { ok: true, url } or { ok: false, reason }
export function urlAllowed(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid URL' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'only http/https' };
  if (u.username || u.password) return { ok: false, reason: 'credentials in URL' };
  const host = bareHost(u.hostname);
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return { ok: false, reason: 'refused host' };
  if (parseIpv4(host) || host.includes(':')) {
    if (addressIsPrivate(host)) return { ok: false, reason: 'refused host' };
  }
  return { ok: true, url: u };
}

const defaultLookup = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

export class RefusedUrl extends Error {
  constructor(url, reason) {
    super(`refused URL ${url}: ${reason}`);
    this.refused = true;
    this.reason = reason;
  }
}

async function checkUrl(raw, lookup) {
  const r = urlAllowed(raw);
  if (!r.ok) throw new RefusedUrl(raw, r.reason);
  const host = bareHost(r.url.hostname);
  if (parseIpv4(host) || host.includes(':')) return r.url;
  let addrs;
  try {
    addrs = await lookup(host);
  } catch (e) {
    throw new Error(`could not resolve ${host}: ${e.code || e.message}`);
  }
  if (!addrs || !addrs.length) throw new Error(`could not resolve ${host}`);
  for (const a of addrs) if (addressIsPrivate(a.address)) throw new RefusedUrl(raw, 'name resolves to a non-public address');
  return r.url;
}

// Callback lookup for node:http that refuses any non-public address at connect time.
export function pinnedLookup(lookup = defaultLookup) {
  return (host, opts, cb) => {
    lookup(host)
      .then((addrs) => {
        if (!addrs || !addrs.length) throw Object.assign(new Error(`could not resolve ${host}`), { code: 'ENOTFOUND' });
        const bad = addrs.find((a) => addressIsPrivate(a.address));
        if (bad) throw new RefusedUrl(host, 'name resolves to a non-public address');
        if (opts && opts.all) cb(null, addrs.map((a) => ({ address: a.address, family: a.family || (a.address.includes(':') ? 6 : 4) })));
        else cb(null, addrs[0].address, addrs[0].family || (addrs[0].address.includes(':') ? 6 : 4));
      })
      .catch((e) => cb(e));
  };
}

const DECODERS = { gzip: () => zlib.createGunzip(), 'x-gzip': () => zlib.createGunzip(), deflate: () => zlib.createInflate(), br: () => zlib.createBrotliDecompress() };

// A fetch-like GET/HEAD/POST over node:http(s) whose connection goes through pinnedLookup. No redirects
// are followed here (publicFetch follows them by hand and checks each hop).
export function pinnedFetch({ lookup = defaultLookup } = {}) {
  const look = pinnedLookup(lookup);
  return (url, init = {}) =>
    new Promise((resolve, reject) => {
      const u = new URL(url);
      const mod = u.protocol === 'https:' ? https : http;
      const headers = { 'accept-encoding': 'gzip, deflate, br', 'user-agent': 'release6', ...Object.fromEntries(new Headers(init.headers || {})) };
      const req = mod.request(u, { method: init.method || 'GET', headers, lookup: look, signal: init.signal }, (res) => {
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        // pipeline, not pipe: a connection that breaks or runs out of time must end the decoder too.
        const body = DECODERS[enc] ? pipeline(res, DECODERS[enc](), () => {}) : res;
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (k === 'content-encoding' || k === 'content-length') continue;
          for (const one of Array.isArray(v) ? v : [v]) h.append(k, one);
        }
        const noBody = [101, 204, 205, 304].includes(res.statusCode) || init.method === 'HEAD';
        if (noBody) res.resume();
        resolve(new Response(noBody ? null : Readable.toWeb(body), { status: res.statusCode, statusText: res.statusMessage, headers: h }));
      });
      req.on('error', reject);
      if (init.body) req.write(init.body);
      req.end();
    });
}

async function capBody(res, maxBytes, signal) {
  if (!res.body || typeof res.body.getReader !== 'function') return res; // stand-ins in tests
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  // The time limit covers the body too, whatever the connection does with the signal.
  const late = new Promise((_, reject) => {
    const end = () => reject(signal.reason || new Error('no answer in time'));
    if (signal.aborted) end();
    else signal.addEventListener('abort', end, { once: true });
  });
  late.catch(() => {});
  for (;;) {
    const { done, value } = await Promise.race([reader.read(), late]).catch((e) => {
      reader.cancel().catch(() => {});
      throw e;
    });
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`response larger than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return new Response(Buffer.concat(chunks), { status: res.status, statusText: res.statusText, headers: res.headers });
}

// -> fetch-like (url, init) => Response. Throws RefusedUrl (e.refused) for addresses that are not public.
// Default connection: pinnedFetch with the same lookup. fetchImpl is for tests (stand-in servers).
export function publicFetch({ fetchImpl, lookup = defaultLookup, maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS } = {}) {
  if (!fetchImpl) fetchImpl = pinnedFetch({ lookup });
  return async function fetchPublic(url, init = {}) {
    const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    let current = String(url);
    for (let hop = 0; ; hop++) {
      const u = await checkUrl(current, lookup);
      const res = await fetchImpl(u.href, { ...init, signal, redirect: 'manual' });
      const location = res.status >= 300 && res.status < 400 && res.headers && res.headers.get && res.headers.get('location');
      if (!location) return capBody(res, maxBytes, signal);
      if (hop >= MAX_REDIRECTS) throw new Error(`more than ${MAX_REDIRECTS} redirects`);
      current = new URL(location, u).href;
    }
  };
}
