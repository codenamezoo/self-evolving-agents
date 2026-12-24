// Telegram exit: off by default, sends every line said to the user when on, never records text or token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createPush } from '../src/core/push.js';
import { Ledger } from '../src/core/ledger.js';
import { createApp } from '../src/app.js';
import { FakeModel } from '../src/core/model/fake.js';
import { KEY_HEADER } from '../src/web/server.js';

const TOKEN = '123456789:AAEexampleexampleexampleexample_x';
const CHAT = '987654321';

function settingsOf(values) {
  return { get: (k) => values[k] };
}

function standIn(status = 200, { throws } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (throws) throw throws;
    return { status, ok: status >= 200 && status < 300 };
  };
  return { fetchImpl, calls };
}

function setup({ on = true, chat = CHAT, token = TOKEN, status, throws } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r6push-'));
  const ledger = new Ledger(dir);
  const { fetchImpl, calls } = standIn(status, { throws });
  const push = createPush({ settings: settingsOf({ 'core.push.telegram': on, 'core.push.telegram_chat_id': chat }), token: () => token, fetchImpl, ledger });
  const raw = () => fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
  return { push, calls, ledger, raw };
}

test('on: one POST to the bot, the chat and the text; recorded without text or token', async () => {
  const { push, calls, raw } = setup();
  const r = await push.send({ id: 7, text: '오늘 일정 2건. 첫 일정: 09:00 회의' });
  assert.deepEqual(r, { sent: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  assert.equal(calls[0].init.method, 'POST');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.chat_id, CHAT);
  assert.equal(body.text, '오늘 일정 2건. 첫 일정: 09:00 회의');
  const log = raw();
  assert.match(log, /"kind":"push.sent"/);
  assert.match(log, /"note":7/);
  assert.ok(!log.includes(TOKEN), 'token kept out of the record');
  assert.ok(!log.includes('09:00 회의'), 'text kept out of the record');
});

test('nothing is sent when off, without a token or chat id, or with values that do not look right', async () => {
  const cases = [
    [{ on: false }, 'off'],
    [{ token: '' }, 'no token'],
    [{ chat: '' }, 'no chat id'],
    [{ token: '123:abc/../../x' }, 'token does not look like a bot token'],
    [{ chat: '12; drop' }, 'chat id does not look like one'],
  ];
  for (const [opts, reason] of cases) {
    const { push, calls } = setup(opts);
    const r = await push.send({ id: 1, text: 'x' });
    assert.deepEqual(r, { sent: false, reason }, reason);
    assert.equal(calls.length, 0, reason);
  }
  const { push, calls } = setup({ chat: '@my_channel' });
  assert.equal((await push.send({ id: 1, text: 'x' })).sent, true, 'a @channel name is a chat id');
  assert.equal(calls.length, 1);
});

test("Telegram's refusals are named and never carry the token", async () => {
  const cases = [
    [{ status: 401 }, /refused the token/],
    [{ status: 404 }, /refused the token/],
    [{ status: 400 }, /refused the chat/],
    [{ status: 403 }, /refused the chat/],
    [{ status: 502 }, /answered 502/],
    [{ throws: new Error(`connect failed https://api.telegram.org/bot${TOKEN}/sendMessage`) }, /^cannot reach Telegram$/],
  ];
  for (const [opts, re] of cases) {
    const { push, raw } = setup(opts);
    const r = await push.send({ id: 1, text: 'x' });
    assert.equal(r.sent, false);
    assert.match(r.reason, re);
    assert.ok(!r.reason.includes(TOKEN));
    assert.ok(!raw().includes(TOKEN));
  }
});

test('long lines are cut to what Telegram takes', async () => {
  const { push, calls } = setup();
  await push.send({ id: 1, text: 'a'.repeat(5000) });
  assert.equal(JSON.parse(calls[0].init.body).text.length, 4000);
});

function request(port, key, method, p, body) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, [KEY_HEADER]: key };
    if (method !== 'GET') headers['content-type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port, method, path: p, agent: false, headers }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d ? JSON.parse(d) : null }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('in the app: every line said to the user goes out when on; the window takes the token and sends a test', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6push-'));
  const { fetchImpl, calls } = standIn(200);
  const app = await createApp({ home, env: {}, fake: new FakeModel(), fetchImpl });
  const port = await app.server.listen(0);
  try {
    assert.equal(app.settings.get('core.push.telegram'), false, 'off by default');
    app.chief.notify({ module: 'secretary', message: { key: 'secretary.brief_none' } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls.length, 0, 'off sends nothing');
    assert.equal([...app.ledger.entries({ kind: 'push.not_sent' })].length, 0, 'off records nothing');

    const k = app.windowToken;
    assert.equal((await request(port, k, 'PUT', '/api/secrets/telegram', { value: TOKEN })).status, 200);
    assert.equal((await request(port, k, 'PUT', '/api/settings/core.push.telegram', { value: true })).status, 200);
    assert.equal((await request(port, k, 'PUT', '/api/settings/core.push.telegram_chat_id', { value: CHAT })).status, 200);
    const prov = await request(port, k, 'GET', '/api/providers');
    assert.equal(prov.body.push.telegram.keySet, true);

    const test1 = await request(port, k, 'POST', '/api/push/test', {});
    assert.deepEqual(test1.body, { sent: true });
    assert.equal(calls.length, 1);
    assert.equal(app.chief.notifications().length, 1, 'the test line is not kept as a note');

    app.chief.notify({ module: 'secretary', message: { key: 'secretary.reminder', params: { title: '회의', time: '09:00' } } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(calls.length, 2, 'a reminder goes out');
    assert.match(JSON.parse(calls[1].init.body).text, /회의/);

    assert.equal((await request(port, '', 'POST', '/api/push/test', {})).status, 401, 'the test needs the window key');
  } finally {
    await app.server.close();
  }
});

test('a failing exit never stops the note in the window', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6push-'));
  const app = await createApp({ home, env: {}, fake: new FakeModel(), fetchImpl: async () => { throw new Error('down'); } });
  app.settings.set('core.push.telegram', true);
  app.settings.set('core.push.telegram_chat_id', CHAT);
  fs.writeFileSync(path.join(home, 'secrets', 'telegram.key'), TOKEN);
  const note = app.chief.notify({ module: 'secretary', message: { key: 'secretary.brief_none' } });
  assert.ok(note.id);
  assert.equal(app.chief.notifications().length, 1);
  await new Promise((r) => setTimeout(r, 20));
  const kinds = [...app.ledger.entries({ kind: 'push.not_sent' })];
  assert.equal(kinds.length, 1);
  assert.equal(kinds[0].reason, 'cannot reach Telegram');
});

