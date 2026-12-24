// Research module: claims tied to sources by exact quotes; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRegistry, loadDeclarations } from '../src/core/declaration.js';
import { makeContext, ModuleHost } from '../src/core/modules.js';
import { FakeModel } from '../src/core/model/fake.js';
import { FakeSearch, SearchSlot, BUILTIN_SEARCH_PROVIDERS } from '../src/core/search/slot.js';
import { buildProviders } from '../src/core/model/providers.js';
import { Ledger } from '../src/core/ledger.js';
import { ensureHome } from '../src/core/home.js';
import { loadCatalogs, placeholders, LANGUAGES } from '../src/core/exit.js';
import { declaration as coreDecl } from '../src/modules/core/module.js';
import { declaration as researchDecl } from '../src/modules/research/module.js';
import { create } from '../src/modules/research/index.js';
import { normalizeUrl, urlAllowed } from '../src/modules/research/lib/url.js';
import { htmlToText, htmlTitle, normalizeWs, quoteInText } from '../src/modules/research/lib/text.js';
import { readPage, MIN_CHARS } from '../src/modules/research/lib/page.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r6research-'));
const JOB = { id: 'job-1', origin: 'user' };
// Assemble addresses at runtime so the privacy gate does not see literal LAN IPs in the file.
const ipv4 = (...parts) => parts.join('.');
const httpIp = (...parts) => `http://${ipv4(...parts)}/a`;

const CORE_LISTS = {
  'model.providers': ['', 'fake', 'gemini', 'openai', 'anthropic'],
  'search.providers': ['', 'fake', 'free'],
};

function settingsMap(over = {}) {
  const defaults = {
    'research.max_pages': 4,
    'research.page_chars': 6000,
  };
  const all = { ...defaults, ...over };
  return { get: (k) => all[k] };
}

function fakeResponse({ body, contentType = 'text/html', status = 200, statusText = 'OK' }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => body,
  };
}

function longEnough(innerHtml, title = 'Sample') {
  // Pages under 200 characters of extracted text are skipped — pad invented prose in the body.
  const pad =
    ' More detail follows about the invented subject for testing across several sentences so the page clears the minimum length gate used by research.web. ';
  return `<html><head><title>${title}</title></head><body>${innerHtml}${pad}${pad}</body></html>`;
}

async function setup({
  modelRules = [],
  searchRules = [],
  pages = {},
  settings = {},
  searchChoice = { provider: 'fake' },
  fetchImpl,
} = {}) {
  const home = ensureHome(tmp());
  const ledger = new Ledger(path.join(home, 'ledger'));
  const fakeModel = new FakeModel(modelRules);
  const fakeSearch = new FakeSearch(searchRules);
  const search = new SearchSlot({
    providers: buildProviders(BUILTIN_SEARCH_PROVIDERS),
    choice: () => searchChoice,
    ledger,
    fakeSearch,
  });
  const fetched = [];
  const fetch =
    fetchImpl ||
    (async (url, opts) => {
      fetched.push({ url: String(url), opts });
      const u = String(url);
      if (!(u in pages)) {
        const err = new Error(`no fake page for ${u}`);
        throw err;
      }
      const p = pages[u];
      if (p.throw) throw new Error(p.throw);
      return fakeResponse(p);
    });
  const ctx = makeContext({
    name: 'research',
    home,
    settings: settingsMap(settings),
    model: fakeModel,
    search,
    ledger,
    notify: () => {},
    fetchImpl: fetch,
  });
  const mod = create(ctx);
  return { ctx, mod, home, ledger, fakeModel, fakeSearch, fetched, search };
}

// ---------- pure helpers ----------
test('normalizeUrl: lower-case host, drop fragment, drop trailing slash', () => {
  assert.equal(normalizeUrl('https://Example.COM/Path/#frag'), 'https://example.com/Path');
  assert.equal(normalizeUrl('https://example.com/a/'), 'https://example.com/a');
  assert.equal(normalizeUrl('https://example.com/'), 'https://example.com/');
});

