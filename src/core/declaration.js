// The one place that says what the system can do.
// Each module declares itself in src/modules/<name>/module.js (export const declaration).
// Adding a module = adding one folder. Nothing else lists modules.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertValid, check } from './schema.js';

const LABEL = { type: 'object', fields: { en: { type: 'string', required: true, min: 1 }, ko: { type: 'string', required: true, min: 1 } } };

const KNOB = {
  type: 'object',
  fields: {
    key: { type: 'string', required: true, min: 3 },
    type: { type: 'string', required: true, enum: ['string', 'integer', 'number', 'boolean'] },
    default: { type: 'any', required: true },
    enum: { type: 'array', of: { type: 'any' } },
    enumFrom: { type: 'string' },
    min: { type: 'number' },
    max: { type: 'number' },
    label: { ...LABEL, required: true },
    restart: { type: 'boolean' },
  },
};

const CAPABILITY = {
  type: 'object',
  fields: {
    name: { type: 'string', required: true, min: 3 },
    summary: { type: 'string', required: true, min: 1 }, // internal language: English
    input: { type: 'any', required: true },
    output: { type: 'any', required: true },
  },
};

export const DECLARATION = {
  type: 'object',
  fields: {
    name: { type: 'string', required: true, min: 2 },
    summary: { type: 'string', required: true, min: 1 },
    capabilities: { type: 'array', of: CAPABILITY, required: true },
    knobs: { type: 'array', of: KNOB, required: true },
    slots: { type: 'array', of: { type: 'string', enum: ['model', 'search', 'body', 'isolation', 'notify'] }, required: true },
  },
};

export function knobSpec(k) {
  const s = { type: k.type };
  if (k.enum) s.enum = k.enum;
  if (k.min !== undefined) s.min = k.min;
  if (k.max !== undefined) s.max = k.max;
  return s;
}

export function buildRegistry(declarations, lists = {}) {
  const modules = new Map();
  const capabilities = new Map();
  const knobs = new Map();
  for (const d of declarations) {
    assertValid(d, DECLARATION, `declaration of ${d && d.name}`);
    if (modules.has(d.name)) throw new Error(`module declared twice: ${d.name}`);
    modules.set(d.name, d);
    for (const c of d.capabilities) {
      if (!c.name.startsWith(`${d.name}.`)) throw new Error(`capability ${c.name} must start with "${d.name}."`);
      if (capabilities.has(c.name)) throw new Error(`capability declared twice: ${c.name}`);
      capabilities.set(c.name, { ...c, module: d.name });
    }
    for (const k of d.knobs) {
      if (!k.key.startsWith(`${d.name}.`)) throw new Error(`knob ${k.key} must start with "${d.name}."`);
      if (knobs.has(k.key)) throw new Error(`knob declared twice: ${k.key}`);
      if (k.enum !== undefined && k.enumFrom !== undefined) {
        throw new Error(`knob ${k.key} has both enum and enumFrom`);
      }
      let knob = { ...k };
      if (k.enumFrom !== undefined) {
        if (!(k.enumFrom in lists)) throw new Error(`missing list for enumFrom: ${k.enumFrom}`);
        knob = { ...knob, enum: lists[k.enumFrom] };
      }
      const errs = check(knob.default, knobSpec(knob), k.key);
      if (errs.length) throw new Error(`knob default invalid: ${errs.join('; ')}`);
      knobs.set(k.key, { ...knob, module: d.name });
    }
  }
  return { modules, capabilities, knobs };
}

export async function loadDeclarations(modulesDir) {
  const out = [];
  for (const name of fs.readdirSync(modulesDir).sort()) {
    const file = path.join(modulesDir, name, 'module.js');
    if (!fs.existsSync(file)) continue;
    const mod = await import(pathToFileURL(file).href);
    if (!mod.declaration) throw new Error(`${name}/module.js has no declaration`);
    if (mod.declaration.name !== name) throw new Error(`${name}/module.js declares name ${mod.declaration.name}`);
    out.push(mod.declaration);
  }
  return out;
}
