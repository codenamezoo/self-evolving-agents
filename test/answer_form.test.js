// Notes the model writes to itself stay out of the answer (D-966).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerOf } from '../src/chief/runner.js';
import { directRule, planRule, synthRule, startApp } from './scenario_harness.js';

test('the answer field is what the person sees; the notes are not', () => {
  assert.equal(answerOf('{"notes":"Banmal, avoid peanuts.","answer":"김치찌개 어때?"}'), '김치찌개 어때?');
  assert.equal(answerOf('```json\n{"notes":"x","answer":"**굵게**\\n다음 줄"}\n```'), '**굵게**\n다음 줄');
  assert.equal(answerOf('plain answer'), 'plain answer', 'a plain reply is used as it is');
  assert.equal(answerOf('{"notes":"only notes"}'), '{"notes":"only notes"}', 'no answer field: nothing is thrown away');
  assert.equal(answerOf('{"answer":"  "}'), '{"answer":"  "}');
});

test('in the app: direct and step answers ask for the form and show only the answer', async () => {
  const s = await startApp({
    lang: 'ko',
    rules: [
      planRule('안녕', []),
      directRule('안녕', '{"notes":"Reply in banmal.","answer":"안녕!"}'),
      planRule('기억', [{ id: 1, capability: 'memory.recall', input: { query: '자물쇠' } }]),
      synthRule('기억', '{"notes":"Memory search found nothing.","answer":"저장된 게 없어."}'),
    ],
  });
  try {
    const a = await s.ask('안녕');
    assert.equal(a.answer.text, '안녕!');
    const b = await s.ask('기억 찾아줘');
    assert.equal(b.answer.text, '저장된 게 없어.');
    const answers = s.fake.calls.filter((c) => !c.prompt.includes('Capabilities:'));
    assert.ok(answers.length >= 2);
    for (const c of answers) {
      assert.match(c.system, /Reply with JSON only: \{"answer"/);
      assert.doesNotMatch(c.system, /to yourself|your (own )?(reasoning|thinking)|"notes"/i, 'nothing that reads as asking for the model\'s reasoning');
    }
  } finally {
    await s.close();
  }
});
