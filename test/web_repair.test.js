// Changes view: window words, static page wiring, and the card fields the screen reads.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { FakeModel } from '../src/core/model/fake.js';
import { git } from '../src/repair/gate.js';
import { keyHeader, listenWithKey } from './window_key.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(ROOT, 'src', 'web', 'public');

const NEW_UI_KEYS = [
  'window.ui.changes',
  'window.ui.status_drafting',
  'window.ui.status_waiting',
  'window.ui.status_stopped',
  'window.ui.start_draft',
  'window.ui.stop_draft',
  'window.ui.discard',
  'window.ui.status_gating',
  'window.ui.status_ready',
  'window.ui.status_refused',
  'window.ui.status_setting',
  'window.ui.status_applied',
  'window.ui.status_rejected',
  'window.ui.status_reverted',
  'window.ui.origin_user',
  'window.ui.origin_noticed',
  'window.ui.request',
  'window.ui.diagnosis',
  'window.ui.summary',
  'window.ui.setting',
  'window.ui.files',
  'window.ui.checks',
  'window.ui.patch',
  'window.ui.patch_cut',
  'window.ui.commit',
  'window.ui.created',
  'window.ui.approve',
  'window.ui.reject',
  'window.ui.revert',
  'window.ui.confirm',
  'window.ui.apply_setting',
  'window.ui.restarting',
  'window.ui.passed',
  'window.ui.not_passed',
];

function request(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const h = { host: `127.0.0.1:${port}`, ...keyHeader(port), ...headers };
    if (method !== 'GET') h['content-type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d ? JSON.parse(d) : null, raw: d }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

// Tiny install: one passing test, the real privacy gate, one file a body can change.
async function miniInstall() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r6wrep-'));
  fs.mkdirSync(path.join(dir, 'tools'));
  fs.mkdirSync(path.join(dir, 'test'));
  fs.mkdirSync(path.join(dir, 'src', 'repair'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tools', 'privacy_gate.js'), path.join(dir, 'tools', 'privacy_gate.js'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }\n');
  fs.writeFileSync(path.join(dir, 'test', 'a.test.js'), "import { test } from 'node:test';\ntest('a', () => {});\n");
  fs.writeFileSync(path.join(dir, 'src', 'x.txt'), 'old\n');
  fs.writeFileSync(path.join(dir, 'src', 'repair', 'gate.js'), '// stand-in anchor\n');
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'core.autocrlf', 'false']);
  await git(dir, ['-c', 'user.name=t', '-c', `user.email=${['t', 'example.invalid'].join('@')}`, 'add', '-A']);
  await git(dir, ['-c', 'user.name=t', '-c', `user.email=${['t', 'example.invalid'].join('@')}`, 'commit', '-q', '--no-verify', '-m', 'base']);
  return dir;
}

test('/api/ui carries every new window.ui Changes word in both languages', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6wui-'));
  const app = await createApp({ home, env: {}, fake: new FakeModel() });
  const port = await listenWithKey(app);
  try {
    const en = (await request(port, 'GET', '/api/ui')).body.strings;
    for (const k of NEW_UI_KEYS) {
      assert.equal(typeof en[k], 'string', k);
      assert.ok(en[k].length > 0, k);
    }
    await request(port, 'PUT', '/api/settings/core.language', { value: 'ko' });
    const ko = (await request(port, 'GET', '/api/ui')).body.strings;
    for (const k of NEW_UI_KEYS) {
      assert.equal(typeof ko[k], 'string', k);
      assert.ok(ko[k].length > 0, k);
    }
    const enFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/modules/window/i18n/en.json'), 'utf8'));
    const koFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/modules/window/i18n/ko.json'), 'utf8'));
    assert.deepEqual(Object.keys(enFile).sort(), Object.keys(koFile).sort());
  } finally {
    await app.server.close();
  }
});

