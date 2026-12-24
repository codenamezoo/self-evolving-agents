// Token brakes: one request, one change card, the day; cache counted at a tenth; change cards wait
// for a person before they spend anything, and a person can stop one that is drafting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { Ledger } from '../src/core/ledger.js';
import { FakeModel } from '../src/core/model/fake.js';
import { BudgetError, countedTokens, ModelSlot } from '../src/core/model/slot.js';
import { git } from '../src/repair/gate.js';
import { keyHeader, listenWithKey } from './window_key.js';
import { directRule, planRule, startApp, synthRule } from './scenario_harness.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function provider(usage = { input: 100, output: 10 }) {
  const p = { calls: 0, generate: async () => (p.calls++, { text: 'ok', model: 'm', usage }) };
  return p;
}

test('one request has its own limit; the call that would go over is not made', async () => {
  const p = provider({ input: 100, output: 10 });
  const slot = new ModelSlot({ provider: p, ledger: new Ledger(tmp('r6brk-')), limits: () => ({ daily: 1e6, background: 1e6, job: 250 }) });
  const route = {};
  await slot.generate({ prompt: 'x', origin: 'user', route });
  await slot.generate({ prompt: 'x', origin: 'user', route });
  assert.equal(route.tokens, 220);
  await assert.rejects(slot.generate({ prompt: 'x'.repeat(400), origin: 'user', route }), (e) => e instanceof BudgetError && e.scope === 'job' && e.key === 'budget.job_exceeded' && e.params.limit === 250);
  assert.equal(p.calls, 2);
  await slot.generate({ prompt: 'x', origin: 'user', route: {} }); // another request starts fresh
  await slot.generate({ prompt: 'x', origin: 'user' }); // no route: only the day counts
  assert.equal(p.calls, 4);
});

test('a route may carry its own limit (a change card); cache counts at a tenth', async () => {
  assert.equal(countedTokens({ input: 100, output: 10, cached: 1000 }), 210);
  assert.equal(countedTokens({ input: 1, output: 0, cached: 1 }), 2);
  const ledger = new Ledger(tmp('r6brk-'));
  const slot = new ModelSlot({ provider: provider({ input: 10, output: 0, cached: 1000 }), ledger, limits: () => ({ daily: 1e6, background: 1e6, job: 1 }) });
  const card = { limit: 200, scope: 'card' };
  await slot.generate({ prompt: 'x', origin: 'user', route: card });
  assert.equal(card.tokens, 110, 'the card limit, not the request limit of 1');
  assert.equal(slot.usedToday().all, 110);
  const [e] = [...ledger.entries({ kind: 'model.usage' })];
  assert.equal(e.cached, 1000, 'the ledger keeps the raw numbers');
  await slot.generate({ prompt: 'x', origin: 'user', route: card });
  await assert.rejects(slot.generate({ prompt: 'x', origin: 'user', route: card }), (err) => err.scope === 'card' && err.key === 'budget.card_exceeded');
});

test('work outside the slot asks check(), reads remaining() and record()s into the same ledger and limits', () => {
  const ledger = new Ledger(tmp('r6brk-'));
  const slot = new ModelSlot({ provider: provider(), ledger, limits: () => ({ daily: 1000, background: 100, job: 1e6 }) });
  const card = { limit: 500, scope: 'card' };
  assert.equal(slot.remaining({ origin: 'user', route: card }), 500);
  assert.equal(slot.remaining({ origin: 'background' }), 100);
  slot.record({ origin: 'user', model: 'cli', usage: { input: 300, output: 50, cached: 500 }, route: card });
  assert.equal(card.tokens, 400);
  assert.equal(slot.usedToday().all, 400);
  assert.equal(slot.remaining({ origin: 'user', route: card }), 100);
  assert.equal(slot.remaining({ origin: 'user' }), 600);
  assert.throws(() => slot.check({ origin: 'user', route: card, estimate: 101 }), (e) => e.scope === 'card');
  slot.record({ origin: 'user', model: 'cli', usage: { input: 700, output: 0 } });
  assert.throws(() => slot.check({ origin: 'user' }), (e) => e.scope === 'daily');
});

test('defaults: a day 2,000,000 · one request 300,000 · background 500,000 · one change 500,000', async () => {
  const app = await createApp({ home: tmp('r6brkd-'), env: {}, fake: new FakeModel() });
  assert.equal(app.settings.get('core.budget.daily_tokens'), 2000000);
  assert.equal(app.settings.get('core.budget.job_tokens'), 300000);
  assert.equal(app.settings.get('core.budget.background_daily_tokens'), 500000);
  assert.equal(app.settings.get('repair.max_tokens'), 500000);
});

