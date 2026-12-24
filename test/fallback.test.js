// The stand-in model: answers when the main model fails, keeps one job on one model, never silently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/core/ledger.js';
import { ModelSlot } from '../src/core/model/slot.js';
import { FakeModel } from '../src/core/model/fake.js';
import { makeContext } from '../src/core/modules.js';
import { hasHangul, isPlan, startApp } from './scenario_harness.js';

const limits = () => ({ daily: 100000, background: 10000 });
const newLedger = () => new Ledger(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r6fb-')), 'ledger'));

function broken(message = 'spawn ENOENT', key) {
  const calls = [];
  return {
    calls,
    async generate(req) {
      calls.push(req);
      throw Object.assign(new Error(message), key ? { key } : {});
    },
  };
}

test('main fails -> the stand-in answers, and the result and ledger say so', async () => {
  const ledger = newLedger();
  const standIn = new FakeModel([{ when: /./, reply: 'from stand-in' }]);
  const slot = new ModelSlot({ provider: broken(), fallback: () => standIn, ledger, limits });
  const out = await slot.generate({ prompt: 'hi', origin: 'user' });
  assert.equal(out.text, 'from stand-in');
  assert.deepEqual(out.fallback, { reason: 'spawn ENOENT' });
  assert.deepEqual([...ledger.entries({ kind: 'model.fallback' })].map((e) => e.reason), ['spawn ENOENT']);
  const usage = [...ledger.entries({ kind: 'model.usage' })];
  assert.equal(usage.length, 1);
  assert.equal(usage[0].fallback, true);
});

test('a route keeps the rest of the job on the stand-in (one job, one model)', async () => {
  const main = broken();
  const standIn = new FakeModel([{ when: /./, reply: 'S' }]);
  const slot = new ModelSlot({ provider: main, fallback: () => standIn, ledger: newLedger(), limits });
  const route = {};
  await slot.generate({ prompt: 'one', origin: 'user', route });
  assert.equal(route.fallback.reason, 'spawn ENOENT');
  assert.equal(route.fallback.model, 'fake');
  const second = await slot.generate({ prompt: 'two', origin: 'user', route });
  assert.equal(main.calls.length, 1, 'the main model is not tried again inside the same job');
  assert.equal(standIn.calls.length, 2);
  assert.deepEqual(second.fallback, { reason: 'spawn ENOENT' });
  // A different job (no route) tries the main model again.
  await slot.generate({ prompt: 'three', origin: 'user' });
  assert.equal(main.calls.length, 2);
});

test('a working main model never touches the stand-in', async () => {
  let asked = 0;
  const slot = new ModelSlot({
    provider: new FakeModel([{ when: /./, reply: 'M' }]),
    fallback: () => {
      asked++;
      return new FakeModel();
    },
    ledger: newLedger(),
    limits,
  });
  const route = {};
  const out = await slot.generate({ prompt: 'x', origin: 'user', route });
  assert.equal(out.text, 'M');
  assert.equal(out.fallback, undefined);
  assert.equal(route.fallback, undefined);
  assert.equal(asked, 0);
});

test('only a model failure falls back — settings problems and budgets do not', async () => {
  const standIn = new FakeModel([{ when: /./, reply: 'S' }]);
  const noKey = new ModelSlot({ provider: broken('no model key', 'model.no_key'), fallback: () => standIn, ledger: newLedger(), limits });
  await assert.rejects(noKey.generate({ prompt: 'x', origin: 'user' }), (e) => e.key === 'model.no_key');
  const poor = new ModelSlot({ provider: broken(), fallback: () => standIn, ledger: newLedger(), limits: () => ({ daily: 1, background: 1 }) });
  await assert.rejects(poor.generate({ prompt: 'a longer prompt', origin: 'user' }), (e) => e.key === 'budget.exceeded');
  assert.equal(standIn.calls.length, 0);
});

test('no stand-in, or one that is not set up -> the main failure is reported as it was', async () => {
  for (const fallback of [null, () => null, () => { throw Object.assign(new Error('no model set'), { key: 'model.no_model' }); }]) {
    const slot = new ModelSlot({ provider: broken('Not logged in'), fallback, ledger: newLedger(), limits });
    await assert.rejects(slot.generate({ prompt: 'x', origin: 'user' }), (e) => e.key === 'model.failed' && e.params.reason === 'Not logged in');
  }
});

test('both fail -> one model.failed that names both reasons', async () => {
  const slot = new ModelSlot({ provider: broken('Not logged in'), fallback: () => broken('connect ECONNREFUSED'), ledger: newLedger(), limits });
  await assert.rejects(slot.generate({ prompt: 'x', origin: 'user' }), (e) => {
    assert.equal(e.key, 'model.failed');
    assert.match(e.params.reason, /Not logged in/);
    assert.match(e.params.reason, /ECONNREFUSED/);
    return true;
  });
});

test('a route whose stand-in was removed goes back to the main model, unmarked', async () => {
  let standIn = new FakeModel([{ when: /./, reply: 'S' }]);
  const main = new FakeModel([{ when: /./, reply: 'M' }]);
  const slot = new ModelSlot({ provider: main, fallback: () => standIn, ledger: newLedger(), limits });
  const route = { fallback: { reason: 'earlier', model: 'fake' } };
  standIn = null;
  const out = await slot.generate({ prompt: 'x', origin: 'user', route });
  assert.equal(out.text, 'M');
  assert.equal(out.fallback, undefined);
});

test('a module call inside a job follows the job onto the stand-in', async () => {
  const main = broken();
  const standIn = new FakeModel([{ when: /./, reply: 'S' }]);
  const slot = new ModelSlot({ provider: main, fallback: () => standIn, ledger: newLedger(), limits });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6fbctx-'));
  const ctx = makeContext({ name: 'demo', home, settings: { get: () => '' }, model: slot, ledger: newLedger(), notify: () => {} });
  const job = { origin: 'user', route: { fallback: { reason: 'spawn ENOENT', model: 'fake' } } };
  const out = await ctx.model.generate({ prompt: 'x' }, job);
  assert.equal(out.text, 'S');
  assert.equal(main.calls.length, 0);
});

// End to end: the window shows the answer AND says the stand-in gave it, in the user's language.
for (const lang of ['en', 'ko']) {
  test(`scenario (${lang}): main model down -> stand-in answers the whole job and the job says so`, async () => {
    const reply = lang === 'ko' ? '대역의 답입니다.' : 'An answer from the stand-in.';
    const main = new FakeModel([
      {
        when: /./,
        reply: () => {
          throw new Error('spawn ENOENT');
        },
      },
    ]);
    const standIn = new FakeModel([
      { when: isPlan, reply: JSON.stringify({ steps: [] }) },
      { when: /./, reply },
    ]);
    const s = await startApp({
      lang,
      fake: main,
      fakeFallback: standIn,
      settings: { 'core.model.fallback.provider': 'fake' },
    });
    try {
      const job = await s.ask(lang === 'ko' ? '오늘 날씨 어때?' : 'how is the weather today?');
      assert.equal(job.status, 'done');
      assert.equal(job.answer.text, reply);
      assert.equal(job.notices.length, 1);
      assert.match(job.notices[0], /spawn ENOENT/);
      assert.equal(hasHangul(job.notices[0]), lang === 'ko');
      assert.equal(main.calls.length, 1, 'main tried once, then the job stayed on the stand-in');
      assert.equal(standIn.calls.length, 2, 'plan and direct answer both from the stand-in');
      const list = await s.call('GET', '/api/requests');
      assert.equal(list.status, 200);
    } finally {
      await s.close();
    }
  });
}

test('scenario: no stand-in set -> the job fails with the main reason (unchanged behaviour)', async () => {
  const main = new FakeModel([{ when: /./, reply: () => { throw new Error('spawn ENOENT'); } }]);
  const s = await startApp({ lang: 'en', fake: main });
  try {
    const job = await s.ask('anything');
    assert.equal(job.status, 'failed');
    assert.match(job.error.text, /spawn ENOENT/);
    assert.equal(job.notices, undefined);
  } finally {
    await s.close();
  }
});