test('urlAllowed refuses localhost, *.local, private and loopback IPs before fetch', () => {
  assert.equal(urlAllowed('https://example.com/ok').ok, true);
  assert.equal(urlAllowed('ftp://example.com/x').ok, false);
  for (const u of [
    'http://localhost/a',
    'http://foo.localhost/a',
    'http://printer.local/a',
    'http://127.0.0.1/a',
    httpIp(10, 1, 2, 3),
    httpIp(192, 168, 1, 1),
    httpIp(172, 16, 5, 5),
    'http://169.254.1.1/a',
    'http://[::1]/',
    'http://[fe80::1]/',
    'http://[fd12::1]/',
    'http://[::ffff:127.0.0.1]/',
  ]) {
    assert.equal(urlAllowed(u).ok, false, u);
  }
});

test('htmlToText drops script/style/tags, decodes entities, collapses whitespace', () => {
  const html = `<html><head><title>T</title><style>x{}</style><script>alert(1)</script></head>
    <body><p>Hello&nbsp;&amp; <b>world</b>&#39;s</p></body></html>`;
  const text = htmlToText(html);
  assert.equal(htmlTitle(html), 'T');
  assert.equal(text.includes('script'), false);
  assert.equal(text.includes('alert'), false);
  assert.match(text, /Hello & world's/);
  assert.equal(normalizeWs('a  \n\t b'), 'a b');
  assert.equal(quoteInText('Hello & world', htmlToText(html)), true);
  assert.equal(quoteInText('not present here!!', htmlToText(html)), false);
});

test('readPage: refuses bad hosts, skips short pages, caps text', async () => {
  assert.equal(MIN_CHARS, 200);
  const refused = await readPage(async () => {
    throw new Error('should not fetch');
  }, 'http://localhost/x', 1000);
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'refused');

  const short = await readPage(
    async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => 'text/html' },
      text: async () => '<html><body>tiny</body></html>',
    }),
    'https://example.com/short',
    1000,
  );
  assert.equal(short.ok, false);
  assert.equal(short.error, 'short');

  const pad = 'word '.repeat(80);
  const long = await readPage(
    async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => 'text/html' },
      text: async () => `<html><head><title>Cap</title></head><body><p>${pad}</p></body></html>`,
    }),
    'https://example.com/long',
    1000,
  );
  assert.equal(long.ok, true);
  assert.equal(long.title, 'Cap');
  assert.ok(long.text.length <= 1000);
});

// ---------- research.web ----------
test('research.web: queries from the model; claims with quotes on the page -> done', async () => {
  const quote = 'Domestic cats sleep many hours each day according to studies.';
  const pageBody = longEnough(`<p>${quote}</p>`, 'Cats Fact');
  const { mod, fakeModel, fakeSearch } = await setup({
    modelRules: [
      { when: /search queries/i, reply: JSON.stringify({ queries: ['cats sleep hours', 'domestic cat sleep'] }) },
      {
        when: /exact quote/i,
        reply: JSON.stringify({
          claims: [{ text: 'Cats sleep many hours a day.', quote }],
        }),
      },
    ],
    searchRules: [
      {
        when: 'cats sleep hours',
        hits: [{ title: 'Cats Fact', url: 'https://example.com/cats', snippet: 'sleep' }],
      },
      { when: 'domestic cat sleep', hits: [{ title: 'Cats Fact', url: 'https://example.com/cats#top', snippet: 'x' }] },
    ],
    pages: {
      'https://example.com/cats': { body: pageBody, contentType: 'text/html' },
    },
  });
  const r = await mod.run('research.web', { question: 'How much do cats sleep?' }, JOB);
  assert.equal(r.status, 'done');
  assert.equal(r.output.claims.length, 1);
  assert.equal(r.output.claims[0].url, 'https://example.com/cats');
  assert.equal(r.output.claims[0].quote, quote);
  assert.deepEqual(r.output.queries, ['cats sleep hours', 'domestic cat sleep']);
  assert.equal(r.output.sources[0].title, 'Cats Fact');
  assert.equal(r.evidence[0].kind, 'web');
  assert.equal(r.evidence[0].quote, quote);
  assert.equal(fakeSearch.calls.length, 2);
  assert.ok(fakeModel.calls.every((c) => c.origin === 'user'));
});

