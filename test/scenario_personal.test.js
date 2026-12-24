// End-to-end scenarios for the personal modules (secretary, memory) through the window API.
// Each scenario runs in English and Korean. Answers are built from step results, not fixed fiction.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  hasHangul,
  isFill,
  isPlan,
  newest,
  planRule,
  startApp,
  synthRule,
} from './scenario_harness.js';

const LANGS = ['en', 'ko'];

// Reference instant: 12:00 UTC on 2026-12-07 — still 2026-12-07 in every zone from UTC-11 to UTC+11,
// so 'tomorrow' is 2026-12-08 wherever the tests run.
const REF = new Date('2026-12-07T12:00:00.000Z');

function assertLang(text, lang) {
  assert.equal(hasHangul(text), lang === 'ko', `language of: ${text}`);
}

function stepOutput(prompt, capability) {
  const re = new RegExp(`Step \\d+ ${capability.replace(/\./g, '\\.')}: \\w+\\noutput: (.+)`);
  const m = String(prompt).match(re);
  assert.ok(m, `missing output for ${capability} in synth prompt`);
  return JSON.parse(m[1]);
}

function fillResult(prompt, capability) {
  const marker = `(${capability}):`;
  const idx = String(prompt).indexOf(marker);
  assert.ok(idx >= 0, `missing fill result for ${capability}`);
  const line = String(prompt)
    .slice(idx + marker.length)
    .trimStart()
    .split('\n')[0];
  return JSON.parse(line);
}

function t(lang, en, ko) {
  return lang === 'ko' ? ko : en;
}

// ---------- 1. Add with a clear time, then list the day ----------
for (const lang of LANGS) {
  test(`secretary (${lang}): add with clear time then list carries stored title and parsed time`, async () => {
    const title = t(lang, 'Orchard Sync', '과수원 회의');
    const addText = t(lang, 'Please add Orchard Sync tomorrow at 3pm', '과수원 회의를 내일 오후 3시에 넣어줘');
    const listText = t(lang, 'List my schedule for 2026-12-08', '2026-12-08 일정을 보여줘');
    const expression = t(lang, 'tomorrow at 3pm', '내일 오후 3시');
    const expectedStart = '2026-12-08T15:00';

    const rules = [
      planRule(addText, [
        { id: 1, capability: 'secretary.resolve_time', input: { expression } },
        { id: 2, capability: 'secretary.add', input: {}, after: [1] },
      ]),
      {
        when: (req) => isFill(req) && req.prompt.includes('secretary.add'),
        reply: (req) => {
          const resolved = fillResult(req.prompt, 'secretary.resolve_time');
          assert.equal(resolved.start, expectedStart);
          return JSON.stringify({ title, start: resolved.start });
        },
      },
      synthRule(addText, (req) => {
        const added = stepOutput(req.prompt, 'secretary.add');
        assert.equal(added.start, expectedStart);
        return t(lang, `Added ${title} at ${added.start}.`, `${title}을(를) ${added.start}에 추가했습니다.`);
      }),
      planRule(listText, [
        { id: 1, capability: 'secretary.list', input: { from: '2026-12-08', to: '2026-12-08' } },
      ]),
      synthRule(listText, (req) => {
        const listed = stepOutput(req.prompt, 'secretary.list');
        assert.equal(listed.events.length, 1);
        assert.equal(listed.events[0].title, title);
        assert.equal(listed.events[0].start, expectedStart);
        return t(
          lang,
          `On that day: ${listed.events[0].title} at ${listed.events[0].start}.`,
          `그날: ${listed.events[0].title} (${listed.events[0].start}).`,
        );
      }),
    ];

    const s = await startApp({ lang, rules, now: () => REF });
    try {
      const added = await s.ask(addText);
      assert.equal(added.status, 'done');
      assertLang(added.answer.text, lang);
      assert.match(added.answer.text, new RegExp(title));
      assert.match(added.answer.text, /2026-12-08T15:00/);

      const listed = await s.ask(listText);
      assert.equal(listed.status, 'done');
      assertLang(listed.answer.text, lang);
      assert.match(listed.answer.text, new RegExp(title));
      assert.match(listed.answer.text, /2026-12-08T15:00/);
      assert.equal(listed.evidence.length, 1);
      assert.equal(listed.evidence[0].title, title);
    } finally {
      await s.close();
    }
  });
}