test('an exit that throws at once still leaves the note in the window', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6push-'));
  const app = await createApp({ home, env: {}, fake: new FakeModel() });
  app.chief.onNote = () => {
    throw new Error('exit broke');
  };
  const note = app.chief.notify({ module: 'secretary', message: { key: 'secretary.brief_none' } });
  assert.ok(note.id);
  assert.equal(app.chief.notifications().length, 1);
  await new Promise((r) => setTimeout(r, 20));
});

test('every reason has words in both languages', async () => {
  const { reasonKey } = await import('../src/core/push.js');
  const en = JSON.parse(fs.readFileSync(new URL('../src/core/i18n/en.json', import.meta.url), 'utf8'));
  const ko = JSON.parse(fs.readFileSync(new URL('../src/core/i18n/ko.json', import.meta.url), 'utf8'));
  const reasons = ['off', 'no token', 'token does not look like a bot token', 'no chat id', 'chat id does not look like one', 'empty', 'no answer in time', 'cannot reach Telegram', 'Telegram refused the token', 'Telegram refused the chat (start a chat with the bot first)'];
  for (const r of reasons) {
    const k = reasonKey(r);
    assert.notEqual(k.key, 'push.reason.other', r);
    assert.ok(en[k.key] && ko[k.key], r);
  }
  assert.deepEqual(reasonKey('Telegram answered 502'), { key: 'push.reason.http', params: { status: '502' } });
});
