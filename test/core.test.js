import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check } from '../src/core/schema.js';
import { buildRegistry } from '../src/core/declaration.js';
import { Settings, ensureHome } from '../src/core/home.js';
import { Ledger } from '../src/core/ledger.js';
import { Exit, loadCatalogs, placeholders, LANGUAGES } from '../src/core/exit.js';
import { ModelSlot, BudgetError } from '../src/core/model/slot.js';
import { FakeModel } from '../src/core/model/fake.js';
import { GeminiModel } from '../src/core/model/gemini.js';
import { Queue } from '../src/core/queue.js';
import { declaration as coreDecl } from '../src/modules/core/module.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r6core-'));

const CORE_LISTS = {
  'model.providers': ['', 'fake', 'gemini', 'openai', 'anthropic'],
  'search.providers': ['', 'fake', 'free'],
};

// ---------- schema ----------
test('schema rejects unknown and missing fields', () => {
  const spec = { type: 'object', fields: { a: { type: 'string', required: true }, b: { type: 'integer' } } };
  assert.deepEqual(check({ a: 'x', b: 1 }, spec), []);
  assert.ok(check({ b: 1 }, spec).some((e) => e.includes('missing')));
  assert.ok(check({ a: 'x', c: 1 }, spec).some((e) => e.includes('not a known field')));
  assert.ok(check({ a: 'x', b: 1.5 }, spec).some((e) => e.includes('integer')));
});

test('schema checks enum, bounds, arrays and maps', () => {
  assert.ok(check('z', { type: 'string', enum: ['a'] }).length);
  assert.ok(check(5, { type: 'integer', max: 4 }).length);
  assert.ok(check([1, 'x'], { type: 'array', of: { type: 'integer' } }).length);
  assert.ok(check({ k: 'x' }, { type: 'map', of: { type: 'integer' } }).length);
  assert.deepEqual(check({ k: 1 }, { type: 'map', of: { type: 'integer' } }), []);
});

// ---------- declaration ----------
const mini = (over = {}) => ({ name: 'demo', summary: 'demo module', capabilities: [], knobs: [], slots: [], ...over });

test('registry accepts the core declaration', () => {
  const r = buildRegistry([coreDecl], CORE_LISTS);
  assert.equal(r.knobs.get('core.language').default, 'en');
  assert.equal(r.knobs.get('core.model.provider').default, '');
  assert.deepEqual(r.knobs.get('core.model.provider').enum, CORE_LISTS['model.providers']);
});

test('registry rejects unknown fields, bad prefixes, duplicates and bad defaults', () => {
  assert.throws(() => buildRegistry([mini({ extra: 1 })]), /not a known field/);
  const cap = { name: 'other.x', summary: 's', input: {}, output: {} };
  assert.throws(() => buildRegistry([mini({ capabilities: [cap] })]), /must start with/);
  const c2 = { name: 'demo.x', summary: 's', input: {}, output: {} };
  assert.throws(() => buildRegistry([mini({ capabilities: [c2, c2] })]), /declared twice/);
  const knob = { key: 'demo.n', type: 'integer', default: 'x', label: { en: 'N', ko: 'N' } };
  assert.throws(() => buildRegistry([mini({ knobs: [knob] })]), /default invalid/);
  const noKo = { key: 'demo.n', type: 'integer', default: 1, label: { en: 'N' } };
  assert.throws(() => buildRegistry([mini({ knobs: [noKo] })]), /missing/);
  assert.throws(() => buildRegistry([mini(), mini()]), /declared twice/);
});

// ---------- settings ----------
test('settings: defaults, set, persist, reject unknown and bad values, notify', () => {
  const home = ensureHome(tmp());
  const { knobs } = buildRegistry([coreDecl], CORE_LISTS);
  const s = new Settings(home, knobs);
  assert.equal(s.get('core.language'), 'en');
  let seen = null;
  s.onChange((k, v) => (seen = [k, v]));
  s.set('core.language', 'ko');
  assert.deepEqual(seen, ['core.language', 'ko']);
  assert.equal(new Settings(home, knobs).get('core.language'), 'ko');
  assert.throws(() => s.set('core.language', 'fr'));
  assert.throws(() => s.set('core.nope', 1), /unknown setting/);
  assert.equal(s.set('core.port', 5000).restart, true);
});

