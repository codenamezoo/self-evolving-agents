// Search slot: one interface, swappable providers — same descriptor shape as model paths.
//
//   search.query(text, { langs?, max? }, job) -> { hits: [{ title, url, snippet }], provider, source?, fellBack? }
//
// Providers: built-in ones in providers.js (keyless `free` is the default; keyed ones take the
// person's own key), `fake` for tests, and files in <home>/search_providers/. A descriptor's
// create() returns { async search(text, { lang, langs, max }) -> [{ title, url, snippet }] }.
// A keyed provider that has no key or fails hands the query to `free` and says so (fellBack).
// Every query is recorded in the ledger (search.usage). No provider chosen -> search.not_chosen.

import { assertValid } from '../schema.js';
import { WEB_SEARCH_PROVIDERS } from './providers.js';

const HIT = {
  type: 'object',
  fields: {
    title: { type: 'string', required: true },
    url: { type: 'string', required: true, min: 8 },
    snippet: { type: 'string' },
  },
};

export class FakeSearch {
  // rules: [{ when: 'substring' | /re/, hits: [...] }]
  constructor(rules = []) {
    this.rules = rules;
    this.calls = [];
  }

  async search(text, opts) {
    this.calls.push({ text, opts });
    const rule = this.rules.find((r) => (r.when instanceof RegExp ? r.when.test(text) : text.includes(r.when)));
    return rule ? rule.hits : [];
  }
}

export const BUILTIN_SEARCH_PROVIDERS = [
  {
    name: 'fake',
    label: { en: 'Fake', ko: '가짜' },
    needsKey: false,
    defaultModel: '',
    defaultBaseUrl: '',
    create({ fakeSearch }) {
      return fakeSearch || new FakeSearch();
    },
  },
  ...WEB_SEARCH_PROVIDERS,
];

export const FALLBACK_PROVIDER = 'free';

function keyed(key, message, params) {
  const e = new Error(message);
  e.key = key;
  if (params) e.params = params;
  return e;
}

export class SearchSlot {
  // providers: Map name -> descriptor · choice: () => { provider, baseUrl, key }
  constructor({ providers, choice, ledger, fakeSearch, fetchImpl, language = () => 'en' }) {
    this.language = language;
    this.providers = providers;
    this.choice = choice;
    this.ledger = ledger;
    this.fakeSearch = fakeSearch;
    this.fetchImpl = fetchImpl;
  }

  build(name, desc, key, baseUrl) {
    return desc.create({ key, baseUrl: baseUrl || desc.defaultBaseUrl, fakeSearch: this.fakeSearch, fetchImpl: this.fetchImpl });
  }

  resolve() {
    const { provider, baseUrl = '', key = '' } = this.choice();
    if (!provider) throw keyed('search.not_chosen', 'no search provider chosen');
    const desc = this.providers.get(provider);
    if (!desc) throw keyed('search.unknown_provider', `unknown search provider: ${provider}`, { name: provider });
    if (desc.needsKey && !key) return { name: provider, desc, noKey: true };
    return { name: provider, desc, impl: this.build(provider, desc, key, baseUrl) };
  }

  async ask(name, impl, text, opts) {
    try {
      const hits = await impl.search(text, opts);
      assertValid(hits, { type: 'array', of: HIT }, `search hits from ${name}`);
      return hits;
    } catch (e) {
      if (e.key) throw e;
      throw keyed('search.failed', e.message, { reason: String(e.message).slice(0, 120) });
    }
  }

  async query(text, { langs = [], max = 8, recent = false } = {}, job) {
    if (!job || !job.origin) throw new Error('search needs the job (for its origin)');
    if (typeof text !== 'string' || !text.trim()) throw new Error('search text required');
    const opts = { lang: langs[0] || this.language(), langs, max, recent: recent === true };
    const chosen = this.resolve();
    let name = chosen.name;
    let hits;
    let fellBack = null;
    const fallback = this.providers.get(FALLBACK_PROVIDER);
    // A keyed provider without a key, or one that fails, hands the query to the free one — said, not hidden.
    const canFallBack = chosen.desc.needsKey && fallback && name !== FALLBACK_PROVIDER;
    if (chosen.noKey && !canFallBack) throw keyed('search.no_key', 'no search key');
    if (!chosen.noKey) {
      try {
        hits = await this.ask(name, chosen.impl, text, opts);
      } catch (e) {
        if (!canFallBack) throw e;
        fellBack = { from: name, reason: (e.params && e.params.reason) || e.message };
      }
    } else {
      fellBack = { from: name, reason: 'no key' };
    }
    if (fellBack) {
      name = FALLBACK_PROVIDER;
      hits = await this.ask(name, this.build(name, fallback, '', ''), text, opts);
    }
    const source = hits.source || '';
    hits = hits.slice(0, max); // a plain array: the provider's own notes (source, tried) stay behind
    this.ledger.append('search.usage', { origin: job.origin, provider: name, ...(source ? { source } : {}), hits: hits.length, ...(fellBack ? { fell_back_from: fellBack.from, reason: String(fellBack.reason).slice(0, 120) } : {}) });
    return { hits, provider: name, ...(source ? { source } : {}), ...(fellBack ? { fellBack } : {}) };
  }
}