test('a request that reaches its limit fails and says so in the user language', async () => {
  const s = await startApp({
    lang: 'ko',
    settings: { 'core.budget.job_tokens': 4000 }, // the menu and app facts grow with capabilities
    rules: [planRule('긴 일', []), directRule('긴 일', 'y'.repeat(8000))],
  });
  try {
    const job = await s.ask('긴 일 해줘');
    assert.equal(job.status, 'done', 'the plan and the answer fit: the answer is the one call over');
    const again = await s.ask('긴 일 또 해줘');
    assert.equal(again.status, 'done', 'each request starts its own count');
    const big = await s.ask(`긴 일 ${'z'.repeat(24000)}`);
    assert.equal(big.status, 'failed');
    assert.match(big.error.text, /요청 하나의 토큰 상한/);
  } finally {
    await s.close();
  }
});

// --- change cards ---

async function miniInstall() {
  const dir = tmp('r6brep-');
  fs.mkdirSync(path.join(dir, 'tools'));
  fs.mkdirSync(path.join(dir, 'test'));
  fs.mkdirSync(path.join(dir, 'src', 'repair'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tools', 'privacy_gate.js'), path.join(dir, 'tools', 'privacy_gate.js'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }\n');
  fs.writeFileSync(path.join(dir, 'test', 'a.test.js'), "import { test } from 'node:test';\ntest('a', () => {});\n");
  fs.writeFileSync(path.join(dir, 'src', 'x.txt'), 'old\n');
  fs.writeFileSync(path.join(dir, 'src', 'repair', 'gate.js'), '// stand-in anchor\n');
  const id = ['-c', 'user.name=t', '-c', `user.email=${['t', 'example.invalid'].join('@')}`];
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'core.autocrlf', 'false']);
  await git(dir, [...id, 'add', '-A']);
  await git(dir, [...id, 'commit', '-q', '--no-verify', '-m', 'base']);
  return dir;
}

function request(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, ...keyHeader(port), 'content-type': 'application/json' };
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

async function repairApp(bodies, settings = {}, fake = new FakeModel()) {
  const home = tmp('r6brkh-');
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake', ...settings }));
  const app = await createApp({ home, env: {}, fake, installDir: await miniInstall(), bodies: bodies && new Map(bodies.map((b) => [b.name, b])) });
  const port = await listenWithKey(app);
  return { app, port, close: () => app.server.close() };
}

const body = (name, draft) => ({ name, label: { en: name, ko: name }, create: (ctx) => ({ draft: (args) => draft(ctx, args) }) });

