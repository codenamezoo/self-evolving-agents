import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRegistry } from '../src/core/declaration.js';
import { Ledger } from '../src/core/ledger.js';
import { Exit, loadCatalogs } from '../src/core/exit.js';
import { checkResult, makeContext, ModuleHost } from '../src/core/modules.js';
import { FakeSearch, SearchSlot, BUILTIN_SEARCH_PROVIDERS } from '../src/core/search/slot.js';
import { buildProviders } from '../src/core/model/providers.js';
import { Queue } from '../src/core/queue.js';
import { Chief } from '../src/chief/chief.js';
import { createApp } from '../src/app.js';
import { ensureHome } from '../src/core/home.js';
import { FakeModel } from '../src/core/model/fake.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r6rt-'));

// ---------- result envelope ----------
test('result envelope: closed status, output spec, partial needs gaps, failed needs error, question for needs_input', () => {
  const out = { type: 'object', fields: { n: { type: 'integer', required: true } } };
  assert.ok(checkResult({ status: 'done', output: { n: 1 } }, out, 'r'));
  assert.throws(() => checkResult({ status: 'ok', output: { n: 1 } }, out, 'r'), /must be one of/);
  assert.throws(() => checkResult({ status: 'done', output: { n: 'x' } }, out, 'r'), /integer/);
  assert.throws(() => checkResult({ status: 'done' }, out, 'r'), /output is missing/);
  assert.throws(() => checkResult({ status: 'partial', output: { n: 1 } }, out, 'r'), /partial needs gaps/);
  assert.ok(checkResult({ status: 'partial', output: { n: 1 }, gaps: ['no price found'] }, out, 'r'));
  assert.throws(() => checkResult({ status: 'failed' }, out, 'r'), /failed needs error/);
  assert.throws(() => checkResult({ status: 'needs_input' }, out, 'r'), /needs question/);
  assert.throws(() => checkResult({ status: 'failed', error: { text: 'x' } }, out, 'r'), /language/);
  assert.throws(() => checkResult({ status: 'failed', error: { key: 'a.b', text: 'x', lang: 'en' } }, out, 'r'), /exactly one/);
  assert.throws(() => checkResult({ status: 'done', output: { n: 1 }, evidence: [{ kind: 'rumor', ref: 'x' }] }, out, 'r'), /must be one of/);
});

// ---------- module host ----------
function demoSetup({ run, tick } = {}) {
  const home = ensureHome(tmp());
  const decl = {
    name: 'demo',
    summary: 'demo',
    slots: [],
    knobs: [{ key: 'demo.size', type: 'integer', default: 3, label: { en: 'Size', ko: '크기' } }],
    capabilities: [
      {
        name: 'demo.double',
        summary: 'Double a number.',
        input: { type: 'object', fields: { n: { type: 'integer', required: true } } },
        output: { type: 'object', fields: { n: { type: 'integer', required: true } } },
      },
    ],
  };
  const registry = buildRegistry([decl]);
  const ledger = new Ledger(path.join(home, 'ledger'));
  const settings = { get: (k) => (k === 'demo.size' ? 3 : 'other') };
  const calls = [];
  const model = { generate: async (a) => { calls.push(a); return { text: 'm', usage: { input: 1, output: 1 }, model: 'f' }; } };
  const notes = [];
  let ctxSeen;
  const creators = new Map([
    ['demo', (ctx) => {
      ctxSeen = ctx;
      return { run: run || (async (cap, input) => ({ status: 'done', output: { n: input.n * 2 } })), tick };
    }],
  ]);
  const crashes = [];
  const host = new ModuleHost({
    registry,
    creators,
    onCrash: (c) => crashes.push(c),
    contextFor: (name) => makeContext({ name, home, settings, model, search: null, ledger, notify: (n) => notes.push(n), fetchImpl: null }),
  });
  return { host, ctx: ctxSeen, home, ledger, calls, notes, crashes };
}

