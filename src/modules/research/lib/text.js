// HTML -> plain text and quote matching (whitespace-normalized, case kept).

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function normalizeWs(s) {
  return String(s).replace(/\s+/g, ' ').trim();
}

function decodeEntities(s) {
  return s
    .replace(/&([a-zA-Z]+);/g, (m, name) => (ENTITIES[name.toLowerCase()] !== undefined ? ENTITIES[name.toLowerCase()] : m))
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const code = parseInt(h, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _;
    });
}

// The page as a list of tokens, read once from left to right: [{ text } | { open } | { close }].
// One pass, whatever the page holds: patterns over the whole page took seconds on 50 KB of "<a<a<a"
// and froze the app (security review). Attributes are dropped; a quoted value may hold > (Wikipedia's
// data-mw does), and only a quote after = opens a value, as in browsers.
const RAW = ['script', 'style'];

function tokens(html) {
  const s = String(html);
  const low = s.replace(/[A-Z]+/g, (m) => m.toLowerCase()); // same length, unlike toLowerCase() on every letter
  const out = [];
  let i = 0;
  let quotes = true; // off once a quoted value ran to the end of the page
  const gone = new Set(); // ends that no longer come: not searched for again
  const find = (what, from) => {
    if (gone.has(what)) return -1;
    const at = low.indexOf(what, from);
    if (at < 0) gone.add(what);
    return at;
  };
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) {
      out.push({ text: s.slice(i) });
      break;
    }
    if (lt > i) out.push({ text: s.slice(i, lt) });
    if (s.startsWith('<!--', lt)) {
      const end = find('-->', lt + 4);
      i = end < 0 ? lt + 4 : end + 3;
      continue;
    }
    const next = low[lt + 1];
    const closing = next === '/';
    const first = closing ? low[lt + 2] : next;
    if (!(first >= 'a' && first <= 'z') && next !== '!' && next !== '?') {
      out.push({ text: '<' }); // "a < b" is text
      i = lt + 1;
      continue;
    }
    let p = lt + (closing ? 2 : 1);
    const from = p;
    while (p < s.length && /[\w-]/.test(low[p])) p += 1;
    const name = low.slice(from, p);
    let end = -1;
    if (quotes) {
      let afterEquals = false;
      for (let k = p; k < s.length; k += 1) {
        const c = s[k];
        if (c === '>') {
          end = k;
          break;
        }
        if (afterEquals && (c === '"' || c === "'")) {
          k = s.indexOf(c, k + 1);
          if (k < 0) break;
          afterEquals = false;
        } else if (c === '=') afterEquals = true;
        else if (!/\s/.test(c)) afterEquals = false;
      }
      if (end < 0) quotes = false;
    }
    if (end < 0) end = find('>', p);
    if (end < 0) break; // a tag cut off by the end of the page
    i = end + 1;
    if (name) out.push(closing ? { close: name } : { open: name });
    if (!closing && RAW.includes(name)) {
      const stop = find(`</${name}`, i);
      if (stop < 0) break;
      i = stop;
    }
  }
  return out;
}

const BLOCK = new Set(['p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'section', 'article', 'header', 'footer', 'title', 'br', 'hr']);

function plain(list) {
  const s = list.map((t) => (t.text !== undefined ? t.text : BLOCK.has(t.open || t.close) ? ' ' : '')).join('');
  return normalizeWs(decodeEntities(s));
}

export function htmlTitle(html) {
  const list = tokens(html);
  const a = list.findIndex((t) => t.open === 'title');
  if (a < 0) return '';
  const b = list.findIndex((t, i) => i > a && t.close === 'title');
  return b < 0 ? '' : plain(list.slice(a + 1, b));
}

// Menus, page heads and feet are not the page (the original dropped nav and footer; D-967: a
// Wikipedia page gave 6000 characters of menus before its first sentence).
const CHROME = new Set(['nav', 'header', 'footer', 'aside', 'noscript', 'svg', 'form', 'template']);
const MAIN_MIN = 500;

function withoutChrome(list) {
  // where each such part ends (an unclosed one is left in place)
  const ends = new Array(list.length);
  const next = {};
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (CHROME.has(list[i].close)) next[list[i].close] = i;
    else if (CHROME.has(list[i].open)) ends[i] = next[list[i].open];
  }
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    if (ends[i] === undefined) out.push(list[i]);
    else {
      out.push({ text: ' ' });
      i = ends[i];
    }
  }
  return out;
}

export function htmlToText(html) {
  const list = withoutChrome(tokens(html));
  // The page's own main part (<main>, else <article>) when it holds real text; else the whole page.
  for (const tag of ['main', 'article']) {
    const a = list.findIndex((t) => t.open === tag);
    const b = list.findLastIndex((t) => t.close === tag);
    if (a < 0 || b < a) continue;
    const text = plain(list.slice(a + 1, b));
    if (text.length >= MAIN_MIN) return text;
  }
  return plain(list);
}

export function quoteInText(quote, pageText) {
  const q = normalizeWs(quote);
  if (!q) return false;
  return normalizeWs(pageText).includes(q);
}