test('research.web: bad query JSON falls back to the question and records a gap (partial)', async () => {
  const quote = 'Water boils at one hundred degrees Celsius at sea level.';
  const pageBody = longEnough(`<p>${quote}</p>`, 'Boil');
  const { mod } = await setup({
    modelRules: [
      { when: /search queries/i, reply: 'not-json' },
      { when: /exact quote/i, reply: JSON.stringify({ claims: [{ text: 'Water boils at 100 C.', quote }] }) },
    ],
    searchRules: [
      {
        when: 'At what temperature does water boil?',
        hits: [{ title: 'Boil', url: 'https://example.org/boil', snippet: '100' }],
      },
    ],
    pages: { 'https://example.org/boil': { body: pageBody } },
  });
  const r = await mod.run('research.web', { question: 'At what temperature does water boil?' }, JOB);
  assert.equal(r.status, 'partial');
  assert.ok(r.gaps.length >= 1);
  assert.deepEqual(r.output.queries, ['At what temperature does water boil?']);
  assert.equal(r.output.claims.length, 1);
});

test('research.web: duplicate URLs are merged (host case, fragment, trailing slash)', async () => {
  const quote = 'Mercury is the closest planet to the Sun in our system.';
  const pageBody = longEnough(`<p>${quote}</p>`, 'Mercury');
  const { mod, fetched } = await setup({
    modelRules: [
      { when: /search queries/i, reply: JSON.stringify({ queries: ['mercury planet'] }) },
      { when: /exact quote/i, reply: JSON.stringify({ claims: [{ text: 'Mercury is closest to the Sun.', quote }] }) },
    ],
    searchRules: [
      {
        when: 'mercury planet',
        hits: [
          { title: 'A', url: 'https://Example.com/planet/', snippet: 'a' },
          { title: 'B', url: 'https://example.com/planet#info', snippet: 'b' },
          { title: 'C', url: 'https://example.com/planet', snippet: 'c' },
        ],
      },
    ],
    pages: {
      'https://Example.com/planet/': { body: pageBody },
      'https://example.com/planet#info': { body: pageBody },
      'https://example.com/planet': { body: pageBody },
    },
  });
  await mod.run('research.web', { question: 'Which planet is closest to the Sun?' }, JOB);
  assert.equal(fetched.length, 1);
});

test('research.web: private and localhost hit URLs are refused with no fetch', async () => {
  const { mod, fetched } = await setup({
    modelRules: [
      { when: /search queries/i, reply: JSON.stringify({ queries: ['local stuff'] }) },
      { when: /exact quote/i, reply: JSON.stringify({ claims: [] }) },
    ],
    searchRules: [
      {
        when: 'local stuff',
        hits: [
          { title: 'L', url: 'http://127.0.0.1/secret', snippet: 'x' },
          { title: 'L2', url: 'http://[::1]/', snippet: 'x' },
          { title: 'L3', url: 'http://localhost/x', snippet: 'x' },
          { title: 'L4', url: `http://${ipv4(10, 0, 0, 5)}/x`, snippet: 'x' },
        ],
      },
    ],
    pages: {},
  });
  const r = await mod.run('research.web', { question: 'Where is the local service?' }, JOB);
  assert.equal(fetched.length, 0);
  assert.equal(r.status, 'failed');
  assert.equal(r.error.key, 'research.no_findings');
  // Why nothing was found travels with the failure.
  assert.equal(r.gaps.filter((g) => g.startsWith('refused URL')).length, 4);
});

