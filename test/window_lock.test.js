// The window's key: other programs and other accounts on this computer reach 127.0.0.1 too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { FakeModel } from '../src/core/model/fake.js';
import { openCommand } from '../src/core/open.js';
import { KEY_HEADER } from '../src/web/server.js';

function get(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: p, agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function started() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6lock-'));
  const app = await createApp({ home, env: {}, fake: new FakeModel() });
  return { home, app, port: await app.server.listen(0) };
}

test('every API call needs the key; the page, its words and the health check do not', async () => {
  const { app, port } = await started();
  try {
    for (const p of ['/api/settings', '/api/requests', '/api/providers', '/api/repair/cards', '/api/notifications']) {
      const r = await get(port, p);
      assert.equal(r.status, 401, p);
      assert.equal(JSON.parse(r.body).locked, true, p);
      assert.equal((await get(port, p, { [KEY_HEADER]: 'f'.repeat(64) })).status, 401, `${p} wrong key`);
      assert.equal((await get(port, p, { [KEY_HEADER]: app.windowToken })).status, 200, `${p} right key`);
    }
    for (const p of ['/', '/app.js', '/api/health', '/api/ui']) assert.equal((await get(port, p)).status, 200, p);
  } finally {
    await app.server.close();
  }
});

test('the page takes the key from the start address, keeps it for its tab and clears the address; no cookie', async () => {
  const { app, port } = await started();
  try {
    const r = await get(port, `/?t=${app.windowToken}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers['set-cookie'], undefined, 'a cookie would go to every port of 127.0.0.1');
    assert.equal(r.body.includes(app.windowToken), false);
    assert.equal((await get(port, '/api/settings', { cookie: `r6_${port}=${app.windowToken}` })).status, 401, 'a cookie opens nothing');
  } finally {
    await app.server.close();
  }
  const { takeKey } = await import('../src/web/public/key.js');
  const kept = new Map();
  const seen = [];
  const at = (search) => ({
    location: { search },
    history: { replaceState: (...a) => seen.push(a[2]) },
    storage: { setItem: (k, v) => kept.set(k, v), getItem: (k) => kept.get(k) ?? null },
  });
  assert.equal(takeKey(at('')), '', 'opened without the key');
  assert.equal(takeKey(at('?t=nonsense')), '');
  assert.deepEqual(seen, []);
  const key = 'a'.repeat(64);
  assert.equal(takeKey(at(`?t=${key}`)), key);
  assert.deepEqual(seen, ['/'], 'the key leaves the address');
  assert.equal(takeKey(at('')), key, 'a reload keeps it');
});

test('the key is made once and kept in the personal folder; the opener takes the key address only', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6lock-'));
  const app = await createApp({ home, env: {}, fake: new FakeModel() });
  const again = await createApp({ home, env: {}, fake: new FakeModel() });
  assert.equal(again.windowToken, app.windowToken);
  assert.match(app.windowToken, /^[0-9a-f]{64}$/);
  assert.equal(fs.readFileSync(path.join(home, 'secrets', 'window.token'), 'utf8').trim(), app.windowToken);
  const other = await createApp({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'r6lock-')), env: {}, fake: new FakeModel() });
  assert.notEqual(other.windowToken, app.windowToken);
  const url = `http://127.0.0.1:4870/?t=${app.windowToken}`;
  assert.deepEqual(openCommand(url, 'linux'), ['xdg-open', [url]]);
  for (const bad of [`http://127.0.0.1:4870/?t=${app.windowToken}&x=1`, 'http://127.0.0.1:4870/?t=zz', `http://127.0.0.1:4870/x?t=${app.windowToken}`]) {
    assert.throws(() => openCommand(bad, 'linux'), /refusing/, bad);
  }
});