test('index.html has the Changes view and nav; app.js never uses HTML injection or window.confirm', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  assert.match(html, /id="nav-changes"/);
  assert.match(html, /data-ui="window\.ui\.changes"/);
  assert.match(html, /id="view-changes"/);
  assert.match(html, /id="repair-cards"/);
  assert.match(html, /id="repair-detail"/);
  assert.match(html, /id="nav-talk"/);
  assert.match(html, /id="view-talk"/);
  assert.match(html, /id="nav-settings"/);
  assert.match(html, /id="view-settings"/);

  const js = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
  assert.doesNotMatch(js, /\.innerHTML\s*=/);
  assert.doesNotMatch(js, /\.outerHTML\s*=/);
  assert.doesNotMatch(js, /insertAdjacentHTML/);
  assert.doesNotMatch(js, /window\.confirm/);

  // The views switch by the hidden attribute; a class with a display rule (.list is a grid) would
  // otherwise keep the card list on screen under the detail (seen in the browser).
  const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
});

test('GET /api/repair/cards lists a proposed card with the view fields the screen reads', async () => {
  const inst = await miniInstall();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6wrhome-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake', 'repair.body': 'test_body' }));
  const testBody = {
    name: 'test_body',
    label: { en: 'Test', ko: '시험' },
    create: () => ({
      async draft({ dir }) {
        fs.writeFileSync(path.join(dir, 'src', 'x.txt'), 'new\n');
        return { kind: 'code', diagnosis: 'x.txt says old', summary: 'x.txt now says new' };
      },
    }),
  };
  const app = await createApp({
    home,
    env: {},
    fake: new FakeModel(),
    installDir: inst,
    bodies: new Map([['test_body', testBody]]),
  });
  const port = await listenWithKey(app);
  try {
    const { card } = app.repair.propose({ request: 'make x new', origin: 'user' });
    const { done } = app.repair.start(card.id);
    await done;
    const listed = await request(port, 'GET', '/api/repair/cards');
    assert.equal(listed.status, 200);
    assert.ok(Array.isArray(listed.body.cards));
    assert.ok(listed.body.cards.length >= 1);
    const row = listed.body.cards.find((c) => c.id === card.id);
    assert.ok(row, 'proposed card is in the list');
    assert.equal(row.title, 'make x new');
    assert.equal(row.status, 'ready', JSON.stringify(row.gate));
    assert.equal(row.origin, 'user');
    assert.equal(typeof row.createdAt, 'string');
    assert.equal(row.request, 'make x new');
    assert.equal(row.diagnosis, 'x.txt says old');
    assert.equal(row.summary, 'x.txt now says new');
    assert.ok(Array.isArray(row.files));
    assert.ok(row.files.includes('src/x.txt'));
    assert.equal(typeof row.patch, 'string');
    assert.ok(row.patch.length > 0);
    assert.ok(row.gate);
    assert.equal(typeof row.gate.hash, 'string');
    assert.ok(Array.isArray(row.gate.checks));
    for (const check of row.gate.checks) {
      assert.equal(typeof check.name, 'string');
      assert.equal(typeof check.ok, 'boolean');
      assert.equal(typeof check.detail, 'string');
    }
    const one = await request(port, 'GET', `/api/repair/cards/${card.id}`);
    assert.equal(one.status, 200);
    assert.equal(one.body.id, card.id);
    assert.equal(one.body.gate.hash, row.gate.hash);
  } finally {
    await app.server.close();
  }
});

test('a drafted change may suggest an ordinary setting, never one that decides where keys or changes go', async () => {
  const inst = await miniInstall();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6wrhome-'));
  let suggest = null;
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake', 'repair.body': 'test_body' }));
  const testBody = {
    name: 'test_body',
    label: { en: 'Test', ko: '시험' },
    create: () => ({ draft: async () => ({ kind: 'setting', setting: suggest, diagnosis: 'a setting does it', summary: 's' }) }),
  };
  const app = await createApp({ home, env: {}, fake: new FakeModel(), installDir: inst, bodies: new Map([['test_body', testBody]]) });
  const got = {};
  for (const key of ['secretary.morning_brief', 'core.model.base_url', 'core.model.fallback.base_url', 'core.search.base_url', 'core.port', 'repair.body', 'repair.max_tokens', 'core.budget.daily_tokens']) {
    suggest = { key, value: 'x' };
    const { card } = app.repair.propose({ request: `set ${key}`, origin: 'user' });
    await app.repair.start(card.id).done;
    got[key] = app.repair.get(card.id).status;
  }
  assert.deepEqual(got, {
    'secretary.morning_brief': 'setting',
    'core.model.base_url': 'failed',
    'core.model.fallback.base_url': 'failed',
    'core.search.base_url': 'failed',
    'core.port': 'failed',
    'repair.body': 'failed',
    'repair.max_tokens': 'failed',
    'core.budget.daily_tokens': 'failed',
  });
});