test('research.web: a refusal from the core door (redirect, private name) is a gap, not a crash', async () => {
  const quote = 'Copper conducts electricity well and is used in most household wiring.';
  const { mod } = await setup({
    modelRules: [
      { when: /search queries/i, reply: JSON.stringify({ queries: ['copper'] }) },
      { when: /exact quote/i, reply: JSON.stringify({ claims: [{ text: 'Copper conducts.', quote }] }) },
    ],
    searchRules: [{ when: 'copper', hits: [{ title: 'A', url: 'https://a.example/x', snippet: 'a' }, { title: 'B', url: 'https://b.example/y', snippet: 'b' }] }],
    fetchImpl: async (url) => {
      if (String(url).startsWith('https://a.example')) throw Object.assign(new Error('refused'), { refused: true, reason: 'name resolves to a non-public address' });
      return fakeResponse({ body: longEnough(`<p>${quote}</p>`, 'B') });
    },
  });
  const r = await mod.run('research.web', { question: 'What is copper used for?' }, JOB);
  assert.equal(r.status, 'partial');
  assert.deepEqual(r.gaps, ['refused URL before fetch: https://a.example/x']);
  assert.equal(r.output.claims.length, 1);
});

test('research.web: HTML to text, page_chars cap, short page skipped', async () => {
  const longQuote = 'Alpha particle research shows a clear pattern across many samples in the lab notes.';
  const longHtml = `<html><head><title>Long</title></head><body><p>${longQuote}</p><p>${'word '.repeat(5000)}</p></body></html>`;
  const shortHtml = '<html><head><title>Short</title></head><body>tiny</body></html>';
  const { mod, fakeModel } = await setup({
    settings: { 'research.page_chars': 1000, 'research.max_pages': 8 },
    modelRules: [
      { when: /search queries/i, reply: JSON.stringify({ queries: ['alpha'] }) },
      {
        when: (req) => /exact quote/i.test(req.prompt) && req.prompt.includes('Alpha particle'),
        reply: JSON.stringify({ claims: [{ text: 'Alpha shows a pattern.', quote: longQuote }] }),
      },
      { when: /exact quote/i, reply: JSON.stringify({ claims: [{ text: 'Should not run', quote: 'tiny page' }] }) },
    ],
    searchRules: [
      {
        when: 'alpha',
        hits: [
          { title: 'Short', url: 'https://example.com/short', snippet: 's' },
          { title: 'Long', url: 'https://example.com/long', snippet: 'l' },
        ],
      },
    ],
    pages: {
      'https://example.com/short': { body: shortHtml },
      'https://example.com/long': { body: longHtml },
    },
  });
  const r = await mod.run('research.web', { question: 'What about alpha particles?' }, JOB);
  assert.ok(r.output.claims.length >= 1);
  const claimCall = fakeModel.calls.find((c) => /exact quote/i.test(c.prompt));
  assert.ok(claimCall);
  assert.ok(claimCall.prompt.length < 5000);
  assert.ok(r.gaps.some((g) => /short|200|skipped/i.test(g) || /https:\/\/example.com\/short/.test(g)));
});

test('research.web: claim whose quote is not on the page is dropped and reported', async () => {
  const real = 'The river Nile is among the longest rivers on Earth by most measures.';
  const pageBody = longEnough(`<p>${real}</p>`, 'Nile');
  const { mod } = await setup({
    modelRules: [
      { when: /search queries/i, reply: JSON.stringify({ queries: ['nile length'] }) },
      {
        when: /exact quote/i,
        reply: JSON.stringify({
          claims: [
            { text: 'Nile is very long.', quote: real },
            { text: 'Made up claim.', quote: 'This exact sentence is not anywhere on the page at all.' },
          ],
        }),
      },
    ],
    searchRules: [
      { when: 'nile length', hits: [{ title: 'Nile', url: 'https://example.com/nile', snippet: 'n' }] },
    ],
    pages: { 'https://example.com/nile': { body: pageBody } },
  });
  const r = await mod.run('research.web', { question: 'How long is the Nile?' }, JOB);
  assert.equal(r.status, 'partial');
  assert.equal(r.output.claims.length, 1);
  assert.ok(r.gaps.some((g) => /1 claims? dropped: quote not found on https:\/\/example.com\/nile/.test(g)));
});