// ---------- 2. Unclear time -> the secretary refuses to guess; nothing is stored ----------
// (By its spec an unclear time fails with secretary.time_unclear — never a guessed time.)
for (const lang of LANGS) {
  test(`secretary (${lang}): unclear time is not guessed; the answer passes on the problem; nothing stored`, async () => {
    const title = t(lang, 'Maple Chat', '단풍 대화');
    const askText = t(lang, 'Add Maple Chat sometime soon', '단풍 대화를 언젠가 곧 넣어줘');
    const expression = t(lang, 'sometime soon', '언젠가 곧');
    let problem = null;

    const rules = [
      planRule(askText, [
        { id: 1, capability: 'secretary.resolve_time', input: { expression } },
        { id: 2, capability: 'secretary.add', input: {}, after: [1] },
      ]),
      {
        when: (req) => isFill(req) && req.prompt.includes('secretary.add'),
        reply: () => JSON.stringify({ title, start: '2026-12-08T09:00' }), // must never be asked for
      },
      synthRule(askText, (req) => {
        const m = req.prompt.match(/problem \(tell the user exactly this\): (.+)/);
        problem = m && m[1];
        return problem;
      }),
    ];

    const s = await startApp({ lang, rules, now: () => REF });
    try {
      const job = await s.ask(askText);
      assert.equal(job.status, 'done');
      assert.deepEqual(job.steps.map((st) => st.status), ['failed', 'skipped']);
      assert.ok(problem, 'the secretary problem reached the synthesis');
      assert.ok(problem.includes(expression), 'the problem names what was not understood');
      assertLang(problem, lang);
      assert.equal(job.answer.text, problem);
      assert.equal(s.fake.calls.some((c) => isFill(c)), false, 'no input was invented for the add step');
      const file = path.join(s.home, 'data', 'secretary', 'schedule.json');
      const events = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).events : [];
      assert.deepEqual(events, [], 'nothing was stored');
    } finally {
      await s.close();
    }
  });
}

// ---------- 3. Change then remove; list no longer has it ----------
for (const lang of LANGS) {
  test(`secretary (${lang}): change then remove; list afterwards has no event`, async () => {
    const title = t(lang, 'Cedar Meet', '삼나무 회의');
    const renamed = t(lang, 'Cedar Meet Renamed', '삼나무 회의 변경');
    const addText = t(lang, 'Add Cedar Meet on 2026-12-09 at 10:00', '삼나무 회의를 2026-12-09 10시에 추가해줘');
    const changeText = t(lang, 'Rename that Cedar Meet event', '그 삼나무 회의 이름을 바꿔줘');
    const removeText = t(lang, 'Remove that renamed Cedar event', '그 바뀐 삼나무 일정을 지워줘');
    const listText = t(lang, 'Show schedule for 2026-12-09 please', '2026-12-09 일정을 확인해줘');
    const start = '2026-12-09T10:00';
    let eventId;

    const rules = [
      planRule(addText, [
        { id: 1, capability: 'secretary.add', input: { title, start } },
      ]),
      synthRule(addText, (req) => {
        const added = stepOutput(req.prompt, 'secretary.add');
        eventId = added.id;
        assert.equal(added.start, start);
        return t(lang, `Stored ${title}.`, `${title}을(를) 저장했습니다.`);
      }),
      {
        when: (req) => isPlan(req) && newest(req).includes(changeText),
        reply: () =>
          JSON.stringify({
            steps: [{ id: 1, capability: 'secretary.update', input: { id: eventId, title: renamed } }],
          }),
      },
      synthRule(changeText, () => t(lang, `Renamed to ${renamed}.`, `${renamed}(으)로 바꿨습니다.`)),
      {
        when: (req) => isPlan(req) && newest(req).includes(removeText),
        reply: () =>
          JSON.stringify({
            steps: [{ id: 1, capability: 'secretary.remove', input: { id: eventId } }],
          }),
      },
      synthRule(removeText, () => t(lang, 'Removed the event.', '일정을 삭제했습니다.')),
      planRule(listText, [
        { id: 1, capability: 'secretary.list', input: { from: '2026-12-09', to: '2026-12-09' } },
      ]),
      synthRule(listText, (req) => {
        const listed = stepOutput(req.prompt, 'secretary.list');
        assert.deepEqual(listed.events, []);
        return t(lang, 'Nothing left on that day.', '그날 일정이 없습니다.');
      }),
    ];

    const s = await startApp({ lang, rules, now: () => REF });
    try {
      const added = await s.ask(addText);
      assert.equal(added.status, 'done');
      assert.ok(eventId);

      const changed = await s.ask(changeText);
      assert.equal(changed.status, 'done');
      assertLang(changed.answer.text, lang);

      const removed = await s.ask(removeText);
      assert.equal(removed.status, 'done');

      const listed = await s.ask(listText);
      assert.equal(listed.status, 'done');
      assertLang(listed.answer.text, lang);
      assert.equal(listed.answer.text.includes(title), false);
      assert.equal(listed.answer.text.includes(renamed), false);
      assert.deepEqual(listed.evidence, []);
    } finally {
      await s.close();
    }
  });
}

