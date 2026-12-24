// Append-only ledger: what the system did. One JSON line per entry, one file per month.
// There is no update or delete. A correction is a new entry that points at the old one.

import fs from 'node:fs';
import path from 'node:path';

let counter = 0;

function newId(ts) {
  counter = (counter + 1) % 1e6;
  return `${ts.replace(/[-:.TZ]/g, '')}-${process.pid}-${counter}`;
}

function endsMidLine(file) {
  if (!fs.existsSync(file)) return false;
  const size = fs.statSync(file).size;
  if (!size) return false;
  const fd = fs.openSync(file, 'r');
  try {
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 10;
  } finally {
    fs.closeSync(fd);
  }
}

export class Ledger {
  constructor(dir, { now = () => new Date() } = {}) {
    this.dir = dir;
    this.now = now;
    this.checked = new Set();
    fs.mkdirSync(dir, { recursive: true });
  }

  fileFor(ts) {
    return path.join(this.dir, `${ts.slice(0, 7)}.jsonl`);
  }

  append(kind, data = {}) {
    if (typeof kind !== 'string' || !kind) throw new Error('ledger kind required');
    if ('id' in data || 'ts' in data || 'kind' in data) throw new Error('ledger data may not set id, ts or kind');
    const ts = this.now().toISOString();
    const entry = { id: newId(ts), ts, kind, ...data };
    const file = this.fileFor(ts);
    // A line cut off by a crash or a power cut would swallow the next one: end it first.
    const cut = !this.checked.has(file) && endsMidLine(file) ? '\n' : '';
    this.checked.add(file);
    fs.appendFileSync(file, `${cut}${JSON.stringify(entry)}\n`, { flag: 'a' });
    return entry;
  }

  *entries({ kind, since } = {}) {
    if (!fs.existsSync(this.dir)) return;
    const files = fs.readdirSync(this.dir).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort();
    for (const f of files) {
      if (since && f.slice(0, 7) < since.slice(0, 7)) continue;
      const text = fs.readFileSync(path.join(this.dir, f), 'utf8');
      for (const line of text.split('\n')) {
        if (!line) continue;
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          continue; // a torn last line after a crash is skipped, not fatal
        }
        if (kind && e.kind !== kind) continue;
        if (since && e.ts < since) continue;
        yield e;
      }
    }
  }
}
