// Built-in search providers: request shape, reading hits, refusals, and the keyless fallback.
// No network: every call goes to a stand-in fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildProviders } from '../src/core/model/providers.js';
import { BUILTIN_SEARCH_PROVIDERS, SearchSlot } from '../src/core/search/slot.js';
import { FREE_ENOUGH, FREE_ORDER, FREE_ORDER_RECENT, plainText, WEB_SEARCH_PROVIDERS } from '../src/core/search/providers.js';
import { Ledger } from '../src/core/ledger.js';
import { createApp } from '../src/app.js';
import { FakeModel } from '../src/core/model/fake.js';

const job = { origin: 'user' };
const byName = Object.fromEntries(WEB_SEARCH_PROVIDERS.map((p) => [p.name, p]));

// routes: [{ match: /re/, status?, body }] — first match answers; every call is kept.
function standIn(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const r = routes.find((x) => x.match.test(String(url)));
    if (!r) throw new Error(`no route for ${url}`);
    if (r.throws) throw r.throws;
    const status = r.status || 200;
    const body = () => (typeof r.body === 'function' ? r.body(url, init) : r.body);
    return { status, ok: status >= 200 && status < 300, json: async () => body(), text: async () => body() };
  };
  return { fetchImpl, calls };
}

const headerOf = (init, name) => {
  const h = init.headers || {};
  const k = Object.keys(h).find((x) => x.toLowerCase() === name);
  return k ? h[k] : undefined;
};

const SAMPLES = {
  kakao: { match: /dapi\.kakao\.com\/v2\/search\/web\?query=/, body: { documents: [{ title: '<b>누리호</b> 발사', url: 'https://a.example/1', contents: '4차 <b>발사</b> &amp; 성공' }] } },
  tavily: { match: /api\.tavily\.com\/search$/, body: { results: [{ title: 'T', url: 'https://a.example/1', content: 'tav' }] } },
  exa: { match: /api\.exa\.ai\/search$/, body: { results: [{ title: 'E', url: 'https://a.example/1', highlights: ['h1', 'h2'] }] } },
  brave: { match: /api\.search\.brave\.com\/res\/v1\/web\/search\?q=/, body: { web: { results: [{ title: 'B', url: 'https://a.example/1', description: '<strong>d</strong>' }] } } },
  you: { match: /ydc-index\.io\/v1\/search$/, body: { results: { web: [{ title: 'Y', url: 'https://a.example/1', snippets: ['s1', 's2'] }] } } },
  langsearch: { match: /api\.langsearch\.com\/v1\/web-search$/, body: { data: { webPages: { value: [{ name: 'L', url: 'https://a.example/1', snippet: 'ls' }] } } } },
};
const KEY_SENT = {
  kakao: (c) => headerOf(c.init, 'authorization') === 'KakaoAK k-1',
  tavily: (c) => headerOf(c.init, 'authorization') === 'Bearer k-1',
  exa: (c) => headerOf(c.init, 'x-api-key') === 'k-1',
  brave: (c) => headerOf(c.init, 'x-subscription-token') === 'k-1',
  you: (c) => headerOf(c.init, 'x-api-key') === 'k-1',
  langsearch: (c) => headerOf(c.init, 'authorization') === 'Bearer k-1',
};

test('every keyed provider sends the key its own way and reads title, url and plain snippet', async () => {
  for (const [name, route] of Object.entries(SAMPLES)) {
    const p = byName[name];
    assert.equal(p.needsKey, true, name);
    const { fetchImpl, calls } = standIn([route]);
    const hits = await p.create({ key: 'k-1', baseUrl: p.defaultBaseUrl, fetchImpl }).search('누리호 발사', { lang: 'ko', max: 5 });
    assert.equal(calls.length, 1, name);
    assert.ok(KEY_SENT[name](calls[0]), `${name}: key header`);
    assert.equal(hits.length, 1, name);
    assert.equal(hits[0].url, 'https://a.example/1', name);
    assert.doesNotMatch(`${hits[0].title} ${hits[0].snippet}`, /<|&amp;/, `${name}: markup left in`);
    assert.ok(hits[0].snippet, `${name}: snippet read`);
    if (calls[0].init.body) assert.match(JSON.parse(calls[0].init.body).query, /누리호/, name);
    else assert.match(decodeURIComponent(calls[0].url), /누리호 발사/, name);
  }
});