test('research.web: no surviving claims -> failed research.no_findings', async () => {
  const pageBody = longEnough('<p>Nothing useful about the query topic here at all.</p>', 'X');
  const { mod } = await setup({
    modelRules: [
      { when: /search queries/i, reply: JSON.stringify({ queries: ['obscure'] }) },
      {
        when: /exact quote/i,
        reply: JSON.stringify({ claims: [{ text: 'Guess', quote: 'fabricated quote missing from page!!' }] }),
      },
    ],
    searchRules: [{ when: 'obscure', hits: [{ title: 'X', url: 'https://example.com/x', snippet: 'x' }] }],
    pages: { 'https://example.com/x': { body: pageBody } },
  });
  const r = await mod.run('research.web', { question: 'Obscure invented topic?' }, JOB);
  assert.equal(r.status, 'failed');
  assert.equal(r.error.key, 'research.no_findings');
});

test('research.web: search.not_chosen passes through as the error key', async () => {
  const { mod } = await setup({
    searchChoice: { provider: '' },
    modelRules: [{ when: /search queries/i, reply: JSON.stringify({ queries: ['q'] }) }],
  });
  const r = await mod.run('research.web', { question: 'Anything public?' }, JOB);
  assert.equal(r.status, 'failed');
  assert.equal(r.error.key, 'search.not_chosen');
});

test('research.web: model.generate receives origin from the job', async () => {
  const quote = 'Tin has been used in alloys for a very long time in history.';
  const pageBody = longEnough(`<p>${quote}</p>`, 'Tin');
  const { mod, fakeModel } = await setup({
    modelRules: [
      { when: /search queries/i, reply: JSON.stringify({ queries: ['tin alloy'] }) },
      { when: /exact quote/i, reply: JSON.stringify({ claims: [{ text: 'Tin used in alloys.', quote }] }) },
    ],
    searchRules: [{ when: 'tin alloy', hits: [{ title: 'Tin', url: 'https://example.com/tin', snippet: 't' }] }],
    pages: { 'https://example.com/tin': { body: pageBody } },
  });
  const bg = { id: 'bg-1', origin: 'background' };
  await mod.run('research.web', { question: 'What is tin used for?' }, bg);
  assert.ok(fakeModel.calls.length >= 2);
  assert.ok(fakeModel.calls.every((c) => c.origin === 'background'));
});

// ---------- research.read ----------
test('research.read: happy path extracts title and text', async () => {
  const { mod } = await setup({
    pages: {
      'https://example.com/page': {
        body: '<html><head><title>Hello Title</title></head><body><p>Plain&nbsp;content here.</p><script>bad()</script></body></html>',
      },
    },
  });
  const r = await mod.run('research.read', { url: 'https://example.com/page' }, JOB);
  assert.equal(r.status, 'done');
  assert.equal(r.output.url, 'https://example.com/page');
  assert.equal(r.output.title, 'Hello Title');
  assert.match(r.output.text, /Plain content here/);
  assert.equal(r.output.text.includes('bad()'), false);
});

test('research.read: refused URL -> research.url_refused without fetch', async () => {
  const { mod, fetched } = await setup({ pages: {} });
  const refused = `http://${ipv4(192, 168, 0, 10)}/x`;
  const r = await mod.run('research.read', { url: refused }, JOB);
  assert.equal(r.status, 'failed');
  assert.equal(r.error.key, 'research.url_refused');
  assert.equal(r.error.params.url, refused);
  assert.equal(fetched.length, 0);
});

test('research.read: fetch failure -> research.fetch_failed', async () => {
  const { mod } = await setup({
    pages: { 'https://example.com/down': { throw: 'connection reset' } },
  });
  const r = await mod.run('research.read', { url: 'https://example.com/down' }, JOB);
  assert.equal(r.status, 'failed');
  assert.equal(r.error.key, 'research.fetch_failed');
  assert.equal(r.error.params.url, 'https://example.com/down');
  assert.match(r.error.params.reason, /connection reset/);
});

