import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fingerprint, loadAllItems } from './store.js';

const INDEX_NAME = 'index.sqlite';
export const SCAN_GAP = 'index unavailable: scan used';

function indexPath(dataDir) {
  return path.join(dataDir, INDEX_NAME);
}

function trigramWorks() {
  try {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE VIRTUAL TABLE t USING fts5(x, tokenize='trigram')");
    db.close();
    return true;
  } catch {
    return false;
  }
}

const HAS_TRIGRAM = trigramWorks();

function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  return new DatabaseSync(indexPath(dataDir));
}

function readMeta(db, key) {
  try {
    const row = db.prepare('SELECT v FROM meta WHERE k = ?').get(key);
    return row ? row.v : null;
  } catch {
    return null;
  }
}

function rebuild(db, dataDir) {
  db.exec('DROP TABLE IF EXISTS docs');
  db.exec('DROP TABLE IF EXISTS meta');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  db.exec(
    "CREATE VIRTUAL TABLE docs USING fts5(kind UNINDEXED, id UNINDEXED, title, body, when_val UNINDEXED, sort_at UNINDEXED, tokenize='trigram')",
  );
  const insert = db.prepare(
    'INSERT INTO docs(kind, id, title, body, when_val, sort_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const items = loadAllItems(dataDir);
  db.exec('BEGIN');
  try {
    for (const it of items) {
      insert.run(it.kind, it.id, it.title || '', it.text || '', it.when || '', it.sortAt || '');
    }
    db.prepare('INSERT INTO meta(k, v) VALUES (?, ?)').run('fingerprint', fingerprint(dataDir));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Open the index, rebuilding when missing or the file fingerprint changed. */
export function ensureIndex(dataDir) {
  if (!HAS_TRIGRAM) return { mode: 'scan', gap: SCAN_GAP };

  const file = indexPath(dataDir);
  let db;
  try {
    db = openDb(dataDir);
    const fp = fingerprint(dataDir);
    const stored = readMeta(db, 'fingerprint');
    const hasDocs = (() => {
      try {
        db.prepare('SELECT 1 FROM docs LIMIT 1').get();
        return true;
      } catch {
        return false;
      }
    })();
    if (!hasDocs || stored !== fp) rebuild(db, dataDir);
    return { mode: 'fts', db };
  } catch (e) {
    try {
      db?.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // ignore
    }
    return { mode: 'scan', gap: SCAN_GAP };
  }
}

export function closeIndex(handle) {
  if (handle?.db) {
    try {
      handle.db.close();
    } catch {
      // ignore
    }
  }
}

/** Drop the on-disk index so the next ensure rebuilds from files. */
export function invalidateIndex(dataDir) {
  for (const name of [INDEX_NAME, `${INDEX_NAME}-wal`, `${INDEX_NAME}-shm`]) {
    try {
      fs.rmSync(path.join(dataDir, name), { force: true });
    } catch {
      // ignore
    }
  }
}

// A Korean word carries its particle ("마리를", "고양이는"); the stored note may not. Drop one trailing
// particle from words long enough to keep a stem, so the substring search can meet the note.
const PARTICLE = /(을|를|은|는|이|가|에|의|로|와|과|도|만|에서|으로|한테|에게|이랑|랑)$/;

function termsOf(query) {
  return String(query)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => (/[가-힣]{3,}$/.test(t) ? t.replace(PARTICLE, '') : t));
}

function escapeLike(s) {
  return s.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function quoteFts(term) {
  return `"${String(term).replace(/"/g, '""')}"`;
}

function snippetFrom(text, terms, max = 240) {
  const body = text || '';
  if (body.length <= max) return body;
  const lower = body.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const i = lower.indexOf(t.toLowerCase());
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return body.slice(0, max);
  const start = Math.max(0, at - 40);
  const slice = body.slice(start, start + max);
  return `${start > 0 ? '…' : ''}${slice}${start + max < body.length ? '…' : ''}`;
}

function matchesTerms(item, terms) {
  const hayTitle = (item.title || '').toLowerCase();
  const hayText = (item.text || '').toLowerCase();
  return terms.every((t) => {
    const q = t.toLowerCase();
    return hayTitle.includes(q) || hayText.includes(q);
  });
}

function inWhenRange(item, since, until) {
  if (item.kind !== 'record') return true;
  const w = item.when || '';
  if (since && w < since) return false;
  if (until && w > until) return false;
  return true;
}

function toResultItem(row, terms) {
  const item = {
    kind: row.kind,
    id: row.id,
    text: row.text ?? row.body ?? '',
    snippet: snippetFrom(row.text ?? row.body ?? '', terms),
  };
  if (row.title) item.title = row.title;
  if (row.when) item.when = row.when;
  else if (row.when_val) item.when = row.when_val;
  return item;
}

function scanSearch(dataDir, { terms, kinds, since, until, max }) {
  let items = loadAllItems(dataDir).filter((it) => matchesTerms(it, terms));
  if (kinds?.length) items = items.filter((it) => kinds.includes(it.kind));
  items = items.filter((it) => inWhenRange(it, since, until));
  const useScore = terms.some((t) => t.length >= 3);
  if (useScore) {
    items.sort((a, b) => {
      const sa = scoreScan(a, terms);
      const sb = scoreScan(b, terms);
      if (sb !== sa) return sb - sa;
      return (b.sortAt || '').localeCompare(a.sortAt || '');
    });
  } else {
    items.sort((a, b) => (b.sortAt || '').localeCompare(a.sortAt || ''));
  }
  return items.slice(0, max).map((it) => toResultItem(it, terms));
}

function scoreScan(item, terms) {
  const hay = `${item.title || ''} ${item.text || ''}`.toLowerCase();
  let n = 0;
  for (const t of terms) {
    const q = t.toLowerCase();
    let i = 0;
    while ((i = hay.indexOf(q, i)) >= 0) {
      n++;
      i += q.length;
    }
  }
  return n;
}

function ftsSearch(db, { terms, kinds, since, until, max }) {
  const long = terms.filter((t) => t.length >= 3);
  const short = terms.filter((t) => t.length < 3);
  const where = [];
  const params = [];

  if (long.length) {
    where.push('docs MATCH ?');
    params.push(long.map(quoteFts).join(' AND '));
  }
  for (const t of short) {
    where.push("(lower(title) LIKE ? ESCAPE '\\' OR lower(body) LIKE ? ESCAPE '\\')");
    const pat = `%${escapeLike(t.toLowerCase())}%`;
    params.push(pat, pat);
  }
  if (kinds?.length) {
    where.push(`kind IN (${kinds.map(() => '?').join(',')})`);
    params.push(...kinds);
  }
  if (since) {
    where.push("(kind != 'record' OR when_val >= ?)");
    params.push(since);
  }
  if (until) {
    where.push("(kind != 'record' OR when_val <= ?)");
    params.push(until);
  }

  // Guard: FTS MATCH finds nothing useful alone for empty long set — still need all short likes.
  // If somehow no terms (shouldn't happen — query min 1), match nothing.
  if (!where.length) return [];

  const order = long.length
    ? 'ORDER BY bm25(docs), sort_at DESC'
    : 'ORDER BY sort_at DESC';
  const sql = `SELECT kind, id, title, body, when_val, sort_at, ${
    long.length ? 'bm25(docs) AS rank' : '0 AS rank'
  } FROM docs WHERE ${where.join(' AND ')} ${order} LIMIT ?`;
  params.push(max);

  const rows = db.prepare(sql).all(...params);
  // Confirm substring contract (FTS can tokenize oddly); keep only true substring hits.
  return rows
    .map((r) => ({
      kind: r.kind,
      id: r.id,
      title: r.title,
      when: r.when_val || undefined,
      text: r.body,
      sortAt: r.sort_at,
    }))
    .filter((it) => matchesTerms(it, terms))
    .filter((it) => inWhenRange(it, since, until))
    .map((it) => toResultItem(it, terms));
}

/**
 * Search memory. Returns { items, gap? }.
 * Uses FTS5 trigram when available; otherwise a plain scan.
 */
export function searchMemory(dataDir, opts) {
  // "*" lists what is stored, newest first ("what did I ask you to remember?").
  if (String(opts.query || '').trim() === '*') return { items: listRecent(dataDir, opts) };
  const terms = termsOf(opts.query);
  if (!terms.length) return { items: [] };
  const found = searchAll(dataDir, { ...opts, terms });
  if (found.items.length || terms.length < 2) return found;
  // Nothing has every word ("고양이 몇 마리" — 「몇」 is in no note): rank by how many words each item has.
  const hits = new Map();
  for (const t of terms) {
    for (const it of searchAll(dataDir, { ...opts, terms: [t] }).items) {
      const key = `${it.kind}:${it.id}`;
      const h = hits.get(key) || { it, n: 0 };
      h.n += 1;
      hits.set(key, h);
    }
  }
  const items = [...hits.values()].sort((a, b) => b.n - a.n).slice(0, opts.max).map((h) => h.it);
  if (!items.length) return found;
  const partial = 'no stored item has every word; these have some of them (say they may not be what was asked)';
  return { items, gap: found.gap ? `${found.gap}; ${partial}` : partial };
}

function listRecent(dataDir, { kinds, since, until, max }) {
  let items = loadAllItems(dataDir);
  if (kinds?.length) items = items.filter((it) => kinds.includes(it.kind));
  items = items.filter((it) => inWhenRange(it, since, until));
  items.sort((a, b) => (b.sortAt || '').localeCompare(a.sortAt || ''));
  return items.slice(0, max).map((it) => toResultItem(it, []));
}

function searchAll(dataDir, opts) {
  const terms = opts.terms;
  const max = opts.max;
  const q = {
    terms,
    kinds: opts.kinds,
    since: opts.since,
    until: opts.until,
    max,
  };

  const handle = ensureIndex(dataDir);
  try {
    if (handle.mode === 'scan') {
      return { items: scanSearch(dataDir, q), gap: handle.gap };
    }
    return { items: ftsSearch(handle.db, q) };
  } finally {
    closeIndex(handle);
  }
}
