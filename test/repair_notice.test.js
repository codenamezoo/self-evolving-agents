// Noticing: crashes are counted by code (no model); the same crash NOTICE_MIN times within
// NOTICE_DAYS makes one card with origin noticed, only when the person turned noticing on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/core/ledger.js';
import { Exit, loadCatalogs } from '../src/core/exit.js';
import { Queue } from '../src/core/queue.js';
import { Chief } from '../src/chief/chief.js';
import { createRepair, crashKey, NOTICE_MIN, NOTICE_DAYS } from '../src/repair/service.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r6notice-'));

test('the chief writes a crash line only for a crash, not for a keyed failure', async () => {
  const exit = new Exit({ catalogs: loadCatalogs(), language: () => 'en' });
  const ledger = new Ledger(path.join(tmp(), 'ledger'));
  let n = 0;
  const runner = async () => {
    n += 1;
    if (n === 1) throw new Error('Cannot read properties of undefined (reading "start")');
    throw Object.assign(new Error('over'), { key: 'budget.exceeded', params: { used: 1, limit: 1 } });
  };
  const chief = new Chief({ exit, ledger, queue: new Queue(), runner });
  await chief.jobs.get(chief.submit({ text: 'a' }).id).done;
  await chief.jobs.get(chief.submit({ text: 'b' }).id).done;
  const crashes = [...ledger.entries({ kind: 'chief.crash' })];
  assert.equal(crashes.length, 1);
  assert.match(crashes[0].reason, /reading "start"/);
});

test('crashes that differ only in numbers, ids or quoted values share a key', () => {
  assert.equal(crashKey('bad index 12 in job 1a2b3c4d5e'), crashKey('bad index 7 in job 99887766aa'));
  assert.equal(crashKey('no file "a.json"'), crashKey("no file 'b.json'"));
  assert.notEqual(crashKey('x is undefined'), crashKey('y is undefined'));
});

function setup({ notice = true } = {}) {
  const home = tmp();
  let at = new Date(2026, 11, 8, 12, 0);
  const ledger = new Ledger(path.join(home, 'ledger'), { now: () => at });
  const values = { 'repair.notice': notice, 'repair.body': 'none_here', 'repair.max_rounds': 5 };
  const settings = { get: (k) => values[k] };
  const repair = createRepair({ home, installDir: home, bodies: new Map(), model: null, settings, ledger, now: () => at });
  return { repair, ledger, setAt: (d) => (at = d), values };
}

const crash = (ledger, reason) => ledger.append('chief.crash', { job: 'j', reason });

test('the same crash NOTICE_MIN times makes one noticed card, once', async () => {
  const { repair, ledger } = setup();
  for (let i = 0; i < NOTICE_MIN - 1; i += 1) crash(ledger, `boom at step ${i}`);
  assert.deepEqual(repair.notice(), [], 'one short of the threshold: nothing');
  crash(ledger, 'boom at step 9');
  crash(ledger, 'something else entirely');
  const made = repair.notice();
  assert.equal(made.length, 1);
  const card = made[0].card;
  assert.equal(card.origin, 'noticed');
  assert.equal(card.noticeKey, crashKey('boom at step 1'));
  assert.match(card.request, new RegExp(`${NOTICE_MIN} times in ${NOTICE_DAYS} days`));
  assert.match(card.request, /boom at step 0/);
  await made[0].done;
  crash(ledger, 'boom at step 10');
  assert.deepEqual(repair.notice(), [], 'a crash that already has a card is not proposed again');
  assert.equal(repair.list().length, 1);
});

test('noticing is off unless turned on, and old crashes fall out of the window', async () => {
  const off = setup({ notice: false });
  for (let i = 0; i < NOTICE_MIN; i += 1) crash(off.ledger, 'boom');
  assert.deepEqual(off.repair.notice(), []);

  const old = setup();
  old.setAt(new Date(2026, 10, 20, 12, 0));
  for (let i = 0; i < NOTICE_MIN; i += 1) crash(old.ledger, 'boom');
  old.setAt(new Date(2026, 11, 8, 12, 0));
  assert.deepEqual(old.repair.notice(), [], `crashes older than ${NOTICE_DAYS} days are not counted`);
});

test('a step that keeps breaking by itself is noticed too, with the capability named', () => {
  const { repair, ledger } = setup();
  for (let i = 0; i < NOTICE_MIN; i += 1) ledger.append('module.crash', { capability: 'secretary.add', reason: 'x is not a function' });
  const made = repair.notice();
  assert.equal(made.length, 1);
  assert.match(made[0].card.request, /secretary\.add: x is not a function/);
});
