import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './atomic.js';
import { cardText } from './card.js';

export function recordsPath(dataDir) {
  return path.join(dataDir, 'records.jsonl');
}

export function knowledgeDir(dataDir) {
  return path.join(dataDir, 'knowledge');
}

export function knowledgePagePath(dataDir, slug) {
  return path.join(knowledgeDir(dataDir), `${slug}.md`);
}

export function knowledgeHistoryPath(dataDir) {
  return path.join(knowledgeDir(dataDir), 'history.jsonl');
}

export function cardsDir(dataDir) {
  return path.join(dataDir, 'cards');
}

export function cardPath(dataDir, id) {
  return path.join(cardsDir(dataDir), `${id}.json`);
}

/** Files that feed the search index (for fingerprinting). */
export function sourceFiles(dataDir) {
  const out = [];
  const rec = recordsPath(dataDir);
  if (fs.existsSync(rec)) out.push(rec);
  const kd = knowledgeDir(dataDir);
  if (fs.existsSync(kd)) {
    for (const name of fs.readdirSync(kd).sort()) {
      out.push(path.join(kd, name));
    }
  }
  const cd = cardsDir(dataDir);
  if (fs.existsSync(cd)) {
    for (const name of fs.readdirSync(cd).sort()) {
      if (name.endsWith('.json')) out.push(path.join(cd, name));
    }
  }
  return out;
}

export function fingerprint(dataDir) {
  return sourceFiles(dataDir)
    .map((f) => {
      const st = fs.statSync(f);
      return `${path.relative(dataDir, f)}:${st.size}:${st.mtimeMs}`;
    })
    .join('|');
}

// jsonl reader: a torn LAST line (crash mid-write) is skipped; a bad line anywhere else is an error —
// skipping it would let the next rewrite drop the user's data without a word.
function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const out = [];
  lines.forEach((line, i) => {
    if (!line) return;
    try {
      out.push(JSON.parse(line));
    } catch {
      if (i === lines.length - 1) return;
      throw Object.assign(new Error(`unreadable line ${i + 1} in ${path.basename(file)}`), {
        key: 'memory.store_broken',
        params: { file: path.basename(file), line: i + 1 },
      });
    }
  });
  return out;
}

export function readRecords(dataDir) {
  return readJsonl(recordsPath(dataDir));
}

export function writeRecords(dataDir, records) {
  const body = records.map((r) => JSON.stringify(r)).join('\n');
  atomicWrite(recordsPath(dataDir), body ? body + '\n' : '');
}

export function appendRecord(dataDir, record) {
  const all = readRecords(dataDir);
  all.push(record);
  writeRecords(dataDir, all);
}

export function readKnowledgeHistory(dataDir) {
  return readJsonl(knowledgeHistoryPath(dataDir));
}

export function writeKnowledgeHistory(dataDir, entries) {
  const file = knowledgeHistoryPath(dataDir);
  const body = entries.map((e) => JSON.stringify(e)).join('\n');
  atomicWrite(file, body ? body + '\n' : '');
}

export function readKnowledgePage(dataDir, slug) {
  const file = knowledgePagePath(dataDir, slug);
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, 'utf8');
}

export function listKnowledgeSlugs(dataDir) {
  const dir = knowledgeDir(dataDir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.md'))
    .map((n) => n.slice(0, -3));
}

export function lastKnowledgeMeta(dataDir, slug) {
  const hist = readKnowledgeHistory(dataDir).filter((e) => e.slug === slug);
  if (!hist.length) return null;
  return hist[hist.length - 1];
}

export function writeKnowledge(dataDir, { slug, text, by, at, version }) {
  atomicWrite(knowledgePagePath(dataDir, slug), text);
  const hist = readKnowledgeHistory(dataDir);
  hist.push({ slug, version, by, at, text });
  writeKnowledgeHistory(dataDir, hist);
}

export function removeKnowledge(dataDir, slug) {
  const page = knowledgePagePath(dataDir, slug);
  if (fs.existsSync(page)) fs.unlinkSync(page);
  const hist = readKnowledgeHistory(dataDir).filter((e) => e.slug !== slug);
  if (hist.length || fs.existsSync(knowledgeHistoryPath(dataDir))) {
    writeKnowledgeHistory(dataDir, hist);
  }
}

export function readCard(dataDir, id) {
  const file = cardPath(dataDir, id);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeCard(dataDir, card) {
  atomicWrite(cardPath(dataDir, card.id), JSON.stringify(card, null, 2) + '\n');
}

export function removeCard(dataDir, id) {
  const file = cardPath(dataDir, id);
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

export function listCards(dataDir) {
  const dir = cardsDir(dataDir);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
    } catch {
      // skip bad file
    }
  }
  return out;
}

/** Load every searchable item from files (source of truth). */
export function loadAllItems(dataDir) {
  const items = [];
  for (const r of readRecords(dataDir)) {
    items.push({
      kind: 'record',
      id: r.id,
      title: '',
      when: r.when,
      text: r.text,
      sortAt: r.when || r.savedAt || '',
      savedAt: r.savedAt,
      web: r.source === 'web',
    });
  }
  for (const slug of listKnowledgeSlugs(dataDir)) {
    const text = readKnowledgePage(dataDir, slug) ?? '';
    const meta = lastKnowledgeMeta(dataDir, slug);
    items.push({
      kind: 'knowledge',
      id: slug,
      title: slug,
      when: undefined,
      text,
      sortAt: meta?.at || '',
      web: meta?.by === 'web',
    });
  }
  for (const c of listCards(dataDir)) {
    items.push({
      kind: 'card',
      id: c.id,
      title: c.title || '',
      when: undefined,
      text: cardText(c.sections || []),
      sortAt: c.savedAt || '',
    });
  }
  return items;
}
