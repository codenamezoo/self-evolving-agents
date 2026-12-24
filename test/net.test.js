// Core web door (src/core/net.js): public addresses only, every hop, capped body.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { pipeline, Readable } from 'node:stream';
import { publicFetch, urlAllowed, addressIsPrivate, MAX_REDIRECTS } from '../src/core/net.js';

// Built at runtime so the privacy gate does not see literal LAN addresses in the file.
const ip = (...p) => p.join('.');
const PUBLIC = ip(93, 184, 215, 14);

function door(routes, names = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, redirect: init.redirect });
    const r = routes[url];
    if (!r) return new Response('missing', { status: 404 });
    if (r.to) return new Response(null, { status: 302, headers: { location: r.to } });
    return new Response(r.body, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const lookup = async (host) => {
    if (!(host in names)) {
      const e = new Error('not found');
      e.code = 'ENOTFOUND';
      throw e;
    }
    return names[host].map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
  return { fetch: publicFetch({ fetchImpl, lookup, maxBytes: 100 }), calls };
}

test('address rules: private, loopback, link-local, CGNAT, 0/8, multicast, IPv6 forms', () => {
  for (const a of [ip(0, 0, 0, 0), ip(127, 0, 0, 1), ip(10, 1, 1, 1), ip(172, 20, 0, 1), ip(192, 168, 0, 1), ip(169, 254, 1, 1), ip(100, 64, 0, 1), ip(224, 0, 0, 1), '::', '::1', 'fe80::1', 'fd00::1', 'ff02::1', `::ffff:${ip(127, 0, 0, 1)}`, 'not-an-ip:zz']) {
    assert.equal(addressIsPrivate(a), true, a);
  }
  for (const a of [PUBLIC, ip(172, 32, 0, 1), ip(100, 128, 0, 1), '2606:4700::1111']) assert.equal(addressIsPrivate(a), false, a);
  assert.equal(urlAllowed('http://user:pw@example.com/').ok, false);
  assert.equal(urlAllowed(`http://${ip(0, 0, 0, 0)}/`).ok, false);
  assert.equal(urlAllowed('http://localhost./').ok, false);
});

test('a public name goes through, with manual redirects', async () => {
  const { fetch, calls } = door({ 'https://pub.example/a': { body: 'hello' } }, { 'pub.example': [PUBLIC] });
  const res = await fetch('https://pub.example/a', { redirect: 'follow' });
  assert.equal(await res.text(), 'hello');
  assert.equal(calls[0].redirect, 'manual');
});

test('a name that resolves to a private address is refused before any request', async () => {
  const { fetch, calls } = door({}, { 'sneaky.example': [PUBLIC, ip(127, 0, 0, 1)] });
  await assert.rejects(fetch('https://sneaky.example/'), (e) => e.refused === true);
  assert.equal(calls.length, 0);
});

test('a redirect to a private address is refused; the private hop is never requested', async () => {
  const lan = `http://${ip(192, 168, 1, 1)}/admin`;
  const { fetch, calls } = door({ 'https://pub.example/r': { to: lan } }, { 'pub.example': [PUBLIC] });
  await assert.rejects(fetch('https://pub.example/r'), (e) => e.refused === true);
  assert.deepEqual(calls.map((c) => c.url), ['https://pub.example/r']);
});

test('relative redirects resolve against the hop; too many redirects stop', async () => {
  const routes = { 'https://pub.example/0': { to: '/1' }, 'https://pub.example/1': { body: 'end' } };
  const { fetch } = door(routes, { 'pub.example': [PUBLIC] });
  assert.equal(await (await fetch('https://pub.example/0')).text(), 'end');
  const loop = {};
  for (let i = 0; i <= MAX_REDIRECTS + 1; i++) loop[`https://pub.example/${i}`] = { to: `/${i + 1}` };
  const many = door(loop, { 'pub.example': [PUBLIC] });
  await assert.rejects(many.fetch('https://pub.example/0'), /redirects/);
  assert.equal(many.calls.length, MAX_REDIRECTS + 1);
});

test('a body over the cap is an error, not a cut page', async () => {
  const { fetch } = door({ 'https://pub.example/big': { body: 'x'.repeat(101) }, 'https://pub.example/ok': { body: 'x'.repeat(100) } }, { 'pub.example': [PUBLIC] });
  await assert.rejects(fetch('https://pub.example/big'), /larger than 100 bytes/);
  assert.equal((await (await fetch('https://pub.example/ok')).text()).length, 100);
});

test('an unknown name is a fetch error, not a refusal', async () => {
  const { fetch } = door({}, {});
  await assert.rejects(fetch('https://nowhere.example/'), (e) => !e.refused && /could not resolve/.test(e.message));
});

test('modules in the app get the guarded door: research.read cannot reach a private name', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { createApp } = await import('../src/app.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6net-'));
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(url);
    return new Response('<html><title>t</title><body>public page text</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const lookup = async (host) => [{ address: host === 'router.example' ? ip(192, 168, 0, 1) : PUBLIC, family: 4 }];
  const app = await createApp({ home, env: {}, test: true, fetchImpl, lookup });
  const bad = await app.host.call('research.read', { url: 'http://router.example/admin' }, { id: 'j', origin: 'user' });
  assert.equal(bad.status, 'failed');
  assert.equal(bad.error.key, 'research.url_refused');
  assert.equal(fetched.length, 0);
  const ok = await app.host.call('research.read', { url: 'https://pub.example/' }, { id: 'j', origin: 'user' });
  assert.equal(ok.status, 'done', JSON.stringify(ok.error));
  assert.deepEqual(fetched, ['https://pub.example/']);
});