test('settings: a stale or bad value on disk is dropped, not fatal', () => {
  const home = ensureHome(tmp());
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.language': 'xx', 'old.key': 1 }));
  const s = new Settings(home, buildRegistry([coreDecl], CORE_LISTS).knobs);
  assert.equal(s.get('core.language'), 'en');
});

// ---------- ledger ----------
test('ledger appends, reads by kind, ids are unique, file only grows', () => {
  const dir = tmp();
  const l = new Ledger(dir);
  const a = l.append('x', { n: 1 });
  const b = l.append('y', { n: 2 });
  assert.notEqual(a.id, b.id);
  assert.deepEqual([...l.entries({ kind: 'x' })].map((e) => e.n), [1]);
  const file = l.fileFor(a.ts);
  const size1 = fs.statSync(file).size;
  l.append('x', { n: 3 });
  assert.ok(fs.statSync(file).size > size1);
  assert.equal(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length, 3);
});

test('ledger refuses to let data overwrite id, ts or kind; has no update api', () => {
  const l = new Ledger(tmp());
  assert.throws(() => l.append('x', { id: 'forged' }));
  assert.throws(() => l.append('x', { kind: 'y' }));
  assert.equal(typeof l.update, 'undefined');
  assert.equal(typeof l.delete, 'undefined');
});

test('ledger skips a torn last line', () => {
  const l = new Ledger(tmp());
  const e = l.append('x', {});
  fs.appendFileSync(l.fileFor(e.ts), '{"broken');
  assert.equal([...l.entries()].length, 1);
});

// ---------- i18n + exit ----------
test('catalogs: same keys and same placeholders in every language', () => {
  const c = loadCatalogs();
  const keys = LANGUAGES.map((l) => Object.keys(c[l]).sort());
  for (const k of keys.slice(1)) assert.deepEqual(k, keys[0]);
  for (const key of keys[0]) {
    const ph = LANGUAGES.map((l) => placeholders(c[l][key]).join(','));
    assert.ok(ph.every((p) => p === ph[0]), `placeholders differ for ${key}`);
  }
});

test('exit: language switch applies at once; test marker; missing params throw', () => {
  let lang = 'en';
  const e = new Exit({ catalogs: loadCatalogs(), language: () => lang });
  assert.equal(e.t('honest.unknown'), "I don't know.");
  lang = 'ko';
  assert.equal(e.t('honest.unknown'), '모르겠습니다.');
  assert.throws(() => e.t('budget.exceeded', {}), /needs/);
  assert.throws(() => e.t('no.such.key'), /missing message/);
  const t = new Exit({ catalogs: loadCatalogs(), language: () => 'ko', test: true });
  assert.ok(t.message({ key: 'honest.unknown' }).text.startsWith('[시험]'));
});

test('exit: model text in another language is flagged, never passed off', () => {
  const e = new Exit({ catalogs: loadCatalogs(), language: () => 'ko' });
  assert.equal(e.message({ text: 'hello', lang: 'en' }).needsTranslation, true);
  assert.equal(e.message({ text: '안녕', lang: 'ko' }).needsTranslation, false);
  assert.throws(() => e.message({ text: 'hello' }), /language/);
});

// ---------- model slot ----------
function slot({ daily = 1000, background = 100, rules = [] } = {}) {
  const ledger = new Ledger(tmp());
  const fake = new FakeModel(rules);
  const s = new ModelSlot({ provider: fake, ledger, limits: () => ({ daily, background }) });
  return { s, ledger, fake };
}