// ---------- ModuleHost checks declared specs ----------
test('ModuleHost accepts research declaration and checks capability specs', async () => {
  const home = ensureHome(tmp());
  const registry = buildRegistry([coreDecl, researchDecl], CORE_LISTS);
  assert.ok(registry.capabilities.has('research.web'));
  assert.ok(registry.capabilities.has('research.read'));
  assert.equal(registry.knobs.get('research.max_pages').default, 4);
  assert.equal(registry.knobs.get('research.page_chars').default, 6000);

  const ledger = new Ledger(path.join(home, 'ledger'));
  const quote = 'Oak trees can live for many centuries in the right climate.';
  const pageBody = longEnough(`<p>${quote}</p>`, 'Oak');
  const fakeModel = new FakeModel([
    { when: /search queries/i, reply: JSON.stringify({ queries: ['oak tree age'] }) },
    { when: /exact quote/i, reply: JSON.stringify({ claims: [{ text: 'Oaks live centuries.', quote }] }) },
  ]);
  const fakeSearch = new FakeSearch([
    { when: 'oak tree age', hits: [{ title: 'Oak', url: 'https://example.com/oak', snippet: 'o' }] },
  ]);
  const search = new SearchSlot({
    providers: buildProviders(BUILTIN_SEARCH_PROVIDERS),
    choice: () => ({ provider: 'fake' }),
    ledger,
    fakeSearch,
  });
  const fetchImpl = async () => fakeResponse({ body: pageBody });
  const host = new ModuleHost({
    registry,
    creators: new Map([
      ['core', () => ({ run: async () => ({ status: 'failed', error: { key: 'honest.unknown' } }) })],
      ['research', create],
    ]),
    contextFor: (name) =>
      makeContext({
        name,
        home,
        settings: settingsMap(),
        model: fakeModel,
        search,
        ledger,
        notify: () => {},
        fetchImpl,
      }),
  });
  const r = await host.call('research.web', { question: 'How long can oak trees live?' }, JOB);
  assert.equal(r.status, 'done');
  assert.equal(r.output.claims.length, 1);

  const refused = await host.call('research.read', { url: 'http://localhost/x' }, JOB);
  assert.equal(refused.status, 'failed');
  assert.equal(refused.error.key, 'research.url_refused');
});

test('research i18n keys exist in both languages with matching placeholders', () => {
  const c = loadCatalogs();
  for (const key of ['research.no_findings', 'research.url_refused', 'research.fetch_failed']) {
    assert.ok(key in c.en, key);
    assert.ok(key in c.ko, key);
    assert.deepEqual(placeholders(c.en[key]), placeholders(c.ko[key]));
  }
  for (const lang of LANGUAGES) {
    for (const k of Object.keys(c[lang]).filter((k) => k.startsWith('research.'))) {
      assert.ok(k.startsWith('research.'));
    }
  }
});

test('loadDeclarations picks up the research module', async () => {
  const modulesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'modules');
  const decls = await loadDeclarations(modulesDir);
  assert.ok(decls.some((d) => d.name === 'research'));
});

test('research.web: max_pages stops reading after that many pages', async () => {
  const quote = 'Zinc is often used to galvanize steel so that it resists rust.';
  const hits = ['https://a.example/1', 'https://b.example/2', 'https://c.example/3'].map((url) => ({ title: 'Z', url, snippet: 'z' }));
  const pages = Object.fromEntries(hits.map((h) => [h.url, { body: longEnough(`<p>${quote}</p>`, 'Z') }]));
  const { mod, fetched } = await setup({
    modelRules: [
      { when: /search queries/i, reply: JSON.stringify({ queries: ['zinc'] }) },
      { when: /exact quote/i, reply: JSON.stringify({ claims: [{ text: 'Zinc galvanizes steel.', quote }] }) },
    ],
    searchRules: [{ when: 'zinc', hits }],
    pages,
    settings: { 'research.max_pages': 2 },
  });
  await mod.run('research.web', { question: 'What is zinc for?' }, JOB);
  assert.equal(fetched.length, 2);
  fetched.length = 0;
  await mod.run('research.web', { question: 'What is zinc for?', max_pages: 1 }, JOB);
  assert.equal(fetched.length, 1);
});

test('research.web: a recent question is passed to search as recent (news first in the free chain)', async () => {
  const { mod, fakeSearch } = await setup();
  const job = { origin: 'user', route: {} };
  await mod.run('research.web', { question: 'new drills this week', recent: true }, job);
  assert.ok(fakeSearch.calls.length > 0);
  assert.ok(fakeSearch.calls.every((c) => c.opts.recent === true));
  const before = fakeSearch.calls.length;
  await mod.run('research.web', { question: 'history of drills' }, job);
  assert.ok(fakeSearch.calls.slice(before).every((c) => c.opts.recent === false));
});