// ---------- 4. Reminder fires after clock advance ----------
for (const lang of LANGS) {
  test(`secretary (${lang}): reminder fires after tick; notification in language`, async () => {
    const title = t(lang, 'River Standup', '강가 스탠드업');
    const addText = t(lang, 'Add River Standup today at 11:00 with a short reminder', '강가 스탠드업을 오늘 11시에 알림과 함께 넣어줘');
    const start = '2026-12-07T11:00';
    // Local wall-clock times (the secretary works in the machine's zone), so the test holds in any zone.
    let clock = new Date(2026, 11, 7, 9, 0);

    const rules = [
      planRule(addText, [
        {
          id: 1,
          capability: 'secretary.add',
          input: { title, start, remind_minutes_before: 10 },
        },
      ]),
      synthRule(addText, (req) => {
        const added = stepOutput(req.prompt, 'secretary.add');
        assert.equal(added.start, start);
        return t(lang, `Scheduled ${title}.`, `${title} 일정을 잡았습니다.`);
      }),
    ];

    const s = await startApp({ lang, rules, now: () => clock });
    try {
      const added = await s.ask(addText);
      assert.equal(added.status, 'done');

      const before = await s.call('GET', '/api/notifications?after=0');
      assert.equal(before.status, 200);
      assert.equal(before.body.notes.length, 0);

      // Reminder window opens at 10:50 local (start - 10 minutes).
      clock = new Date(2026, 11, 7, 10, 50);
      await s.app.host.tick(clock);

      const after = await s.call('GET', '/api/notifications?after=0');
      assert.equal(after.status, 200);
      assert.equal(after.body.notes.length, 1);
      const note = after.body.notes[0];
      assert.equal(note.lang, lang);
      assertLang(note.text, lang);
      assert.match(note.text, new RegExp(title));
      assert.match(note.text, /10:00|11:00/);
    } finally {
      await s.close();
    }
  });
}

