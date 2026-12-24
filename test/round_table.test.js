// The round table (D-967): every request keeps its minutes — who did what, when — and the window
// shows the chief and the running modules around a table (the original's heptagon and progress table).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunner, TRACE_MAX } from '../src/chief/runner.js';
import { FakeModel } from '../src/core/model/fake.js';
import { planRule, synthRule, startApp } from './scenario_harness.js';

const spec = { type: 'object', fields: { q: { type: 'string' } } };
const caps = [
  { name: 'alpha.find', module: 'alpha', summary: 'find', input: spec },
  { name: 'beta.write', module: 'beta', summary: 'write', input: spec },
];

function stubHost({ onCall, briefs = [] } = {}) {
  return {
    runnable: () => caps,
    briefList: async () => briefs,
    call: async (capability, input, job) => (onCall ? onCall(capability, input, job) : { status: 'done', output: { ok: true } }),
  };
}

function runner(model, host) {
  return createRunner({ model, host, language: () => 'en', today: () => '2026-12-11', ledger: { append: () => {} }, say: (m) => String(m && m.key) });
}

const job = (text) => ({ id: 'j1', text, origin: 'user', steps: [], evidence: [] });

test('the minutes: council, who spoke, the plan with who does each step, each step, the answer', async () => {
  const model = new FakeModel([
    planRule('two things', [
      { id: 1, capability: 'alpha.find', input: { q: 'x' } },
      { id: 2, capability: 'beta.write', input: { q: 'y' } },
    ]),
    synthRule('two things', '{"answer":"done both"}'),
  ]);
  const j = job('do two things');
  await runner(model, stubHost({ briefs: [{ module: 'alpha', text: 'alpha holds 3 notes' }] }))(j, {});
  assert.deepEqual(
    j.trace.map((e) => `${e.who}:${e.what}`),
    ['chief:gather', 'alpha:brief', 'chief:plan', 'chief:planned', 'alpha:step', 'alpha:step_end', 'beta:step', 'beta:step_end', 'chief:answer'],
  );
  assert.equal(j.trace[1].chars, 'alpha holds 3 notes'.length);
  assert.deepEqual(j.trace[3].steps, [{ who: 'alpha', capability: 'alpha.find' }, { who: 'beta', capability: 'beta.write' }]);
  assert.equal(j.trace[5].status, 'done');
  assert.ok(j.trace.every((e) => Number.isFinite(e.at)));
  assert.equal(j.brief, 'alpha holds 3 notes', 'what the modules said still reaches the plan');
  // names and counts only: no request, brief or answer text in the minutes
  const flat = JSON.stringify(j.trace);
  assert.doesNotMatch(flat, /two things|holds 3 notes|done both/);
});

test('the whole plan is on the job before the first step runs', async () => {
  const seen = [];
  const model = new FakeModel([
    planRule('plan first', [
      { id: 1, capability: 'alpha.find', input: { q: 'x' } },
      { id: 2, capability: 'beta.write', input: { q: 'y' } },
    ]),
    synthRule('plan first', 'ok'),
  ]);
  const j = job('plan first');
  await runner(model, stubHost({ onCall: (cap, input, jj) => (seen.push(jj.steps.map((s) => `${s.capability}:${s.status}`)), { status: 'done', output: {} }) }))(j, {});
  assert.deepEqual(seen[0], ['alpha.find:running', 'beta.write:waiting']);
  assert.deepEqual(seen[1], ['alpha.find:done', 'beta.write:running']);
});

