// The effect check after a change goes in (D-967 — the original's D-920 visible check, reduced):
// the drafter's visible request runs once in a copy of the home; not seen -> the change is reverted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { FakeModel } from '../src/core/model/fake.js';
import { git } from '../src/repair/gate.js';
import { probeEffect, visibleOk, visibleSpec } from '../src/repair/effect.js';
import { planRule, synthRule } from './scenario_harness.js';

const ID = ['-c', 'user.name=t', '-c', `user.email=${['t', 'example.invalid'].join('@')}`];

test('visible: a request and one of four closed checks, or none with a reason', () => {
  assert.deepEqual(visibleSpec({ none: 'only the look changes' }), { spec: { none: 'only the look changes' } });
  assert.deepEqual(visibleSpec({ request: 'delete all my notes', check: 'outcome_is', value: 'needs_input' }).spec, {
    request: 'delete all my notes',
    check: 'outcome_is',
    value: 'needs_input',
  });
  assert.ok(visibleSpec(undefined).error);
  assert.ok(visibleSpec({ request: 'x', check: 'judge_it', value: 'good' }).error, 'no open-ended judging');
  assert.ok(visibleSpec({ request: 'x', check: 'outcome_is', value: 'great' }).error);
  assert.ok(visibleSpec({ request: ' ', check: 'answer_has', value: 'a' }).error);
});

test('the four checks read the finished job', () => {
  const job = {
    status: 'done',
    answer: { text: 'Your Todo list: milk, eggs' },
    trace: [
      { what: 'planned', steps: [{ who: 'todo', capability: 'todo.list' }] },
      { who: 'todo', what: 'step_end', capability: 'todo.list', status: 'done' },
    ],
  };
  assert.equal(visibleOk({ check: 'answer_has', value: 'milk' }, job).ok, true);
  assert.equal(visibleOk({ check: 'answer_has', value: 'TODO LIST' }, job).ok, true, 'case does not matter');
  assert.equal(visibleOk({ check: 'answer_lacks', value: 'milk' }, job).ok, false);
  assert.equal(visibleOk({ check: 'answer_lacks', value: 'bread' }, job).ok, true);
  assert.equal(visibleOk({ check: 'outcome_is', value: 'done' }, job).ok, true);
  assert.equal(visibleOk({ check: 'outcome_is', value: 'needs_input' }, job).ok, false);
  assert.equal(visibleOk({ check: 'plan_has', value: 'todo.list' }, job).ok, true);
  assert.equal(visibleOk({ check: 'plan_has', value: 'todo' }, job).ok, true, 'a module name counts');
  assert.equal(visibleOk({ check: 'plan_has', value: 'memory.save' }, job).ok, false);
  // planned but broken: the step crashed or the request failed (D-967)
  const crashed = { status: 'failed', answer: null, trace: [job.trace[0], { who: 'todo', what: 'step_end', capability: 'todo.list', status: 'failed' }] };
  assert.equal(visibleOk({ check: 'plan_has', value: 'todo.list' }, crashed).ok, false);
  assert.match(visibleOk({ check: 'plan_has', value: 'todo.list' }, crashed).seen, /did not finish/);
  // the request finished, but this step did not work (the answer came from elsewhere)
  assert.equal(visibleOk({ check: 'plan_has', value: 'todo.list' }, { ...crashed, status: 'done', answer: { text: 'done anyway' } }).ok, false);
  const neverRan = { status: 'failed', answer: null, trace: [job.trace[0]] };
  assert.equal(visibleOk({ check: 'plan_has', value: 'todo' }, neverRan).ok, false);
  assert.equal(visibleOk({ check: 'plan_has', value: 'todo.list' }, { ...job, status: 'failed' }).ok, false);
  // an empty or failed answer lacks everything: that measures nothing
  assert.equal(visibleOk({ check: 'answer_lacks', value: 'milk' }, { status: 'failed', answer: null }).ok, false);
  assert.equal(visibleOk({ check: 'answer_has', value: 'x' }, null).ok, false);
});

test('the probe runs in a copy: the person\'s data, cards and settings stay as they were', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6eff-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake', 'repair.self_apply': true, 'core.push.telegram': true }));
  fs.mkdirSync(path.join(home, 'repair', 'cards'), { recursive: true });
  fs.writeFileSync(path.join(home, 'repair', 'cards', 'keep.json'), '{}');
  const rules = [
    planRule('keep this', [{ id: 1, capability: 'memory.save', input: { text: 'the cat is Nabi' } }]),
    synthRule('keep this', '{"answer":"Kept: the cat is Nabi."}'),
  ];
  let seenSettings = null;
  let copyHome = null;
  const make = async (o) => {
    copyHome = o.home;
    seenSettings = JSON.parse(fs.readFileSync(path.join(o.home, 'settings.json'), 'utf8'));
    assert.equal(fs.existsSync(path.join(o.home, 'repair')), false, 'cards are not copied');
    return createApp({ ...o, env: {}, fake: new FakeModel(rules) });
  };
  const r = await probeEffect({ home, spec: { request: 'keep this: the cat is Nabi', check: 'plan_has', value: 'memory.save' }, createApp: make, pollMs: 10 });
  assert.equal(r.ok, true, r.seen);
  assert.ok(r.usage.length > 0, 'what the check spent is handed back');
  assert.equal(seenSettings['repair.self_apply'], false);
  assert.equal(seenSettings['core.push.telegram'], false);
  const memory = path.join(home, 'data', 'memory');
  const kept = fs.existsSync(memory) ? fs.readdirSync(memory, { recursive: true }).join(' ') : '';
  assert.doesNotMatch(kept, /record|\.jsonl/, 'nothing was saved in the real home');
  assert.equal(fs.readFileSync(path.join(home, 'repair', 'cards', 'keep.json'), 'utf8'), '{}');
  assert.equal(fs.existsSync(copyHome), false, 'the copy is removed')
});

