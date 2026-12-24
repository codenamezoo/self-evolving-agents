// After a change goes in: does it do what was asked? (the original's effect check, D-920, reduced)
// The drafter declares `visible` with the change: one request a person could type, and one closed
// comparison of what the app then does. After the restart the app runs that request once, in a
// throw-away copy of the home (the person's own data, phone and changes are never touched), and
// compares. No judging model: four closed checks. A change whose effect is not seen is reverted.
//
//   visible: { request, check: answer_has | answer_lacks | outcome_is | plan_has, value }
//          | { none: "why no single request can show it" }

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VISIBLE_CHECKS = ['answer_has', 'answer_lacks', 'outcome_is', 'plan_has'];
export const OUTCOMES = ['done', 'needs_input', 'failed'];
export const PROBE_TIMEOUT_MS = 10 * 60 * 1000;
// What the copy leaves out: the person's change cards and records of what happened.
const NOT_COPIED = new Set(['repair', 'ledger']);

const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : '');

// The drafter's visible field -> { spec } or { error } (the error goes back to the drafter).
export function visibleSpec(v) {
  if (!v || typeof v !== 'object') {
    return { error: 'give "visible": {"request","check","value"} to check the change after it goes in, or {"none":"why"}' };
  }
  if (text(v.none, 300)) return { spec: { none: text(v.none, 300) } };
  const request = text(v.request, 300);
  const value = text(v.value, 200);
  if (!request || !VISIBLE_CHECKS.includes(v.check) || !value) {
    return { error: `visible needs request (one line), check (${VISIBLE_CHECKS.join(' | ')}) and value — or none (why)` };
  }
  if (v.check === 'outcome_is' && !OUTCOMES.includes(value)) return { error: `outcome_is value must be ${OUTCOMES.join(' | ')}` };
  return { spec: { request, check: v.check, value } };
}

// A finished job (chief view) against the check -> { ok, seen }.
export function visibleOk(spec, job) {
  if (!job) return { ok: false, seen: 'the check request did not finish' };
  const answer = String((job.answer && job.answer.text) || '');
  const has = answer.toLowerCase().includes(spec.value.toLowerCase());
  if (spec.check === 'outcome_is') return { ok: job.status === spec.value, seen: `outcome ${job.status} (expected ${spec.value})` };
  if (spec.check === 'answer_has') return { ok: has, seen: `answer ${has ? 'has' : 'lacks'} "${spec.value.slice(0, 40)}"` };
  if (spec.check === 'answer_lacks') {
    // An empty or failed answer lacks everything: that measures nothing.
    if (!answer.trim() || job.status === 'failed') return { ok: false, seen: `no answer to look in (outcome ${job.status})` };
    return { ok: !has, seen: `answer ${has ? 'still has' : 'lacks'} "${spec.value.slice(0, 40)}"` };
  }
  const steps = (job.trace || []).filter((e) => e.what === 'planned').flatMap((e) => e.steps || []);
  const hit = steps.some((s) => s.capability === spec.value || s.who === spec.value);
  const plan = `plan ${steps.map((s) => s.capability).join(' -> ') || 'none'} ${hit ? 'uses' : 'does not use'} ${spec.value}`;
  if (!hit) return { ok: false, seen: plan };
  // Planned is not enough: the step has to work (D-967: a new capability was planned, then crashed on
  // its own result, and the check passed). A failed request fails the check too.
  const ran = (job.trace || []).some((e) => e.what === 'step_end' && e.status === 'done' && (e.capability === spec.value || e.who === spec.value));
  if (!ran || job.status === 'failed') return { ok: false, seen: `${plan}, but it did not finish (outcome ${job.status})` };
  return { ok: true, seen: plan };
}

// Runs the request in a copy of the home with the installed code; returns { ok, seen, usage }.
// usage: the copy's model.usage records, for the caller to count against the real day.
export async function probeEffect({ home, spec, createApp, env = process.env, timeoutMs = PROBE_TIMEOUT_MS, pollMs = 500 }) {
  // A copy left behind by a check that was cut off holds the person's keys: remove it.
  for (const name of fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('r6effect-'))) {
    const old = path.join(os.tmpdir(), name);
    try {
      if (Date.now() - fs.statSync(old).mtimeMs > 2 * PROBE_TIMEOUT_MS) fs.rmSync(old, { recursive: true, force: true });
    } catch {
      // another account's, or already gone
    }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r6effect-'));
  try {
    for (const name of fs.readdirSync(home)) {
      if (NOT_COPIED.has(name)) continue;
      fs.cpSync(path.join(home, name), path.join(tmp, name), { recursive: true });
    }
    const file = path.join(tmp, 'settings.json');
    const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
    // The copy changes nothing outside itself: no self-apply, nothing to the phone.
    fs.writeFileSync(file, `${JSON.stringify({ ...settings, 'repair.self_apply': false, 'core.push.telegram': false }, null, 2)}\n`);
    const probe = await createApp({ home: tmp, env });
    const { id } = probe.chief.submit({ text: spec.request, origin: 'user' });
    const until = Date.now() + timeoutMs;
    let job = probe.chief.get(id);
    while (job && !OUTCOMES.includes(job.status) && Date.now() < until) {
      await new Promise((r) => setTimeout(r, pollMs));
      job = probe.chief.get(id);
    }
    const finished = job && OUTCOMES.includes(job.status) ? job : null;
    const usage = [...probe.ledger.entries({ kind: 'model.usage' })];
    return { ...visibleOk(spec, finished), usage };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