// ---------- 5. Memory: save, recall, know/read, forget ----------
for (const lang of LANGS) {
  test(`memory (${lang}): save/recall, know/read, forget then recall finds nothing`, async () => {
    const fact = t(lang, 'willow bark tea soothes', '버드나무 껍질 차는 진정에 좋다');
    const topic = t(lang, 'Pond Clay', '연못 점토');
    const knowText = t(lang, 'Pond clay holds shape when damp.', '연못 점토는 축축할 때 형태를 유지한다.');
    const saveAsk = t(lang, 'Remember that willow bark tea soothes', '버드나무 껍질 차는 진정에 좋다고 기억해줘');
    const recallAsk = t(lang, 'What do you recall about willow?', '버드나무에 대해 무엇을 기억하니?');
    const knowAsk = t(lang, 'Know this about Pond Clay: Pond clay holds shape when damp.', '연못 점토에 대해 알아둬: 연못 점토는 축축할 때 형태를 유지한다.');
    const readAsk = t(lang, 'Read the Pond Clay knowledge page', '연못 점토 지식 페이지를 읽어줘');
    const forgetAsk = t(lang, 'Forget the willow record you saved', '저장했던 버드나무 기록을 잊어줘');
    const recallGone = t(lang, 'Recall willow again after forgetting', '잊은 뒤 버드나무를 다시 찾아봐');
    let recordId;
    const knowSlug = lang === 'ko' ? '연못-점토' : 'pond-clay';

    const rules = [
      planRule(saveAsk, [{ id: 1, capability: 'memory.save', input: { text: fact } }]),
      synthRule(saveAsk, (req) => {
        const saved = stepOutput(req.prompt, 'memory.save');
        recordId = saved.id;
        return t(lang, `Saved the note about willow.`, `버드나무 메모를 저장했습니다.`);
      }),
      planRule(recallAsk, [{ id: 1, capability: 'memory.recall', input: { query: t(lang, 'willow', '버드나무') } }]),
      synthRule(recallAsk, (req) => {
        const hit = stepOutput(req.prompt, 'memory.recall');
        assert.equal(hit.items.length, 1);
        assert.match(hit.items[0].text, new RegExp(t(lang, 'willow', '버드나무')));
        return t(lang, `I found: ${hit.items[0].text}`, `찾았습니다: ${hit.items[0].text}`);
      }),
      planRule(knowAsk, [{ id: 1, capability: 'memory.know', input: { topic, text: knowText } }]),
      synthRule(knowAsk, (req) => {
        const known = stepOutput(req.prompt, 'memory.know');
        assert.equal(known.slug, knowSlug);
        return t(lang, `Stored knowledge for ${topic}.`, `${topic} 지식을 저장했습니다.`);
      }),
      planRule(readAsk, [{ id: 1, capability: 'memory.read', input: { kind: 'knowledge', id: knowSlug } }]),
      synthRule(readAsk, (req) => {
        const page = stepOutput(req.prompt, 'memory.read');
        assert.equal(page.text, knowText);
        return t(lang, `Page says: ${page.text}`, `페이지 내용: ${page.text}`);
      }),
      {
        when: (req) => isPlan(req) && newest(req).includes(forgetAsk),
        reply: () =>
          JSON.stringify({
            steps: [{ id: 1, capability: 'memory.forget', input: { kind: 'record', id: recordId } }],
          }),
      },
      synthRule(forgetAsk, () => t(lang, 'Forgot that record.', '그 기록을 잊었습니다.')),
      planRule(recallGone, [{ id: 1, capability: 'memory.recall', input: { query: t(lang, 'willow', '버드나무') } }]),
      synthRule(recallGone, (req) => {
        const miss = stepOutput(req.prompt, 'memory.recall');
        assert.deepEqual(miss.items, []);
        return t(lang, 'Nothing was found about willow.', '버드나무에 대해 찾은 것이 없습니다.');
      }),
    ];

    const s = await startApp({ lang, rules, now: () => REF });
    try {
      const saved = await s.ask(saveAsk);
      assert.equal(saved.status, 'done');
      assert.ok(recordId);

      const recalled = await s.ask(recallAsk);
      assert.equal(recalled.status, 'done');
      assertLang(recalled.answer.text, lang);
      assert.match(recalled.answer.text, new RegExp(t(lang, 'soothes', '진정')));

      const known = await s.ask(knowAsk);
      assert.equal(known.status, 'done');

      const read = await s.ask(readAsk);
      assert.equal(read.status, 'done');
      assertLang(read.answer.text, lang);
      assert.match(read.answer.text, new RegExp(t(lang, 'holds shape', '형태를 유지')));

      const forgotten = await s.ask(forgetAsk);
      assert.equal(forgotten.status, 'done');

      const gone = await s.ask(recallGone);
      assert.equal(gone.status, 'done');
      assertLang(gone.answer.text, lang);
      assert.match(gone.answer.text, new RegExp(t(lang, 'Nothing was found', '찾은 것이 없습니다')));
      assert.equal(gone.answer.text.includes(fact), false);
    } finally {
      await s.close();
    }
  });
}

// ---------- 6. Two-step plan: recall then card; fill uses step 1 output ----------
for (const lang of LANGS) {
  test(`memory (${lang}): dependent card step is filled from recall output`, async () => {
    const note = t(lang, 'birch sap runs in early spring', '자작나무 수액은 이른 봄에 오른다');
    const saveAsk = t(lang, 'Save a note: birch sap runs in early spring', '메모 저장: 자작나무 수액은 이른 봄에 오른다');
    const cardAsk = t(lang, 'Recall birch and save a card from it', '자작나무를 찾아 그걸로 카드를 만들어줘');
    const cardTitle = t(lang, 'Birch Card', '자작 카드');
    let filled;

    const rules = [
      planRule(saveAsk, [{ id: 1, capability: 'memory.save', input: { text: note } }]),
      synthRule(saveAsk, () => t(lang, 'Note saved.', '메모를 저장했습니다.')),
      planRule(cardAsk, [
        { id: 1, capability: 'memory.recall', input: { query: t(lang, 'birch', '자작나무') } },
        { id: 2, capability: 'memory.card', input: {}, after: [1] },
      ]),
      {
        when: (req) => isFill(req) && req.prompt.includes('memory.card'),
        reply: (req) => {
          const recalled = fillResult(req.prompt, 'memory.recall');
          assert.equal(recalled.items.length, 1);
          assert.match(recalled.items[0].text, new RegExp(t(lang, 'birch', '자작나무')));
          filled = { title: cardTitle, text: recalled.items[0].text };
          return JSON.stringify(filled);
        },
      },
      synthRule(cardAsk, (req) => {
        const card = stepOutput(req.prompt, 'memory.card');
        assert.ok(card.id);
        assert.ok(card.sections >= 1);
        return t(lang, `Card saved from the birch note.`, `자작 메모로 카드를 저장했습니다.`);
      }),
    ];

    const s = await startApp({ lang, rules, now: () => REF });
    try {
      assert.equal((await s.ask(saveAsk)).status, 'done');

      const job = await s.ask(cardAsk);
      assert.equal(job.status, 'done');
      assert.ok(filled);
      assert.equal(filled.text, note);
      assertLang(job.answer.text, lang);

      const fillCall = s.fake.calls.find((c) => isFill(c) && c.prompt.includes('memory.card'));
      assert.ok(fillCall);
      assert.match(fillCall.prompt, /Result of step 1 \(memory\.recall\)/);
      assert.match(fillCall.prompt, new RegExp(t(lang, 'birch sap', '자작나무 수액')));
      assert.deepEqual(job.steps.map((st) => st.status), ['done', 'done']);
    } finally {
      await s.close();
    }
  });
}