test('a step that cannot run, a question, and no plan are all in the minutes', async () => {
  const model = new FakeModel([
    planRule('blocked', [
      { id: 1, capability: 'alpha.find', input: { q: 'x' } },
      { id: 2, capability: 'beta.write', input: {}, after: [1] },
    ]),
    synthRule('blocked', 'ok'),
    planRule('ask me', [{ id: 1, capability: 'alpha.find', input: { q: 'x' } }]),
    { when: (req) => req.json && req.prompt.includes('no plan'), reply: 'not json at all' },
    { when: (req) => !req.json && req.prompt.includes('no plan'), reply: 'plain' },
  ]);
  const failing = stubHost({ onCall: () => ({ status: 'failed', error: { key: 'x' } }) });
  const a = job('blocked');
  await runner(model, failing)(a, {});
  const ends = a.trace.filter((e) => e.what === 'step_end').map((e) => `${e.who}:${e.status}`);
  assert.deepEqual(ends, ['alpha:failed', 'beta:skipped']);

  const asked = [];
  const asking = stubHost({ onCall: () => ({ status: 'needs_input', question: { message: { key: 'q' }, choices: [] } }) });
  const b = job('ask me');
  await runner(model, asking)(b, { ask: (jj, q) => asked.push(q) });
  assert.deepEqual(b.trace.slice(-2).map((e) => `${e.who}:${e.what}`), ['alpha:step_end', 'alpha:ask']);
  assert.equal(asked.length, 1);

  const c = job('no plan');
  await runner(model, stubHost())(c, {});
  assert.deepEqual(c.trace.slice(-2).map((e) => `${e.who}:${e.what}`), ['chief:plan_failed', 'chief:answer']);
});

test('the minutes stop growing at their limit', async () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ id: i + 1, capability: 'alpha.find', input: { q: String(i) } }));
  const model = new FakeModel([planRule('many', many), synthRule('many', 'ok')]);
  const j = job('many steps');
  await runner(model, stubHost())(j, {});
  assert.equal(j.trace.length, TRACE_MAX);
});

test('in the app: the job view carries the minutes and the table seats the running modules', async () => {
  const s = await startApp({
    rules: [planRule('keep this', [{ id: 1, capability: 'memory.save', input: { text: 'the cat is called Nabi' } }]), synthRule('keep this', 'Kept.')],
  });
  try {
    const done = await s.ask('keep this: the cat is called Nabi');
    assert.equal(done.status, 'done');
    const whats = done.trace.map((e) => `${e.who}:${e.what}`);
    assert.deepEqual(whats.slice(-3), ['memory:step', 'memory:step_end', 'chief:answer']);
    // the next request hears memory say what it holds
    const next = await s.ask('anything else');
    assert.ok(next.trace.some((e) => e.who === 'memory' && e.what === 'brief' && e.chars > 0));

    const table = await s.call('GET', '/api/table');
    assert.equal(table.status, 200);
    const names = table.body.seats.map((x) => x.name);
    const withCaps = [...new Set([...s.app.registry.capabilities.values()].map((c) => c.module))].sort();
    assert.deepEqual(names, withCaps, 'every module with a capability, and only those');
    assert.ok(!names.includes('window'));
    assert.ok(table.body.seats.every((x) => x.capabilities > 0));
    assert.deepEqual(table.body.busy, []);
  } finally {
    s.close();
  }
});

test('a change being drafted shows at the table as the repair seat at work', async () => {
  const s = await startApp({});
  try {
    s.app.repair.list = () => [
      { status: 'drafting', title: 'Make the text bigger' },
      { status: 'ready', title: 'Done already' },
      { status: 'gating', title: 'Weekly repeats' },
    ];
    const table = await s.call('GET', '/api/table');
    assert.deepEqual(table.body.busy, [
      { who: 'repair', what: 'drafting', title: 'Make the text bigger' },
      { who: 'repair', what: 'gating', title: 'Weekly repeats' },
    ]);
  } finally {
    s.close();
  }
});

test('a running module with no capability has no seat; seats count capabilities', async () => {
  const { ModuleHost } = await import('../src/core/modules.js');
  const fake = { runnable: () => [...caps, { name: 'alpha.more', module: 'alpha' }], instances: new Map([['alpha', {}], ['beta', {}], ['quiet', {}]]) };
  assert.deepEqual(ModuleHost.prototype.seats.call(fake), [{ name: 'alpha', capabilities: 2 }, { name: 'beta', capabilities: 1 }]);
});