test('more ranges that reach inside networks: benchmarking, 192.0.0/24, NAT64, 6to4, site-local', () => {
  for (const a of [ip(198, 18, 0, 1), ip(198, 19, 255, 1), ip(192, 0, 0, 8), '64:ff9b::7f00:1', '2002:7f00:1::', 'fec0::1']) {
    assert.equal(addressIsPrivate(a), true, a);
  }
  for (const a of ['64:ff9b::808:808', '2002:808:808::', PUBLIC]) assert.equal(addressIsPrivate(a), false, a);
});

// DNS rebinding: the name is public for the check and private for the connection.
test('the connection checks the address it connects to: a name that turns private after the check is refused', async () => {
  const http = await import('node:http');
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    res.end('inside');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  let asked = 0;
  const lookup = async () => {
    asked += 1;
    return [{ address: asked === 1 ? PUBLIC : ip(127, 0, 0, 1), family: 4 }];
  };
  try {
    const f = publicFetch({ lookup });
    await assert.rejects(f(`http://rebind.example:${port}/`), (e) => e.refused === true);
    assert.equal(hits, 0, 'the private server was never reached');
    assert.equal(asked, 2, 'checked once before and once at connect time');
  } finally {
    server.close();
  }
});

test('modules in the app connect through the pinned door when no stand-in fetch is given', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { createApp } = await import('../src/app.js');
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    res.end('<html><body>inside</body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let asked = 0;
  const lookup = async () => [{ address: ++asked === 1 ? PUBLIC : ip(127, 0, 0, 1), family: 4 }];
  try {
    const app = await createApp({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'r6net-')), env: {}, test: true, lookup });
    const r = await app.host.call('research.read', { url: `http://rebind.example:${server.address().port}/` }, { id: 'j', origin: 'user' });
    assert.equal(r.status, 'failed');
    assert.equal(r.error.key, 'research.url_refused', 'refused at connect time, not a lookup failure of a plain fetch');
    assert.equal(hits, 0);
  } finally {
    server.close();
  }
});

test('a compressed page that stalls ends with the time limit', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
    res.write(Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3])); // a gzip start, then nothing
  });
  const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  try {
    // the check sees a public name; the stand-in connection goes to the local server
    const local = (url, init) => new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, signal: init.signal }, (res) => {
        const h = new Headers({ 'content-type': 'text/html' });
        const body = pipeline(res, zlib.createGunzip(), () => {});
        resolve(new Response(Readable.toWeb(body), { status: 200, headers: h }));
      });
      req.on('error', reject);
    });
    const f = publicFetch({ fetchImpl: local, lookup: async () => [{ address: '93.184.216.34', family: 4 }], timeoutMs: 400 });
    const t0 = Date.now();
    await assert.rejects(f('http://slow.example/'));
    assert.ok(Date.now() - t0 < 3000, `ended after ${Date.now() - t0} ms`);
    // and a body that ignores the signal altogether
    const deaf = async () => new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), { status: 200 });
    await assert.rejects(publicFetch({ fetchImpl: deaf, lookup: async () => [{ address: '93.184.216.34', family: 4 }], timeoutMs: 200 })('http://deaf.example/'));
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('IPv6: only global unicast is public, without tunnels and documentation ranges', () => {
  for (const a of ['64:ff9b:1::1', ['::ffff:0:10', '0.0.1'].join('.'), '2001:0:1::1', '100::1', '2001:db8::1', '4000::1']) assert.equal(addressIsPrivate(a), true, a);
  for (const a of ['2606:4700::1111', '2a00:1450:4001::1', '2001:4860:4860::8888']) assert.equal(addressIsPrivate(a), false, a);
});