test('a ready card drafted on an older install is re-checked on approve, then approvable; one that no longer fits fails', async () => {
  const inst = await miniInstall();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6wrhome-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake', 'repair.body': 'test_body' }));
  const writes = { file: 'x.txt', text: 'new\n' };
  const testBody = {
    name: 'test_body',
    label: { en: 'Test', ko: '시험' },
    create: () => ({
      async draft({ dir }) {
        fs.writeFileSync(path.join(dir, 'src', writes.file), writes.text);
        return { kind: 'code', diagnosis: 'old', summary: 'new', visible: { none: 'test install' } };
      },
    }),
  };
  const app = await createApp({ home, env: {}, fake: new FakeModel(), installDir: inst, bodies: new Map([['test_body', testBody]]) });
  const port = await listenWithKey(app);
  const id = ['t', 'example.invalid'].join('@');
  const commitAll = async (msg) => {
    await git(inst, ['-c', 'user.name=t', '-c', `user.email=${id}`, 'add', '-A']);
    await git(inst, ['-c', 'user.name=t', '-c', `user.email=${id}`, 'commit', '-q', '--no-verify', '-m', msg]);
  };
  const settle = async (cid) => {
    for (let i = 0; i < 600 && app.repair.get(cid).status === 'gating'; i++) await new Promise((r) => setTimeout(r, 50));
    return app.repair.get(cid);
  };
  try {
    // 1. Another change lands after the draft: re-checked, same patch, then applied.
    const { card } = app.repair.propose({ request: 'make x new', origin: 'user' });
    await app.repair.start(card.id).done;
    const drafted = app.repair.get(card.id);
    assert.equal(drafted.status, 'ready');
    fs.writeFileSync(path.join(inst, 'src', 'y.txt'), 'other\n');
    await commitAll('another change');
    const first = await request(port, 'POST', `/api/repair/cards/${card.id}/approve`, { hash: drafted.gate.hash });
    assert.equal(first.status, 202);
    assert.equal(first.body.rechecking, true);
    const rechecked = await settle(card.id);
    assert.equal(rechecked.status, 'ready', JSON.stringify(rechecked.gate || rechecked.error));
    assert.notEqual(rechecked.base, drafted.base);
    assert.equal(rechecked.gate.hash, drafted.gate.hash);
    const second = await request(port, 'POST', `/api/repair/cards/${card.id}/approve`, { hash: rechecked.gate.hash });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), 'new\n');

    // 2. The install changed the same lines: it no longer fits, so it fails and says to draft again.
    writes.text = 'newer\n';
    const two = app.repair.propose({ request: 'make x newer', origin: 'user' }).card;
    await app.repair.start(two.id).done;
    const d2 = app.repair.get(two.id);
    assert.equal(d2.status, 'ready');
    fs.writeFileSync(path.join(inst, 'src', 'x.txt'), 'someone else\n');
    await commitAll('conflicting change');
    const r2 = await request(port, 'POST', `/api/repair/cards/${two.id}/approve`, { hash: d2.gate.hash });
    assert.equal(r2.status, 202);
    const gone = await settle(two.id);
    assert.equal(gone.status, 'failed');
    assert.match(gone.error, /no longer fits the current install; draft it again/);
  } finally {
    await app.server.close();
  }
});

test('a card title is the request, not the conversation context after it', async () => {
  const inst = await miniInstall();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6wrhome-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake' }));
  const app = await createApp({ home, env: {}, fake: new FakeModel(), installDir: inst });
  try {
    const { card } = app.repair.propose({ request: 'Make the text bigger\n\nEarlier in this conversation the person said (context; may be unrelated):\n- hello' });
    assert.equal(card.title, 'Make the text bigger');
  } finally {
    await app.server.close();
  }
});

