// Atomic schedule.json read/write under the module's dataDir.

import fs from 'node:fs';
import path from 'node:path';

const FILE = 'schedule.json';

// A file that exists but cannot be read is an error, never an empty schedule: reading it as empty
// would let the next save overwrite the user's events.
export function loadSchedule(dataDir) {
  const file = path.join(dataDir, FILE);
  if (!fs.existsSync(file)) return { events: [] };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.events)) {
    throw Object.assign(new Error('schedule file unreadable'), { key: 'secretary.store_broken', params: { file: FILE } });
  }
  return raw;
}

export function saveSchedule(dataDir, data) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, FILE);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}