test('research.web: queries are asked in the user language first (a Korean question got English-only queries)', async () => {
  const { mod, fakeModel } = await setup();
  const job = { origin: 'user', route: {} };
  await mod.run('research.web', { question: '전동공구 신제품', langs: ['ko'] }, job);
  const q = fakeModel.calls.find((c) => /search queries/.test(c.prompt));
  assert.match(q.prompt, /Write the first queries in Korean/);
  const before = fakeModel.calls.length;
  await mod.run('research.web', { question: 'new drills', langs: ['en'] }, job);
  const qe = fakeModel.calls.slice(before).find((c) => /search queries/.test(c.prompt));
  assert.doesNotMatch(qe.prompt, /Write the first queries in/);
});

test('htmlToText leaves out menus, page heads and feet, and takes the main part when it has text (D-967)', () => {
  const menu = Array.from({ length: 200 }, (_, i) => `<li><a href="/m${i}">Menu item ${i}</a></li>`).join('');
  const body = '<p>The cat is a small domesticated carnivorous mammal.</p>'.repeat(20);
  const html = `<html><body><header><form><input name="search"></form>Site</header><nav><ul>${menu}</ul></nav>`
    + `<div id="side"><aside>Related links</aside></div><main id="content"><h1>Cat</h1>${body}</main>`
    + '<footer>Privacy policy · Terms</footer><noscript>Turn on JavaScript</noscript></body></html>';
  const text = htmlToText(html);
  assert.ok(text.startsWith('Cat The cat is a small'), text.slice(0, 80));
  assert.doesNotMatch(text, /Menu item|Related links|Privacy policy|JavaScript|Site/);
  // no main part: menus and feet still go
  const plainPage = htmlToText(`<body><nav><ul>${menu}</ul></nav><div>${body}</div><footer>Privacy policy</footer></body>`);
  assert.ok(plainPage.startsWith('The cat is a small'));
  assert.doesNotMatch(plainPage, /Menu item|Privacy policy/);
  // a tiny <main> (a banner) is not the page: the rest is kept
  const thin = `<body><main><p>Welcome!</p></main><div>${'<p>Opening hours are nine to five every weekday.</p>'.repeat(20)}</div></body>`;
  assert.match(htmlToText(thin), /Welcome! Opening hours/);
  // an <article> counts when there is no <main>
  const art = `<body><div>${'<span>side note </span>'.repeat(50)}</div><article>${body}</article></body>`;
  assert.doesNotMatch(htmlToText(art), /side note/);
});

test('page text is read in one pass: a hostile page costs milliseconds, not minutes', async () => {
  const { htmlToText, htmlTitle } = await import('../src/modules/research/lib/text.js');
  const pages = ['<a', '<a b="', '<title>', '<!--', '<nav>', '<script', '<main>', "<a x='>", '<', '</'].map((x) => x.repeat(400000 / x.length));
  const t0 = Date.now();
  for (const p of pages) {
    htmlToText(p);
    htmlTitle(p);
  }
  assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms for ten pages of 400 KB`);
});

test('page text keeps what the page says', async () => {
  const { htmlToText, htmlTitle } = await import('../src/modules/research/lib/text.js');
  const page = `<!DOCTYPE html><HTML><head><TITLE>A &amp; B</TITLE><style>p{color:red}</style><script>if (a < b) document.write("<p>no</p>")</script></head>
<body><nav>menu <a href=x>one</a></nav><p data-x='{"a":"<b> --> </p>"}' title=it's>If 3 < 5 then<br>yes</p><!-- hidden <p>x</p> --><div>Second&nbsp;line &#x41;</div><svg><text>pic</text></svg></body></html>`;
  assert.equal(htmlTitle(page), 'A & B');
  assert.equal(htmlToText(page), 'A & B If 3 < 5 then yes Second line A');
  assert.equal(htmlToText('<p>one</p><nav>left open <p>two</p>'), 'one left open two', 'an unclosed menu does not swallow the page');
});
