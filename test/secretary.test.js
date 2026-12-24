import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRegistry } from '../src/core/declaration.js';
import { ensureHome } from '../src/core/home.js';
import { Ledger } from '../src/core/ledger.js';
import { makeContext, ModuleHost } from '../src/core/modules.js';
import { declaration as secretaryDecl } from '../src/modules/secretary/module.js';
import { create } from '../src/modules/secretary/index.js';
import { loadCatalogs, placeholders, LANGUAGES } from '../src/core/exit.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r6sec-'));

// Fixed reference: Monday 2026-12-07 14:00 local, UTC+9 (+540).
const OFFSET = 540;
const REF_UTC = new Date('2026-12-07T05:00:00.000Z');

function setup({ now = REF_UTC, offset = OFFSET, knobOverrides = {} } = {}) {
  const home = ensureHome(tmp());
  const registry = buildRegistry([secretaryDecl]);
  const ledger = new Ledger(path.join(home, 'ledger'));
  const notes = [];
  let currentNow = now;
  const settings = {
    get(key) {
      if (key in knobOverrides) return knobOverrides[key];
      return registry.knobs.get(key).default;
    },
  };
  const host = new ModuleHost({
    registry,
    creators: new Map([['secretary', create]]),
    contextFor: (name) => {
      const ctx = makeContext({
        name,
        home,
        settings,
        model: { generate: async () => { throw new Error('no model in secretary'); } },
        search: null,
        ledger,
        notify: (n) => notes.push(n),
        fetchImpl: null,
        now: () => currentNow,
      });
      ctx.offsetMinutes = () => offset;
      return ctx;
    },
  });
  const job = { id: 'j', origin: 'user' };
  return {
    host,
    home,
    ledger,
    notes,
    job,
    setNow: (d) => { currentNow = d; },
    call: (cap, input) => host.call(cap, input, job),
    tick: () => host.tick(currentNow),
  };
}

// ---------- resolve_time reference cases ----------
const REF_CASES = [
  ['다음 주 화요일 오후 3시', { start: '2026-12-15T15:00', all_day: false }],
  ['모레 아침 9시', { start: '2026-12-09T09:00', all_day: false }],
  ['이번 주 금요일 저녁 7시 반', { start: '2026-12-11T19:30', all_day: false }],
  ['다음 달 첫째 주 월요일 10시', { start: '2027-01-04T10:00', all_day: false }],
  ['3일 뒤 정오', { start: '2026-12-10T12:00', all_day: false }],
  ['next Tuesday at 3pm', { start: '2026-12-15T15:00', all_day: false }],
  ['12월 25일', { start: '2026-12-25', all_day: true }],
  ['1월 3일', { start: '2027-01-03', all_day: true }],
  ['10시', { start: '2026-12-08T10:00', all_day: false }],
];

test('resolve_time: every reference case', async () => {
  const { call } = setup();
  for (const [expression, expect] of REF_CASES) {
    const r = await call('secretary.resolve_time', { expression });
    assert.equal(r.status, 'done', expression);
    assert.equal(r.output.start, expect.start, expression);
    assert.equal(r.output.all_day, expect.all_day, expression);
  }
});

