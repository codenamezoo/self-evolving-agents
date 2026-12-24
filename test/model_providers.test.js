import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRegistry } from '../src/core/declaration.js';
import { ensureHome } from '../src/core/home.js';
import { createApp } from '../src/app.js';
import { createProvider } from '../src/core/model/slot.js';
import {
  BUILTIN_PROVIDERS,
  buildProviders,
  loadPersonalProviders,
} from '../src/core/model/providers.js';
import { OpenAICompatModel, openaiUsage } from '../src/core/model/openai.js';
import { geminiUsage, GeminiModel } from '../src/core/model/gemini.js';
import { AnthropicModel, userContent } from '../src/core/model/anthropic.js';
import { FakeModel } from '../src/core/model/fake.js';
import { declaration as coreDecl } from '../src/modules/core/module.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r6prov-'));

const PROVIDER_LIST = {
  'model.providers': ['', 'fake', 'gemini', 'openai', 'anthropic'],
  'search.providers': ['', 'fake', 'free'],
};

function writeDemoProvider(dir, name = 'demo') {
  const file = path.join(dir, `${name}.js`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    file,
    `export const provider = {
  name: ${JSON.stringify(name)},
  label: { en: 'Demo', ko: '데모' },
  needsKey: false,
  defaultModel: 'demo-1',
  defaultBaseUrl: '',
  create() {
    return {
      async generate({ prompt }) {
        return { text: 'demo-says-' + prompt, model: 'demo-1', usage: { input: 3, output: 2 } };
      },
    };
  },
};
`,
  );
  return file;
}

// ---------- (a) personal provider selectable through the slot ----------
test('personal provider in home/providers is selectable and records model.usage', async () => {
  const home = ensureHome(tmp());
  writeDemoProvider(path.join(home, 'providers'));
  const app = await createApp({ home, env: {}, fake: new FakeModel() });
  assert.ok(app.providers.has('demo'));
  assert.ok(app.registry.knobs.get('core.model.provider').enum.includes('demo'));
  app.settings.set('core.model.provider', 'demo');
  const out = await app.model.generate({ prompt: 'hello-demo', origin: 'user' });
  assert.equal(out.text, 'demo-says-hello-demo');
  const usage = [...app.ledger.entries({ kind: 'model.usage' })];
  assert.equal(usage.length, 1);
  assert.equal(usage[0].model, 'demo-1');
  assert.equal(usage[0].input, 3);
  assert.equal(usage[0].output, 2);
});

// ---------- (b) no provider chosen ----------
test('fresh app with no provider chosen rejects with model.not_chosen and writes nothing', async () => {
  const home = ensureHome(tmp());
  const app = await createApp({ home, env: {}, fake: new FakeModel() });
  assert.equal(app.settings.get('core.model.provider'), '');
  await assert.rejects(
    app.model.generate({ prompt: 'anything', origin: 'user' }),
    (e) => e.key === 'model.not_chosen',
  );
  assert.equal([...app.ledger.entries({ kind: 'model.usage' })].length, 0);
});

// ---------- buildProviders / loadPersonalProviders ----------
test('buildProviders maps by name and rejects duplicates', () => {
  const map = buildProviders(BUILTIN_PROVIDERS);
  assert.ok(map.has('fake'));
  assert.ok(map.has('gemini'));
  assert.ok(map.has('openai'));
  assert.ok(map.has('anthropic'));
  assert.throws(() => buildProviders([...BUILTIN_PROVIDERS, BUILTIN_PROVIDERS[0]]), /fake|duplicate/i);
});

test('loadPersonalProviders: missing dir is empty; invalid file names the file', async () => {
  const missing = path.join(tmp(), 'no-such-providers');
  assert.deepEqual(await loadPersonalProviders(missing), []);

  const dir = path.join(tmp(), 'providers');
  fs.mkdirSync(dir, { recursive: true });
  const badName = 'bad_one.js';
  fs.writeFileSync(path.join(dir, badName), 'export const provider = { name: "BAD" };\n');
  await assert.rejects(loadPersonalProviders(dir), (e) => String(e.message).includes(badName));
});

test('loadPersonalProviders loads sorted valid descriptors', async () => {
  const dir = path.join(tmp(), 'providers');
  writeDemoProvider(dir, 'zeta');
  writeDemoProvider(dir, 'alpha');
  const list = await loadPersonalProviders(dir);
  assert.deepEqual(
    list.map((p) => p.name),
    ['alpha', 'zeta'],
  );
});

