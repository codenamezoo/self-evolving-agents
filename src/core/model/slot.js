// Model slot: one interface, swappable providers, and budgets that cannot be skipped.
//
//   slot.generate({ system, prompt, json?, origin: 'user' | 'background', route? })
//     -> { text, usage: { input, output, cached? }, model }
//
// Every call is counted in the ledger. Before a call, today's use + this estimate is checked
// against the daily limits, and the route's own use against its limit (one request: limits().job;
// a route may carry its own { limit, scope }, e.g. one change card); over -> BudgetError, no call.
// Work that calls a model outside this slot (a drafting body running its own CLI) asks check()
// before it starts, remaining() while it runs and record()s what it used: the same ledger, the same
// limits. Tokens counted = input + output + cached/10 (re-read cache is billed at a tenth).

import { localDay, systemOffsetMinutes } from '../clock.js';

const BUDGET_KEY = { daily: 'budget.exceeded', background: 'budget.background_exceeded', job: 'budget.job_exceeded', card: 'budget.card_exceeded' };

export class BudgetError extends Error {
  constructor(scope, used, limit) {
    super(`budget exceeded (${scope}): ${used} of ${limit}`);
    this.name = 'BudgetError';
    this.scope = scope;
    this.used = used;
    this.limit = limit;
    this.key = BUDGET_KEY[scope] || 'budget.exceeded';
    this.params = { used, limit }; // the message names both; without them it cannot be rendered
  }
}

// What one call costs against the budgets: re-read cache is billed at a tenth of fresh input.
export function countedTokens(u) {
  return (Number(u.input) || 0) + (Number(u.output) || 0) + Math.ceil((Number(u.cached) || 0) / 10);
}

export function estimateTokens(s) {
  return Math.ceil((s || '').length / 4);
}

// Thin helper: resolve a descriptor from a providers Map and call its create().
export function createProvider({ providers, provider, name = '', key = '', baseUrl = '', fake, fetchImpl }) {
  if (!provider) {
    const e = new Error('no model provider chosen');
    e.key = 'model.not_chosen';
    throw e;
  }
  const desc = providers.get(provider);
  if (!desc) {
    const e = new Error(`unknown model provider: ${provider}`);
    e.key = 'model.unknown_provider';
    e.params = { name: provider };
    throw e;
  }
  const model = name || desc.defaultModel;
  if (!model) {
    const e = new Error('no model set');
    e.key = 'model.no_model';
    throw e;
  }
  // Checked here, not only inside each model class, so personal providers get the same rule.
  if (desc.needsKey && !key) {
    const e = new Error('no model key');
    e.key = 'model.no_key';
    throw e;
  }
  const url = baseUrl || desc.defaultBaseUrl || '';
  return desc.create({ model, key, baseUrl: url, fetchImpl, fake });
}

function failed(e) {
  // Every provider (built-in or personal) fails the same way: model.failed with a reason the user can read.
  if (!e.key) e.key = 'model.failed';
  if (e.key === 'model.failed' && !(e.params && e.params.reason)) e.params = { ...(e.params || {}), reason: String(e.message || 'error').slice(0, 200) };
  return e;
}

const MAX_MARKS = 3; // the Anthropic API takes four; the system text has one

export class ModelSlot {
  // provider: a provider, or () => provider (so a settings change applies at once)
  // fallback: () => provider | null — the stand-in used when the main provider fails (model.failed).
  //   Never silent: the result says so (out.fallback) and the ledger records it. Budget is shared.
  // limits: () => ({ daily, background })   read each call so settings apply at once
  // clock: { now, offsetMinutes } — budget day is the user's local calendar day
  constructor({
    provider,
    fallback = null,
    ledger,
    limits,
    clock = { now: () => new Date(), offsetMinutes: () => systemOffsetMinutes() },
  }) {
    this.provider = provider;
    this.fallback = fallback;
    this.ledger = ledger;
    this.limits = limits;
    this.clock = clock;
  }

  standIn() {
    if (!this.fallback) return null;
    try {
      return this.fallback();
    } catch {
      return null; // a stand-in that is not set up is no stand-in; the main failure is reported
    }
  }

  usedToday() {
    const offset = this.clock.offsetMinutes();
    const day = localDay(this.clock.now(), offset);
    // Lower bound at least one local/UTC day earlier so entries that fall on this local day
    // but a previous UTC date (and previous month file) are still read.
    const sinceMs = Date.parse(`${day}T00:00:00.000Z`) - 24 * 60 * 60 * 1000;
    const since = new Date(sinceMs).toISOString();
    let all = 0;
    let background = 0;
    for (const e of this.ledger.entries({ kind: 'model.usage', since })) {
      if (localDay(new Date(e.ts), offset) !== day) continue;
      const n = countedTokens(e);
      all += n;
      if (e.origin === 'background') background += n;
    }
    return { all, background };
  }

