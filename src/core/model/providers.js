// Model providers are declared paths: each descriptor is one provider.
// The repository ships a few; an installed copy can add more under <home>/providers/.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertValid } from '../schema.js';
import { FakeModel } from './fake.js';
import { GeminiModel } from './gemini.js';
import { OpenAICompatModel } from './openai.js';
import { AnthropicModel } from './anthropic.js';

const LABEL = {
  type: 'object',
  fields: {
    en: { type: 'string', required: true, min: 1 },
    ko: { type: 'string', required: true, min: 1 },
  },
};

export const PROVIDER = {
  type: 'object',
  fields: {
    name: { type: 'string', required: true, min: 1 },
    label: { ...LABEL, required: true },
    needsKey: { type: 'boolean', required: true },
    defaultModel: { type: 'string', required: true },
    defaultBaseUrl: { type: 'string', required: true },
    create: { type: 'any', required: true },
  },
};

const NAME_RE = /^[a-z0-9_]+$/;

export function assertValidProvider(p, what = 'provider') {
  assertValid(p, PROVIDER, what);
  if (!NAME_RE.test(p.name)) throw new Error(`${what}: name must be lowercase letters, digits, underscore`);
  if (typeof p.create !== 'function') throw new Error(`${what}: create must be a function`);
  return p;
}

export const BUILTIN_PROVIDERS = [
  {
    name: 'fake',
    label: { en: 'Fake', ko: '가짜' },
    needsKey: false,
    defaultModel: 'fake',
    defaultBaseUrl: '',
    create({ fake }) {
      return fake || new FakeModel();
    },
  },
  {
    name: 'gemini',
    label: { en: 'Gemini', ko: 'Gemini' },
    needsKey: true,
    defaultModel: 'gemini-3.8-flash',
    defaultBaseUrl: '',
    create({ model, key, fetchImpl }) {
      return new GeminiModel({ name: model, apiKey: key, fetchImpl });
    },
  },
  {
    name: 'openai',
    label: { en: 'OpenAI-compatible', ko: 'OpenAI 호환' },
    needsKey: false,
    defaultModel: '',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    create({ model, key, baseUrl, fetchImpl }) {
      return new OpenAICompatModel({ model, key, baseUrl, fetchImpl });
    },
  },
  {
    name: 'anthropic',
    label: { en: 'Anthropic', ko: 'Anthropic' },
    needsKey: true,
    defaultModel: 'claude-sonnet-5-5',
    defaultBaseUrl: '',
    create({ model, key, fetchImpl }) {
      return new AnthropicModel({ model, key, fetchImpl });
    },
  },
];

for (const p of BUILTIN_PROVIDERS) assertValidProvider(p, `builtin provider ${p.name}`);

// taken: the built-in providers, whose names a personal file may not reuse
export async function loadPersonalProviders(dir, taken = []) {
  if (!fs.existsSync(dir)) return [];
  // Personal provider files are ESM; the folder may sit outside the repo package.json.
  const pkg = path.join(dir, 'package.json');
  if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, `${JSON.stringify({ type: 'module' })}\n`);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort();
  const out = [];
  const names = new Set(taken.map((p) => p.name));
  for (const file of files) {
    const full = path.join(dir, file);
    try {
      const { provider } = await import(pathToFileURL(full).href);
      if (!provider) throw new Error('missing export const provider');
      assertValidProvider(provider, `provider in ${file}`);
      if (names.has(provider.name)) throw new Error(`duplicate provider name: ${provider.name}`);
      names.add(provider.name);
      out.push(provider);
    } catch (err) {
      // personalFile: the start says which file it is, and no approved change is undone for it (src/run.js)
      throw Object.assign(new Error(`invalid provider in ${file}: ${err.message}`), { personalFile: full });
    }
  }
  return out;
}

export function buildProviders(list) {
  const map = new Map();
  for (const p of list) {
    assertValidProvider(p);
    if (map.has(p.name)) throw new Error(`duplicate provider name: ${p.name}`);
    map.set(p.name, p);
  }
  return map;
}
