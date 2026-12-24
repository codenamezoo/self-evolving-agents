// Built-in search providers. Each is one descriptor (same shape as model providers):
//   create({ key, baseUrl, fetchImpl }) -> { async search(text, { lang, max, recent }) -> [{ title, url, snippet }] }
//   recent: the question is about news or things that change week to week (a provider may ignore it).
//
// Keyless ones need nothing; `free` (the default) asks them in order and takes the first that answers.
// Keyed ones take the person's own key (Settings, or <NAME>_API_KEY). Each keyed service's own
// terms apply to the person who holds the key. More can be added as files in <home>/search_providers/.

const TIMEOUT_MS = 15000;
// Wikimedia asks every program to name itself (https://meta.wikimedia.org/wiki/User-Agent_policy).
const USER_AGENT = 'release6/1.0 (personal assistant; https://github.com/codenamezoo/self-evolving-agents)';

export function plainText(s) {
  return String(s || '')
    .replace(/<[^<>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function failure(message, status) {
  return Object.assign(new Error(message), { status });
}

// One HTTP call with a time limit; refusals are named so the reason reaches the person.
async function call(fetchImpl, url, init = {}) {
  let r;
  try {
    r = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw failure(e && e.name === 'TimeoutError' ? 'no answer in time' : `cannot reach the service (${(e && e.message) || e})`);
  }
  if (r.status === 401 || r.status === 403) throw failure('the service refused the key', r.status);
  if (r.status === 429) throw failure('the service says: too many searches for now', r.status);
  if (!r.ok) throw failure(`the service answered ${r.status}`, r.status);
  try {
    return await r.json();
  } catch {
    throw failure('the service did not answer in JSON');
  }
}

// The same, for a service that answers in RSS (XML) rather than JSON.
async function callText(fetchImpl, url, init = {}) {
  let r;
  try {
    r = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw failure(e && e.name === 'TimeoutError' ? 'no answer in time' : `cannot reach the service (${(e && e.message) || e})`);
  }
  if (r.status === 429) throw failure('the service says: too many searches for now', r.status);
  if (!r.ok) throw failure(`the service answered ${r.status}`, r.status);
  return r.text();
}

const tag = (xml, name) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? m[1].replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1') : '';
};

const hit = (title, url, snippet) => ({ title: plainText(title) || String(url || ''), url: String(url || ''), snippet: plainText(snippet) });
const usable = (hits) => hits.filter((h) => /^https?:\/\/\S+$/.test(h.url) && h.url.length >= 8);

// A keyed service in a few lines: build the request, read the hits.
function keyed({ name, label, baseUrl, request, read }) {
  return {
    name,
    label,
    needsKey: true,
    defaultModel: '',
    defaultBaseUrl: baseUrl,
    create({ key, baseUrl: base, fetchImpl }) {
      return {
        async search(text, { lang = 'en', max = 8 } = {}) {
          const { url, init } = request({ base: base || baseUrl, key, text, lang, max });
          return usable(read(await call(fetchImpl, url, { ...init, redirect: 'error' })) || []);
        },
      };
    },
  };
}

const json = (headers, body) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

// --- keyless ---

export const wikipedia = {
  name: 'wikipedia',
  label: { en: 'Wikipedia (no key)', ko: '위키백과(키 없음)' },
  needsKey: false,
  defaultModel: '',
  defaultBaseUrl: '',
  create({ fetchImpl }) {
    return {
      async search(text, { lang = 'en', max = 8 } = {}) {
        const host = `${lang === 'ko' ? 'ko' : 'en'}.wikipedia.org`;
        const j = await call(fetchImpl, `https://${host}/w/rest.php/v1/search/page?q=${encodeURIComponent(text)}&limit=${Math.min(max, 20)}`, {
          headers: { 'user-agent': USER_AGENT, 'api-user-agent': USER_AGENT },
        });
        return usable((j.pages || []).map((p) => hit(p.title, `https://${host}/wiki/${encodeURIComponent(String(p.key || '').replace(/ /g, '_'))}`, p.excerpt || p.description)));
      },
    };
  },
};

export const mwmbl = {
  name: 'mwmbl',
  label: { en: 'Mwmbl (no key)', ko: 'Mwmbl(키 없음)' },
  needsKey: false,
  defaultModel: '',
  defaultBaseUrl: '',
  create({ fetchImpl }) {
    const join = (parts) => (Array.isArray(parts) ? parts.map((p) => (p && p.value) || '').join('') : parts);
    return {
      async search(text) {
        const j = await call(fetchImpl, `https://mwmbl.org/api/v1/search/?s=${encodeURIComponent(text)}`, { headers: { 'user-agent': USER_AGENT } });
        return usable((Array.isArray(j) ? j : []).map((h) => hit(join(h.title), h.url, join(h.extract))));
      },
    };
  },
};

// News from Bing's public RSS: real article addresses (in the click link's url=), newest first, with
// the date in the snippet so the answer can say how recent a fact is.
export const news = {
  name: 'news',
  label: { en: 'News (no key)', ko: '뉴스(키 없음)' },
  needsKey: false,
  defaultModel: '',
  defaultBaseUrl: '',
  create({ fetchImpl }) {
    return {
      async search(text, { lang = 'en', max = 8 } = {}) {
        const ko = lang === 'ko';
        const xml = await callText(fetchImpl, `https://www.bing.com/news/search?q=${encodeURIComponent(text)}&format=rss&setlang=${ko ? 'ko' : 'en'}&cc=${ko ? 'KR' : 'US'}`, { headers: { 'user-agent': USER_AGENT } });
        const items = xml.split('<item>').slice(1).map((x) => x.split('</item>')[0]);
        return usable(
          items.slice(0, max).map((x) => {
            const link = plainText(tag(x, 'link'));
            let url = link;
            try {
              url = new URL(link).searchParams.get('url') || link;
            } catch {
              url = '';
            }
            const date = plainText(tag(x, 'pubDate'));
            const when = Date.parse(date) ? new Date(Date.parse(date)).toISOString().slice(0, 10) : '';
            // the description is escaped HTML: plainText here undoes the escaping, hit() drops the tags it held
            return hit(tag(x, 'title'), url, `${when ? `(${when}) ` : ''}${plainText(tag(x, 'description'))}`);
          }),
        );
      },
    };
  },
};

// The default: no key, no sign-up. Asks each keyless source in order until there are ENOUGH hits
// (a small index often finds one or two); hits are merged without repeating an address.
// Which sources answered is part of the result (the slot records it).
// A question about news or new things asks the news source first; others ask it last.
export const FREE_ORDER = ['mwmbl', 'wikipedia', 'news'];
export const FREE_ORDER_RECENT = ['news', 'mwmbl', 'wikipedia'];
export const FREE_ENOUGH = 3;
export const free = {
  name: 'free',
  label: { en: 'Free (no key)', ko: '무료(키 없음)' },
  needsKey: false,
  defaultModel: '',
  defaultBaseUrl: '',
  create(opts) {
    const members = new Map(FREE_ORDER.map((n) => [n, KEYLESS[n].create(opts)]));
    return {
      async search(text, o = {}) {
        const tried = [];
        const hits = [];
        const seen = new Set();
        const answered = [];
        let failed = 0;
        for (const n of o.recent ? FREE_ORDER_RECENT : FREE_ORDER) {
          const impl = members.get(n);
          if (hits.length >= FREE_ENOUGH) break;
          try {
            const found = (await impl.search(text, o)).filter((h) => !seen.has(h.url) && seen.add(h.url));
            tried.push(`${n}: ${found.length} hits`);
            if (found.length) answered.push(n);
            hits.push(...found);
          } catch (e) {
            failed += 1;
            tried.push(`${n}: ${e.message}`);
          }
        }
        if (!hits.length && failed) throw failure(tried.join('; '));
        return Object.assign(hits, { source: answered.join('+'), tried });
      },
    };
  },
};

const KEYLESS = { wikipedia, mwmbl, news };

// --- keyed (the person's own key) ---

export const kakao = keyed({
  name: 'kakao',
  label: { en: 'Daum (Kakao key)', ko: '다음(카카오 키)' },
  baseUrl: 'https://dapi.kakao.com',
  request: ({ base, key, text, max }) => ({
    url: `${base}/v2/search/web?query=${encodeURIComponent(text)}&size=${Math.min(Math.max(max, 1), 50)}&sort=accuracy`,
    init: { headers: { authorization: `KakaoAK ${key}` } },
  }),
  read: (j) => (j.documents || []).map((d) => hit(d.title, d.url, d.contents)),
});

export const tavily = keyed({
  name: 'tavily',
  label: { en: 'Tavily (key)', ko: 'Tavily(키)' },
  baseUrl: 'https://api.tavily.com',
  request: ({ base, key, text, lang, max }) => ({
    url: `${base}/search`,
    init: json({ authorization: `Bearer ${key}` }, { query: text, search_depth: 'basic', max_results: Math.min(max, 20), ...(lang === 'ko' ? { country: 'south korea' } : {}) }),
  }),
  read: (j) => (j.results || []).map((r) => hit(r.title, r.url, r.content)),
});

export const exa = keyed({
  name: 'exa',
  label: { en: 'Exa (key)', ko: 'Exa(키)' },
  baseUrl: 'https://api.exa.ai',
  request: ({ base, key, text, max }) => ({
    url: `${base}/search`,
    init: json({ 'x-api-key': key }, { query: text, numResults: Math.min(max, 25), contents: { highlights: true } }),
  }),
  read: (j) => (j.results || []).map((r) => hit(r.title, r.url, (r.highlights || []).join(' ') || r.text || '')),
});

export const brave = keyed({
  name: 'brave',
  label: { en: 'Brave Search (key)', ko: 'Brave 검색(키)' },
  baseUrl: 'https://api.search.brave.com',
  request: ({ base, key, text, lang, max }) => ({
    url: `${base}/res/v1/web/search?q=${encodeURIComponent(text)}&count=${Math.min(max, 20)}${lang === 'ko' ? '&country=KR&search_lang=ko' : ''}`,
    init: { headers: { accept: 'application/json', 'x-subscription-token': key } },
  }),
  read: (j) => ((j.web && j.web.results) || []).map((r) => hit(r.title, r.url, r.description)),
});

export const you = keyed({
  name: 'you',
  label: { en: 'You.com (key)', ko: 'You.com(키)' },
  baseUrl: 'https://ydc-index.io',
  request: ({ base, key, text, lang, max }) => ({
    url: `${base}/v1/search`,
    init: json({ 'x-api-key': key }, { query: text, count: Math.min(max, 20), ...(lang === 'ko' ? { country: 'KR', language: 'KO' } : {}) }),
  }),
  read: (j) => (((j.results && j.results.web) || [])).map((r) => hit(r.title, r.url, r.description || (r.snippets || []).join(' '))),
});

export const langsearch = keyed({
  name: 'langsearch',
  label: { en: 'LangSearch (key)', ko: 'LangSearch(키)' },
  baseUrl: 'https://api.langsearch.com',
  request: ({ base, key, text, max }) => ({
    url: `${base}/v1/web-search`,
    init: json({ authorization: `Bearer ${key}` }, { query: text, count: Math.min(max, 10) }),
  }),
  read: (j) => ((j.data && j.data.webPages && j.data.webPages.value) || []).map((r) => hit(r.name, r.url, r.snippet)),
});

export const WEB_SEARCH_PROVIDERS = [free, news, mwmbl, wikipedia, kakao, tavily, exa, brave, you, langsearch];