// ---------- enumFrom ----------
test('enumFrom fills enum; missing list and enum+enumFrom throw', () => {
  const filled = buildRegistry([coreDecl], PROVIDER_LIST);
  assert.deepEqual(filled.knobs.get('core.model.provider').enum, PROVIDER_LIST['model.providers']);
  assert.equal(filled.knobs.get('core.model.provider').default, '');

  assert.throws(() => buildRegistry([coreDecl]), /model\.providers|list/i);

  const both = {
    name: 'demo',
    summary: 's',
    capabilities: [],
    slots: [],
    knobs: [
      {
        key: 'demo.x',
        type: 'string',
        enum: ['a'],
        enumFrom: 'demo.list',
        default: 'a',
        label: { en: 'X', ko: 'X' },
      },
    ],
  };
  assert.throws(() => buildRegistry([both], { 'demo.list': ['a'] }), /enum/i);
});

// ---------- openai ----------
test('openai compat: request shape, json mode, usage, key optional, errors', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'hi-oa' } }],
        usage: { prompt_tokens: 5, completion_tokens: 4 },
      }),
    };
  };
  const base = 'http://127.0.0.1:9/v1';
  const key = ['tok', 'en-', 'oa'].join('');
  const m = new OpenAICompatModel({ model: 'm-oa', key, baseUrl: base, fetchImpl });
  const out = await m.generate({ system: 'sys', prompt: 'ask', json: true });
  assert.equal(out.text, 'hi-oa');
  assert.deepEqual(out.usage, { input: 5, output: 4 });
  assert.equal(out.model, 'm-oa');
  assert.equal(seen.url, `${base}/chat/completions`);
  assert.equal(seen.init.headers.Authorization, `Bearer ${key}`);
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'ask' },
  ]);
  assert.deepEqual(body.response_format, { type: 'json_object' });

  seen = null;
  const noKey = new OpenAICompatModel({ model: 'm', key: '', baseUrl: base, fetchImpl });
  await noKey.generate({ prompt: 'p' });
  assert.equal(seen.init.headers.Authorization, undefined);
  assert.equal('Authorization' in seen.init.headers, false);

  const noUsage = new OpenAICompatModel({
    model: 'm',
    key: '',
    baseUrl: base,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'x' } }] }),
    }),
  });
  assert.deepEqual((await noUsage.generate({ prompt: 'p' })).usage, { input: 0, output: 0 });

  const bad = new OpenAICompatModel({
    model: 'm',
    key: '',
    baseUrl: base,
    fetchImpl: async () => ({ ok: false, status: 500 }),
  });
  await assert.rejects(bad.generate({ prompt: 'p' }), (e) => e.key === 'model.failed' && e.status === 500);
});

// ---------- anthropic ----------
test('anthropic: request shape, json appends to system, usage, no key, errors', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return {
      ok: true,
      json: async () => ({
        content: [
          { type: 'text', text: 'hello ' },
          { type: 'text', text: 'there' },
        ],
        usage: { input_tokens: 9, output_tokens: 3 },
      }),
    };
  };
  const key = ['tok', 'en-', 'an'].join('');
  const m = new AnthropicModel({ model: 'claude-x', key, fetchImpl });
  const out = await m.generate({ system: 'sys', prompt: 'ask', json: true });
  assert.equal(out.text, 'hello there');
  assert.deepEqual(out.usage, { input: 9, output: 3 });
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.init.headers['x-api-key'], key);
  assert.equal(seen.init.headers['anthropic-version'], '2023-06-01');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, 'claude-x');
  assert.equal(body.max_tokens, 8192);
  assert.equal(body.system.length, 1);
  assert.match(body.system[0].text, /sys/);
  assert.match(body.system[0].text, /Answer with JSON only/);
  assert.deepEqual(body.system[0].cache_control, { type: 'ephemeral' });
  assert.deepEqual(body.messages, [{ role: 'user', content: 'ask' }]);

  await assert.rejects(
    new AnthropicModel({ model: 'm', key: '', fetchImpl }).generate({ prompt: 'p' }),
    (e) => e.key === 'model.no_key',
  );

  const bad = new AnthropicModel({
    model: 'm',
    key,
    fetchImpl: async () => ({ ok: false, status: 500 }),
  });
  await assert.rejects(bad.generate({ prompt: 'p' }), (e) => e.key === 'model.failed' && e.status === 500);
});