test('resolve_time: Korean and English variants', async () => {
  const { call } = setup();
  const cases = [
    ['오늘', { start: '2026-12-07', all_day: true }],
    ['내일', { start: '2026-12-08', all_day: true }],
    ['어제', { start: '2026-12-06', all_day: true }],
    ['글피', { start: '2026-12-10', all_day: true }],
    ['2주 뒤', { start: '2026-12-21', all_day: true }],
    ['화요일', { start: '2026-12-08', all_day: true }],
    ['다다음 주 수요일', { start: '2026-12-23', all_day: true }],
    ['2026-12-25', { start: '2026-12-25', all_day: true }],
    ['오후 3시', { start: '2026-12-07T15:00', all_day: false }],
    ['자정', { start: '2026-12-08T00:00', all_day: false }],
    ['today', { start: '2026-12-07', all_day: true }],
    ['tomorrow', { start: '2026-12-08', all_day: true }],
    ['yesterday', { start: '2026-12-06', all_day: true }],
    ['in 3 days', { start: '2026-12-10', all_day: true }],
    ['in 2 weeks', { start: '2026-12-21', all_day: true }],
    ['this Friday', { start: '2026-12-11', all_day: true }],
    ['Tuesday', { start: '2026-12-08', all_day: true }],
    ['Dec 15', { start: '2026-12-15', all_day: true }],
    ['December 15', { start: '2026-12-15', all_day: true }],
    ['15 December', { start: '2026-12-15', all_day: true }],
    ['at 3:30 pm', { start: '2026-12-07T15:30', all_day: false }],
    ['15:00', { start: '2026-12-07T15:00', all_day: false }],
    ['noon', { start: '2026-12-08T12:00', all_day: false }],
    ['midnight', { start: '2026-12-08T00:00', all_day: false }],
    ['morning', { start: '2026-12-08T09:00', all_day: false }],
    ['evening', { start: '2026-12-07T19:00', all_day: false }],
    ['first Monday of next month', { start: '2027-01-04', all_day: true }],
    ['다음 달 마지막 주 금요일', { start: '2027-01-29', all_day: true }],
  ];
  for (const [expression, expect] of cases) {
    const r = await call('secretary.resolve_time', { expression });
    assert.equal(r.status, 'done', expression);
    assert.equal(r.output.start, expect.start, `${expression} start`);
    assert.equal(r.output.all_day, expect.all_day, `${expression} all_day`);
  }
});

test('resolve_time: month/year rollover and leap day', async () => {
  // Near year end: 2 days later rolls into next year.
  const late = setup({ now: new Date('2026-12-30T05:00:00.000Z') }); // Dec 30 14:00 +9
  const r1 = await late.call('secretary.resolve_time', { expression: '모레' });
  assert.equal(r1.output.start, '2027-01-01');

  // Leap day 2028-02-29.
  const leap = setup({ now: new Date('2028-02-28T05:00:00.000Z') }); // Feb 28 14:00 +9
  const r2 = await leap.call('secretary.resolve_time', { expression: '내일' });
  assert.equal(r2.output.start, '2028-02-29');
  const r3 = await leap.call('secretary.resolve_time', { expression: '2028-02-29' });
  assert.equal(r3.output.start, '2028-02-29');
  assert.equal(r3.output.all_day, true);
});

test('resolve_time: past time today goes to tomorrow; unclear fails', async () => {
  const { call } = setup();
  const past = await call('secretary.resolve_time', { expression: '10시' });
  assert.equal(past.output.start, '2026-12-08T10:00');

  const ahead = await call('secretary.resolve_time', { expression: '오후 3시' });
  assert.equal(ahead.output.start, '2026-12-07T15:00');

  const bad = await call('secretary.resolve_time', { expression: 'someday maybe' });
  assert.equal(bad.status, 'failed');
  assert.equal(bad.error.key, 'secretary.time_unclear');
  assert.equal(bad.error.params.expression, 'someday maybe');
});