  // route: optional object the caller keeps for one piece of work (a job). Once the stand-in answered,
  // route.fallback is set and later calls with the same route go to the stand-in too — one job's
  // answers never mix two models.
  // The route's own limit: one it carries (a change card) or the per-request limit.
  routeLimit(route) {
    if (!route) return null;
    if (Number.isFinite(route.limit)) return { limit: route.limit, scope: route.scope || 'card' };
    const job = this.limits().job;
    return Number.isFinite(job) ? { limit: job, scope: 'job' } : null;
  }

  // Throws BudgetError when a call of about `estimate` tokens would go over any limit.
  check({ origin, route, estimate = 0 } = {}) {
    if (origin !== 'user' && origin !== 'background') throw new Error('origin must be user or background');
    const { daily, background } = this.limits();
    const used = this.usedToday();
    if (used.all + estimate > daily) throw new BudgetError('daily', used.all, daily);
    if (origin === 'background' && used.background + estimate > background) {
      throw new BudgetError('background', used.background, background);
    }
    const own = this.routeLimit(route);
    if (own && (route.tokens || 0) + estimate > own.limit) throw new BudgetError(own.scope, route.tokens || 0, own.limit);
  }

  // Tokens left before the nearest limit (for work that cannot be stopped between calls of its own).
  remaining({ origin, route } = {}) {
    const { daily, background } = this.limits();
    const used = this.usedToday();
    let left = daily - used.all;
    if (origin === 'background') left = Math.min(left, background - used.background);
    const own = this.routeLimit(route);
    if (own) left = Math.min(left, own.limit - (route.tokens || 0));
    return left;
  }

  // Use by a model call made outside this slot: the same ledger, counted to the route.
  record({ origin, model, usage, route, ...extra }) {
    if (origin !== 'user' && origin !== 'background') throw new Error('origin must be user or background');
    const u = { input: Number(usage.input) || 0, output: Number(usage.output) || 0, ...(usage.cached ? { cached: Number(usage.cached) } : {}) };
    this.ledger.append('model.usage', { origin, model: model || 'unknown', ...u, ...extra });
    if (route) route.tokens = (route.tokens || 0) + countedTokens(u);
  }

  // parts (optional): the prompt in pieces whose join is the prompt; marks: up to three piece numbers
  // where what comes before is the same on the next call of the same work, so a provider that caches
  // may keep it there. Providers that do not cache use prompt.
  async generate({ system = '', prompt, json = false, origin, route, parts, marks }) {
    if (origin !== 'user' && origin !== 'background') throw new Error('origin must be user or background');
    if (typeof prompt !== 'string' || !prompt) throw new Error('prompt required');
    this.check({ origin, route, estimate: estimateTokens(system) + estimateTokens(prompt) });
    const req = { system, prompt, json };
    if (Array.isArray(parts) && parts.join('') === prompt) {
      req.parts = parts;
      req.marks = [...new Set((Array.isArray(marks) ? marks : []).filter((i) => Number.isInteger(i) && i >= 0 && i < parts.length - 1))].sort((a, b) => a - b).slice(-MAX_MARKS);
    }
    let out;
    let reason = null;
    const sticky = route && route.fallback ? this.standIn() : null;
    if (sticky) {
      reason = route.fallback.reason;
      out = await this.callStandIn(sticky, req, reason);
    } else {
      const provider = typeof this.provider === 'function' ? this.provider() : this.provider;
      try {
        out = await provider.generate(req);
      } catch (e) {
        failed(e);
        const backup = e.key === 'model.failed' ? this.standIn() : null;
        if (!backup) throw e;
        reason = e.params.reason;
        this.ledger.append('model.fallback', { origin, reason });
        out = await this.callStandIn(backup, req, reason);
      }
    }
    if (reason) {
      out.fallback = { reason };
      if (route) route.fallback = { reason, model: out.model };
    }
    this.record({ origin, model: out.model, usage: out.usage, route, ...(reason ? { fallback: true } : {}) });
    return out;
  }

  async callStandIn(standIn, req, reason) {
    try {
      return await standIn.generate(req);
    } catch (e) {
      failed(e);
      if (e.key === 'model.failed') e.params = { reason: `${reason}; stand-in: ${e.params.reason}`.slice(0, 300) };
      throw e;
    }
  }
}
