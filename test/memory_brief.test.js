// Stored memory reaches every request (D-966): the original's position papers, reduced to code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { memoryBrief, BRIEF_BUDGET } from '../src/modules/memory/index.js';
import { appendRecord, writeKnowledge } from '../src/modules/memory/lib/store.js';
import { invalidateIndex } from '../src/modules/memory/lib/search.js';
import { isPlan, isDirect, planRule, directRule, synthRule, startApp } from './scenario_harness.js';

function dir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'r6brief-'));
}

test('nothing stored -> no brief', () => {
  assert.equal(memoryBrief(dir(), '저녁 메뉴 추천해줘'), '');
});

test('a stored fact reaches a request that shares no word with it', () => {
  const d = dir();
  appendRecord(d, { id: 'r1', when: '2026-12-01', text: '나는 땅콩 알레르기가 있다', tags: [], savedAt: '2026-12-01T00:00:00Z' });
  writeKnowledge(d, { slug: 'standing-instructions', text: '- 앞으로 추천할 때는 가격도 같이 말한다', by: 'user', at: '2026-12-02T00:00:00Z', version: 1 });
  invalidateIndex(d);
  const b = memoryBrief(d, '저녁 메뉴 추천해줘');
  assert.match(b, /땅콩 알레르기/);
  assert.match(b, /page "standing-instructions"/);
  assert.match(b, /Follow any standing instruction/);
});

test('matching items come first; past the budget the rest are counted, not dropped silently', () => {
  const d = dir();
  for (let i = 0; i < 40; i++) appendRecord(d, { id: `n${i}`, when: '2026-12-01', text: `메모 ${i} ${'가'.repeat(300)}`, tags: [], savedAt: `2026-12-01T00:00:${String(i).padStart(2, '0')}Z` });
  appendRecord(d, { id: 'cat', when: '2026-11-01', text: '고양이 이름은 나비', tags: [], savedAt: '2026-11-01T00:00:00Z' });
  invalidateIndex(d);
  const b = memoryBrief(d, '고양이 이름이 뭐였지');
  assert.ok(b.indexOf('고양이 이름은 나비') > 0 && b.indexOf('고양이 이름은 나비') < b.indexOf('메모 '), 'the match leads, though it is the oldest');
  assert.ok(b.length <= BRIEF_BUDGET + 600);
  assert.match(b, /more stored items not shown; memory\.recall finds them/);
});

test('in the app: what was kept reaches the plan and the answer of an unrelated request', async () => {
  const s = await startApp({
    lang: 'ko',
    rules: [
      planRule('땅콩 알레르기', [{ id: 1, capability: 'memory.save', input: { text: '나는 땅콩 알레르기가 있다' } }]),
      synthRule('땅콩 알레르기', '기억해 둘게요.'),
      planRule('저녁 메뉴', []),
      directRule('저녁 메뉴', '땅콩이 없는 비빔밥 어떠세요?'),
    ],
  });
  try {
    await s.ask('나 땅콩 알레르기 있어, 기억해 둬');
    await s.ask('저녁 메뉴 추천해줘');
    const plans = s.fake.calls.filter(isPlan);
    assert.doesNotMatch(plans[0].prompt, /Stored memory/, 'nothing was stored before the first request');
    assert.match(plans[1].prompt, /Stored memory[\s\S]*땅콩 알레르기/);
    const answer = s.fake.calls.filter(isDirect).pop();
    assert.match(answer.system, /Stored memory[\s\S]*땅콩 알레르기/);
  } finally {
    await s.close();
  }
});