async function installWithChange() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r6effinst-'));
  fs.writeFileSync(path.join(dir, 'x.txt'), 'old\n');
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'core.autocrlf', 'false']);
  await git(dir, [...ID, 'add', '-A']);
  await git(dir, [...ID, 'commit', '-q', '--no-verify', '-m', 'base']);
  fs.writeFileSync(path.join(dir, 'x.txt'), 'new\n');
  await git(dir, [...ID, 'commit', '-q', '-a', '--no-verify', '-m', 'repair make it new']);
  const commit = (await git(dir, ['rev-parse', 'HEAD'])).trim();
  return { dir, commit };
}

async function appWithApplied(visible) {
  const { dir, commit } = await installWithChange();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6effhome-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake' }));
  const app = await createApp({ home, env: {}, fake: new FakeModel(), installDir: dir });
  const { card } = app.repair.propose({ request: 'make it new', origin: 'user' });
  app.repair.record(card.id, { status: 'applied', commit, appliedAt: new Date().toISOString(), visible });
  return { app, dir, id: card.id };
}

const spec = { request: 'is it new?', check: 'answer_has', value: 'new' };

test('seen -> kept, and the person is told; what the check spent counts as background work', async () => {
  const { app, dir, id } = await appWithApplied(spec);
  await app.checkEffects({ probe: async () => ({ ok: true, seen: 'answer has "new"', usage: [{ id: 'u', ts: 't', kind: 'model.usage', origin: 'user', model: 'fake', input: 10, output: 5 }] }) });
  const card = app.repair.get(id);
  assert.equal(card.status, 'applied');
  assert.equal(card.effect.ok, true);
  assert.equal(fs.readFileSync(path.join(dir, 'x.txt'), 'utf8'), 'new\n');
  assert.ok(app.chief.notifications().some((n) => n.module === 'repair'));
  const usage = [...app.ledger.entries({ kind: 'model.usage' })].filter((e) => e.scope === 'effect');
  assert.equal(usage.length, 1);
  assert.equal(usage[0].origin, 'background');
  // checked once: a second start does not run it again
  let again = 0;
  await app.checkEffects({ probe: async () => (again++, { ok: true, seen: '', usage: [] }) });
  assert.equal(again, 0);
});

test('not seen -> reverted in the install, the card says why, a restart is asked for', async () => {
  const { app, dir, id } = await appWithApplied(spec);
  await app.checkEffects({ probe: async () => ({ ok: false, seen: 'answer lacks "new"', usage: [] }) });
  const card = app.repair.get(id);
  assert.equal(card.status, 'reverted');
  assert.equal(card.effect.ok, false);
  assert.match(card.effect.seen, /lacks/);
  assert.equal(fs.readFileSync(path.join(dir, 'x.txt'), 'utf8'), 'old\n');
  assert.equal(app.chief.closing, true, 'restart asked for');
  assert.ok([...app.ledger.entries({ kind: 'repair.reverted' })].some((e) => e.by === 'effect_check'));
});

test('the check could not run -> kept, not reverted, and said so; no check given -> nothing runs', async () => {
  const a = await appWithApplied(spec);
  await a.app.checkEffects({ probe: async () => { throw new Error('model down'); } });
  assert.equal(a.app.repair.get(a.id).status, 'applied');
  assert.equal(a.app.repair.get(a.id).effect.ok, null);
  assert.equal(fs.readFileSync(path.join(a.dir, 'x.txt'), 'utf8'), 'new\n');

  for (const visible of [null, { none: 'only the look changes' }]) {
    const b = await appWithApplied(visible);
    let ran = 0;
    await b.app.checkEffects({ probe: async () => (ran++, { ok: false, seen: '', usage: [] }) });
    assert.equal(ran, 0);
    assert.equal(b.app.repair.get(b.id).status, 'applied');
  }
});

test('self-apply holds a passed card that gives no way to check it, for the person', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6effhold-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake', 'repair.self_apply': true }));
  const app = await createApp({ home, env: {}, fake: new FakeModel() });
  const { card } = app.repair.propose({ request: 'x', origin: 'user' });
  await app.repair.hooks.onReady({ ...card, status: 'ready', visible: null });
  assert.ok([...app.ledger.entries({ kind: 'repair.self_apply_held' })].some((e) => e.card === card.id));
  assert.equal(app.repair.get(card.id).status, 'waiting');
});