test('Korean asks Korean where the service can: Daum is Korean; Brave, Tavily, You get the country', async () => {
  const sent = {};
  for (const name of ['brave', 'tavily', 'you']) {
    const { fetchImpl, calls } = standIn([SAMPLES[name]]);
    await byName[name].create({ key: 'k', baseUrl: byName[name].defaultBaseUrl, fetchImpl }).search('q', { lang: 'ko' });
    sent[name] = calls[0];
  }
  assert.match(sent.brave.url, /country=KR&search_lang=ko/);
  assert.equal(JSON.parse(sent.tavily.init.body).country, 'south korea');
  assert.equal(JSON.parse(sent.you.init.body).country, 'KR');
  const { fetchImpl, calls } = standIn([SAMPLES.brave]);
  await byName.brave.create({ key: 'k', baseUrl: byName.brave.defaultBaseUrl, fetchImpl }).search('q', { lang: 'en' });
  assert.doesNotMatch(calls[0].url, /country=KR/);
});

test('refusals are named: a refused key, too many searches, a server error, no JSON', async () => {
  const cases = [
    [{ status: 401, body: {} }, /refused the key/],
    [{ status: 403, body: {} }, /refused the key/],
    [{ status: 429, body: {} }, /too many searches/],
    [{ status: 500, body: {} }, /answered 500/],
    [{ throws: new Error('ECONNRESET') }, /cannot reach the service/],
  ];
  for (const [route, re] of cases) {
    const { fetchImpl } = standIn([{ match: /./, ...route }]);
    await assert.rejects(byName.kakao.create({ key: 'k', baseUrl: byName.kakao.defaultBaseUrl, fetchImpl }).search('q'), re);
  }
  const notJson = async () => ({ status: 200, ok: true, json: async () => { throw new SyntaxError('x'); } });
  await assert.rejects(byName.tavily.create({ key: 'k', baseUrl: byName.tavily.defaultBaseUrl, fetchImpl: notJson }).search('q'), /not answer in JSON/);
});

test('hits without a web address are dropped', async () => {
  const { fetchImpl } = standIn([{ match: /kakao/, body: { documents: [
    { title: 'a', url: 'javascript:alert(1)', contents: 'x' },
    { title: 'b', url: '', contents: 'x' },
    { title: 'c', url: 'https://ok.example/c', contents: 'x' },
  ] } }]);
  const hits = await byName.kakao.create({ key: 'k', baseUrl: byName.kakao.defaultBaseUrl, fetchImpl }).search('q');
  assert.deepEqual(hits.map((h) => h.url), ['https://ok.example/c']);
});

