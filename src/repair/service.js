// Self-repair: a request becomes a change card; a body drafts the change in a copy of the install;
// the gate (anchor) checks it; a person approves in the window (routes.js, anchor); apply.js commits it.
//
// Card (stored at <home>/repair/cards/<id>.json):
//   { id, title, request, origin: user|noticed, noticeKey?, status, createdAt, updatedAt, base, body,
//     diagnosis?, summary?, setting?: { key, value }, files?, patch?, gate?: { ok, hash, checks },
//     visible?: { request, check, value } | { none } | null, visibleError?,
//     effect?: { ok: true | false | null, seen, at }, error?, commit?, appliedAt?, revertCommit? }
// After an applied change the app runs its visible check once (effect.js); not seen -> reverted.
// Status: waiting (made; nothing runs until a person presses start — drafting spends tokens)
//         -> drafting -> gating -> ready (passed, waiting for a person) | refused (gate failed)
//         | setting (no code change needed: a setting does it) | failed (the body could not draft)
//         | stopped (a person stopped it, or it reached its token limit)
//         waiting -> rejected ; ready -> applied | rejected ; applied -> reverted
//
// Body (the drafting agent) — declared like model providers; src/repair/bodies/*.js and <home>/bodies/*.js:
//   export const body = { name, label: { en, ko }, create(ctx) -> { draft(args) } }
//   ctx: { model (model slot), home, settings }
//   draft({ dir, request, anchors, budget, origin, log, signal }) -> { kind: 'code' | 'setting' | 'none',
//     diagnosis, summary, setting?: { key, value }, visible? (with kind code: see effect.js) }
//   It edits files under `dir` (a throw-away clone of the install) and nothing else.
//   ctx.model is this card's view of the model slot: its calls (and check/remaining/record for a body
//   that runs its own model) count against the day and against this card's token limit. A body
//   stops when `signal` aborts (the person pressed stop) or a BudgetError says the card is over.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ANCHORS } from './anchors.js';
import { headOf, PATCH_SHOW_MAX, runGate, runProcess } from './gate.js';
import { assertValid } from '../core/schema.js';
import { visibleSpec } from './effect.js';
import { BudgetError } from '../core/model/slot.js';

const LABEL = { type: 'object', fields: { en: { type: 'string', required: true, min: 1 }, ko: { type: 'string', required: true, min: 1 } } };
export const BODY = {
  type: 'object',
  fields: {
    name: { type: 'string', required: true, min: 1 },
    label: { ...LABEL, required: true },
    create: { type: 'any', required: true },
  },
};
export const STATUSES = ['waiting', 'drafting', 'gating', 'ready', 'refused', 'setting', 'failed', 'stopped', 'applied', 'rejected', 'reverted'];
const VIEW_PATCH_MAX = PATCH_SHOW_MAX;
// Noticing (code only, no model): the same crash this many times within the window makes one card.
export const NOTICE_MIN = 3;
// Settings a drafted change may never suggest: they decide where keys, requests and changes go
// (a suggested model address would receive the stored key on the next call — security review).
// The budgets too: a drafted change must not be able to raise the limits that stop it.
export const UNSUGGESTABLE = /^(core\.model\.|core\.search\.|core\.budget\.|core\.port$|core\.push\.|repair\.)/;
export const NOTICE_DAYS = 7;