// ---------- CRUD ----------
test('add / list / update / remove', async () => {
  const { call, home } = setup();
  const added = await call('secretary.add', {
    title: 'Team sync',
    start: '2026-12-08T10:00',
    note: 'Bring notes',
    remind_minutes_before: 15,
  });
  assert.equal(added.status, 'done');
  assert.equal(added.output.start, '2026-12-08T10:00');
  assert.equal(added.output.all_day, false);
  assert.ok(added.output.id);

  const allDay = await call('secretary.add', { title: 'Holiday', start: '2026-12-25' });
  assert.equal(allDay.output.all_day, true);
  assert.equal(allDay.output.end, undefined);

  const listed = await call('secretary.list', {});
  assert.equal(listed.status, 'done');
  assert.ok(listed.output.events.length >= 1);
  assert.ok(listed.evidence.some((e) => e.kind === 'schedule' && e.ref === added.output.id));
  // Default window: today .. today+7; holiday on 25th is outside.
  assert.ok(listed.output.events.every((e) => e.start <= '2026-12-14'));

  const wide = await call('secretary.list', { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(wide.output.events.length, 2);
  assert.deepEqual(
    wide.output.events.map((e) => e.start),
    ['2026-12-08T10:00', '2026-12-25'],
  );

  const upd = await call('secretary.update', {
    id: added.output.id,
    title: 'Team sync v2',
    start: '2026-12-09T11:00',
  });
  assert.equal(upd.status, 'done');
  assert.equal(upd.output.id, added.output.id);

  const after = await call('secretary.list', { from: '2026-12-09', to: '2026-12-09' });
  assert.equal(after.output.events[0].title, 'Team sync v2');
  assert.equal(after.output.events[0].start, '2026-12-09T11:00');

  const rm = await call('secretary.remove', { id: allDay.output.id });
  assert.equal(rm.status, 'done');
  const gone = await call('secretary.remove', { id: allDay.output.id });
  assert.equal(gone.status, 'failed');
  assert.equal(gone.error.key, 'secretary.not_found');

  const store = JSON.parse(fs.readFileSync(path.join(home, 'data', 'secretary', 'schedule.json'), 'utf8'));
  assert.equal(store.events.length, 1);
  assert.equal(store.events[0].title, 'Team sync v2');
});

test('add rejects bad times; update unknown id', async () => {
  const { call } = setup();
  const bad = await call('secretary.add', { title: 'X', start: 'not-a-date' });
  assert.equal(bad.status, 'failed');
  assert.equal(bad.error.key, 'secretary.bad_time');

  const order = await call('secretary.add', {
    title: 'X',
    start: '2026-12-10T12:00',
    end: '2026-12-10T11:00',
  });
  assert.equal(order.status, 'failed');
  assert.equal(order.error.key, 'secretary.bad_time');

  const miss = await call('secretary.update', { id: 'no-such-id', title: 'Y' });
  assert.equal(miss.status, 'failed');
  assert.equal(miss.error.key, 'secretary.not_found');
});

test('brief returns that day events sorted', async () => {
  const { call } = setup();
  await call('secretary.add', { title: 'B', start: '2026-12-08T15:00' });
  await call('secretary.add', { title: 'A', start: '2026-12-08T09:00' });
  await call('secretary.add', { title: 'C', start: '2026-12-09T09:00' });
  const r = await call('secretary.brief', { date: '2026-12-08' });
  assert.equal(r.status, 'done');
  assert.equal(r.output.date, '2026-12-08');
  assert.deepEqual(r.output.events.map((e) => e.title), ['A', 'B']);
});

// ---------- tick: reminders ----------
test('reminder fires once, not twice, not for all-day; missed is silent', async () => {
  const s = setup({ now: new Date('2026-12-08T00:50:00.000Z') }); // Dec 8 09:50 local
  const added = await s.call('secretary.add', {
    title: 'Standup',
    start: '2026-12-08T10:00',
    remind_minutes_before: 10,
  });
  await s.call('secretary.add', { title: 'All day thing', start: '2026-12-08' });

  // 09:50: remind window open (start-10 = 09:50).
  await s.tick();
  assert.equal(s.notes.length, 1);
  assert.equal(s.notes[0].message.key, 'secretary.reminder');
  assert.equal(s.notes[0].message.params.title, 'Standup');
  assert.equal(s.notes[0].message.params.time, '10:00');

  // Second tick: already reminded.
  await s.tick();
  assert.equal(s.notes.length, 1);

  // Missed reminder: event at 10:00, now past start+60.
  const late = setup({ now: new Date('2026-12-08T00:00:00.000Z') }); // Dec 8 09:00 local
  await late.call('secretary.add', {
    title: 'Too late',
    start: '2026-12-08T10:00',
    remind_minutes_before: 30,
  });
  // Jump to 11:01 local = start + 61 min.
  late.setNow(new Date('2026-12-08T02:01:00.000Z'));
  await late.tick();
  assert.equal(late.notes.length, 0);
  const store = JSON.parse(
    fs.readFileSync(path.join(late.home, 'data', 'secretary', 'schedule.json'), 'utf8'),
  );
  assert.equal(store.events[0].reminded, true);
  assert.ok(added.output.id);
});

// ---------- tick: morning brief ----------
test('brief off by default; on fires once per day; bad time does not crash', async () => {
  // Default: morning_brief false — no notify even at 08:00.
  const off = setup({ now: new Date('2026-12-06T23:00:00.000Z') }); // Dec 7 08:00 local
  await off.call('secretary.add', { title: 'First', start: '2026-12-07T10:00' });
  await off.tick();
  assert.equal(off.notes.length, 0);

  const on = setup({
    now: new Date('2026-12-06T23:00:00.000Z'),
    knobOverrides: { 'secretary.morning_brief': true },
  });
  await on.call('secretary.add', { title: 'First', start: '2026-12-07T10:00' });
  await on.call('secretary.add', { title: 'Second', start: '2026-12-07T14:00' });
  await on.tick();
  assert.equal(on.notes.length, 1);
  assert.equal(on.notes[0].message.key, 'secretary.brief_line');
  assert.equal(on.notes[0].message.params.count, 2);
  assert.equal(on.notes[0].message.params.first, '10:00 First');

  await on.tick();
  assert.equal(on.notes.length, 1); // once per day

  // Empty day uses brief_none.
  const empty = setup({
    now: new Date('2026-12-06T23:00:00.000Z'),
    knobOverrides: { 'secretary.morning_brief': true },
  });
  await empty.tick();
  assert.equal(empty.notes[0].message.key, 'secretary.brief_none');

  // Bad brief time: no crash, ledger entry, no notify.
  const bad = setup({
    now: new Date('2026-12-06T23:00:00.000Z'),
    knobOverrides: {
      'secretary.morning_brief': true,
      'secretary.morning_brief_time': 'morning',
    },
  });
  const errs = await bad.tick();
  assert.deepEqual(errs, []);
  assert.equal(bad.notes.length, 0);
  const kinds = [...bad.ledger.entries()].map((e) => e.kind);
  assert.ok(kinds.some((k) => k.startsWith('secretary.')));
});

test('module words exist in both languages with matching placeholders', () => {
  const c = loadCatalogs();
  const keys = [
    'secretary.time_unclear',
    'secretary.bad_time',
    'secretary.not_found',
    'secretary.reminder',
    'secretary.brief_line',
    'secretary.brief_none',
  ];
  for (const key of keys) {
    for (const lang of LANGUAGES) assert.equal(typeof c[lang][key], 'string', `${lang} ${key}`);
    assert.deepEqual(placeholders(c.en[key]), placeholders(c.ko[key]), key);
  }
});

test('declaration registers capabilities and knobs', () => {
  const r = buildRegistry([secretaryDecl]);
  for (const name of [
    'secretary.resolve_time',
    'secretary.add',
    'secretary.list',
    'secretary.update',
    'secretary.remove',
    'secretary.brief',
  ]) assert.ok(r.capabilities.has(name), name);
  assert.equal(r.knobs.get('secretary.morning_brief').default, false);
  assert.equal(r.knobs.get('secretary.morning_brief_time').default, '08:00');
  assert.equal(r.knobs.get('secretary.default_remind_minutes').default, 10);
});

test('a broken schedule file is an error, and it is not overwritten', async () => {
  const s = setup();
  await s.call('secretary.add', { title: 'Dentist', start: '2026-12-15T15:00' });
  const file = path.join(s.home, 'data', 'secretary', 'schedule.json');
  fs.writeFileSync(file, '{"events": [ broken');
  const r = await s.call('secretary.add', { title: 'Other', start: '2026-12-16T10:00' });
  assert.equal(r.status, 'failed');
  assert.equal(r.error.key, 'secretary.store_broken');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"events": [ broken');
  const t = await s.tick();
  assert.equal(t[0].module, 'secretary');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"events": [ broken');
});

test('words left over after a date are not ignored — the time is unclear, not guessed', async () => {
  const s = setup();
  for (const expression of ['내일 회의실에서', '다음 주 화요일 언젠가', 'tomorrow somewhere']) {
    const r = await s.call('secretary.resolve_time', { expression });
    assert.equal(r.status, 'failed', expression);
    assert.equal(r.error.key, 'secretary.time_unclear');
  }
});

test('resolve_time: from now — 「10분 뒤」, 「1시간 반 후」, 「지금」, "in 20 minutes" (stranger test: both failed)', async () => {
  const { call } = setup();
  const cases = [
    ['10분 뒤', '2026-12-07T14:10'],
    ['2시간 후에', '2026-12-07T16:00'],
    ['1시간 반 뒤', '2026-12-07T15:30'],
    ['지금', '2026-12-07T14:00'],
    ['in 20 minutes', '2026-12-07T14:20'],
    ['2 hours from now', '2026-12-07T16:00'],
    ['now', '2026-12-07T14:00'],
    ['600분 뒤', '2026-12-08T00:00'],
  ];
  for (const [expression, start] of cases) {
    const r = await call('secretary.resolve_time', { expression });
    assert.equal(r.status, 'done', expression);
    assert.equal(r.output.start, start, expression);
    assert.equal(r.output.all_day, false, expression);
  }
  assert.equal((await call('secretary.resolve_time', { expression: '10분' })).status, 'failed');
});

test('an event sooner than the usual lead is reminded at its start, not at once (D-967)', async () => {
  const s = setup({ now: new Date('2026-12-08T00:55:00.000Z') }); // Dec 8 09:55 local
  const soon = await s.call('secretary.add', { title: 'Laundry', start: '2026-12-08T10:00' });
  await s.call('secretary.add', { title: 'Lunch', start: '2026-12-08T12:00' });
  await s.call('secretary.add', { title: 'Asked lead', start: '2026-12-08T10:00', remind_minutes_before: 30 });
  const store = () => JSON.parse(fs.readFileSync(path.join(s.home, 'data', 'secretary', 'schedule.json'), 'utf8')).events;
  const lead = Object.fromEntries(store().map((e) => [e.title, e.remind_minutes_before]));
  assert.deepEqual(lead, { Laundry: 0, Lunch: 10, 'Asked lead': 30 }, 'the usual lead when there is time; what was asked stays');
  assert.equal(soon.status, 'done');
  await s.tick(); // 09:55: only the reminder the person asked for, not Laundry
  assert.deepEqual(s.notes.map((n) => n.message.params.title), ['Asked lead']);
  s.setNow(new Date('2026-12-08T01:00:00.000Z')); // 10:00
  await s.tick();
  assert.deepEqual(s.notes.map((n) => n.message.params.title), ['Asked lead', 'Laundry']);
});

test('a time written with a space or with seconds is the same time (a local 20B model writes it so)', async () => {
  const { call } = setup();
  const a = await call('secretary.add', { title: 'Dentist', start: '2026-12-27 16:00', end: '2026-12-27T17:00:00' });
  assert.equal(a.status, 'done', JSON.stringify(a));
  assert.equal(a.output.start, '2026-12-27T16:00');
  assert.equal(a.output.end, '2026-12-27T17:00');
  const b = await call('secretary.update', { id: a.output.id, start: '2026-12-27 16:30' });
  assert.equal(b.status, 'done', JSON.stringify(b));
  const l = await call('secretary.list', { from: '2026-12-27', to: '2026-12-27' });
  assert.ok(l.output.events.some((e) => e.start === '2026-12-27T16:30'), JSON.stringify(l.output));
  assert.equal((await call('secretary.add', { title: 'X', start: '2026-12-27 25:00' })).status, 'failed');
});