test('host checks input and output against the declaration', async () => {
  const { host } = demoSetup();
  assert.deepEqual((await host.call('demo.double', { n: 2 }, { id: 'j', origin: 'user' })).output, { n: 4 });
  await assert.rejects(host.call('demo.double', { n: 'x' }, { id: 'j', origin: 'user' }), /demo\.double input/);
  await assert.rejects(host.call('demo.double', { n: 1, extra: 1 }, { id: 'j', origin: 'user' }), /demo\.double input/);
  await assert.rejects(host.call('demo.nothing', {}, { id: 'j', origin: 'user' }), /unknown capability/);
  // a result that breaks its declaration fails this step, with the reason (D-967: it crashed the request)
  const bad = demoSetup({ run: async () => ({ status: 'done', output: { n: 'two' } }) });
  const r = await bad.host.call('demo.double', { n: 1 }, { id: 'j', origin: 'user' });
  assert.equal(r.status, 'failed');
  assert.equal(r.error.key, 'module.bad_result');
  assert.equal(bad.crashes.length, 1);
  assert.equal(r.error.params.capability, 'demo.double');
  assert.match(r.error.params.reason, /integer/);
  const kind = demoSetup({ run: async () => ({ status: 'done', output: { n: 2 }, evidence: [{ kind: 'said', ref: 'x' }] }) });
  assert.equal((await kind.host.call('demo.double', { n: 1 }, { id: 'j', origin: 'user' })).error.key, 'module.bad_result');
});

test('a module that throws becomes a failed result with the reason, not a crash', async () => {
  const { host, crashes } = demoSetup({ run: async () => { throw new Error('disk on fire'); } });
  const r = await host.call('demo.double', { n: 1 }, { id: 'j', origin: 'user' });
  assert.equal(r.status, 'failed');
  assert.equal(r.error.key, 'module.crashed');
  assert.match(r.error.params.reason, /disk on fire/);
  assert.deepEqual(crashes, [{ capability: 'demo.double', reason: 'disk on fire' }], 'reported, so self-repair can notice it');
  const keyed = demoSetup({ run: async () => { throw Object.assign(new Error('x'), { key: 'model.no_key' }); } });
  assert.equal((await keyed.host.call('demo.double', { n: 1 }, { id: 'j', origin: 'user' })).error.key, 'model.no_key');
  assert.deepEqual(keyed.crashes, [], 'a failure the module declared is not a crash');
});

test('context is scoped: own folder, own settings, own ledger kinds, origin from the job', async () => {
  const { ctx, home, ledger, calls, notes } = demoSetup();
  assert.equal(ctx.dataDir, path.join(home, 'data', 'demo'));
  assert.ok(fs.existsSync(ctx.dataDir));
  assert.equal(ctx.setting('demo.size'), 3);
  assert.throws(() => ctx.setting('core.language'), /may not read/);
  ctx.ledger.append('saved', { x: 1 });
  ledger.append('other.thing', { y: 1 });
  const mine = [...ctx.ledger.entries()];
  assert.equal(mine.length, 1);
  assert.equal(mine[0].kind, 'demo.saved');
  await ctx.model.generate({ prompt: 'p' }, { id: 'j', origin: 'background' });
  assert.equal(calls[0].origin, 'background');
  assert.throws(() => ctx.model.generate({ prompt: 'p' }), /needs the job/);
  ctx.notify({ key: 'demo.hello' });
  assert.equal(notes[0].module, 'demo');
  assert.throws(() => ctx.notify({ text: 'hi' }), /language/);
});

test('ticks run with a background job; a failing tick is reported, not thrown', async () => {
  const seen = [];
  const ok = demoSetup({ tick: async (now, job) => seen.push(job.origin) });
  assert.deepEqual(await ok.host.tick(new Date()), []);
  assert.deepEqual(seen, ['background']);
  const bad = demoSetup({ tick: async () => { throw new Error('boom'); } });
  const r = await bad.host.tick(new Date());
  assert.equal(r[0].module, 'demo');
});

