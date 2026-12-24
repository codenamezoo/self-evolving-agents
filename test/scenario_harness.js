// Scenario harness: the whole app behind its HTTP window, driven like a user would drive it.
// The model is the deterministic FakeModel; each scenario scripts what the model "says" with rules.
// Not a test file itself (only exports); scenario files are test/scenario_*.test.js.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { FakeModel } from '../src/core/model/fake.js';
import { keyHeader, listenWithKey } from './window_key.js';

// Rule helpers for the FakeModel. The chief's prompts carry fixed markers (src/chief/plan.js, runner.js):
//   plan:       contains "Capabilities:" and "User request:\n<text>"
//   fill:       contains "Answer ONLY the JSON input object"
//   synthesize: contains "Step results:"
//   direct:     system contains "You cannot see the user's files"
export const isPlan = (req) => req.prompt.includes('Capabilities:') && req.prompt.includes('User request:');
export const isFill = (req) => req.prompt.includes('Answer ONLY the JSON input object');
export const isSynth = (req) => req.prompt.includes('Step results:');
export const isDirect = (req) => req.system.includes("You cannot see the user's files");

// The newest request in a prompt: the conversation before it (if any) is not matched, so a rule
// for one request never answers a later one that merely remembers it.
export function newest(req) {
  const p = req.prompt;
  const at = p.lastIndexOf('User request:\n');
  const tail = at >= 0 ? p.slice(at) : p;
  const end = tail.indexOf('\n\nStep results:');
  return end >= 0 ? tail.slice(0, end) : tail;
}

// A plan reply for requests containing `needle`. steps: [{ id, capability, input, after? }]
export function planRule(needle, steps) {
  return { when: (req) => isPlan(req) && newest(req).includes(needle), reply: JSON.stringify({ steps }) };
}

// A synthesis reply for requests containing `needle`. reply may be a function of the request,
// so a scenario can echo what the step results said (proving the answer came from them).
export function synthRule(needle, reply) {
  return { when: (req) => isSynth(req) && newest(req).includes(needle), reply };
}

export function directRule(needle, reply) {
  return { when: (req) => isDirect(req) && newest(req).includes(needle), reply };
}

// Starts the app on a free port with a fresh temp home.
//   lang: 'en' | 'ko'   rules: FakeModel rules   settings: extra { key: value } written before start
//   other options go to createApp (fakeSearch, fetchImpl, lookup, now, env)
//   home: reuse a home from an earlier startApp (a restart); its settings.json is kept as it is
export async function startApp({ lang = 'en', rules = [], settings = {}, home: reuse, ...opts } = {}) {
  const home = reuse || fs.mkdtempSync(path.join(os.tmpdir(), 'r6scn-'));
  if (!reuse) {
    fs.writeFileSync(
      path.join(home, 'settings.json'),
      `${JSON.stringify({ 'core.language': lang, 'core.model.provider': 'fake', 'core.search.provider': 'fake', ...settings }, null, 2)}\n`,
    );
  }
  const fake = new FakeModel(rules);
  const app = await createApp({ home, env: {}, fake, ...opts });
  const port = await listenWithKey(app);
  return {
    app,
    port,
    home,
    fake,
    call: (method, p, body) => call(port, method, p, body),
    ask: (text, o) => ask(port, text, o),
    answer: (id, value, o) => answer(port, id, value, o),
    close: () => app.server.close(),
  };
}

export function call(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, ...keyHeader(port) };
    if (body !== undefined || method !== 'GET') headers['content-type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json = null;
        try {
          json = data ? JSON.parse(data) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, body: json, raw: data });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

export async function waitJob(port, id, { timeoutMs = 3000 } = {}) {
  const startAt = Date.now();
  for (;;) {
    const r = await call(port, 'GET', `/api/requests/${id}`);
    assert.equal(r.status, 200, `GET job ${id}: ${r.raw}`);
    const job = r.body;
    if (job.status === 'done' || job.status === 'failed' || job.status === 'needs_input') return job;
    if (Date.now() - startAt > timeoutMs) throw new Error(`job ${id} stuck at ${job.status}`);
    await new Promise((res) => setTimeout(res, 15));
  }
}

// Sends one request and returns the job once it stops (done | failed | needs_input).
export async function ask(port, text, opts) {
  const r = await call(port, 'POST', '/api/requests', { text });
  assert.equal(r.status, 202, `POST /api/requests: ${r.raw}`);
  return waitJob(port, r.body.id, opts);
}

export async function answer(port, id, value, opts) {
  const r = await call(port, 'POST', `/api/requests/${id}/answer`, { value });
  assert.equal(r.status, 200, `answer: ${r.raw}`);
  return waitJob(port, id, opts);
}

// True when the text holds at least one Hangul syllable. Every user-facing text in a Korean scenario
// must; no user-facing text in an English scenario may.
export const hasHangul = (s) => /[가-힣]/.test(String(s));
