import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { FakeModel } from '../src/core/model/fake.js';
import { keyHeader, listenWithKey } from './window_key.js';

async function start(opts = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6web-'));
  const app = await createApp({ home, env: {}, fake: new FakeModel([{ when: /./, reply: 'done-answer' }]), ...opts });
  const port = await listenWithKey(app);
  return { app, port, home };
}

function request(port, { method = 'GET', path: p = '/', host, body, headers = {}, rawBody, contentType } = {}) {
  return new Promise((resolve, reject) => {
    const hdrs = { host: host || `127.0.0.1:${port}`, ...keyHeader(port), ...headers };
    if (contentType !== undefined) {
      if (contentType) hdrs['content-type'] = contentType;
    } else if (body !== undefined || rawBody !== undefined || method === 'PUT' || method === 'POST' || method === 'DELETE') {
      hdrs['content-type'] = 'application/json';
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: hdrs }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (rawBody !== undefined) req.write(rawBody);
    else if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

async function waitJob(port, id, { timeoutMs = 2000 } = {}) {
  const startAt = Date.now();
  for (;;) {
    const r = await request(port, { path: `/api/requests/${id}` });
    assert.equal(r.status, 200);
    const job = JSON.parse(r.body);
    if (job.status === 'done' || job.status === 'failed' || job.status === 'needs_input') return job;
    if (Date.now() - startAt > timeoutMs) throw new Error(`job ${id} stuck at ${job.status}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('empty app starts and answers health', async () => {
  const { app, port } = await start();
  try {
    const r = await request(port, { path: '/api/health' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, language: 'en' });
    const page = await request(port, { path: '/' });
    assert.equal(page.status, 200);
    assert.match(page.type, /text\/html/);
  } finally {
    await app.server.close();
  }
});

test('a foreign Host header is refused', async () => {
  const { app, port } = await start();
  try {
    assert.equal((await request(port, { path: '/api/health', host: 'evil.example:80' })).status, 403);
    assert.equal((await request(port, { path: '/api/health', host: `localhost:${port}` })).status, 200);
  } finally {
    await app.server.close();
  }
});

test('language switch applies at once to UI strings and is recorded', async () => {
  const { app, port } = await start();
  try {
    assert.equal(JSON.parse((await request(port, { path: '/api/ui' })).body).strings['ui.send'], 'Send');
    const put = await request(port, { method: 'PUT', path: '/api/settings/core.language', body: { value: 'ko' } });
    assert.equal(put.status, 200);
    assert.equal(JSON.parse((await request(port, { path: '/api/ui' })).body).strings['ui.send'], '보내기');
    assert.equal([...app.ledger.entries({ kind: 'settings.changed' })].length, 1);
  } finally {
    await app.server.close();
  }
});

test('bad setting values and unknown keys are refused in the user language', async () => {
  const { app, port } = await start();
  try {
    const bad = await request(port, { method: 'PUT', path: '/api/settings/core.language', body: { value: 'fr' } });
    assert.equal(bad.status, 400);
    const unknown = await request(port, { method: 'PUT', path: '/api/settings/core.nope', body: { value: 1 } });
    assert.equal(unknown.status, 404);
    assert.match(JSON.parse(unknown.body).error, /Unknown setting/);
  } finally {
    await app.server.close();
  }
});

test('path traversal is not served', async () => {
  const { app, port } = await start();
  try {
    assert.equal((await request(port, { path: '/../package.json' })).status, 404);
    assert.equal((await request(port, { path: '/%2e%2e/package.json' })).status, 404);
  } finally {
    await app.server.close();
  }
});

test('submit then poll until done answer', async () => {
  const { app, port } = await start();
  try {
    app.settings.set('core.model.provider', 'fake');
    const post = await request(port, { method: 'POST', path: '/api/requests', body: { text: 'hello there' } });
    assert.equal(post.status, 202);
    const job = JSON.parse(post.body);
    assert.equal(job.status, 'queued');
    assert.equal(job.text, 'hello there');
    const done = await waitJob(port, job.id);
    assert.equal(done.status, 'done');
    assert.equal(done.answer.text, 'done-answer');
    const list = JSON.parse((await request(port, { path: '/api/requests' })).body);
    assert.equal(list.jobs[0].id, job.id);
    assert.equal((await request(port, { path: '/api/requests/no-such' })).status, 404);
  } finally {
    await app.server.close();
  }
});

test('failed job shows the error text in the current language', async () => {
  const runner = async () => {
    throw Object.assign(new Error('x'), { key: 'model.not_chosen' });
  };
  const { app, port } = await start({ runner });
  try {
    await request(port, { method: 'PUT', path: '/api/settings/core.language', body: { value: 'ko' } });
    const post = await request(port, { method: 'POST', path: '/api/requests', body: { text: 'fail please' } });
    const done = await waitJob(port, JSON.parse(post.body).id);
    assert.equal(done.status, 'failed');
    assert.match(done.error.text, /모델 제공자/);
  } finally {
    await app.server.close();
  }
});

test('needs_input flow with choices; bad choice is 400 in the user language', async () => {
  let rounds = 0;
  const runner = async (job, chief) => {
    rounds++;
    if (!job.pendingAnswer) {
      chief.ask(job, {
        message: { key: 'chief.bad_choice' },
        choices: [
          { value: 'yes', message: { text: 'Yes', lang: 'en' } },
          { value: 'no', message: { text: 'No', lang: 'en' } },
        ],
      });
      return;
    }
    job.answer = { text: `got ${job.pendingAnswer}`, lang: 'en' };
  };
  const { app, port } = await start({ runner });
  try {
    await request(port, { method: 'PUT', path: '/api/settings/core.language', body: { value: 'ko' } });
    const post = await request(port, { method: 'POST', path: '/api/requests', body: { text: 'pick one' } });
    const asked = await waitJob(port, JSON.parse(post.body).id);
    assert.equal(asked.status, 'needs_input');
    assert.equal(asked.question.choices.length, 2);
    const bad = await request(port, { method: 'POST', path: `/api/requests/${asked.id}/answer`, body: { value: 'maybe' } });
    assert.equal(bad.status, 400);
    assert.match(JSON.parse(bad.body).error, /고를 수 있는/);
    const ok = await request(port, { method: 'POST', path: `/api/requests/${asked.id}/answer`, body: { value: 'yes' } });
    assert.equal(ok.status, 200);
    const done = await waitJob(port, asked.id);
    assert.equal(done.status, 'done');
    assert.equal(done.answer.text, 'got yes');
    assert.equal(rounds, 2);
  } finally {
    await app.server.close();
  }
});

test('notifications after=N', async () => {
  const { app, port } = await start();
  try {
    app.chief.notify({ module: 'window', message: { key: 'chief.empty_request' } });
    app.chief.notify({ module: 'window', message: { text: 'Second note', lang: 'en' } });
    const all = JSON.parse((await request(port, { path: '/api/notifications' })).body);
    assert.equal(all.notes.length, 2);
    const after = JSON.parse((await request(port, { path: '/api/notifications?after=1' })).body);
    assert.equal(after.notes.length, 1);
    assert.equal(after.notes[0].text, 'Second note');
  } finally {
    await app.server.close();
  }
});

test('providers list has keySet and never the key', async () => {
  const { app, port, home } = await start();
  try {
    const keyVal = ['sk', '-', 'test', 'providers', 'aaa'].join('');
    fs.writeFileSync(path.join(home, 'secrets', 'gemini.key'), keyVal);
    const r = await request(port, { path: '/api/providers' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.ok(Array.isArray(body.model));
    assert.ok(Array.isArray(body.search));
    const gemini = body.model.find((p) => p.name === 'gemini');
    assert.equal(gemini.keySet, true);
    assert.equal(gemini.needsKey, true);
    assert.ok(gemini.label);
    assert.equal('key' in gemini, false);
    assert.equal('value' in gemini, false);
    assert.ok(!JSON.stringify(body).includes(keyVal));
    const fake = body.model.find((p) => p.name === 'fake');
    assert.equal(fake.keySet, false);
    const searchFake = body.search.find((p) => p.name === 'fake');
    assert.ok(searchFake);
  } finally {
    await app.server.close();
  }
});

test('secrets PUT writes and empty value removes; unknown name is 404', async () => {
  const { app, port, home } = await start();
  try {
    const secret = ['tok', '-', 'window', 'secret', '1'].join('');
    const put = await request(port, { method: 'PUT', path: '/api/secrets/openai', body: { value: secret } });
    assert.equal(put.status, 200);
    assert.deepEqual(JSON.parse(put.body), { ok: true });
    const file = path.join(home, 'secrets', 'openai.key');
    assert.equal(fs.readFileSync(file, 'utf8'), secret);
    const providers = JSON.parse((await request(port, { path: '/api/providers' })).body);
    assert.equal(providers.model.find((p) => p.name === 'openai').keySet, true);
    assert.ok(!put.body.includes(secret));
    const clear = await request(port, { method: 'PUT', path: '/api/secrets/openai', body: { value: '' } });
    assert.equal(clear.status, 200);
    assert.equal(fs.existsSync(file), false);
    const unknown = await request(port, { method: 'PUT', path: '/api/secrets/nope', body: { value: 'x' } });
    assert.equal(unknown.status, 404);
  } finally {
    await app.server.close();
  }
});

test('state-changing requests need application/json; Origin must match Host', async () => {
  const { app, port } = await start();
  try {
    const noCt = await request(port, {
      method: 'POST',
      path: '/api/requests',
      body: { text: 'x' },
      contentType: '',
    });
    assert.equal(noCt.status, 403);

    const foreign = await request(port, {
      method: 'POST',
      path: '/api/requests',
      body: { text: 'x' },
      headers: { origin: 'http://evil.example' },
    });
    assert.equal(foreign.status, 403);

    const same = await request(port, {
      method: 'POST',
      path: '/api/requests',
      body: { text: 'hi' },
      headers: { origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(same.status, 202);

    const empty = await request(port, { method: 'POST', path: '/api/requests', body: { text: '  ' } });
    assert.equal(empty.status, 400);
    assert.match(JSON.parse(empty.body).error, /empty/i);
  } finally {
    await app.server.close();
  }
});

test('/api/ui includes window.ui.* words in both languages', async () => {
  const { app, port } = await start();
  try {
    const en = JSON.parse((await request(port, { path: '/api/ui' })).body).strings;
    const windowKeys = Object.keys(en).filter((k) => k.startsWith('window.ui.'));
    assert.ok(windowKeys.length > 5, 'expected window.ui.* keys');
    await request(port, { method: 'PUT', path: '/api/settings/core.language', body: { value: 'ko' } });
    const ko = JSON.parse((await request(port, { path: '/api/ui' })).body).strings;
    for (const k of windowKeys) {
      assert.equal(typeof ko[k], 'string', k);
      assert.ok(ko[k].length > 0, k);
    }
  } finally {
    await app.server.close();
  }
});

test('the page may load only its own files and may not be framed', async () => {
  const { app, port } = await start();
  try {
    const page = await request(port, { path: '/' });
    assert.equal(page.status, 200);
    const csp = page.headers['content-security-policy'];
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(page.body, /<script>|style="/);
  } finally {
    await app.server.close();
  }
});

test('a secret name cannot climb out of the secrets folder', async () => {
  const { app, port, home } = await start();
  // The climb target is the shared temp folder; clear it first so a leftover cannot decide the result.
  const outside = path.join(path.dirname(home), 'evil.key');
  if (fs.existsSync(outside)) fs.unlinkSync(outside);
  try {
    for (const name of ['..%2F..%2Fevil', '..%5C..%5Cevil', '%2E%2E%2Fsettings']) {
      const r = await request(port, { method: 'PUT', path: `/api/secrets/${name}`, body: { value: 'x' } });
      assert.equal(r.status, 404, name);
    }
    assert.equal(fs.existsSync(path.join(home, 'evil.key')), false);
    assert.equal(fs.existsSync(outside), false);
  } finally {
    if (fs.existsSync(outside)) fs.unlinkSync(outside);
    await app.server.close();
  }
});

test('every declared setting has a place in the window; the testing switch and the stand-in model do not', async () => {
  const { moreSettings, fieldValue } = await import('../src/web/public/more_settings.js');
  const html = fs.readFileSync(new URL('../src/web/public/index.html', import.meta.url), 'utf8');
  const onPage = [...html.matchAll(/\bname="([a-z_.]+\.[a-z_.]+)"/g)].map((m) => m[1]);
  assert.ok(onPage.includes('core.language'));
  const rows = [
    { key: 'core.language' },
    { key: 'my_module.folder', type: 'string' },
    { key: 'repair.self_apply', type: 'boolean' },
    { key: 'repair.notice', type: 'boolean' },
  ];
  assert.deepEqual(moreSettings(rows, onPage).map((r) => r.key), ['my_module.folder', 'repair.notice']);
  assert.equal(fieldValue({ type: 'boolean' }, { checked: true }), true);
  assert.equal(fieldValue({ type: 'integer' }, { value: ' 30 ' }), 30);
  assert.equal(fieldValue({ type: 'integer' }, { value: '' }), undefined);
  assert.equal(fieldValue({ type: 'string' }, { value: 'notes' }), 'notes');
});