test('the gate counts "before" on the base commit, not on work left uncommitted in the install', async () => {
  const inst = await miniInstall();
  // Uncommitted tests in the install (a developer at work) must not raise the bar for a draft.
  fs.writeFileSync(path.join(inst, 'test', 'b.test.js'), "import { test } from 'node:test';\ntest('b', () => {});\ntest('c', () => {});\n");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6wrhome-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake', 'repair.body': 'test_body' }));
  const testBody = {
    name: 'test_body',
    label: { en: 'Test', ko: '시험' },
    create: () => ({
      async draft({ dir }) {
        fs.writeFileSync(path.join(dir, 'src', 'x.txt'), 'new\n');
        return { kind: 'code', diagnosis: 'old', summary: 'new', visible: { none: 'test install' } };
      },
    }),
  };
  const app = await createApp({ home, env: {}, fake: new FakeModel(), installDir: inst, bodies: new Map([['test_body', testBody]]) });
  try {
    const { card } = app.repair.propose({ request: 'make x new', origin: 'user' });
    await app.repair.start(card.id).done;
    const c = app.repair.get(card.id);
    assert.equal(c.status, 'ready', JSON.stringify(c.gate && c.gate.checks));
    assert.match(c.gate.checks.find((x) => x.name === 'tests').detail, /^before 1 passing · after 1 passing/);
  } finally {
    await app.server.close();
  }
});

test('self-apply switch: off -> a passed card waits for the person; on -> it goes in by itself', async () => {
  for (const on of [false, true]) {
    const inst = await miniInstall();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6wrhome-'));
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake', 'repair.body': 'test_body', 'repair.self_apply': on }));
    const testBody = {
      name: 'test_body',
      label: { en: 'Test', ko: '시험' },
      create: () => ({
        async draft({ dir }) {
          fs.writeFileSync(path.join(dir, 'src', 'x.txt'), 'new\n');
          return { kind: 'code', diagnosis: 'old', summary: 'new', visible: { none: 'test install' } };
        },
      }),
    };
    const app = await createApp({ home, env: {}, fake: new FakeModel(), installDir: inst, bodies: new Map([['test_body', testBody]]) });
    try {
      const { card } = app.repair.propose({ request: 'make x new', origin: 'user' });
      await app.repair.start(card.id).done;
      for (let i = 0; i < 200 && on && app.repair.get(card.id).status === 'ready'; i++) await new Promise((r) => setTimeout(r, 25));
      const c = app.repair.get(card.id);
      assert.equal(c.status, on ? 'applied' : 'ready');
      assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), on ? 'new\n' : 'old\n');
      if (on) assert.equal(c.by, 'self_apply');
    } finally {
      await app.server.close();
    }
  }
});

test('self-apply: a change that lands while a card is drafted -> the card is re-checked, then goes in', async () => {
  const inst = await miniInstall();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6wrhome-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake', 'repair.body': 'test_body', 'repair.self_apply': true }));
  const id = ['t', 'example.invalid'].join('@');
  const testBody = {
    name: 'test_body',
    label: { en: 'Test', ko: '시험' },
    create: () => ({
      async draft({ dir }) {
        fs.writeFileSync(path.join(dir, 'src', 'x.txt'), 'new\n');
        // Meanwhile another change lands in the install.
        fs.writeFileSync(path.join(inst, 'src', 'y.txt'), 'other\n');
        await git(inst, ['-c', 'user.name=t', '-c', `user.email=${id}`, 'add', '-A']);
        await git(inst, ['-c', 'user.name=t', '-c', `user.email=${id}`, 'commit', '-q', '--no-verify', '-m', 'meanwhile']);
        return { kind: 'code', diagnosis: 'old', summary: 'new', visible: { none: 'test install' } };
      },
    }),
  };
  const app = await createApp({ home, env: {}, fake: new FakeModel(), installDir: inst, bodies: new Map([['test_body', testBody]]) });
  try {
    const { card } = app.repair.propose({ request: 'make x new', origin: 'user' });
    await app.repair.start(card.id).done;
    for (let i = 0; i < 600 && app.repair.get(card.id).status !== 'applied' && app.repair.get(card.id).status !== 'failed'; i++) await new Promise((r) => setTimeout(r, 50));
    const c = app.repair.get(card.id);
    assert.equal(c.status, 'applied', JSON.stringify(c.error || c.gate));
    assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), 'new\n');
    assert.equal(fs.readFileSync(path.join(inst, 'src', 'y.txt'), 'utf8'), 'other\n');
  } finally {
    await app.server.close();
  }
});
