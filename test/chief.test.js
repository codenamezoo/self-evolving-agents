import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRegistry } from '../src/core/declaration.js';
import { Ledger } from '../src/core/ledger.js';
import { Exit, loadCatalogs } from '../src/core/exit.js';
import { ModuleHost } from '../src/core/modules.js';
import { Queue } from '../src/core/queue.js';
import { FakeModel } from '../src/core/model/fake.js';
import { Chief } from '../src/chief/chief.js';
import { createRunner } from '../src/chief/runner.js';
import { checkPlan, checkFill, renderMenu, describeSpec } from '../src/chief/plan.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r6chief-'));

const DECL = {
  name: 'demo',
  summary: 'demo',
  slots: [],
  knobs: [],
  capabilities: [
    {
      name: 'demo.find',
      summary: 'Find notes about a topic.',
      input: { type: 'object', fields: { topic: { type: 'string', required: true, min: 1 } } },
      output: { type: 'object', fields: { notes: { type: 'array', of: { type: 'string' }, required: true } } },
    },
    {
      name: 'demo.schedule',
      summary: 'Put a title on the calendar.',
      input: { type: 'object', fields: { title: { type: 'string', required: true, min: 1 }, start: { type: 'string', required: true } } },
      output: { type: 'object', fields: { id: { type: 'string', required: true } } },
    },
    {
      name: 'demo.ask',
      summary: 'Needs the user to pick.',
      input: { type: 'object', fields: {} },
      output: { type: 'object', fields: { picked: { type: 'string', required: true } } },
    },
  ],
};

function setup(rules, { run } = {}) {
  const home = tmp();
  const ledger = new Ledger(path.join(home, 'ledger'));
  const exit = new Exit({ catalogs: loadCatalogs(), language: () => 'ko' });
  const registry = buildRegistry([DECL]);
  const calls = [];
  const host = new ModuleHost({
    registry,
    creators: new Map([
      ['demo', () => ({
        run: run || (async (cap, input) => {
          calls.push({ cap, input });
          if (cap === 'demo.find') return { status: 'done', output: { notes: ['dentist on 12-15'] }, evidence: [{ kind: 'record', ref: 'r1', quote: 'dentist on 12-15' }] };
          if (cap === 'demo.schedule') return { status: 'done', output: { id: 'e1' } };
          return { status: 'failed', error: { key: 'search.not_chosen' } };
        }),
      })],
    ]),
    contextFor: () => ({}),
  });
  const model = new FakeModel(rules);
  // Same defaults as ModelSlot.generate (system defaults to '').
  const slot = { generate: ({ system = '', ...rest }) => model.generate({ system, ...rest }) };
  const chief = new Chief({ exit, ledger, queue: new Queue() });
  chief.host = host;
  chief.runner = createRunner({ model: slot, host, ledger, language: () => 'ko', today: () => '2026-12-07', say: (m) => exit.message(m).text });
  return { chief, model, calls, ledger };
}

async function finish(chief, text) {
  const v = chief.submit({ text });
  await chief.jobs.get(v.id).done;
  return chief.get(v.id);
}

test('plan check: unknown capability, duplicate ids, backwards after, bad input, fences', () => {
  const caps = DECL.capabilities;
  assert.deepEqual(checkPlan('```json\n{"steps":[]}\n```', caps), { steps: [] });
  assert.match(checkPlan('nope', caps).errors[0], /JSON/);
  assert.match(checkPlan('{"plan":[]}', caps).errors[0], /steps/);
  const e = checkPlan(JSON.stringify({ steps: [
    { id: 1, capability: 'demo.find', input: { topic: 'x' }, after: [2] },
    { id: 2, capability: 'demo.nothing', input: {} },
    { id: 2, capability: 'demo.find', input: { subject: 'x' } },
  ] }), caps).errors.join('\n');
  assert.match(e, /after 2 is not an earlier step/);
  assert.match(e, /unknown capability "demo.nothing"/);
  assert.match(e, /id 2 used twice/);
  assert.match(e, /subject is not a known field/);
  const ok = checkPlan(JSON.stringify({ steps: [
    { id: 1, capability: 'demo.find', input: { topic: 'dentist' } },
    { id: 2, capability: 'demo.schedule', input: {}, after: [1] },
  ] }), caps);
  assert.equal(ok.steps.length, 2);
  assert.deepEqual(checkFill('{"title":"t"}', caps[1]).errors, ['input.start is missing']);
});

test('menu is drawn from the declarations', () => {
  const m = renderMenu(DECL.capabilities);
  assert.match(m, /demo\.find: Find notes about a topic\./);
  assert.match(m, /topic: string \(required\)/);
  assert.match(describeSpec({ type: 'object', fields: { k: { type: 'array', of: { type: 'string', enum: ['a', 'b'] } } } }), /array of string \(a\|b\)/);
});

