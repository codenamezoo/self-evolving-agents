// Fetch one page with URL rules, timeout, and text extraction.

import { urlAllowed } from './url.js';
import { htmlToText, htmlTitle, normalizeWs } from './text.js';

const FETCH_MS = 10_000;
const MIN_CHARS = 200;

export { MIN_CHARS };

/**
 * @returns {Promise<
 *   | { ok: true, url: string, title: string, text: string }
 *   | { ok: false, error: 'refused' | 'fetch' | 'type' | 'short', reason?: string, url: string }
 * >}
 */
export async function readPage(fetchImpl, url, pageChars, minChars = MIN_CHARS) {
  const allowed = urlAllowed(url);
  if (!allowed.ok) return { ok: false, error: 'refused', reason: allowed.reason, url };

  let res;
  try {
    // ctx.fetch (core net.js) checks every hop, including redirects and what the name resolves to.
    res = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_MS) });
  } catch (e) {
    if (e && e.refused) return { ok: false, error: 'refused', reason: e.reason, url };
    return { ok: false, error: 'fetch', reason: String(e && e.message ? e.message : e).slice(0, 200), url };
  }
  if (!res || !res.ok) {
    const reason = res ? `HTTP ${res.status} ${res.statusText || ''}`.trim() : 'no response';
    return { ok: false, error: 'fetch', reason: reason.slice(0, 200), url };
  }

  const ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
  const ctMain = String(ct).split(';')[0].trim().toLowerCase();
  let raw;
  try {
    raw = await res.text();
  } catch (e) {
    return { ok: false, error: 'fetch', reason: String(e && e.message ? e.message : e).slice(0, 200), url };
  }

  let title = '';
  let text = '';
  if (ctMain === 'text/html' || ctMain.endsWith('+html') || (!ctMain && /^\s*</.test(raw))) {
    title = htmlTitle(raw);
    text = htmlToText(raw);
  } else if (ctMain === 'text/plain' || ctMain.startsWith('text/plain')) {
    title = '';
    text = normalizeWs(raw);
  } else if (!ctMain && typeof raw === 'string') {
    // Some fakes omit content-type; treat as HTML when it looks like it.
    if (/<html[\s>]/i.test(raw) || /<body[\s>]/i.test(raw)) {
      title = htmlTitle(raw);
      text = htmlToText(raw);
    } else {
      return { ok: false, error: 'type', reason: ctMain || 'unknown', url };
    }
  } else {
    return { ok: false, error: 'type', reason: ctMain || 'unknown', url };
  }

  if (pageChars && text.length > pageChars) text = text.slice(0, pageChars);
  if (text.length < minChars) return { ok: false, error: 'short', reason: `under ${minChars} characters`, url };
  return { ok: true, url, title, text };
}
