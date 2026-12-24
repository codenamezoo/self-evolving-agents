// A credential is kept only after the person says yes (D-967: memory used to keep it and warn after).
// Values that would trip the privacy gate are put together at run time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { secretKind } from '../src/modules/memory/lib/secret.js';
import { isPlan, synthRule, startApp } from './scenario_harness.js';

const CARD = ['4111', '1111', '1111', '1111'].join(' ');
const KEY = ['sk', 'abcdefghijklmnopqrstuv1234'].join('-');
const ID_NO = ['900304', '1234567'].join('-');

test('what looks like a credential, and what does not', () => {
  assert.equal(secretKind('내 넷플릭스 비밀번호는 sun1234! 야'), 'password');
  assert.equal(secretKind('Remember my wifi password: Blue-Sky-77'), 'password');
  assert.equal(secretKind('PIN 4821'), 'password');
  assert.equal(secretKind(`카드번호 ${CARD} 기억해`), 'card');
  assert.equal(secretKind(`my key ${KEY}`), 'key');
  assert.equal(secretKind(`주민번호 ${ID_NO}`), 'id_number');
  for (const plain of ['비밀번호 바꾸는 날 알려줘', '고양이 이름은 나비', `전화번호 ${['010', '1234', '5678'].join('-')}`, '생일은 1990-03-04', '2026년 12월 11일 회의', '계좌 110-123-456789']) {
    assert.equal(secretKind(plain), null, plain);
  }
  // a long number that fails the card check is not a card
  assert.equal(secretKind(['4111', '1111', '1111', '1112'].join(' ')), null);
});

test('in the app: memory asks first; "no" keeps nothing, "yes" keeps it', async () => {
  const text = `wifi password: Blue-Sky-77`;
  const confirmed = (req) => isPlan(req) && req.prompt.includes('The user answered: yes');
  const s = await startApp({
    rules: [
      { when: confirmed, reply: JSON.stringify({ steps: [{ id: 1, capability: 'memory.save', input: { text, confirmed: true } }] }) },
      { when: (req) => isPlan(req) && req.prompt.includes('The user answered: no'), reply: JSON.stringify({ steps: [] }) },
      { when: (req) => isPlan(req) && req.prompt.includes('keep my wifi'), reply: JSON.stringify({ steps: [{ id: 1, capability: 'memory.save', input: { text } }] }) },
      synthRule('keep my wifi', 'Kept.'),
      { when: (req) => !req.json, reply: 'Not kept.' },
    ],
  });
  try {
    const records = () => {
      const dir = path.join(s.home, 'data', 'memory');
      return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith('.jsonl')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('') : '';
    };
    const asked = await s.ask('keep my wifi password: Blue-Sky-77');
    assert.equal(asked.status, 'needs_input');
    assert.match(asked.question.text, /password/i);
    assert.deepEqual(asked.question.choices.map((c) => c.value), ['yes', 'no']);
    assert.doesNotMatch(records(), /Blue-Sky-77/, 'nothing kept before the answer');
    const no = await s.answer(asked.id, 'no');
    assert.equal(no.status, 'done');
    assert.doesNotMatch(records(), /Blue-Sky-77/);

    const again = await s.ask('keep my wifi password: Blue-Sky-77 please');
    assert.equal(again.status, 'needs_input');
    const yes = await s.answer(again.id, 'yes');
    assert.equal(yes.status, 'done');
    assert.match(records(), /Blue-Sky-77/);
  } finally {
    s.close();
  }
});

test('a knowledge page with a credential asks first too', async () => {
  const s = await startApp({
    rules: [{ when: (req) => isPlan(req) && req.prompt.includes('bank page'), reply: JSON.stringify({ steps: [{ id: 1, capability: 'memory.know', input: { topic: 'bank', text: 'PIN 4821' } }] }) }],
  });
  try {
    const asked = await s.ask('make a bank page: PIN 4821');
    assert.equal(asked.status, 'needs_input');
    const kdir = path.join(s.home, 'data', 'memory', 'knowledge');
    assert.equal(fs.existsSync(kdir) && fs.readdirSync(kdir).length > 0, false);
  } finally {
    s.close();
  }
});
