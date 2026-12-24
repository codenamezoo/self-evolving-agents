// Research module: public-web answers with claims bound to checked quotes.

import { normalizeUrl, urlAllowed } from './lib/url.js';
import { normalizeWs, quoteInText } from './lib/text.js';
import { readPage, MIN_CHARS } from './lib/page.js';

const QUERY_SYSTEM =
  'You help build web search queries. Reply with JSON only: {"queries":["..."]} — one to three short search queries for the question. English queries are fine.';

const CLAIM_SYSTEM =
  'You extract short factual claims from a web page that answer the user question. Reply with JSON only: {"claims":[{"text":"...","quote":"..."}]}. Each quote must be an exact contiguous copy from the page text (not paraphrased). Prefer a few strong claims over many weak ones. If nothing on the page helps, return {"claims":[]}.';

function keyedFail(key, params = {}) {
  return { status: 'failed', error: { key, params } };
}

function parseJsonObject(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  try {
    const v = JSON.parse(t);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    const start = t.indexOf('{');
    const end = t.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const v = JSON.parse(t.slice(start, end + 1));
        return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

const LANG_NAME = { en: 'English', ko: 'Korean' };

async function planQueries(ctx, question, job, gaps, lang) {
  let text;
  const inLang = LANG_NAME[lang] && lang !== 'en' ? `\nWrite the first queries in ${LANG_NAME[lang]} (the user's language: local sources first); add one English query only if English sources would help.` : '';
  try {
    const out = await ctx.model.generate(
      {
        system: QUERY_SYSTEM,
        // Short queries: a live "new power tools" search with dates and four brands in each query found
        // almost nothing, while two words found a week of news.
        prompt: `Question:\n${question}\n\nReturn search queries as JSON {"queries":[...]} (1 to 3). Keep each query short (2 to 5 words), as a person types into a search box: no dates, no long lists of names in one query.${inLang}`,
        json: true,
      },
      job,
    );
    text = out.text;
  } catch (e) {
    if (e && e.key) throw e;
    gaps.push('query model call failed; using the question as the only query');
    return [question];
  }
  const obj = parseJsonObject(text);
  const list = obj && Array.isArray(obj.queries) ? obj.queries.filter((q) => typeof q === 'string' && q.trim()) : [];
  const queries = list.map((q) => q.trim()).slice(0, 3);
  if (!queries.length) {
    gaps.push('bad or empty query JSON from the model; using the question as the only query');
    return [question];
  }
  return queries;
}

function mergeHits(hitLists) {
  const seen = new Set();
  const out = [];
  for (const hits of hitLists) {
    for (const h of hits) {
      let key;
      try {
        key = normalizeUrl(h.url);
      } catch {
        continue;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...h, _norm: key });
    }
  }
  return out;
}

function keepClaim(claim, pageText) {
  if (!claim || typeof claim.text !== 'string' || typeof claim.quote !== 'string') return false;
  const qn = normalizeWs(claim.quote);
  if (qn.length < 8 || qn.length > 400) return false;
  if (!quoteInText(claim.quote, pageText)) return false;
  return true;
}

async function claimsForPage(ctx, question, page, job, gaps) {
  let text;
  try {
    const out = await ctx.model.generate(
      {
        system: CLAIM_SYSTEM,
        prompt:
          `Question:\n${question}\n\nPage URL: ${page.url}\nPage title: ${page.title || '(none)'}\n\nPage text:\n${page.text}\n\n` +
          `Return JSON {"claims":[{"text":"...","quote":"..."}]} where each quote is an exact quote copied from the page text.`,
        json: true,
      },
      job,
    );
    text = out.text;
  } catch (e) {
    if (e && e.key) throw e;
    gaps.push(`claim model call failed for ${page.url}`);
    return [];
  }
  const obj = parseJsonObject(text);
  const raw = obj && Array.isArray(obj.claims) ? obj.claims : null;
  if (!raw) {
    gaps.push(`bad claim JSON for ${page.url}`);
    return [];
  }
  const kept = [];
  let dropped = 0;
  for (const c of raw) {
    if (keepClaim(c, page.text)) {
      kept.push({ text: normalizeWs(c.text), url: page.url, quote: c.quote });
    } else {
      dropped += 1;
    }
  }
  if (dropped) gaps.push(`${dropped} claims dropped: quote not found on ${page.url}`);
  return kept;
}

async function runWeb(ctx, input, job) {
  const gaps = [];
  const question = input.question;
  const maxPages = input.max_pages !== undefined ? input.max_pages : ctx.setting('research.max_pages');
  const pageChars = ctx.setting('research.page_chars');
  const langs = input.langs;

  let queries;
  try {
    const lang = (langs && langs[0]) || (ctx.search && typeof ctx.search.language === 'function' ? ctx.search.language() : 'en');
    queries = await planQueries(ctx, question, job, gaps, lang);
  } catch (e) {
    if (e && e.key) return keyedFail(e.key, e.params || {});
    throw e;
  }

  const hitLists = [];
  for (const q of queries) {
    try {
      const { hits, fellBack } = await ctx.search.query(q, { langs, max: 8, recent: input.recent === true }, job);
      if (fellBack) gaps.push(`search used the free sources: ${fellBack.from} ${fellBack.reason}`);
      hitLists.push(hits);
    } catch (e) {
      if (e && e.key) return keyedFail(e.key, e.params || {});
      gaps.push(`search failed for query: ${q}`);
    }
  }

  const hits = mergeHits(hitLists);
  const pages = [];
  for (const h of hits) {
    if (pages.length >= maxPages) break;
    const check = urlAllowed(h.url);
    if (!check.ok) {
      gaps.push(`refused URL before fetch: ${h.url}`);
      continue;
    }
    const page = await readPage(ctx.fetch, h.url, pageChars);
    if (!page.ok) {
      if (page.error === 'short') gaps.push(`page skipped (under ${MIN_CHARS} characters): ${h.url}`);
      else if (page.error === 'type') gaps.push(`unsupported content type for ${h.url}`);
      else if (page.error === 'fetch') gaps.push(`fetch failed for ${h.url}: ${page.reason || ''}`);
      else if (page.error === 'refused') gaps.push(`refused URL before fetch: ${h.url}`);
      continue;
    }
    if (!page.title && h.title) page.title = h.title;
    pages.push(page);
  }

  const claims = [];
  const evidence = [];
  const sourceMap = new Map();
  for (const page of pages) {
    let pageClaims;
    try {
      pageClaims = await claimsForPage(ctx, question, page, job, gaps);
    } catch (e) {
      if (e && e.key) return keyedFail(e.key, e.params || {});
      throw e;
    }
    for (const c of pageClaims) {
      claims.push(c);
      evidence.push({ kind: 'web', ref: c.url, title: page.title || '', quote: c.quote });
      if (!sourceMap.has(c.url)) sourceMap.set(c.url, { url: c.url, title: page.title || '' });
    }
  }

  const sources = [...sourceMap.values()];
  const output = { claims, sources, queries };

  // What went wrong on the way (refused, unreadable pages) travels with the failure.
  if (!claims.length) return { ...keyedFail('research.no_findings'), ...(gaps.length ? { gaps } : {}) };
  if (gaps.length) return { status: 'partial', output, evidence, gaps };
  return { status: 'done', output, evidence };
}

async function runRead(ctx, input) {
  const url = input.url;
  const page = await readPage(ctx.fetch, url, ctx.setting('research.page_chars'), 0);
  if (page.ok) return { status: 'done', output: { url, title: page.title || '', text: page.text } };
  if (page.error === 'refused') return keyedFail('research.url_refused', { url });
  const reason = page.error === 'type' ? `unsupported content type: ${page.reason}` : page.reason || page.error;
  return keyedFail('research.fetch_failed', { url, reason });
}

export function create(ctx) {
  return {
    async run(capability, input, job) {
      if (capability === 'research.web') return runWeb(ctx, input, job);
      if (capability === 'research.read') return runRead(ctx, input, job);
      return keyedFail('module.crashed', { reason: `unknown capability ${capability}` });
    },
  };
}
