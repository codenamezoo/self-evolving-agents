// Module runtime: how the chief calls a module, and what a module may touch.
//
// A module folder may have, next to module.js (its declaration):
//   index.js   export function create(ctx) -> { async run(capability, input, job), tick?(now) }
//   i18n/      en.json + ko.json, every key starting with "<name>."
//
// The chief is the only caller (modules never call each other — invariant 1). Every call goes
// through ModuleHost.call: the input is checked against the capability's declared input spec,
// the result against the result envelope and the declared output spec. A module never writes
// user-facing text directly: it returns message keys ({ key, params }) or model text with its
// language ({ text, lang }); the exit door turns them into words.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertValid, check, SchemaError } from './schema.js';

const MESSAGE = {
  type: 'object',
  fields: {
    key: { type: 'string', min: 3 },
    params: { type: 'map', of: { type: 'any' } },
    text: { type: 'string' },
    lang: { type: 'string', enum: ['en', 'ko'] },
  },
};

export const EVIDENCE = {
  type: 'object',
  fields: {
    kind: { type: 'string', required: true, enum: ['web', 'record', 'knowledge', 'card', 'schedule', 'file', 'note'] },
    ref: { type: 'string', required: true, min: 1 }, // url, record id, file name — where to look
    title: { type: 'string' },
    quote: { type: 'string', max: 2000 }, // the exact words the claim rests on, if any
  },
};

// What every capability returns. `status` is a closed code, never prose (T-9).
//   done        the work is complete
//   partial     some of it is done; `gaps` says what is missing
//   failed      nothing usable; `error` says why
//   needs_input the module needs the user; `question` says what (the chief carries it — #31)
export const RESULT = {
  type: 'object',
  fields: {
    status: { type: 'string', required: true, enum: ['done', 'partial', 'failed', 'needs_input'] },
    output: { type: 'any' },
    evidence: { type: 'array', of: EVIDENCE },
    gaps: { type: 'array', of: { type: 'string', min: 1 } }, // internal English, one line each
    say: MESSAGE, // optional short line for the user
    error: MESSAGE,
    question: {
      type: 'object',
      fields: {
        message: { ...MESSAGE, required: true },
        choices: { type: 'array', of: { type: 'object', fields: { value: { type: 'string', required: true }, message: { ...MESSAGE, required: true } } } },
      },
    },
  },
};

function checkMessage(m, at) {
  if (!m) return [];
  const hasKey = typeof m.key === 'string';
  const hasText = typeof m.text === 'string';
  if (hasKey === hasText) return [`${at} needs exactly one of key or text`];
  if (hasText && !m.lang) return [`${at} model text must say its language`];
  return [];
}

export function checkResult(result, outputSpec, what) {
  const errors = check(result, RESULT, what);
  if (!errors.length) {
    errors.push(...checkMessage(result.say, `${what}.say`), ...checkMessage(result.error, `${what}.error`));
    if (result.question) errors.push(...checkMessage(result.question.message, `${what}.question.message`));
    if (result.status === 'done' || result.status === 'partial') {
      if (result.output === undefined) errors.push(`${what}.output is missing`);
      else if (outputSpec) errors.push(...check(result.output, outputSpec, `${what}.output`));
    }
    if (result.status === 'partial' && !(result.gaps && result.gaps.length)) errors.push(`${what}: partial needs gaps`);
    if (result.status === 'failed' && !result.error) errors.push(`${what}: failed needs error`);
    if (result.status === 'needs_input' && !result.question) errors.push(`${what}: needs_input needs question`);
  }
  if (errors.length) throw new SchemaError(what, errors);
  return result;
}

// ctx given to one module. Each part is scoped to that module.
//   name, dataDir (<home>/data/<name>, the only folder the module writes),
//   setting(key) (own knobs only), model.generate({...}) (origin comes from the job),
//   search (the search slot), fetch (public addresses only — core/net.js), ledger.append(kind, data) (kind gets "<name>."),
//   notify(message) (a line for the user, through the exit door), now()
export function makeContext({ name, home, settings, model, search, ledger, notify, fetchImpl, now, repair, settingsDoor }) {
  const dataDir = path.join(home, 'data', name);
  fs.mkdirSync(dataDir, { recursive: true });
  return {
    name,
    dataDir,
    setting(key) {
      if (!key.startsWith(`${name}.`)) throw new Error(`module ${name} may not read setting ${key}`);
      return settings.get(key);
    },
    model: {
      generate: (args, job) => {
        if (!job || !job.origin) throw new Error('model call needs the job (for its origin)');
        // The job's route keeps one job on one model (see ModelSlot.generate).
        return model.generate({ ...args, origin: job.origin, route: job.route });
      },
    },
    search,
    repair, // only for modules that declare the body slot (src/repair/service.js)
    settings: settingsDoor, // only for the core module (src/modules/core/index.js)
    fetch: fetchImpl,
    ledger: {
      append: (kind, data) => ledger.append(`${name}.${kind}`, data),
      // Only this module's own entries, even when no kind is given.
      *entries(q = {}) {
        for (const e of ledger.entries({ since: q.since, kind: q.kind ? `${name}.${q.kind}` : undefined })) {
          if (e.kind.startsWith(`${name}.`)) yield e;
        }
      },
    },
    notify: (message) => {
      const errs = checkMessage(message, `${name} notify`);
      if (errs.length) throw new Error(errs.join('; '));
      return notify({ module: name, message });
    },
    now: now || (() => new Date()),
  };
}

