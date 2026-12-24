// The scenario harness itself works: one request per language through the real window and chief.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directRule, hasHangul, planRule, startApp } from './scenario_harness.js';

for (const [lang, text, reply] of [
  ['en', 'hello there', 'Hello! How can I help?'],
  ['ko', '안녕하세요', '안녕하세요! 무엇을 도와드릴까요?'],
]) {
  test(`smoke (${lang}): a greeting needs no capability and is answered directly`, async () => {
    const s = await startApp({ lang, rules: [planRule(text, []), directRule(text, reply)] });
    try {
      const job = await s.ask(text);
      assert.equal(job.status, 'done');
      assert.equal(job.answer.text, reply);
      assert.equal(job.answer.lang, lang);
      assert.equal(hasHangul(job.answer.text), lang === 'ko');
      assert.deepEqual(job.steps, []);
    } finally {
      await s.close();
    }
  });
}
