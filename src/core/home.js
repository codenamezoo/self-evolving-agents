// The personal folder: everything about the user lives here and nowhere else.
// Moving it = moving house. Deleting it = forgetting.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check } from './schema.js';
import { knobSpec } from './declaration.js';

// data/<module> is each module's own folder (memory's records, the secretary's schedule, ...).
export const SUBDIRS = ['data', 'ledger', 'secrets', 'providers', 'search_providers'];

export function resolveHome(env = process.env) {
  return path.resolve(env.RELEASE6_HOME || path.join(os.homedir(), 'release6-home'));
}

export function ensureHome(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(dir, 0o700); // Windows: the folder's own permissions decide (SECURITY.md)
  for (const s of SUBDIRS) fs.mkdirSync(path.join(dir, s), { recursive: true });
  // Personal provider files use ESM (`export const provider`); mark the folder as a module package.
  for (const sub of ['providers', 'search_providers']) {
    const pkg = path.join(dir, sub, 'package.json');
    if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, `${JSON.stringify({ type: 'module' })}\n`);
  }
  return dir;
}

// The window's key: a random value in secrets/ that the window must present on every API call
// (other programs and other accounts on the same computer can reach 127.0.0.1 too). Made once.
// The language to speak before the app (and its settings) is up; anything unclear is English.
export function savedLanguage(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
    return raw['core.language'] === 'ko' ? 'ko' : 'en';
  } catch {
    return 'en';
  }
}

export function windowToken(home) {
  const file = path.join(home, 'secrets', 'window.token');
  if (fs.existsSync(file)) {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(t)) return t;
  }
  const t = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${t}\n`, { mode: 0o600 });
  return t;
}

// Settings: user values over declared defaults. Unknown keys and bad values are rejected.
export class Settings {
  constructor(home, knobs) {
    this.file = path.join(home, 'settings.json');
    this.knobs = knobs;
    this.values = {};
    this.listeners = new Set();
    this.setAside = null; // the name an unreadable settings file was kept under
    if (fs.existsSync(this.file)) {
      const raw = this.readFile();
      for (const [k, v] of Object.entries(raw)) {
        // A stale key from an older version is dropped, not fatal.
        if (this.knobs.has(k) && check(v, knobSpec(this.knobs.get(k))).length === 0) this.values[k] = v;
      }
    }
  }

  // A file that is not JSON (a power cut, a slip while editing it) must not keep the app from starting:
  // it is kept under another name, the defaults are used, and the app says so (app.js).
  readFile() {
    try {
      // Some editors (and Windows PowerShell) start a UTF-8 file with a byte-order mark.
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, ''));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
    }
    this.setAside = `settings.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    fs.renameSync(this.file, path.join(path.dirname(this.file), this.setAside));
    return {};
  }

  // True when the person (or the app on their behalf) stored a value; false = the declared default.
  isSet(key) {
    if (!this.knobs.has(key)) throw new Error(`unknown setting: ${key}`);
    return key in this.values;
  }

  get(key) {
    const k = this.knobs.get(key);
    if (!k) throw new Error(`unknown setting: ${key}`);
    return key in this.values ? this.values[key] : k.default;
  }

  set(key, value) {
    const k = this.knobs.get(key);
    if (!k) throw new Error(`unknown setting: ${key}`);
    const errs = check(value, knobSpec(k), key);
    if (errs.length) throw new Error(errs.join('; '));
    this.values[key] = value;
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.values, null, 2) + '\n');
    fs.renameSync(tmp, this.file);
    for (const fn of this.listeners) fn(key, value);
    return { restart: Boolean(k.restart) };
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}