export async function loadModuleCode(modulesDir) {
  const out = new Map();
  for (const name of fs.readdirSync(modulesDir).sort()) {
    const file = path.join(modulesDir, name, 'index.js');
    if (!fs.existsSync(file)) continue;
    const mod = await import(pathToFileURL(file).href);
    if (typeof mod.create !== 'function') throw new Error(`${name}/index.js must export create(ctx)`);
    out.set(name, mod.create);
  }
  return out;
}

export const BRIEF_MAX = 4000;

export class ModuleHost {
  // registry: from buildRegistry · creators: Map name -> create · contextFor: (name) -> ctx
  // onCrash({ capability, reason }): a step that broke by itself (not a failure the module declared)
  constructor({ registry, creators, contextFor, onCrash = () => {} }) {
    this.registry = registry;
    this.onCrash = onCrash;
    this.instances = new Map();
    for (const [name, create] of creators) {
      if (!registry.modules.has(name)) throw new Error(`module code without declaration: ${name}`);
      const inst = create(contextFor(name));
      if (!inst || typeof inst.run !== 'function') throw new Error(`module ${name}: create() must return { run }`);
      this.instances.set(name, inst);
    }
  }

  // Capabilities that can actually run (declared and backed by code).
  runnable() {
    return [...this.registry.capabilities.values()].filter((c) => this.instances.has(c.module));
  }

  // Modules that search and read pages: what they return may hold anyone's words.
  readsWeb(capability) {
    const cap = this.registry.capabilities.get(capability);
    return Boolean(cap && this.registry.modules.get(cap.module).slots.includes('search'));
  }

  async call(capability, input, job) {
    const cap = this.registry.capabilities.get(capability);
    if (!cap) throw new Error(`unknown capability: ${capability}`);
    const inst = this.instances.get(cap.module);
    if (!inst) throw new Error(`capability ${capability} has no running module`);
    assertValid(input, cap.input, `${capability} input`);
    let result;
    try {
      result = await inst.run(capability, input, job);
    } catch (e) {
      // A thrown error is still an answer: failed, with the reason kept (never a silent drop).
      if (!e.key) this.onCrash({ capability, reason: String(e.message).slice(0, 300) });
      result = { status: 'failed', error: e.key ? { key: e.key, params: e.params || {} } : { key: 'module.crashed', params: { reason: String(e.message).slice(0, 200) } } };
    }
    try {
      return checkResult(result, cap.output, `${capability} result`);
    } catch (e) {
      if (!(e instanceof SchemaError)) throw e;
      // A result that breaks its own declaration fails this step only, with the reason kept; the
      // request goes on with the other steps (D-967: one new capability's bad evidence kind crashed
      // every request that used it).
      this.onCrash({ capability, reason: String(e.message).slice(0, 300) });
      return { status: 'failed', error: { key: 'module.bad_result', params: { capability, reason: String(e.message).slice(0, 200) } } };
    }
  }

  // What each module brings to this request, said by its code before the plan (the original's
  // position papers, reduced: no model call). A module without brief() says nothing.
  async briefs(job) {
    return (await this.briefList(job)).map((b) => b.text).join('\n\n');
  }

  // The same, one entry per module that said something: [{ module, text }] (the window shows who spoke).
  async briefList(job) {
    const out = [];
    for (const [name, inst] of this.instances) {
      if (typeof inst.brief !== 'function') continue;
      try {
        const text = await inst.brief(job.text || '', job);
        if (text) out.push({ module: name, text: String(text).slice(0, BRIEF_MAX) });
      } catch (e) {
        out.push({ module: name, text: `(${name} could not say what it holds: ${String(e.message).slice(0, 120)})` });
      }
    }
    return out;
  }

  // Who sits at the table: every running module that offers a capability, with how many.
  // A module the system builds for itself takes a seat as soon as it runs.
  seats() {
    const count = new Map();
    for (const c of this.runnable()) count.set(c.module, (count.get(c.module) || 0) + 1);
    return [...count].map(([name, capabilities]) => ({ name, capabilities })).sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  async tick(now) {
    const out = [];
    for (const [name, inst] of this.instances) {
      if (typeof inst.tick !== 'function') continue;
      try {
        await inst.tick(now, { id: `tick-${name}-${now.getTime()}`, origin: 'background' });
      } catch (e) {
        out.push({ module: name, error: String(e.message).slice(0, 200) });
      }
    }
    return out;
  }
}
