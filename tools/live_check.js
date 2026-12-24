// Live check: a small bundle of requests against the REAL model the user chose.
//
//   node tools/live_check.js --home <personal folder> [--cases test/live_cases.json] [--lang en|ko]
//
// The personal folder is not touched: its settings.json and providers/ are copied into a fresh
// temporary home, so the requests (events, notes) land there and are thrown away.
// Each case is checked by code only (status, which capabilities ran, words that must or must not be
// in the answer, language); the answers are printed so a person can read them too.
// Exit code: 0 when every case passed, 1 otherwise.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';

function args(argv) {
  const out = { cases: 'test/live_cases.json', lang: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--home') out.home = argv[++i];
    else if (a === '--cases') out.cases = argv[++i];
    else if (a === '--lang') out.lang = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  if (!out.home) throw new Error('--home is required');
  return out;
}

export function freshHome(from) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6live-'));
  const settings = path.join(from, 'settings.json');
  if (fs.existsSync(settings)) fs.copyFileSync(settings, path.join(home, 'settings.json'));
  for (const dir of ['providers', 'search_providers', 'secrets']) {
    const src = path.join(from, dir);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(home, dir), { recursive: true });
  }
  return home;
}

const hangul = (s) => /[가-힣]/.test(String(s));

// -> list of problems (empty = pass)
export function checkCase(c, job, lang) {
  const problems = [];
  const e = c.expect || {};
  if (e.status && job.status !== e.status) problems.push(`status ${job.status}, expected ${e.status}`);
  const ran = (job.steps || []).map((s) => s.capability);
  for (const cap of e.capabilities || []) if (!ran.includes(cap)) problems.push(`did not run ${cap} (ran: ${ran.join(', ') || 'nothing'})`);
  // anyCapability: more than one capability can do the job right (e.g. a day's list or the brief).
  if (e.anyCapability && !e.anyCapability.some((cap) => ran.includes(cap))) problems.push(`ran none of ${e.anyCapability.join(' | ')} (ran: ${ran.join(', ') || 'nothing'})`);
  if (e.noSteps && ran.length) problems.push(`ran steps: ${ran.join(', ')}`);
  const text = (job.answer && job.answer.text) || (job.error && job.error.text) || '';
  const lower = text.toLowerCase();
  if (e.answerAny && !e.answerAny.some((w) => lower.includes(w.toLowerCase()))) problems.push(`answer has none of: ${e.answerAny.join(' | ')}`);
  for (const w of e.answerNone || []) if (lower.includes(w.toLowerCase())) problems.push(`answer has "${w}"`);
  if (text && hangul(text) !== (lang === 'ko')) problems.push(`answer not in ${lang}`);
  return problems;
}

async function runJob(app, text, timeoutMs = 600000) {
  const view = app.chief.submit({ text, origin: 'user' });
  const start = Date.now();
  for (;;) {
    const job = app.chief.get(view.id);
    if (['done', 'failed', 'needs_input'].includes(job.status)) return job;
    if (Date.now() - start > timeoutMs) return { ...job, status: 'timeout' };
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function main() {
  const a = args(process.argv.slice(2));
  const all = JSON.parse(fs.readFileSync(a.cases, 'utf8'));
  let failed = 0;
  let total = 0;
  for (const lang of a.lang ? [a.lang] : Object.keys(all)) {
    const home = freshHome(a.home);
    const settingsFile = path.join(home, 'settings.json');
    const settings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
    fs.writeFileSync(settingsFile, `${JSON.stringify({ ...settings, 'core.language': lang }, null, 2)}\n`);
    const app = await createApp({ home });
    console.log(`\n=== ${lang} · home ${home}`);
    for (const c of all[lang]) {
      total++;
      const t0 = Date.now();
      const job = await runJob(app, c.text);
      const problems = checkCase(c, job, lang);
      if (problems.length) failed++;
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`\n[${problems.length ? 'FAIL' : 'pass'}] ${c.id} (${secs}s) ${c.text}`);
      console.log(`  steps: ${(job.steps || []).map((s) => `${s.capability}:${s.status}`).join(', ') || '-'}`);
      for (const n of job.notices || []) console.log(`  notice: ${n}`);
      console.log(`  ${job.answer ? 'answer' : 'error'}: ${((job.answer && job.answer.text) || (job.error && job.error.text) || '').replace(/\s+/g, ' ').slice(0, 600)}`);
      for (const p of problems) console.log(`  !! ${p}`);
    }
    const usage = [...app.ledger.entries({ kind: 'model.usage' })];
    const tokens = usage.reduce((n, u) => n + u.input + u.output, 0);
    const models = [...new Set(usage.map((u) => u.model))];
    // The copied keys do not outlive the run; the rest of the temp home stays for reading.
    fs.rmSync(path.join(home, 'secrets'), { recursive: true, force: true });
    console.log(`\n  model calls ${usage.length} · tokens ${tokens} · models ${models.join(', ')} · stand-in calls ${usage.filter((u) => u.fallback).length}`);
  }
  console.log(`\nlive: ${total - failed}/${total} passed`);
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 2;
  });
}
