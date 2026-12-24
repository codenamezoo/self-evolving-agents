// Settings the person asks for in the chat change at once; the doors stay on the Settings page (D-966).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_LOCKED, asKnobValue } from '../src/modules/core/index.js';
import { planRule, synthRule, startApp } from './scenario_harness.js';

test('asked in the chat, a plain setting changes; the answer gets before and after', async () => {
  const s = await startApp({
    lang: 'ko',
    rules: [
      planRule('30분 전', [{ id: 1, capability: 'core.change_setting', input: { key: 'secretary.default_remind_minutes', value: '30' } }]),
      synthRule('30분 전', (req) => (/"after":"30"/.test(req.prompt) ? '30분 전으로 바꿨어요.' : 'no')),
    ],
  });
  try {
    const job = await s.ask('알림은 30분 전에 해줘');
    assert.equal(job.status, 'done');
    assert.equal(s.app.settings.get('secretary.default_remind_minutes'), 30);
    assert.match(job.answer.text, /30분 전으로/);
  } finally {
    await s.close();
  }
});

test('the doors stay shut from the chat: self-apply, model, budgets, port, language, Telegram', async () => {
  for (const key of ['repair.self_apply', 'repair.max_tokens', 'core.model.provider', 'core.budget.daily_tokens', 'core.port', 'core.language', 'core.push.telegram', 'core.search.provider']) {
    assert.ok(CHAT_LOCKED.test(key), key);
  }
  for (const key of ['secretary.default_remind_minutes', 'research.max_pages', 'memory.recall_max', 'secretary.morning_brief']) assert.ok(!CHAT_LOCKED.test(key), key);
  const s = await startApp({ lang: 'en' });
  try {
    const job = { id: 'j', origin: 'user', text: '' };
    const r = await s.app.host.call('core.change_setting', { key: 'repair.self_apply', value: 'true' }, job);
    assert.equal(r.status, 'failed');
    assert.equal(s.app.settings.get('repair.self_apply'), false);
    const bg = await s.app.host.call('core.change_setting', { key: 'research.max_pages', value: '5' }, { id: 'b', origin: 'background', text: '' });
    assert.equal(bg.status, 'failed', 'only the person asks for a setting');
    const bad = await s.app.host.call('core.change_setting', { key: 'research.max_pages', value: 'many' }, job);
    assert.equal(bad.status, 'failed');
    const unknown = await s.app.host.call('core.change_setting', { key: 'nope.knob', value: '1' }, job);
    assert.equal(unknown.status, 'failed');
    const byLabel = await s.app.host.call('core.change_setting', { key: 'Token limit for one change', value: '1000' }, job);
    assert.equal(byLabel.status, 'failed', 'a label names the setting, and the lock still holds');
    assert.equal(s.app.settings.get('repair.max_tokens'), 500000);
    const label = s.app.registry.knobs.get('research.max_pages').label.en;
    const viaLabel = await s.app.host.call('core.change_setting', { key: label, value: '5' }, job);
    assert.equal(viaLabel.status, 'done');
    assert.equal(s.app.settings.get('research.max_pages'), 5);
    const madeUp = await s.app.host.call('core.change_setting', { key: 'secretary.morning_brief_enabled', value: 'true' }, job);
    assert.equal(madeUp.status, 'done', 'a made-up end on a real key finds the key');
    assert.equal(madeUp.output.key, 'secretary.morning_brief');
    await s.app.host.call('core.change_setting', { key: 'secretary.morning_brief', value: 'false' }, job);
    const lockedPrefix = await s.app.host.call('core.change_setting', { key: 'repair.self_apply_now', value: 'true' }, job);
    assert.equal(lockedPrefix.status, 'failed', 'the lock holds for a key found this way');
    assert.equal(s.app.settings.get('repair.self_apply'), false);
    const ok = await s.app.host.call('core.change_setting', { key: 'secretary.morning_brief', value: 'true' }, job);
    assert.equal(ok.status, 'done');
    assert.equal(s.app.settings.get('secretary.morning_brief'), true);
  } finally {
    await s.close();
  }
});

test('text values become the knob type', () => {
  assert.equal(asKnobValue({ type: 'boolean' }, '켜'), true);
  assert.equal(asKnobValue({ type: 'boolean' }, 'off'), false);
  assert.equal(asKnobValue({ type: 'boolean' }, 'maybe'), undefined);
  assert.equal(asKnobValue({ type: 'integer' }, '30'), 30);
  assert.equal(asKnobValue({ type: 'integer' }, '30분'), undefined);
  assert.equal(asKnobValue({ type: 'string' }, ' 07:30 '), '07:30');
});