test('a card waits: nothing drafts until a person presses start; a waiting card can be thrown away', async () => {
  let drafted = 0;
  const b = body('count', async (ctx, { dir }) => (drafted++, fs.writeFileSync(path.join(dir, 'src', 'x.txt'), 'new\n'), { kind: 'code', diagnosis: 'd', summary: 's' }));
  const r = await repairApp([b], { 'repair.body': 'count' });
  try {
    const { card } = r.app.repair.propose({ request: 'make x new' });
    assert.equal(card.status, 'waiting');
    const noticed = r.app.repair.propose({ request: 'noticed crash', origin: 'noticed' }).card;
    assert.equal(noticed.status, 'waiting', 'noticed cards wait too');
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(drafted, 0);
    assert.equal((await request(r.port, 'POST', `/api/repair/cards/${noticed.id}/reject`, {})).status, 200);
    assert.equal(r.app.repair.get(noticed.id).status, 'rejected');
    assert.equal((await request(r.port, 'POST', `/api/repair/cards/${noticed.id}/start`, {})).status, 409, 'a thrown-away card does not start');

    assert.equal((await request(r.port, 'POST', `/api/repair/cards/${card.id}/start`, {})).status, 200);
    assert.equal((await request(r.port, 'POST', `/api/repair/cards/${card.id}/start`, {})).status, 409, 'no second start');
    for (let i = 0; i < 100 && !['ready', 'refused', 'failed'].includes(r.app.repair.get(card.id).status); i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(r.app.repair.get(card.id).status, 'ready');
    assert.equal(drafted, 1);
    assert.ok(r.app.chief.notifications().some((n) => /A change card waits for you/.test(n.text)));
  } finally {
    await r.close();
  }
});

test('a person can stop a drafting card; its body sees the signal', async () => {
  let sawAbort = false;
  let started;
  const begun = new Promise((res) => (started = res));
  const b = body('slow', (ctx, { signal }) => new Promise((resolve) => {
    signal.addEventListener('abort', () => ((sawAbort = true), resolve({ kind: 'none', diagnosis: 'asked to stop' })));
    started();
  }));
  const r = await repairApp([b], { 'repair.body': 'slow' });
  try {
    const { card } = r.app.repair.propose({ request: 'take long' });
    assert.equal((await request(r.port, 'POST', `/api/repair/cards/${card.id}/stop`, {})).status, 409, 'a waiting card is not drafting');
    const { done } = r.app.repair.start(card.id);
    await begun;
    assert.equal((await request(r.port, 'POST', `/api/repair/cards/${card.id}/stop`, {})).status, 200);
    await done;
    assert.ok(sawAbort);
    const after = r.app.repair.get(card.id);
    assert.equal(after.status, 'stopped');
    assert.match(after.error, /stopped by the person/);
  } finally {
    await r.close();
  }
});

test('the built-in drafter stops at the card limit; the card says so; the day counted every call', async () => {
  const fake = new FakeModel([{ when: () => true, reply: JSON.stringify({ action: 'list', path: '.' }) }]);
  const r = await repairApp(null, { 'repair.body': 'model_loop', 'repair.max_tokens': 3000, 'repair.max_rounds': 200 }, fake);
  try {
    const { card } = r.app.repair.propose({ request: 'loop forever' });
    await r.app.repair.start(card.id).done;
    const after = r.app.repair.get(card.id);
    assert.equal(after.status, 'stopped', after.error);
    assert.match(after.error, /budget exceeded \(card\)/);
    assert.ok(fake.calls.length < 200, `stopped early (${fake.calls.length} calls)`);
    const spent = [...r.app.ledger.entries({ kind: 'repair.spent' })].pop();
    assert.equal(spent.limit, 3000);
    assert.ok(spent.tokens <= 3000);
    assert.equal(r.app.model.usedToday().all, spent.tokens, 'every drafting call is in the day');
    assert.ok(r.app.chief.notifications().some((n) => /This change stopped: it reached its token limit/.test(n.text)));
  } finally {
    await r.close();
  }
});

test('a drafter that runs its own model records into the day; going over the card limit stops the card', async () => {
  const b = body('own_cli', async (ctx) => {
    ctx.model.check({ origin: 'user' });
    ctx.model.record({ origin: 'user', model: 'cli', usage: { input: 900, output: 100, cached: 2000 } });
    return { kind: 'none', diagnosis: 'did a lot' };
  });
  const r = await repairApp([b], { 'repair.body': 'own_cli', 'repair.max_tokens': 1000 });
  try {
    const { card } = r.app.repair.propose({ request: 'x' });
    await r.app.repair.start(card.id).done;
    assert.equal(r.app.repair.get(card.id).status, 'stopped');
    assert.equal(r.app.model.usedToday().all, 1200);
  } finally {
    await r.close();
  }
});

test('a card does not start drafting when the day is used up', async () => {
  let drafted = 0;
  const b = body('count', async () => (drafted++, { kind: 'none', diagnosis: '' }));
  const r = await repairApp([b], { 'repair.body': 'count', 'core.budget.daily_tokens': 10 });
  try {
    r.app.model.record({ origin: 'user', model: 'm', usage: { input: 20, output: 0 } });
    const { card } = r.app.repair.propose({ request: 'x' });
    await r.app.repair.start(card.id).done;
    const after = r.app.repair.get(card.id);
    assert.equal(after.status, 'failed');
    assert.match(after.error, /budget exceeded \(daily\)/);
    assert.equal(drafted, 0);
    assert.ok(r.app.chief.notifications().some((n) => /Today's model budget is used up/.test(n.text)));
  } finally {
    await r.close();
  }
});

test('asked in chat, the change card waits and the answer says how to start it and its limit', async () => {
  const s = await startApp({
    lang: 'ko',
    rules: [
      planRule('매일 해줘', [{ id: 1, capability: 'repair.propose', input: { request: '매일 해줘' } }]),
      synthRule('매일 해줘', (req) => ((seen = req), '카드를 만들었습니다.')),
    ],
  });
  let seen;
  try {
    const job = await s.ask('매일 해줘');
    const out = job.steps[0];
    assert.equal(out.capability, 'repair.propose');
    const [card] = s.app.repair.list();
    assert.equal(card.status, 'waiting');
    assert.match(seen.prompt, /module's line for the user[^\n]*「초안 쓰기」[^\n]*500000/, 'the answer is told how to start and the limit');
    assert.match(seen.system, /Do not show internal ids/);
    assert.match(seen.system, /what you yourself know, in a separate part clearly marked as your own knowledge/, 'the floor: never worse than the bare model, and marked');
  } finally {
    await s.close();
  }
});

test('the slot hands the prompt pieces on only when they make up the prompt (D-967)', async () => {
  const seen = [];
  const p = { generate: async (req) => (seen.push(req), { text: 'ok', model: 'm', usage: { input: 1, output: 1 } }) };
  const slot = new ModelSlot({ provider: p, ledger: new Ledger(tmp('r6prt-')), limits: () => ({ daily: 1e6, background: 1e6, job: 1e6 }) });
  await slot.generate({ prompt: 'abcde', parts: ['a', 'b', 'c', 'd', 'e'], marks: [0, 2], origin: 'user' });
  await slot.generate({ prompt: 'ab', parts: ['a', 'c'], marks: [0], origin: 'user' });
  await slot.generate({ prompt: 'abcde', parts: ['a', 'b', 'c', 'd', 'e'], marks: [3, 0, 1, 2, 2, 4, -1, 1.5], origin: 'user' });
  assert.deepEqual(seen[0].parts, ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(seen[0].marks, [0, 2]);
  assert.equal(seen[1].parts, undefined);
  // never the last piece (it changes every call), whole numbers in range, at most three, the latest kept
  assert.deepEqual(seen[2].marks, [1, 2, 3]);
});