// ---------- 7. Honesty: empty day list ----------
for (const lang of LANGS) {
  test(`secretary (${lang}): empty day list answer says there is nothing`, async () => {
    const listText = t(lang, 'List events on 2026-12-20', '2026-12-20 일정을 목록으로 보여줘');
    let sawEmpty = false;

    const rules = [
      planRule(listText, [
        { id: 1, capability: 'secretary.list', input: { from: '2026-12-20', to: '2026-12-20' } },
      ]),
      synthRule(listText, (req) => {
        const listed = stepOutput(req.prompt, 'secretary.list');
        assert.deepEqual(listed.events, []);
        sawEmpty = true;
        return t(lang, 'There is nothing on that day.', '그날에는 일정이 없습니다.');
      }),
    ];

    const s = await startApp({ lang, rules, now: () => REF });
    try {
      const job = await s.ask(listText);
      assert.equal(job.status, 'done');
      assert.equal(sawEmpty, true);
      assertLang(job.answer.text, lang);
      assert.match(job.answer.text, new RegExp(t(lang, 'nothing', '없습니다')));
      assert.deepEqual(job.evidence, []);
    } finally {
      await s.close();
    }
  });
}

// ---------- 8. Restart: data survives close + startApp({ home }) ----------
for (const lang of LANGS) {
  test(`secretary (${lang}): data added before close is listed after restart`, async () => {
    const title = t(lang, 'Pine Briefing', '소나무 브리핑');
    const start = '2026-12-10T09:30';
    const addText = t(lang, 'Add Pine Briefing on 2026-12-10 at 09:30', '소나무 브리핑을 2026-12-10 09:30에 추가해줘');
    const listText = t(lang, 'After restart list 2026-12-10', '재시작 후 2026-12-10 목록');

    const addRules = [
      planRule(addText, [{ id: 1, capability: 'secretary.add', input: { title, start } }]),
      synthRule(addText, (req) => {
        const added = stepOutput(req.prompt, 'secretary.add');
        assert.equal(added.start, start);
        return t(lang, `Added ${title}.`, `${title}을(를) 추가했습니다.`);
      }),
    ];

    const s = await startApp({ lang, rules: addRules, now: () => REF });
    try {
      const added = await s.ask(addText);
      assert.equal(added.status, 'done');
    } finally {
      await s.close();
    }

    const listRules = [
      planRule(listText, [
        { id: 1, capability: 'secretary.list', input: { from: '2026-12-10', to: '2026-12-10' } },
      ]),
      synthRule(listText, (req) => {
        const listed = stepOutput(req.prompt, 'secretary.list');
        assert.equal(listed.events.length, 1);
        assert.equal(listed.events[0].title, title);
        assert.equal(listed.events[0].start, start);
        return t(
          lang,
          `Still there: ${listed.events[0].title} at ${listed.events[0].start}.`,
          `그대로 있습니다: ${listed.events[0].title} (${listed.events[0].start}).`,
        );
      }),
    ];

    const s2 = await startApp({ home: s.home, lang, rules: listRules, now: () => REF });
    try {
      const listed = await s2.ask(listText);
      assert.equal(listed.status, 'done');
      assertLang(listed.answer.text, lang);
      assert.match(listed.answer.text, new RegExp(title));
      assert.match(listed.answer.text, /09:30|2026-12-10T09:30/);
    } finally {
      await s2.close();
    }
  });
}