test('fake model is deterministic and rule-driven', async () => {
  const { s } = slot({ rules: [{ when: 'capital', reply: 'Paris' }] });
  const a = await s.generate({ prompt: 'capital of France?', origin: 'user' });
  const b = await s.generate({ prompt: 'capital of France?', origin: 'user' });
  assert.equal(a.text, 'Paris');
  assert.deepEqual(a, b);
  assert.match((await s.generate({ prompt: 'other', origin: 'user' })).text, /^FAKE: other/);
});

test('every call is counted in the ledger', async () => {
  const { s, ledger } = slot();
  await s.generate({ prompt: 'x'.repeat(40), origin: 'user' });
  const u = [...ledger.entries({ kind: 'model.usage' })];
  assert.equal(u.length, 1);
  assert.equal(u[0].origin, 'user');
  assert.ok(u[0].input >= 10);
});

test('daily budget stops calls before they are made (counting this call\'s estimate)', async () => {
  const { s, fake } = slot({ daily: 50 });
  await s.generate({ prompt: 'x'.repeat(80), origin: 'user' }); // 20 in + 12 out = 32 used
  assert.ok(s.usedToday().all < 50); // under the limit on its own; only used + estimate (52) is over
  await assert.rejects(s.generate({ prompt: 'x'.repeat(80), origin: 'user' }), BudgetError);
  assert.equal(fake.calls.length, 1);
});

test('background has its own smaller budget; user work is not blocked by it', async () => {
  const { s } = slot({ daily: 1000, background: 30 });
  await s.generate({ prompt: 'x'.repeat(80), origin: 'background' });
  await assert.rejects(s.generate({ prompt: 'x'.repeat(80), origin: 'background' }), (e) => e.key === 'budget.background_exceeded');
  await s.generate({ prompt: 'x'.repeat(80), origin: 'user' });
});

test('origin is required', async () => {
  const { s } = slot();
  await assert.rejects(s.generate({ prompt: 'x' }), /origin/);
});

test('daily budget uses local calendar day from offset, not UTC date', async () => {
  // Fixed instant: 2025-12-06T20:00Z is Dec 6 UTC but Dec 7 05:00 in UTC+9.
  // Yesterday local (Dec 6) must not count; earlier the same local day must count.
  let ledgerNow = new Date('2025-12-06T02:00:00.000Z');
  const ledger = new Ledger(tmp(), { now: () => ledgerNow });
  const fake = new FakeModel();
  const clock = {
    now: () => new Date('2025-12-06T20:00:00.000Z'),
    offsetMinutes: () => 540,
  };
  const s = new ModelSlot({
    provider: fake,
    ledger,
    limits: () => ({ daily: 10000, background: 1000 }),
    clock,
  });

  // Local Dec 6 11:00 (yesterday relative to clock) — must not count.
  ledgerNow = new Date('2025-12-06T02:00:00.000Z');
  const yesterday = await s.generate({ prompt: 'y'.repeat(40), origin: 'user' });
  // Local Dec 7 01:00 (earlier same local day) — must count.
  ledgerNow = new Date('2025-12-06T16:00:00.000Z');
  const earlierToday = await s.generate({ prompt: 't'.repeat(40), origin: 'user' });

  const used = s.usedToday().all;
  const todayTokens = earlierToday.usage.input + earlierToday.usage.output;
  const yesterdayTokens = yesterday.usage.input + yesterday.usage.output;
  assert.equal(used, todayTokens);
  assert.ok(yesterdayTokens > 0);
  assert.notEqual(used, todayTokens + yesterdayTokens);
});

test('local-day budget still reads previous UTC month near month boundary', async () => {
  // Local Apr 1 05:00 UTC+9 == Mar 31 20:00Z; usage just after local midnight is Mar 31 UTC.
  let ledgerNow = new Date('2025-03-31T16:00:00.000Z');
  const ledger = new Ledger(tmp(), { now: () => ledgerNow });
  const fake = new FakeModel();
  const clock = {
    now: () => new Date('2025-03-31T20:00:00.000Z'),
    offsetMinutes: () => 540,
  };
  const s = new ModelSlot({
    provider: fake,
    ledger,
    limits: () => ({ daily: 10000, background: 1000 }),
    clock,
  });
  const out = await s.generate({ prompt: 'm'.repeat(40), origin: 'user' });
  assert.equal(s.usedToday().all, out.usage.input + out.usage.output);
});