test('two steps: the dependent input is filled from the earlier result, then one answer with sources', async () => {
  const { chief, model, calls } = setup([
    { when: 'Capabilities:', reply: JSON.stringify({ steps: [{ id: 1, capability: 'demo.find', input: { topic: 'dentist' } }, { id: 2, capability: 'demo.schedule', input: {}, after: [1] }] }) },
    { when: 'Now call demo.schedule', reply: JSON.stringify({ title: 'dentist', start: '2026-12-15T15:00' }) },
    { when: 'Step results:', reply: '치과 일정을 12월 15일 15시에 잡았습니다 [1].' },
  ]);
  const v = await finish(chief, '치과 일정 잡아줘');
  assert.equal(v.status, 'done', JSON.stringify(v.error));
  assert.equal(v.answer.text, '치과 일정을 12월 15일 15시에 잡았습니다 [1].');
  assert.deepEqual(calls.map((c) => c.cap), ['demo.find', 'demo.schedule']);
  assert.equal(calls[1].input.start, '2026-12-15T15:00');
  assert.deepEqual(v.steps.map((s) => s.status), ['done', 'done']);
  assert.equal(v.evidence[0].ref, 'r1');
  const synth = model.calls.find((c) => c.prompt.includes('Step results:'));
  assert.match(synth.system, /Korean/);
  assert.match(synth.prompt, /dentist on 12-15/);
  assert.equal(model.calls.find((c) => c.prompt.includes('Capabilities:')).json, true);
});

test('a rejected plan is retried once with its errors; twice rejected -> direct answer and a ledger note', async () => {
  let n = 0;
  const { chief, model } = setup([
    { when: (r) => r.prompt.includes('Capabilities:') && !r.prompt.includes('rejected'), reply: () => { n++; return '{"steps":[{"id":1,"capability":"demo.fly","input":{}}]}'; } },
    { when: (r) => r.prompt.includes('was rejected'), reply: () => { n++; return 'not json'; } },
    { when: (r) => r.system && r.system.includes('cannot see'), reply: '도구 없이 답합니다.' },
  ]);
  const v = await finish(chief, '날아줘');
  assert.equal(n, 2);
  assert.equal(v.answer.text, '도구 없이 답합니다.');
  assert.match(model.calls[1].prompt, /unknown capability "demo.fly"/);
  const { ledger } = { ledger: chief.ledger };
  assert.equal([...ledger.entries({ kind: 'chief.plan_failed' })].length, 1);
});

test('no steps needed -> direct answer', async () => {
  const { chief, calls } = setup([
    { when: 'Capabilities:', reply: '{"steps":[]}' },
    { when: (r) => r.system && r.system.includes('cannot see'), reply: '안녕하세요' },
  ]);
  const v = await finish(chief, '안녕');
  assert.equal(v.answer.text, '안녕하세요');
  assert.equal(calls.length, 0);
});

test('a failed step skips what depends on it, and its problem reaches the answer in the user language', async () => {
  const { chief, model, calls } = setup(
    [
      { when: 'Capabilities:', reply: JSON.stringify({ steps: [{ id: 1, capability: 'demo.find', input: { topic: 'x' } }, { id: 2, capability: 'demo.schedule', input: {}, after: [1] }] }) },
      { when: 'Step results:', reply: '찾지 못했습니다.' },
    ],
    { run: async (cap) => { calls.push(cap); return { status: 'failed', error: { key: 'search.not_chosen' } }; } },
  );
  const v = await finish(chief, 'x');
  assert.deepEqual(v.steps.map((s) => s.status), ['failed', 'skipped']);
  const synth = model.calls.find((c) => c.prompt.includes('Step results:'));
  assert.match(synth.prompt, /설정에서 검색 제공자를 고르세요/);
  assert.equal(model.calls.some((c) => c.prompt.includes('Now call')), false);
});