// Crashes that differ only in numbers, ids or quoted values are the same crash.
export function crashKey(reason) {
  return String(reason || '')
    .replace(/["'`][^"'`]{0,200}["'`]/g, '…')
    .replace(/[0-9a-f]{8,}|\d+/gi, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

// builtinDir: src/repair/bodies (shipped) · personalDir: <home>/bodies (this machine's own, ESM files)
export async function loadBodies(builtinDir, personalDir) {
  const out = new Map();
  for (const dir of [builtinDir, personalDir].filter(Boolean)) {
    if (!fs.existsSync(dir)) continue;
    const pkg = path.join(dir, 'package.json');
    if (dir === personalDir && !fs.existsSync(pkg)) fs.writeFileSync(pkg, `${JSON.stringify({ type: 'module' })}\n`);
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
      const full = path.join(dir, file);
      try {
        const { body } = await import(pathToFileURL(full).href);
        if (!body) throw new Error('missing export const body');
        assertValid(body, BODY, `body in ${file}`);
        if (typeof body.create !== 'function') throw new Error('create must be a function');
        if (out.has(body.name)) throw new Error(`duplicate body name: ${body.name}`);
        out.set(body.name, body);
      } catch (e) {
        throw Object.assign(new Error(`invalid body in ${file}: ${e.message}`), dir === personalDir ? { personalFile: full } : {});
      }
    }
  }
  return out;
}

// A throw-away clone of the install at its current commit.
export async function makeCopy(installDir, run = runProcess) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r6copy-'));
  const r = await run('git', ['clone', '--quiet', '--no-hardlinks', installDir, dir], { timeoutMs: 300000 });
  if (r.code !== 0) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error(`could not copy the install: ${(r.err || r.out).trim().slice(0, 300)}`);
  }
  return dir;
}

export function createRepair({ home, installDir, bodies, model, settings, ledger, notify = () => {}, run = runProcess, now = () => new Date(), gate = runGate }) {
  const hooks = {};
  const ready = (card) => {
    if (card.status === 'ready' && hooks.onReady) Promise.resolve(hooks.onReady(card)).catch(() => {});
  };
  const dir = path.join(home, 'repair', 'cards');
  fs.mkdirSync(dir, { recursive: true });
  const file = (id) => path.join(dir, `${id}.json`);
  let chain = Promise.resolve(); // one draft at a time: copies and test runs are heavy
  const running = new Map(); // card id -> AbortController, from start until the draft ends

  function save(card) {
    card.updatedAt = now().toISOString();
    const tmp = `${file(card.id)}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(card, null, 2)}\n`);
    fs.renameSync(tmp, file(card.id));
    return card;
  }

  function get(id) {
    if (!/^[0-9a-f-]{36}$/.test(String(id)) || !fs.existsSync(file(id))) return null;
    return JSON.parse(fs.readFileSync(file(id), 'utf8'));
  }

  function list() {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .flatMap((f) => {
        try {
          return [JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))];
        } catch {
          return []; // a card cut off by a power cut stays on disk; the app starts without it
        }
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  function record(id, fields) {
    const card = get(id);
    if (!card) throw new Error(`no card ${id}`);
    return save({ ...card, ...fields });
  }

  // The supervisor undoes a change that keeps the app from starting, but it cannot write cards (it uses
  // nothing a change can touch). So the next start reads the install's history: an applied card whose
  // change was undone there becomes a reverted one, and the person is told.
  async function settleUndone() {
    const applied = list().filter((c) => c.status === 'applied' && c.commit);
    if (!applied.length) return [];
    const r = await run('git', ['-C', installDir, 'log', '-n', '500', '--format=%H %s'], { timeoutMs: 60000 });
    if (r.code !== 0) return [];
    const undone = new Map([...r.out.matchAll(/^([0-9a-f]{40}) repair revert ([0-9a-f]{12})$/gm)].map((m) => [m[2], m[1]]));
    const out = [];
    for (const card of applied) {
      const revertCommit = undone.get(card.commit.slice(0, 12));
      if (!revertCommit) continue;
      out.push(save({ ...card, status: 'reverted', revertCommit, effect: { ok: false, seen: 'the app did not start with this change', at: now().toISOString() } }));
      ledger.append('repair.reverted', { card: card.id, commit: revertCommit, by: 'supervisor' });
      tell('repair.note_start_failed', card);
    }
    return out;
  }

  // What the window may show: everything but a huge patch is cut (the hash still covers the whole).
  function view(card) {
    const v = { ...card };
    if (typeof v.patch === 'string' && v.patch.length > VIEW_PATCH_MAX) {
      v.patch = `${v.patch.slice(0, VIEW_PATCH_MAX)}\n… [${v.patch.length - VIEW_PATCH_MAX} more characters not shown]`;
      v.patchCut = true;
    }
    return v;
  }

  function tell(key, card, extra = {}) {
    try {
      notify({ module: 'repair', message: { key, params: { title: card.title, ...extra } } });
    } catch {
      // a note that cannot be shown must not stop the work; the card holds the state
    }
  }

  // This card's view of the model: every call counts against the day and the card's own limit.
  function cardModel(route) {
    return {
      generate: (args) => model.generate({ ...args, route }),
      check: (args = {}) => model.check({ ...args, route }),
      remaining: (args = {}) => model.remaining({ ...args, route }),
      record: (args) => model.record({ ...args, route }),
    };
  }

  async function draft(card, signal) {
    let copy = null;
    const route = { limit: settings.get('repair.max_tokens'), scope: 'card', tokens: 0 };
    const origin = card.origin === 'noticed' ? 'background' : 'user';
    try {
      if (signal.aborted) throw Object.assign(new Error('stopped by the person'), { stopped: true });
      model.check({ origin, route });
      const name = settings.get('repair.body');
      const desc = bodies.get(name);
      if (!desc) throw Object.assign(new Error(`unknown body: ${name || '(none chosen)'}`), { key: 'repair.no_body' });
      card = save({ ...card, base: await headOf(installDir, run), body: name });
      copy = await makeCopy(installDir, run);
      if (signal.aborted) throw Object.assign(new Error('stopped by the person'), { stopped: true });
      const agent = desc.create({ model: cardModel(route), home, settings });
      const out = await agent.draft({
        dir: copy,
        request: card.request,
        anchors: ANCHORS,
        origin: card.origin,
        budget: { rounds: settings.get('repair.max_rounds'), tokens: route.limit },
        signal,
        log: (line) => ledger.append('repair.log', { card: card.id, line: String(line).slice(0, 500) }),
      });
      // A body may answer instead of throwing when it was stopped or ran over: the card says why.
      if (signal.aborted) throw Object.assign(new Error('stopped by the person'), { stopped: true });
      if (route.tokens > route.limit) throw new BudgetError('card', route.tokens, route.limit);
      const base = { diagnosis: String(out.diagnosis || ''), summary: String(out.summary || '') };
      if (out.kind === 'setting' && out.setting && UNSUGGESTABLE.test(String(out.setting.key))) {
        card = save({ ...card, ...base, status: 'failed', error: `a drafted change may not suggest the setting ${out.setting.key}; change it yourself in Settings` });
        tell('repair.note_failed', card, { reason: card.error.slice(0, 200) });
        return;
      }
      if (out.kind === 'setting') {
        card = save({ ...card, ...base, setting: out.setting || null, status: 'setting' });
        tell('repair.note_setting', card);
        return;
      }
      if (out.kind !== 'code') {
        card = save({ ...card, ...base, status: 'failed', error: base.diagnosis || 'no change drafted' });
        tell('repair.note_failed', card, { reason: card.error.slice(0, 200) });
        return;
      }
      // How the change will be checked once it is in (effect.js); a body that gave none leaves it empty.
      const vis = visibleSpec(out.visible);
      card = save({ ...card, ...base, visible: vis.spec || null, ...(vis.error ? { visibleError: vis.error } : {}), status: 'gating' });
      const g = await gate({ baseDir: installDir, copyDir: copy, base: card.base, run });
      card = save({
        ...card,
        files: g.files,
        patch: g.patch,
        gate: { ok: g.ok, hash: g.hash, checks: g.checks },
        status: g.ok ? 'ready' : 'refused',
      });
      ledger.append('repair.gated', { card: card.id, ok: g.ok, files: g.files.length });
      tell(g.ok ? 'repair.note_ready' : 'repair.note_refused', card);
      ready(card);
    } catch (e) {
      if (e.stopped || e.scope === 'card') {
        card = save({ ...card, status: 'stopped', error: String(e.message).slice(0, 500) });
        tell(e.stopped ? 'repair.note_stopped' : 'budget.card_exceeded', card, e.params || {});
      } else {
        card = save({ ...card, status: 'failed', error: String(e.message).slice(0, 500) });
        tell(e.key && e.key.startsWith('budget.') ? e.key : 'repair.note_failed', card, { ...(e.params || {}), reason: card.error.slice(0, 200) });
      }
    } finally {
      if (copy) fs.rmSync(copy, { recursive: true, force: true });
      running.delete(card.id);
      ledger.append('repair.spent', { card: card.id, tokens: route.tokens, limit: route.limit });
    }
  }

  function propose({ request, origin = 'user', noticeKey }) {
    if (typeof request !== 'string' || !request.trim()) throw new Error('empty request');
    const ts = now().toISOString();
    const card = save({
      id: crypto.randomUUID(),
      title: request.trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ').slice(0, 80),
      request: request.trim(),
      origin,
      status: 'waiting',
      createdAt: ts,
      base: null,
      ...(noticeKey ? { noticeKey } : {}),
    });
    ledger.append('repair.proposed', { card: card.id, origin });
    tell('repair.note_waiting', card, { limit: settings.get('repair.max_tokens') });
    return { card };
  }

  // A person pressed start: the card drafts (after any draft already running).
  function start(id) {
    const card = get(id);
    if (!card) throw new Error(`no card ${id}`);
    if (card.status !== 'waiting') throw Object.assign(new Error('only a waiting card can start'), { refused: true });
    const next = save({ ...card, status: 'drafting' });
    const ctl = new AbortController();
    running.set(id, ctl);
    ledger.append('repair.started', { card: id });
    const done = (chain = chain.then(() => draft(next, ctl.signal)));
    return { card: next, done };
  }

  // A person pressed stop on a drafting card: its body is told to stop; the card ends as stopped.
  function stop(id) {
    const ctl = running.get(id);
    if (!ctl) throw Object.assign(new Error('this card is not drafting'), { refused: true });
    ctl.abort();
    ledger.append('repair.stop_asked', { card: id });
  }

  // Background: repeated crashes in the ledger become one card each (origin noticed), only when the
  // person turned noticing on. A crash that already has a card is not proposed again.
  function notice(at = now()) {
    if (settings.get('repair.notice') !== true) return [];
    const since = new Date(at.getTime() - NOTICE_DAYS * 86400000).toISOString();
    const groups = new Map();
    for (const e of ledger.entries({ since })) {
      // a whole request that crashed, or one step of it
      if (e.kind !== 'chief.crash' && e.kind !== 'module.crash') continue;
      const reason = e.capability ? `${e.capability}: ${e.reason}` : e.reason;
      const key = crashKey(reason);
      if (!key) continue;
      const g = groups.get(key) || { count: 0, reasons: [] };
      g.count += 1;
      if (g.reasons.length < 3) g.reasons.push(String(reason).slice(0, 300));
      groups.set(key, g);
    }
    const known = new Set(list().map((c) => c.noticeKey).filter(Boolean));
    const made = [];
    for (const [key, g] of groups) {
      if (g.count < NOTICE_MIN || known.has(key)) continue;
      const request = [
        `Requests crashed ${g.count} times in ${NOTICE_DAYS} days with the same error.`,
        ...g.reasons.map((r) => `- ${r}`),
        'Find the cause and fix it. If it is not a defect in this app, change nothing and say why.',
      ].join('\n');
      const out = propose({ request, origin: 'noticed', noticeKey: key });
      made.push(out);
    }
    return made;
  }

  // Cards left half-way by a stop (drafting/gating) are marked failed at start: their copy is gone.
  for (const c of list()) {
    if (c.status === 'drafting' || c.status === 'gating') save({ ...c, status: 'failed', error: 'stopped before it finished' });
  }

  async function recheck(id) {
    let card = get(id);
    if (!card || card.status !== 'ready') throw Object.assign(new Error('not waiting for approval'), { refused: true });
    const head = await headOf(installDir, run);
    if (head === card.base) return { card, same: true };
    const before = card.gate && card.gate.hash;
    card = save({ ...card, status: 'gating' });
    const done = (async () => {
      let copy;
      try {
        copy = await makeCopy(installDir, run);
        const file = path.join(os.tmpdir(), `r6recheck-${card.id}.patch`);
        fs.writeFileSync(file, card.patch);
        let applied;
        try {
          applied = await run('git', ['-C', copy, 'apply', file], { timeoutMs: 120000 });
        } finally {
          fs.rmSync(file, { force: true });
        }
        if (applied.code !== 0) {
          card = save({ ...card, status: 'failed', error: `the change no longer fits the current install; draft it again (${(applied.err || applied.out).trim().slice(0, 200)})` });
          tell('repair.note_failed', card, { reason: card.error.slice(0, 200) });
          return;
        }
        const g = await gate({ baseDir: installDir, copyDir: copy, base: head, run });
        card = save({ ...card, base: head, files: g.files, patch: g.patch, gate: { ok: g.ok, hash: g.hash, checks: g.checks }, status: g.ok ? 'ready' : 'refused' });
        ledger.append('repair.rechecked', { card: card.id, ok: g.ok, samePatch: g.hash === before });
        tell(g.ok ? 'repair.note_ready' : 'repair.note_refused', card);
        ready(card);
      } catch (e) {
        card = save({ ...card, status: 'failed', error: String(e.message).slice(0, 500) });
        tell('repair.note_failed', card, { reason: card.error.slice(0, 200) });
      } finally {
        if (copy) fs.rmSync(copy, { recursive: true, force: true });
      }
    })();
    return { card, same: false, done };
  }

  // hooks.onReady(card): called when a card passes the gate (the app's self-apply switch listens).
  return { installDir, propose, start, stop, notice, settleUndone, get, list, record, view, bodies, recheck, hooks };
}