// ---------- gemini via descriptor: missing key ----------
test('gemini and anthropic descriptors: missing key -> model.no_key', async () => {
  const map = buildProviders(BUILTIN_PROVIDERS);
  const gemini = map.get('gemini').create({ model: 'm', key: '', fetchImpl: async () => ({ ok: true }) });
  await assert.rejects(gemini.generate({ prompt: 'p' }), (e) => e.key === 'model.no_key');
  const anthropic = map.get('anthropic').create({ model: 'm', key: '', fetchImpl: async () => ({ ok: true }) });
  await assert.rejects(anthropic.generate({ prompt: 'p' }), (e) => e.key === 'model.no_key');
});

// ---------- createProvider helper ----------
test('createProvider: not_chosen, unknown, no_model, resolves defaults', async () => {
  const providers = buildProviders(BUILTIN_PROVIDERS);
  assert.throws(() => createProvider({ providers, provider: '' }), (e) => e.key === 'model.not_chosen');
  assert.throws(
    () => createProvider({ providers, provider: 'nope' }),
    (e) => e.key === 'model.unknown_provider',
  );
  assert.throws(
    () => createProvider({ providers, provider: 'openai', name: '', baseUrl: '', key: '' }),
    (e) => e.key === 'model.no_model',
  );

  const fake = new FakeModel([{ when: 'ping', reply: 'pong' }]);
  const p = createProvider({ providers, provider: 'fake', name: '', fake });
  assert.equal((await p.generate({ prompt: 'ping', system: '' })).text, 'pong');

  let seenUrl;
  const g = createProvider({
    providers,
    provider: 'gemini',
    name: '',
    key: ['k', 'ey'].join(''),
    fetchImpl: async (url) => {
      seenUrl = url;
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'g' }] } }],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
        }),
      };
    },
  });
  await g.generate({ prompt: 'p' });
  assert.match(seenUrl, /gemini-3\.8-flash/);
});

// ---------- settings change applies at once ----------
test('changing core.model.provider applies on the next generate without restart', async () => {
  const home = ensureHome(tmp());
  writeDemoProvider(path.join(home, 'providers'));
  const fake = new FakeModel([{ when: 'x', reply: 'from-fake' }]);
  const app = await createApp({ home, env: {}, fake });
  app.settings.set('core.model.provider', 'fake');
  assert.equal((await app.model.generate({ prompt: 'x', origin: 'user' })).text, 'from-fake');
  app.settings.set('core.model.provider', 'demo');
  assert.equal((await app.model.generate({ prompt: 'y', origin: 'user' })).text, 'demo-says-y');
});

// ---------- openai key from env / secrets file via app ----------
test('openai through slot: Authorization only when key present; base_url default', async () => {
  const home = ensureHome(tmp());
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'ok' } }], usage: {} }),
    };
  };
  // Direct descriptor path (app does not take fetchImpl); exercise createProvider as app does.
  const providers = buildProviders(BUILTIN_PROVIDERS);
  const noKey = createProvider({
    providers,
    provider: 'openai',
    name: 'llama',
    key: '',
    baseUrl: '',
    fetchImpl,
  });
  await noKey.generate({ prompt: 'p', system: '' });
  assert.equal(seen.url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal('Authorization' in seen.init.headers, false);

  const key = ['env', 'Key', '1'].join('');
  const withKey = createProvider({
    providers,
    provider: 'openai',
    name: 'llama',
    key,
    baseUrl: 'http://127.0.0.1:9/v1',
    fetchImpl,
  });
  await withKey.generate({ prompt: 'p', system: '' });
  assert.equal(seen.init.headers.Authorization, `Bearer ${key}`);
});

// ---------- filled enum reaches settings registry (web reads registry.knobs) ----------
test('registry knobs carry filled provider enum for settings UI', async () => {
  const home = ensureHome(tmp());
  writeDemoProvider(path.join(home, 'providers'));
  const app = await createApp({ home, env: {} });
  const knob = app.registry.knobs.get('core.model.provider');
  assert.ok(Array.isArray(knob.enum));
  assert.equal(knob.enum[0], '');
  assert.ok(knob.enum.includes('fake'));
  assert.ok(knob.enum.includes('demo'));
  assert.ok(knob.enum.includes('anthropic'));
});