test('needs_input stops the job; the answer re-plans with it', async () => {
  let asked = 0;
  const { chief, model } = setup(
    [
      { when: (r) => r.prompt.includes('Capabilities:') && !r.prompt.includes('The user answered'), reply: '{"steps":[{"id":1,"capability":"demo.ask","input":{}}]}' },
      { when: (r) => r.prompt.includes('The user answered: b'), reply: '{"steps":[]}' },
      { when: (r) => r.system && r.system.includes('cannot see'), reply: 'b 로 했습니다.' },
    ],
    { run: async () => { asked++; return { status: 'needs_input', question: { message: { key: 'chief.bad_choice' }, choices: [{ value: 'a', message: { text: 'A', lang: 'ko' } }, { value: 'b', message: { text: 'B', lang: 'ko' } }] } }; } },
  );
  const v = chief.submit({ text: '골라' });
  await chief.jobs.get(v.id).done;
  const q = chief.get(v.id);
  assert.equal(q.status, 'needs_input');
  assert.deepEqual(q.question.choices.map((c) => c.value), ['a', 'b']);
  chief.answer(v.id, 'b');
  await chief.jobs.get(v.id).done;
  const done = chief.get(v.id);
  assert.equal(done.status, 'done');
  assert.equal(done.answer.text, 'b 로 했습니다.');
  assert.equal(asked, 1);
  assert.match(model.calls.find((c) => c.prompt.includes('The user answered')).prompt, /Earlier the system asked: 고를 수 있는 답이 아닙니다/);
});

test('a filled input that breaks the spec is retried, and skipped if it stays broken', async () => {
  let fills = 0;
  const { chief, calls, model } = setup([
    { when: 'Capabilities:', reply: JSON.stringify({ steps: [{ id: 1, capability: 'demo.find', input: { topic: 'x' } }, { id: 2, capability: 'demo.schedule', input: {}, after: [1] }] }) },
    { when: 'Now call demo.schedule', reply: () => { fills++; return JSON.stringify({ title: 'x' }); } },
    { when: 'Step results:', reply: '일정은 못 잡았습니다.' },
  ]);
  const v = await finish(chief, 'x');
  assert.equal(fills, 2);
  assert.deepEqual(v.steps.map((s) => s.status), ['done', 'skipped']);
  assert.deepEqual(calls.map((c) => c.cap), ['demo.find']);
  assert.match(model.calls.filter((c) => c.prompt.includes('Now call'))[1].prompt, /input\.start is missing/);
});

test('an error message that cannot be rendered is caught when stored; the job list keeps working', async () => {
  const exit = new Exit({ catalogs: loadCatalogs(), language: () => 'ko' });
  const ledger = new Ledger(path.join(tmp(), 'ledger'));
  const chief = new Chief({ exit, ledger, queue: new Queue(), runner: async () => { throw Object.assign(new Error('x'), { key: 'model.failed', params: {} }); } });
  const v = chief.submit({ text: '안녕' });
  await chief.jobs.get(v.id).done;
  const list = chief.list();
  assert.equal(list[0].status, 'failed');
  assert.match(list[0].error.text, /model\.failed/);
  assert.match(list[0].error.text, /needs \{reason\}/);
});

test('a plan with words around its JSON still reads (D-966)', async () => {
  const { parseJson } = await import('../src/chief/plan.js');
  assert.deepEqual(parseJson('Here is the plan:\n{"steps":[]}\nDone.'), { steps: [] });
  assert.deepEqual(parseJson('```json\n{"steps":[]}\n```'), { steps: [] });
  assert.throws(() => parseJson('no json here'));
});

test('a step filled from web pages is marked as such, also through a step in between; others are not', async () => {
  const seen = [];
  const { chief } = setup([
    { when: 'Capabilities:', reply: JSON.stringify({ steps: [
      { id: 1, capability: 'demo.find', input: { topic: 'a' } },
      { id: 2, capability: 'demo.find', input: {}, after: [1] },
      { id: 3, capability: 'demo.schedule', input: {}, after: [2] },
      { id: 4, capability: 'demo.schedule', input: { title: 't', start: 's' } },
    ] }) },
    { when: 'Now call demo.find', reply: '{"topic":"b"}' },
    { when: 'Now call demo.schedule', reply: '{"title":"t","start":"s"}' },
    { when: 'Step results:', reply: 'ok' },
  ], { run: async (cap, input, job) => {
    seen.push([cap, job.fromWeb === true, job.origin]);
    return cap === 'demo.find' ? { status: 'done', output: { notes: [] } } : { status: 'done', output: { id: 'e' } };
  } });
  chief.host.readsWeb = (cap) => cap === 'demo.find' && seen.length === 0; // the first step reads the web
  const v = await finish(chief, 'x');
  assert.equal(v.status, 'done', JSON.stringify(v.error));
  assert.deepEqual(seen, [['demo.find', false, 'user'], ['demo.find', true, 'user'], ['demo.schedule', true, 'user'], ['demo.schedule', false, 'user']]);
});

test('the modules that search the web are known by their declaration', async () => {
  const { app } = await import('./scenario_harness.js').then((h) => h.startApp({ rules: [] }));
  try {
    assert.equal(app.host.readsWeb('research.web'), true);
    assert.equal(app.host.readsWeb('memory.know'), false);
    assert.equal(app.host.readsWeb('no.such'), false);
  } finally {
    await app.server?.close?.();
  }
});
