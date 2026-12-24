// A typed answer to a yes / no question counts; a restart never loses a request (D-966).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchChoice } from '../src/chief/chief.js';
import { startApp, planRule, synthRule } from './scenario_harness.js';

const YN = [{ value: 'yes', text: '네, 전부 지워주세요' }, { value: 'no', text: '아니요, 그대로 둘게요' }];

test('typed answers name a choice: value, its text, or a yes / no word', () => {
  assert.equal(matchChoice(YN, 'yes'), 'yes');
  assert.equal(matchChoice(YN, '네, 전부 지워주세요'), 'yes');
  assert.equal(matchChoice(YN, '응, 다 지워'), 'yes');
  assert.equal(matchChoice(YN, 'OK'), 'yes');
  assert.equal(matchChoice(YN, '아니, 그냥 둬'), 'no');
  assert.equal(matchChoice(YN, 'no thanks'), 'no');
  assert.equal(matchChoice(YN, '글쎄'), null, 'unclear stays a question');
  assert.equal(matchChoice(YN, 'nothing'), null, 'a word that starts with n is not no');
  const colors = [{ value: 'red', text: 'Red' }, { value: 'blue', text: 'Blue' }];
  assert.equal(matchChoice(colors, 'blue'), 'blue');
  assert.equal(matchChoice(colors, '응'), null, 'yes words only for yes / no questions');
});

test('a restart takes no new request and waits for the running one', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const s = await startApp({
    lang: 'en',
    rules: [planRule('slow', []), { when: (req) => req.system.includes("You cannot see the user's files"), reply: async () => { await gate; return 'done slowly'; } }],
  });
  try {
    const exits = [];
    s.app.restartExit = (c) => exits.push(c);
    const sent = await s.call('POST', '/api/requests', { text: 'slow one' });
    assert.equal(sent.status, 202);
    await new Promise((r) => setTimeout(r, 100));
    const restarting = s.app.requestRestart({ waitMs: 5000 });
    const refused = await s.call('POST', '/api/requests', { text: 'another' });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /restarting/);
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(exits, [], 'no exit while a request runs');
    release();
    await restarting;
    assert.deepEqual(exits, [75]);
    const done = await s.call('GET', `/api/requests/${sent.body.id}`);
    assert.equal(done.body.status, 'done');
  } finally {
    await s.close();
  }
});