// ---------- key reading through the app (env first, then secrets file) ----------
function writeKeyedProvider(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'keyed.js'),
    `export const provider = {
  name: 'keyed',
  label: { en: 'Keyed', ko: '키' },
  needsKey: true,
  defaultModel: 'k-1',
  defaultBaseUrl: '',
  create({ key }) {
    return { async generate() { return { text: 'key=' + key, model: 'k-1', usage: { input: 1, output: 1 } }; } };
  },
};
`,
  );
}

test('app reads the key from <NAME>_API_KEY, else secrets/<name>.key; needsKey enforced for personal providers', async () => {
  const home = ensureHome(tmp());
  writeKeyedProvider(path.join(home, 'providers'));
  const noKey = await createApp({ home, env: {} });
  noKey.settings.set('core.model.provider', 'keyed');
  await assert.rejects(noKey.model.generate({ prompt: 'p', origin: 'user' }), (e) => e.key === 'model.no_key');
  assert.equal([...noKey.ledger.entries({ kind: 'model.usage' })].length, 0);

  const fileKey = ['file', 'Val'].join('');
  fs.writeFileSync(path.join(home, 'secrets', 'keyed.key'), `${fileKey}\n`);
  const fromFile = await createApp({ home, env: {} });
  assert.equal((await fromFile.model.generate({ prompt: 'p', origin: 'user' })).text, `key=${fileKey}`);

  const envKey = ['env', 'Val'].join('');
  const fromEnv = await createApp({ home, env: { KEYED_API_KEY: envKey } });
  assert.equal((await fromEnv.model.generate({ prompt: 'p', origin: 'user' })).text, `key=${envKey}`);
});

// ---------- builtin descriptor defaults ----------
test('builtin provider defaults match the spec', () => {
  const byName = Object.fromEntries(BUILTIN_PROVIDERS.map((p) => [p.name, p]));
  assert.equal(byName.gemini.needsKey, true);
  assert.equal(byName.gemini.defaultModel, 'gemini-3.8-flash');
  assert.equal(byName.openai.needsKey, false);
  assert.equal(byName.openai.defaultBaseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(byName.openai.defaultModel, '');
  assert.equal(byName.anthropic.needsKey, true);
  assert.equal(byName.anthropic.defaultModel, 'claude-sonnet-5-5');
  assert.equal(byName.fake.needsKey, false);
});

test('caching: marked pieces become marked blocks; read-back tokens are reported apart (D-967)', async () => {
  let body;
  const usage = { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 4000, output_tokens: 7 };
  const fetchImpl = async (url, init) => {
    body = JSON.parse(init.body);
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }], usage }) };
  };
  const m = new AnthropicModel({ model: 'claude-x', key: ['k', 'ey'].join(''), fetchImpl });
  const parts = ['head\n', 'one\n', 'two\n', 'tail'];
  const out = await m.generate({ system: 's', prompt: parts.join(''), parts, marks: [0, 2] });
  assert.deepEqual(out.usage, { input: 150, output: 7, cached: 4000 });
  const c = body.messages[0].content;
  assert.deepEqual(c.map((b) => b.text), parts);
  assert.deepEqual(c.map((b) => Boolean(b.cache_control)), [true, false, true, false]);
  // with the system mark, at most four in all
  assert.equal(userContent('x', ['a', 'b', 'c', 'd', 'e'], [0, 1, 2, 3]).filter((b) => b.cache_control).length, 3);
  // no pieces or no marks: plain text as before
  assert.equal(userContent('p', undefined, [0]), 'p');
  assert.equal(userContent('p', ['p'], []), 'p');
  // providers that cache on their own: the read-back part is not counted as fresh input
  assert.deepEqual(openaiUsage({ prompt_tokens: 1000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 800 } }), { input: 200, output: 5, cached: 800 });
  assert.deepEqual(openaiUsage({ prompt_tokens: 10, completion_tokens: 5 }), { input: 10, output: 5 });
  assert.deepEqual(geminiUsage({ promptTokenCount: 1000, cachedContentTokenCount: 600, candidatesTokenCount: 4 }), { input: 400, output: 4, cached: 600 });
});

