// The live-check tool's own pieces (it runs against a real model, so its checks must be right).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkCase, freshHome } from '../tools/live_check.js';

const job = (over = {}) => ({ status: 'done', steps: [], answer: { text: 'I do not know.' }, ...over });

test('checkCase passes a job that meets every expectation', () => {
  const c = { expect: { status: 'done', capabilities: ['memory.recall'], answerAny: ['blue'], answerNone: ['red'] } };
  assert.deepEqual(checkCase(c, job({ steps: [{ capability: 'memory.recall' }], answer: { text: 'Under the Blue pot.' } }), 'en'), []);
});

test('checkCase names each unmet expectation', () => {
  const c = { expect: { status: 'done', capabilities: ['secretary.add'], answerAny: ['dentist'], answerNone: ['maybe'], noSteps: true } };
  const problems = checkCase(c, job({ status: 'failed', steps: [{ capability: 'memory.save' }], answer: { text: 'maybe later' } }), 'en');
  assert.equal(problems.length, 5);
  assert.match(problems.join('\n'), /status failed/);
  assert.match(problems.join('\n'), /did not run secretary\.add/);
  assert.match(problems.join('\n'), /none of: dentist/);
  assert.match(problems.join('\n'), /has "maybe"/);
  assert.match(problems.join('\n'), /ran steps: memory\.save/);
});

test('checkCase accepts any one of several right capabilities', () => {
  const c = { expect: { anyCapability: ['secretary.list', 'secretary.brief'] } };
  assert.deepEqual(checkCase(c, job({ steps: [{ capability: 'secretary.brief' }] }), 'en'), []);
  assert.match(checkCase(c, job({ steps: [{ capability: 'memory.recall' }] }), 'en').join(), /ran none of secretary\.list \| secretary\.brief/);
});

test('checkCase checks the language of the answer or the error', () => {
  assert.deepEqual(checkCase({}, job({ answer: { text: '모르겠습니다.' } }), 'ko'), []);
  assert.match(checkCase({}, job({ answer: { text: 'I do not know.' } }), 'ko').join(), /not in ko/);
  assert.match(checkCase({}, job({ answer: null, error: { text: '실패' } }), 'en').join(), /not in en/);
});

test('freshHome copies settings and provider folders and leaves the source untouched', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'r6livesrc-'));
  fs.writeFileSync(path.join(src, 'settings.json'), '{"core.language":"en"}\n');
  fs.mkdirSync(path.join(src, 'providers'));
  fs.writeFileSync(path.join(src, 'providers', 'p.js'), 'export const provider = null;\n');
  fs.mkdirSync(path.join(src, 'data', 'memory'), { recursive: true });
  fs.writeFileSync(path.join(src, 'data', 'memory', 'note.md'), 'private\n');
  const home = freshHome(src);
  assert.notEqual(home, src);
  assert.equal(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'), '{"core.language":"en"}\n');
  assert.ok(fs.existsSync(path.join(home, 'providers', 'p.js')));
  assert.equal(fs.existsSync(path.join(home, 'data')), false, 'personal data is not copied');
  fs.writeFileSync(path.join(home, 'settings.json'), '{}');
  assert.equal(fs.readFileSync(path.join(src, 'settings.json'), 'utf8'), '{"core.language":"en"}\n');
});