test('Wikipedia: the language picks the wiki, the program names itself, the address is built from the key', async () => {
  const { fetchImpl, calls } = standIn([{ match: /wikipedia\.org\/w\/rest\.php\/v1\/search\/page/, body: { pages: [{ title: '누리호', key: '누리호_(로켓)', excerpt: '<span class="searchmatch">누리호</span>는' }] } }]);
  const hits = await byName.wikipedia.create({ fetchImpl }).search('누리호', { lang: 'ko', max: 5 });
  assert.match(calls[0].url, /^https:\/\/ko\.wikipedia\.org\//);
  assert.match(headerOf(calls[0].init, 'user-agent'), /^release6\/\S+ \(.+\)$/);
  assert.equal(hits[0].url, `https://ko.wikipedia.org/wiki/${encodeURIComponent('누리호_(로켓)')}`);
  assert.equal(hits[0].snippet, '누리호는');
  await byName.wikipedia.create({ fetchImpl }).search('x', { lang: 'en' });
  assert.match(calls[1].url, /^https:\/\/en\.wikipedia\.org\//);
});

test('Mwmbl: title and extract come in pieces and are joined', async () => {
  const { fetchImpl } = standIn([{ match: /mwmbl\.org\/api\/v1\/search\/\?s=/, body: [{ url: 'https://m.example/1', title: [{ value: '누리호 ', is_bold: true }, { value: '발사', is_bold: false }], extract: [{ value: '성공', is_bold: false }] }] }]);
  const hits = await byName.mwmbl.create({ fetchImpl }).search('누리호');
  assert.deepEqual(hits, [{ title: '누리호 발사', url: 'https://m.example/1', snippet: '성공' }]);
});

test('free: asks the keyless sources in order until there are enough hits, merges them, says which answered', async () => {
  assert.deepEqual(FREE_ORDER, ['mwmbl', 'wikipedia', 'news']);
  assert.deepEqual(FREE_ORDER_RECENT, ['news', 'mwmbl', 'wikipedia']);
  assert.equal(FREE_ENOUGH, 3);
  const m = (urls) => urls.map((u) => ({ url: u, title: 't', extract: 'e' }));
  const wiki = { match: /wikipedia/, body: { pages: [{ title: 'W', key: 'W' }, { title: 'Dup', key: 'Dup' }] } };
  const noNews = { match: /bing\.com\/news/, body: '<rss><channel></channel></rss>' };
  {
    const { fetchImpl, calls } = standIn([{ match: /mwmbl/, status: 503, body: {} }, wiki, noNews]);
    const hits = await byName.free.create({ fetchImpl }).search('q', { lang: 'en' });
    assert.equal(hits.source, 'wikipedia');
    assert.equal(calls.length, 3, 'two hits are too few: news is asked last');
  }
  {
    const { fetchImpl, calls } = standIn([{ match: /bing\.com\/news/, body: rss(['https://n.example/1', 'https://n.example/2', 'https://n.example/3']) }, wiki]);
    const hits = await byName.free.create({ fetchImpl }).search('q', { lang: 'ko', recent: true });
    assert.equal(hits.source, 'news', 'a recent question asks news first');
    assert.equal(calls.length, 1);
  }
  {
    const { fetchImpl, calls } = standIn([{ match: /mwmbl/, body: m(['https://m.example/1', 'https://m.example/2', 'https://m.example/3']) }, wiki]);
    const hits = await byName.free.create({ fetchImpl }).search('q');
    assert.equal(hits.source, 'mwmbl');
    assert.equal(calls.length, 1, 'enough from the first: the second is not asked');
  }
  {
    const { fetchImpl, calls } = standIn([{ match: /mwmbl/, body: m(['https://m.example/1', 'https://en.wikipedia.org/wiki/Dup']) }, wiki, noNews]);
    const hits = await byName.free.create({ fetchImpl }).search('q', { lang: 'en' });
    assert.equal(calls.length, 2, 'too few from the first: the next is asked (and then there are enough)');
    assert.equal(hits.source, 'mwmbl+wikipedia');
    assert.deepEqual(hits.map((h) => h.url), ['https://m.example/1', 'https://en.wikipedia.org/wiki/Dup', 'https://en.wikipedia.org/wiki/W'], 'merged in order, no address twice');
  }
  {
    const { fetchImpl } = standIn([{ match: /mwmbl/, body: [] }, { match: /wikipedia/, body: { pages: [] } }, noNews]);
    const hits = await byName.free.create({ fetchImpl }).search('q');
    assert.equal(hits.length, 0, 'nothing found is an answer, not a failure');
  }
  {
    const { fetchImpl } = standIn([{ match: /mwmbl/, body: m(['https://m.example/1']) }, { match: /wikipedia/, status: 503, body: {} }, noNews]);
    const hits = await byName.free.create({ fetchImpl }).search('q');
    assert.equal(hits.length, 1, 'one source failing after another found something keeps what was found');
  }
  {
    const { fetchImpl } = standIn([{ match: /mwmbl/, status: 429, body: {} }, { match: /wikipedia/, status: 503, body: {} }, { match: /bing/, status: 500, body: '' }]);
    await assert.rejects(byName.free.create({ fetchImpl }).search('q'), (e) => /mwmbl: .*too many/.test(e.message) && /wikipedia: .*503/.test(e.message) && /news: .*500/.test(e.message));
  }
});

function rss(urls, { date = 'Wed, 09 Dec 2026 20:30:00 GMT' } = {}) {
  const items = urls.map((u, i) => `<item><title>Title ${i} &#183; A&amp;B</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=x&amp;url=${encodeURIComponent(u)}&amp;c=1</link><description>Body &lt;b&gt;${i}&lt;/b&gt;</description><pubDate>${date}</pubDate></item>`);
  return `<?xml version="1.0"?><rss><channel><title>t</title>${items.join('')}</channel></rss>`;
}

test('news: Bing News RSS, the real article address, the date in the snippet, the user language', async () => {
  const { fetchImpl, calls } = standIn([{ match: /bing\.com\/news\/search\?q=/, body: rss(['https://a.example/x?id=1', 'ftp://bad.example/2']) }]);
  const hits = await byName.news.create({ fetchImpl }).search('전동공구 신제품', { lang: 'ko', max: 5 });
  assert.match(calls[0].url, /q=%EC%A0%84/);
  assert.match(calls[0].url, /setlang=ko&cc=KR/);
  assert.match(calls[0].url, /format=rss/);
  assert.equal(byName.news.needsKey, false);
  assert.deepEqual(hits, [{ title: 'Title 0 · A&B', url: 'https://a.example/x?id=1', snippet: '(2026-12-09) Body 0' }], 'only http(s) addresses; entities and tags undone');
  const en = standIn([{ match: /bing/, body: rss(['https://a.example/1'], { date: 'garbage' }) }]);
  const [h] = await byName.news.create({ fetchImpl: en.fetchImpl }).search('q', { lang: 'en' });
  assert.match(en.calls[0].url, /setlang=en&cc=US/);
  assert.equal(h.snippet, 'Body 0', 'no date, no date mark');
  const many = standIn([{ match: /bing/, body: rss(['https://a.example/1', 'https://a.example/2', 'https://a.example/3']) }]);
  assert.equal((await byName.news.create({ fetchImpl: many.fetchImpl }).search('q', { max: 2 })).length, 2);
});

function slot({ provider, key = '', routes, language = 'en' }) {
  const ledger = new Ledger(fs.mkdtempSync(path.join(os.tmpdir(), 'r6search-')));
  const { fetchImpl, calls } = standIn(routes);
  const s = new SearchSlot({ providers: buildProviders(BUILTIN_SEARCH_PROVIDERS), choice: () => ({ provider, key }), ledger, fetchImpl, language: () => language });
  return { s, ledger, calls };
}
const usage = (ledger) => [...ledger.entries({ kind: 'search.usage' })];
const FREE_OK = [{ match: /mwmbl/, body: [{ url: 'https://m.example/1', title: 't', extract: 'e' }] }];

test('a keyed provider without a key hands the query to free, and says so', async () => {
  const { s, ledger, calls } = slot({ provider: 'kakao', routes: FREE_OK });
  const r = await s.query('q', {}, job);
  assert.equal(r.provider, 'free');
  assert.equal(r.source, 'mwmbl');
  assert.deepEqual(r.fellBack, { from: 'kakao', reason: 'no key' });
  assert.ok(!calls.some((c) => /kakao/.test(c.url)), 'no keyless call to the keyed service');
  const [u] = usage(ledger);
  assert.equal(u.fell_back_from, 'kakao');
  assert.equal(u.provider, 'free');
});

test('a keyed provider that fails hands the query to free with the reason; one that works does not', async () => {
  {
    const { s, ledger } = slot({ provider: 'tavily', key: 'k', routes: [{ match: /tavily/, status: 429, body: {} }, ...FREE_OK] });
    const r = await s.query('q', {}, job);
    assert.equal(r.provider, 'free');
    assert.equal(r.fellBack.from, 'tavily');
    assert.match(r.fellBack.reason, /too many searches/);
    assert.match(usage(ledger)[0].reason, /too many searches/);
  }
  {
    const { s, calls } = slot({ provider: 'tavily', key: 'k', routes: [SAMPLES.tavily, ...FREE_OK] });
    const r = await s.query('q', {}, job);
    assert.equal(r.provider, 'tavily');
    assert.equal(r.fellBack, undefined);
    assert.equal(calls.length, 1);
    assert.deepEqual(Object.keys(r.hits[0]).sort(), ['snippet', 'title', 'url']);
  }
});

test('free itself failing is a failure (no loop), and the language comes from the setting when none is given', async () => {
  {
    const { s } = slot({ provider: 'free', routes: [{ match: /./, status: 503, body: {} }] });
    await assert.rejects(s.query('q', {}, job), (e) => e.key === 'search.failed');
  }
  {
    const { s, calls } = slot({ provider: 'wikipedia', routes: [{ match: /wikipedia/, body: { pages: [] } }], language: 'ko' });
    await s.query('q', {}, job);
    assert.match(calls[0].url, /ko\.wikipedia/);
    await s.query('q', { langs: ['en'] }, job);
    assert.match(calls[1].url, /en\.wikipedia/);
  }
});

test('a fresh install searches with free (no key, no sign-up); every built-in is in the settings list', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6search-'));
  const app = await createApp({ home, env: {}, fake: new FakeModel() });
  assert.equal(app.settings.get('core.search.provider'), 'free');
  const names = [...app.searchProviders.keys()];
  for (const n of ['free', 'mwmbl', 'wikipedia', 'kakao', 'tavily', 'exa', 'brave', 'you', 'langsearch']) assert.ok(names.includes(n), n);
  for (const n of names) app.settings.set('core.search.provider', n);
});

test('plainText drops tags and entities', () => {
  assert.equal(plainText('<b>a</b> &amp; &lt;b&gt; &quot;c&quot;  d'), 'a & <b> "c" d');
});