test('module code without a declaration is refused', () => {
  const registry = buildRegistry([]);
  assert.throws(() => new ModuleHost({ registry, creators: new Map([['ghost', () => ({ run() {} })]]), contextFor: () => ({}) }), /without declaration/);
});

// ---------- module word files ----------
function wordDirs(words) {
  const root = tmp();
  const core = path.join(root, 'core');
  fs.mkdirSync(core);
  for (const l of ['en', 'ko']) fs.writeFileSync(path.join(core, `${l}.json`), JSON.stringify({ 'ui.send': l }));
  const mods = path.join(root, 'modules');
  for (const [name, byLang] of Object.entries(words)) {
    fs.mkdirSync(path.join(mods, name, 'i18n'), { recursive: true });
    for (const [l, w] of Object.entries(byLang)) fs.writeFileSync(path.join(mods, name, 'i18n', `${l}.json`), JSON.stringify(w));
  }
  return { core, mods };
}

test('module words merge in; prefix, duplicates and missing languages are refused', () => {
  const ok = wordDirs({ memo: { en: { 'memo.saved': 'Saved', 'memo.ui.tab': 'Notes' }, ko: { 'memo.saved': '저장함', 'memo.ui.tab': '메모' } } });
  const c = loadCatalogs(ok.core, ok.mods);
  assert.equal(c.ko['memo.saved'], '저장함');
  const ui = new Exit({ catalogs: c, language: () => 'ko' }).uiStrings().strings;
  assert.equal(ui['memo.ui.tab'], '메모');
  assert.equal(ui['memo.saved'], undefined);
  assert.throws(() => { const d = wordDirs({ memo: { en: { 'other.x': 'x' }, ko: { 'other.x': 'x' } } }); loadCatalogs(d.core, d.mods); }, /must start with/);
  assert.throws(() => { const d = wordDirs({ memo: { en: { 'memo.x': 'x' } } }); loadCatalogs(d.core, d.mods); }, /no ko\.json/);
  assert.throws(() => { const d = wordDirs({ ui: { en: { 'ui.send': 'x' }, ko: { 'ui.send': 'x' } } }); loadCatalogs(d.core, d.mods); }, /twice/);
});

test('all real word files: every key in both languages with the same placeholders', async () => {
  const c = loadCatalogs();
  assert.deepEqual(Object.keys(c.en).sort(), Object.keys(c.ko).sort());
});

// ---------- search slot ----------
function slot(choice, fakeSearch) {
  const home = tmp();
  const ledger = new Ledger(path.join(home, 'ledger'));
  return { s: new SearchSlot({ providers: buildProviders(BUILTIN_SEARCH_PROVIDERS), choice: () => choice, ledger, fakeSearch }), ledger };
}

test('search slot: not chosen, unknown, hits checked and counted, max applied', async () => {
  const job = { id: 'j', origin: 'user' };
  await assert.rejects(slot({ provider: '' }).s.query('x', {}, job), (e) => e.key === 'search.not_chosen');
  await assert.rejects(slot({ provider: 'nope' }).s.query('x', {}, job), (e) => e.key === 'search.unknown_provider');
  const hits = [1, 2, 3].map((i) => ({ title: `t${i}`, url: `https://example.com/${i}`, snippet: 's' }));
  const { s, ledger } = slot({ provider: 'fake' }, new FakeSearch([{ when: 'cats', hits }]));
  const r = await s.query('cats', { max: 2 }, job);
  assert.equal(r.hits.length, 2);
  assert.equal(r.provider, 'fake');
  const u = [...ledger.entries({ kind: 'search.usage' })];
  assert.equal(u.length, 1);
  assert.equal(u[0].hits, 2);
  const bad = slot({ provider: 'fake' }, new FakeSearch([{ when: 'x', hits: [{ title: 't' }] }]));
  await assert.rejects(bad.s.query('x', {}, job), /url/);
  await assert.rejects(s.query('cats', {}), /needs the job/);
});