test('gemini adapter: request shape, usage, errors, no key', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'hi' }] } }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2 } }) };
  };
  const g = new GeminiModel({ name: 'm-1', apiKey: 'k', fetchImpl });
  const out = await g.generate({ system: 'sys', prompt: 'p', json: true });
  assert.equal(out.text, 'hi');
  assert.deepEqual(out.usage, { input: 7, output: 2 });
  assert.match(seen.url, /models\/m-1:generateContent$/);
  assert.equal(seen.init.headers['x-goog-api-key'], 'k');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(body.systemInstruction.parts[0].text, 'sys');
  await assert.rejects(new GeminiModel({ name: 'm', apiKey: '' }).generate({ prompt: 'p' }), (e) => e.key === 'model.no_key');
  const bad = new GeminiModel({ name: 'm', apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 402 }) });
  await assert.rejects(bad.generate({ prompt: 'p' }), (e) => e.status === 402 && e.key === 'model.failed');
});

// ---------- queue ----------
test('queue runs one at a time per lane by default, lanes run side by side', async () => {
  const q = new Queue({ wide: 2 });
  const order = [];
  const job = (name, ms) => () => new Promise((r) => setTimeout(() => (order.push(name), r(name)), ms));
  const a = q.push('lane', job('a', 20));
  const b = q.push('lane', job('b', 1));
  const c = q.push('other', job('c', 5));
  assert.deepEqual(await Promise.all([a, b, c]), ['a', 'b', 'c']);
  assert.deepEqual(order, ['c', 'a', 'b']);
  let running = 0;
  let peak = 0;
  const w = () => new Promise((r) => { running++; peak = Math.max(peak, running); setTimeout(() => { running--; r(); }, 5); });
  await Promise.all([q.push('wide', w), q.push('wide', w), q.push('wide', w)]);
  assert.equal(peak, 2);
});

test('queue: a failing job rejects its own promise and does not stop the lane', async () => {
  const q = new Queue();
  const bad = q.push('l', () => { throw new Error('boom'); });
  const good = q.push('l', () => 'ok');
  await assert.rejects(bad, /boom/);
  assert.equal(await good, 'ok');
});

test('a failing provider always surfaces as model.failed with a reason (personal providers too)', async () => {
  const ledger = new Ledger(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r6slot-')), 'ledger'));
  const limits = () => ({ daily: 10000, background: 1000 });
  const keyedNoReason = new ModelSlot({ provider: { generate: async () => { throw Object.assign(new Error('Not logged in'), { key: 'model.failed' }); } }, ledger, limits });
  await assert.rejects(keyedNoReason.generate({ prompt: 'x', origin: 'user' }), (e) => e.key === 'model.failed' && e.params.reason === 'Not logged in');
  const plain = new ModelSlot({ provider: { generate: async () => { throw new Error('spawn ENOENT'); } }, ledger, limits });
  await assert.rejects(plain.generate({ prompt: 'x', origin: 'user' }), (e) => e.key === 'model.failed' && e.params.reason === 'spawn ENOENT');
  const exit = new Exit({ catalogs: loadCatalogs(), language: () => 'ko' });
  assert.match(exit.t('model.failed', { reason: 'Not logged in' }), /Not logged in/);
});

test('schema: inherited names (constructor, toString, __proto__) are not known fields', async () => {
  const { check } = await import('../src/core/schema.js');
  const spec = { type: 'object', fields: { a: { type: 'string' } } };
  for (const k of ['constructor', 'toString', 'hasOwnProperty']) {
    assert.match(check({ [k]: 'x' }, spec).join(' '), /not a known field/, k);
  }
  assert.match(check(JSON.parse('{"__proto__": {"x": 1}}'), spec).join(' '), /not a known field/);
});