test('gemini: same request as the original system (endpoint, key header, json mode); a cut answer fails', async () => {
  let seen;
  const reply = (data) => async (url, init) => {
    seen = { url, init };
    return { ok: true, json: async () => data };
  };
  const key = ['tok', 'en-', 'ge'].join('');
  const ok = new GeminiModel({ name: 'gemini-3.8-flash', apiKey: key, fetchImpl: reply({ candidates: [{ content: { parts: [{ text: 'a' }, { text: 'b' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2 } }) });
  const out = await ok.generate({ system: 'sys', prompt: 'ask', json: true });
  assert.equal(out.text, 'ab');
  assert.deepEqual(out.usage, { input: 7, output: 2 });
  assert.equal(seen.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent');
  assert.equal(seen.init.headers['x-goog-api-key'], key);
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'ask' }] }]);
  assert.deepEqual(body.systemInstruction, { parts: [{ text: 'sys' }] });
  assert.equal(body.generationConfig.responseMimeType, 'application/json');

  const fails = async (data, re) => {
    const m = new GeminiModel({ name: 'g', apiKey: key, fetchImpl: reply(data) });
    await assert.rejects(m.generate({ prompt: 'p' }), (e) => e.key === 'model.failed' && re.test(e.message));
  };
  await fails({ candidates: [{ content: { parts: [{ text: 'half' }] }, finishReason: 'MAX_TOKENS' }] }, /cut off/);
  await fails({ candidates: [{ content: { parts: [] }, finishReason: 'SAFETY' }] }, /SAFETY/);
  await fails({ promptFeedback: { blockReason: 'OTHER' } }, /blocked: OTHER/);
  await fails({}, /no answer/);
  const noFinish = new GeminiModel({ name: 'g', apiKey: key, fetchImpl: reply({ candidates: [{ content: { parts: [{ text: 'x' }] } }] }) });
  assert.equal((await noFinish.generate({ prompt: 'p' })).text, 'x');
});

test('anthropic and openai: a cut or refused answer fails with its reason', async () => {
  const key = ['tok', 'en-', 'xx'].join('');
  const reply = (data) => async () => ({ ok: true, json: async () => data });
  const an = (data) => new AnthropicModel({ model: 'm', key, fetchImpl: reply(data) }).generate({ prompt: 'p' });
  await assert.rejects(an({ content: [{ type: 'text', text: 'half' }], stop_reason: 'max_tokens' }), (e) => e.key === 'model.failed' && /cut off/.test(e.message));
  await assert.rejects(an({ content: [], stop_reason: 'refusal' }), (e) => e.key === 'model.failed' && /declined/.test(e.message));
  assert.equal((await an({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' })).text, 'ok');
  const oa = (data) => new OpenAICompatModel({ model: 'm', key, baseUrl: 'http://127.0.0.1:9/v1', fetchImpl: reply(data) }).generate({ prompt: 'p' });
  await assert.rejects(oa({ choices: [{ message: { content: 'half' }, finish_reason: 'length' }] }), (e) => e.key === 'model.failed' && /cut off/.test(e.message));
  await assert.rejects(oa({ choices: [{ message: { content: '' }, finish_reason: 'content_filter' }] }), (e) => /filtered/.test(e.message));
  assert.equal((await oa({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })).text, 'ok');
});

test('a key goes only where it was sent: no redirect is followed, and every call has a time limit', async () => {
  const { GeminiModel } = await import('../src/core/model/gemini.js');
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(init);
    return { ok: false, status: 500 };
  };
  const key = ['k', 'ey'].join('');
  const all = [
    new OpenAICompatModel({ model: 'm', key, baseUrl: 'http://127.0.0.1:9/v1', fetchImpl }),
    new AnthropicModel({ model: 'm', key, fetchImpl }),
    new GeminiModel({ name: 'm', apiKey: key, fetchImpl }),
  ];
  for (const m of all) await assert.rejects(m.generate({ prompt: 'p' }));
  assert.equal(seen.length, 3);
  for (const init of seen) {
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test('a key file with a line break or a byte-order mark inside still gives a clean key', async () => {
  const home = ensureHome(tmp());
  writeKeyedProvider(path.join(home, 'providers'));
  fs.writeFileSync(path.join(home, 'secrets', 'keyed.key'), `${String.fromCodePoint(0xfeff)}abc\r\ndef\n`);
  const app = await createApp({ home, env: {} });
  app.settings.set('core.model.provider', 'keyed');
  assert.equal((await app.model.generate({ prompt: 'p', origin: 'user' })).text, 'key=abcdef');
});