// ---------- chief interface ----------
function chiefWith(runner) {
  const home = tmp();
  const ledger = new Ledger(path.join(home, 'ledger'));
  const exit = new Exit({ catalogs: loadCatalogs(), language: () => 'en' });
  return new Chief({ exit, ledger, queue: new Queue(), runner });
}

test('chief: submit runs the job to done; answer passes the exit door', async () => {
  const chief = chiefWith(async (job) => { job.answer = { text: 'four', lang: 'en' }; });
  const v = chief.submit({ text: ' two plus two ' });
  assert.equal(v.status, 'queued');
  assert.equal(v.text, 'two plus two');
  await chief.jobs.get(v.id).done;
  const done = chief.get(v.id);
  assert.equal(done.status, 'done');
  assert.equal(done.answer.text, 'four');
  assert.equal(done.answer.needsTranslation, false);
  assert.throws(() => chief.submit({ text: '  ' }), (e) => e.key === 'chief.empty_request');
});

test('chief: a runner error becomes failed with a user-language reason', async () => {
  const chief = chiefWith(async () => { throw Object.assign(new Error('x'), { key: 'model.not_chosen' }); });
  const v = chief.submit({ text: 'hi' });
  await chief.jobs.get(v.id).done;
  const f = chief.get(v.id);
  assert.equal(f.status, 'failed');
  assert.equal(f.error.text, 'Pick a model provider in Settings.');
});

test('chief: needs_input shows the question; answer resumes; bad choice refused', async () => {
  let rounds = 0;
  const chief = chiefWith(async (job, c) => {
    rounds++;
    if (!job.pendingAnswer) {
      c.ask(job, { message: { key: 'chief.bad_choice' }, choices: [{ value: 'a', message: { text: 'Option A', lang: 'en' } }] });
      return;
    }
    job.answer = { text: `picked ${job.pendingAnswer}`, lang: 'en' };
  });
  const v = chief.submit({ text: 'choose' });
  await chief.jobs.get(v.id).done;
  const q = chief.get(v.id);
  assert.equal(q.status, 'needs_input');
  assert.equal(q.question.choices[0].text, 'Option A');
  assert.throws(() => chief.answer(v.id, 'b'), (e) => e.key === 'chief.bad_choice');
  chief.answer(v.id, 'a');
  await chief.jobs.get(v.id).done;
  assert.equal(chief.get(v.id).answer.text, 'picked a');
  assert.equal(rounds, 2);
  assert.throws(() => chief.answer(v.id, 'a'), (e) => e.key === 'chief.no_question');
});

test('chief: notifications are rendered and listed after an id', () => {
  const chief = chiefWith(async () => {});
  chief.notify({ module: 'demo', message: { key: 'chief.empty_request' } });
  chief.notify({ module: 'demo', message: { text: 'Hello', lang: 'en' } });
  assert.equal(chief.notifications().length, 2);
  const after = chief.notifications({ after: 1 });
  assert.equal(after.length, 1);
  assert.equal(after[0].text, 'Hello');
});

test('app: a fresh request answers through the model in the user language', async () => {
  const home = ensureHome(tmp());
  const fake = new FakeModel([{ when: /hello/, reply: '안녕하세요' }]);
  const app = await createApp({ home, env: {}, fake });
  app.settings.set('core.model.provider', 'fake');
  app.settings.set('core.language', 'ko');
  const v = app.chief.submit({ text: 'hello' });
  await app.chief.jobs.get(v.id).done;
  const done = app.chief.get(v.id);
  assert.equal(done.status, 'done');
  assert.equal(done.answer.text, '안녕하세요');
  assert.ok(fake.calls.some((c) => /Korean/.test(c.system)));
  // Every declared capability of a module with code is runnable (no hand-kept list).
  const withCode = [...app.host.instances.keys()];
  assert.equal(app.host.runnable().length, [...app.registry.capabilities.values()].filter((c) => withCode.includes(c.module)).length);
});
