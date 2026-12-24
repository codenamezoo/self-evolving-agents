// The one exit door: every word that reaches the user passes through here.
// It picks the user's language (one setting, applied at once) and adds markers.
// Inside the system everything is English; only this door speaks the user's language.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LANGUAGES = ['en', 'ko'];

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Core words live in core/i18n; each module keeps its own words in src/modules/<name>/i18n,
// every key starting with "<name>." — so modules never edit a shared word file.
export function loadCatalogs(dir = path.join(HERE, 'i18n'), modulesDir = path.join(HERE, '..', 'modules')) {
  const out = {};
  for (const lang of LANGUAGES) out[lang] = JSON.parse(fs.readFileSync(path.join(dir, `${lang}.json`), 'utf8'));
  if (!modulesDir || !fs.existsSync(modulesDir)) return out;
  for (const name of fs.readdirSync(modulesDir).sort()) {
    const idir = path.join(modulesDir, name, 'i18n');
    if (!fs.existsSync(idir)) continue;
    for (const lang of LANGUAGES) {
      const file = path.join(idir, `${lang}.json`);
      if (!fs.existsSync(file)) throw new Error(`module ${name} has no ${lang}.json`);
      for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) {
        if (!k.startsWith(`${name}.`)) throw new Error(`module ${name} word ${k} must start with "${name}."`);
        if (k in out[lang]) throw new Error(`word declared twice: ${k}`);
        out[lang][k] = v;
      }
    }
  }
  return out;
}

export function placeholders(s) {
  return [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

function fill(template, params, key) {
  return template.replace(/\{(\w+)\}/g, (_, name) => {
    if (!(name in params)) throw new Error(`message ${key} needs {${name}}`);
    return String(params[name]);
  });
}

export class Exit {
  // language: () => 'en' | 'ko'   (read on every call — switching applies immediately)
  constructor({ catalogs, language, test = false }) {
    this.catalogs = catalogs;
    this.language = language;
    this.test = test;
  }

  lang() {
    const l = this.language();
    if (!LANGUAGES.includes(l)) throw new Error(`unsupported language: ${l}`);
    return l;
  }

  t(key, params = {}) {
    const lang = this.lang();
    const template = this.catalogs[lang][key];
    if (template === undefined) throw new Error(`missing message ${key} (${lang})`);
    return fill(template, params, key);
  }

  // msg: { key, params } for system words, or { text, lang } for model-written text.
  // Model text in another language is flagged, never silently passed off as translated.
  message(msg) {
    const lang = this.lang();
    let text;
    let needsTranslation = false;
    if (msg.key) text = this.t(msg.key, msg.params || {});
    else if (typeof msg.text === 'string') {
      if (!LANGUAGES.includes(msg.lang)) throw new Error('model text must say its language');
      text = msg.text;
      needsTranslation = msg.lang !== lang;
    } else throw new Error('message needs key or text');
    if (this.test) text = `${this.catalogs[lang]['marker.test']} ${text}`;
    return { lang, text, needsTranslation };
  }

  // UI strings for the web window, in the current language.
  uiStrings() {
    const lang = this.lang();
    const out = {};
    for (const [k, v] of Object.entries(this.catalogs[lang])) if (k.startsWith('ui.') || k.startsWith('app.title') || /^[a-z0-9_]+\.ui\./.test(k)) out[k] = v;
    return { lang, strings: out };
  }
}
