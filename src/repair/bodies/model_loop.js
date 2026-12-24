// Built-in body: drafts a change with the user's chosen model through the model slot, in a loop of
// file actions inside the copy. The code checks every action; any model the user picked can drive it.

import fs from 'node:fs';
import path from 'node:path';
import { anchorsTouched, normalize } from '../anchors.js';
import { pathInside, runProcess, TEST_TIMEOUT_MS } from '../gate.js';
import { visibleSpec } from '../effect.js';

const READ_MAX_LINES = 400;
const SEARCH_MAX = 50;
const TEST_FAIL_CHARS = 3000;
const STEP_CLIP = 2000;
const OBS_CLIP = 8000;
const VIEW_MAX = 48000;
const INVALID_LIMIT = 3;

const ACTIONS = new Set(['list', 'read', 'search', 'write', 'replace', 'test', 'done']);

const RULES = `You draft a change inside a throw-away copy of the install. Rules:
- Stay inside the copy. Never write outside it.
- Never write to anchor paths (listed below).
- Write tests for what you change.
- Code and comments in English.
- Every user-facing word must be added in both i18n files (en and ko).
- If an existing setting (a knob in a module.js) already does what is asked, finish with kind "setting" and {"key","value"} instead of changing code.
- If it cannot be done, finish with kind "none" and the reason.
- With kind "code", give "visible": one request the person could type and what the app must then do
  (answer_has / answer_lacks: a short text the answer must or must not contain; outcome_is: done,
  needs_input (it asks first) or failed; plan_has: a capability name the plan must use). It runs once
  after the change goes in, on a copy of the person's data; if it does not match, the change is undone.
  Check what was asked, in the person's words, not what is easy to pass. If no single request can
  show the change, give {"none":"why"}. The copy has the person's data and settings as they are now:
  if the change works only after the person sets something (a folder, a key), give {"none":"why"}.
  plan_has also needs that step to finish.
- What you read stays under "Open files", shown as it is now in the copy (after your edits too). Do
  not read it again; read only lines you have not seen. Files you have not used lately may leave the view.
- One action per turn as a single JSON object. No prose.`;

const ACTION_FORMAT = `Actions (reply with one JSON object {"action":...}):
- {"action":"list","path":"<dir>"} — names in a folder (dirs end with /)
- {"action":"read","path":"<file>","from":1,"to":100} — numbered lines (at most ${READ_MAX_LINES} per read; from/to optional)
- {"action":"search","text":"<substring>","path":"<optional dir or file>"} — up to ${SEARCH_MAX} "file:line: text" matches; skips .git
- {"action":"write","path":"<file>","content":"<whole file>"} — create or replace a whole file
- {"action":"replace","path":"<file>","old":"<exact>","new":"<exact>"} — exactly one occurrence of old must exist
- {"action":"test","file":"<optional test file>"} — run node --test in the copy
- {"action":"done","kind":"code"|"setting"|"none","diagnosis":"...","summary":"...","setting":{"key":"...","value":...},"visible":{"request":"...","check":"answer_has"|"answer_lacks"|"outcome_is"|"plan_has","value":"..."}}`;

function clip(s, n = OBS_CLIP) {
  const t = String(s);
  return t.length <= n ? t : `${t.slice(0, n)}\n… [${t.length - n} more characters]`;
}

function winCase() {
  return process.platform === 'win32';
}

function samePath(a, b) {
  return winCase() ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function underRoot(root, target) {
  const r = winCase() ? root.toLowerCase() : root;
  const t = winCase() ? target.toLowerCase() : target;
  return t === r || t.startsWith(r + path.sep);
}

// First top-level JSON object in the reply (models often wrap in fences or add prose).
export function firstJsonObject(text) {
  const s = String(text || '');
  let i = s.indexOf('{');
  while (i >= 0) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try {
            const v = JSON.parse(s.slice(i, j + 1));
            if (v && typeof v === 'object' && !Array.isArray(v)) return v;
          } catch {
            // try the next '{'
          }
          break;
        }
      }
    }
    i = s.indexOf('{', i + 1);
  }
  return null;
}

function resolveInCopy(dir, relPath) {
  if (typeof relPath !== 'string' || !relPath) return { error: 'path required' };
  const rel = normalize(relPath);
  if (!pathInside(rel)) return { error: `path refused: ${relPath}` };
  // The copy's git is not the body's to read or write (its config can run commands, and it names the install's folder).
  // Nor by Windows' other names for it (GIT~1, .git::$DATA).
  if (rel.split('/').some((part) => part.toLowerCase().replace(/[. ]+$/, '') === '.git' || /~\d|:/.test(part))) return { error: `path refused: ${relPath}` };
  let rootReal;
  try {
    rootReal = fs.realpathSync(dir);
  } catch (e) {
    return { error: `copy unavailable: ${e.message}` };
  }
  const abs = path.resolve(dir, rel);
  if (!underRoot(path.resolve(dir), abs) && !samePath(path.resolve(dir), abs)) {
    return { error: `path refused: ${relPath}` };
  }
  let real;
  try {
    real = fs.realpathSync(abs);
  } catch {
    try {
      const parent = fs.realpathSync(path.dirname(abs));
      real = path.join(parent, path.basename(abs));
    } catch {
      return { error: `path refused: ${relPath}` };
    }
  }
  if (!underRoot(rootReal, real) && !samePath(rootReal, real)) {
    return { error: `path refused: ${relPath}` };
  }
  return { rel, abs };
}

function isAnchor(rel, anchors) {
  return anchorsTouched([rel], anchors).length > 0;
}

function checkAction(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { error: 'reply must be a JSON object with an "action" field' };
  if (typeof obj.action !== 'string' || !ACTIONS.has(obj.action)) {
    return { error: `unknown action: ${obj && obj.action != null ? String(obj.action) : '(missing)'}` };
  }
  const a = obj.action;
  if (a === 'list') {
    if (typeof obj.path !== 'string') return { error: 'list needs string path' };
  } else if (a === 'read') {
    if (typeof obj.path !== 'string') return { error: 'read needs string path' };
    if (obj.from !== undefined && (!Number.isInteger(obj.from) || obj.from < 1)) return { error: 'read from must be a positive integer' };
    if (obj.to !== undefined && (!Number.isInteger(obj.to) || obj.to < 1)) return { error: 'read to must be a positive integer' };
  } else if (a === 'search') {
    if (typeof obj.text !== 'string' || !obj.text) return { error: 'search needs non-empty text' };
    if (obj.path !== undefined && typeof obj.path !== 'string') return { error: 'search path must be a string' };
  } else if (a === 'write') {
    if (typeof obj.path !== 'string') return { error: 'write needs string path' };
    if (typeof obj.content !== 'string') return { error: 'write needs string content' };
  } else if (a === 'replace') {
    if (typeof obj.path !== 'string') return { error: 'replace needs string path' };
    if (typeof obj.old !== 'string' || !obj.old) return { error: 'replace needs non-empty string old' };
    if (typeof obj.new !== 'string') return { error: 'replace needs string new' };
  } else if (a === 'test') {
    if (obj.file !== undefined && typeof obj.file !== 'string') return { error: 'test file must be a string' };
  } else if (a === 'done') {
    if (obj.kind !== 'code' && obj.kind !== 'setting' && obj.kind !== 'none') {
      return { error: 'done kind must be code, setting, or none' };
    }
    if (typeof obj.diagnosis !== 'string') return { error: 'done needs string diagnosis' };
    if (typeof obj.summary !== 'string') return { error: 'done needs string summary' };
    if (obj.kind === 'setting') {
      const s = obj.setting;
      if (!s || typeof s !== 'object' || typeof s.key !== 'string' || !s.key || !('value' in s)) {
        return { error: 'done kind setting needs setting {key, value}' };
      }
    }
    if (obj.kind === 'code') {
      const v = visibleSpec(obj.visible);
      if (v.error) return { error: v.error };
    }
  }
  return { ok: true };
}

function doList(dir, relPath) {
  const got = resolveInCopy(dir, relPath || '.');
  if (got.error) return got.error;
  if (!fs.existsSync(got.abs)) return `error: no such path ${got.rel}`;
  const st = fs.statSync(got.abs);
  if (!st.isDirectory()) return `error: not a directory: ${got.rel}`;
  const names = fs.readdirSync(got.abs, { withFileTypes: true })
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    .sort();
  return names.length ? names.join('\n') : '(empty)';
}

// A read puts the lines into the view (Open files) and leaves a short note in the history.
function doRead(dir, { path: relPath, from, to }, view) {
  const got = resolveInCopy(dir, relPath);
  if (got.error) return got.error;
  if (!fs.existsSync(got.abs) || !fs.statSync(got.abs).isFile()) return `error: no such file ${got.rel}`;
  const total = fs.readFileSync(got.abs, 'utf8').split('\n').length;
  const start = from || 1;
  let end = to || start + READ_MAX_LINES - 1;
  if (end - start + 1 > READ_MAX_LINES) end = start + READ_MAX_LINES - 1;
  if (start > total) return `(no lines in range ${start}-${end}; file has ${total} lines)`;
  end = Math.min(end, total);
  addToView(view, got, start, end);
  return `under Open files: ${got.rel} lines ${start}-${end} of ${total}`;
}

// Open files: what the drafter read stays in view and is shown fresh from the copy on every turn, so
// it never reads a file twice (D-967: the history window dropped old reads, drafts read the same files
// again and again until the card's token limit stopped them). Files are shown in the order they were
// opened (so a new one goes at the end and what came before stays the same, for the cache); an edited
// file moves to the end (only its own piece changes, not every file after it). Over the limit the least
// recently used files leave, down to three quarters of it, so the view does not change every turn.
function addToView(view, got, start, end, toEnd = false) {
  view.tick = (view.tick || 0) + 1;
  const v = view.get(got.rel) || { abs: got.abs, ranges: [] };
  v.ranges = mergeRanges([...v.ranges, [start, end]]);
  v.used = view.tick;
  if (toEnd) view.delete(got.rel);
  if (!view.has(got.rel)) view.set(got.rel, v);
}

function mergeRanges(ranges) {
  const out = [];
  for (const [a, b] of ranges.slice().sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

// After a write or replace, the changed lines are in view too (the file as it is now).
function viewAfterEdit(view, got, body, at, length) {
  const lines = body.split('\n');
  if (at < 0) {
    addToView(view, got, 1, Math.min(lines.length, READ_MAX_LINES), true);
    return;
  }
  const first = body.slice(0, at).split('\n').length;
  const last = first + body.slice(at, at + length).split('\n').length - 1;
  addToView(view, got, Math.max(1, first - 3), Math.min(lines.length, last + 3), true);
}

// One block per open file, in opening order, and the files that had to leave the view this turn.
export function renderView(view, max = VIEW_MAX) {
  const shown = [];
  const dropped = [];
  for (const [rel, v] of view.entries()) {
    let lines;
    try {
      lines = fs.readFileSync(v.abs, 'utf8').split('\n');
    } catch {
      dropped.push(rel);
      continue;
    }
    const ranges = v.ranges.map(([a, b]) => [a, Math.min(b, lines.length)]).filter(([a, b]) => a <= b);
    const out = [];
    for (const [a, b] of ranges) for (let n = a; n <= b; n++) out.push(`${n}|${lines[n - 1]}`);
    const head = `== ${rel} (${lines.length} lines; shown ${ranges.map(([a, b]) => `${a}-${b}`).join(', ') || 'none'})`;
    shown.push({ rel, used: v.used, text: `${head}\n${out.join('\n')}\n\n` });
  }
  let total = shown.reduce((n, b) => n + b.text.length, 0);
  const keep = new Set(shown.map((b) => b.rel));
  const target = total > max ? Math.floor(max * 0.75) : max;
  for (const b of shown.slice().sort((x, y) => x.used - y.used)) {
    if (total <= target || keep.size <= 1) break;
    keep.delete(b.rel);
    dropped.push(b.rel);
    total -= b.text.length;
  }
  for (const rel of dropped) view.delete(rel);
  const blocks = shown.filter((b) => keep.has(b.rel)).map((b) => b.text);
  if (blocks.length === 1 && blocks[0].length > max) blocks[0] = `${clip(blocks[0], max)}\n\n`;
  return { blocks, dropped };
}

function walkFiles(root, base, out) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name === '.git') continue;
    const abs = path.join(root, e.name);
    const rel = normalize(path.join(base, e.name));
    if (e.isDirectory()) walkFiles(abs, rel, out);
    else if (e.isFile()) out.push({ abs, rel });
  }
}

function doSearch(dir, { text, path: relPath }) {
  const files = [];
  if (relPath) {
    const got = resolveInCopy(dir, relPath);
    if (got.error) return got.error;
    if (!fs.existsSync(got.abs)) return `error: no such path ${got.rel}`;
    const st = fs.statSync(got.abs);
    if (st.isFile()) files.push({ abs: got.abs, rel: got.rel });
    else if (st.isDirectory()) walkFiles(got.abs, got.rel, files);
    else return `error: cannot search ${got.rel}`;
  } else {
    walkFiles(dir, '', files);
  }
  const hits = [];
  for (const f of files) {
    let body;
    try {
      body = fs.readFileSync(f.abs, 'utf8');
    } catch {
      continue;
    }
    const lines = body.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes(text)) {
        hits.push(`${f.rel}:${i + 1}: ${lines[i]}`);
        if (hits.length >= SEARCH_MAX) return hits.join('\n');
      }
    }
  }
  return hits.length ? hits.join('\n') : '(no matches)';
}

function doWrite(dir, { path: relPath, content }, anchors, view) {
  const got = resolveInCopy(dir, relPath);
  if (got.error) return { obs: got.error };
  if (isAnchor(got.rel, anchors)) return { obs: `error: refused — anchor path ${got.rel}` };
  fs.mkdirSync(path.dirname(got.abs), { recursive: true });
  fs.writeFileSync(got.abs, content);
  viewAfterEdit(view, got, content, -1, 0);
  return { obs: `wrote ${got.rel} (${content.length} characters)`, changed: true };
}

function doReplace(dir, { path: relPath, old, new: neu }, anchors, view) {
  const got = resolveInCopy(dir, relPath);
  if (got.error) return { obs: got.error };
  if (isAnchor(got.rel, anchors)) return { obs: `error: refused — anchor path ${got.rel}` };
  if (!fs.existsSync(got.abs) || !fs.statSync(got.abs).isFile()) return { obs: `error: no such file ${got.rel}` };
  const body = fs.readFileSync(got.abs, 'utf8');
  let count = 0;
  let i = 0;
  while ((i = body.indexOf(old, i)) !== -1) {
    count++;
    i += old.length;
  }
  if (count !== 1) return { obs: `error: replace needs exactly one occurrence of old (found ${count})` };
  const at = body.indexOf(old);
  const next = body.slice(0, at) + neu + body.slice(at + old.length);
  fs.writeFileSync(got.abs, next);
  viewAfterEdit(view, got, next, at, neu.length);
  return { obs: `replaced in ${got.rel}`, changed: true };
}

async function doTest(dir, file) {
  let args = ['--test'];
  if (file) {
    const got = resolveInCopy(dir, file);
    if (got.error) return got.error;
    args = ['--test', got.rel];
  }
  const r = await runProcess(process.execPath, args, { cwd: dir, timeoutMs: TEST_TIMEOUT_MS });
  const combined = `${r.out}${r.err}`;
  const summary = combined.match(/^[^\n]*tests[^\n]*$/m)
    ? [...combined.matchAll(/^\S*\s*(tests|suites|pass|fail|cancelled|skipped|todo)\s+\d+\s*$/gm)].map((m) => m[0]).join('\n')
    : `exit ${r.code}`;
  let failPart = '';
  if (r.code !== 0) {
    failPart = clip(combined, TEST_FAIL_CHARS);
  }
  return clip(`exit ${r.code}\n${summary}${failPart ? `\n${failPart}` : ''}`);
}

async function trackedFiles(dir) {
  const r = await runProcess('git', ['-C', dir, 'ls-files'], { timeoutMs: 60000 });
  if (r.code !== 0) return `(git ls-files failed: ${(r.err || r.out).trim().slice(0, 200)})`;
  const lines = r.out.split('\n').filter(Boolean);
  return lines.length ? lines.join('\n') : '(none)';
}

async function copyHasChanges(dir) {
  const r = await runProcess('git', ['-C', dir, 'status', '--porcelain'], { timeoutMs: 60000 });
  return Boolean(r.out.trim());
}

// The prompt in pieces: the request and file list, the open files (opening order), every step but the
// last (kept at a fixed short size once it moves back), then the last step whole. Each turn a piece is
// only added at the end of its group, so a provider that caches reads the beginning back at a tenth;
// marks go at the end of each group. An edit changes its file's piece and what follows it, once.
export function buildPrompt({ request, files, history, view, round, rounds }) {
  const parts = [`Request:\n${request}\n\nTracked files:\n${files}\n\nOpen files (as they are now in the copy) and the steps so far follow.\n\n`];
  const marks = [0];
  let dropped = [];
  if (view) {
    const v = renderView(view);
    parts.push(...v.blocks);
    dropped = v.dropped;
    if (v.blocks.length) marks.push(parts.length - 1);
  }
  const steps = history.slice(0, -1);
  for (const h of steps) {
    parts.push(`Action:\n${JSON.stringify(h.action)}\nObservation:\n${clip(h.observation, STEP_CLIP)}\n\n`);
  }
  if (steps.length) marks.push(parts.length - 1);
  let tail = '';
  if (dropped.length) tail += `Left the view (read again if you need them): ${dropped.join(', ')}\n\n`;
  const last = history[history.length - 1];
  if (last) tail += `Last action:\n${JSON.stringify(last.action)}\nObservation:\n${last.observation}\n\n`;
  if (rounds) tail += roundsNote(round, rounds);
  tail += 'Reply with one JSON action.';
  parts.push(tail);
  return { prompt: parts.join(''), parts, marks };
}

// How many actions are left (in the tail, so the cached part does not change). Past three
// quarters the drafter is told to stop looking and finish: it used to spend the rounds reading and
// run out while it was writing (D-967).
export function roundsNote(round, rounds) {
  const left = rounds - round;
  let note = `Actions left after this one: ${left - 1} of ${rounds}.`;
  if (round >= Math.floor(rounds * 0.75)) note += ' Stop reading: write what is missing, run the tests, and finish.';
  return `${note}\n\n`;
}

function logLine(log, action, detail = '') {
  if (typeof log !== 'function') return;
  const line = detail ? `${action} ${detail}` : action;
  try {
    log(String(line).slice(0, 500));
  } catch {
    // a log failure must not stop drafting
  }
}

async function runDraft(ctx, args) {
  const model = ctx.model;
  const dir = args.dir;
  const request = String(args.request || '');
  const anchors = args.anchors || [];
  const budgetRounds = Number(args.budget && args.budget.rounds) || 40;
  const log = args.log || (() => {});
  const origin = args.origin === 'noticed' ? 'background' : 'user';
  const anchorList = anchors.map(normalize).join('\n') || '(none)';
  const system = `${RULES}\n\nAnchor paths (never write):\n${anchorList}\n\n${ACTION_FORMAT}`;
  const files = await trackedFiles(dir);
  const history = [];
  const view = new Map();
  let invalidStreak = 0;

  for (let round = 0; round < budgetRounds; round++) {
    if (args.signal && args.signal.aborted) {
      logLine(log, 'stopped', 'by the person');
      return { kind: 'none', diagnosis: 'stopped by the person', summary: 'stopped' };
    }
    let out;
    try {
      const built = buildPrompt({ request, files, history, view, round, rounds: budgetRounds });
      out = await model.generate({
        system,
        prompt: built.prompt,
        parts: built.parts,
        marks: built.marks,
        json: true,
        origin,
      });
    } catch (e) {
      // Over a budget: the service says which one and stops the card (no retry, no guess).
      if (e && e.name === 'BudgetError') throw e;
      const reason = String(e && e.message ? e.message : e).slice(0, 300);
      logLine(log, 'model_error', reason);
      return { kind: 'none', diagnosis: reason, summary: 'model error' };
    }

    const obj = firstJsonObject(out && out.text);
    const checked = checkAction(obj);
    if (checked.error) {
      invalidStreak++;
      logLine(log, 'invalid', checked.error);
      history.push({ action: { action: 'invalid' }, observation: clip(`error: ${checked.error}`) });
      if (invalidStreak >= INVALID_LIMIT) {
        return { kind: 'none', diagnosis: '3 invalid replies in a row', summary: 'stopped' };
      }
      continue;
    }
    invalidStreak = 0;
    const act = obj;

    if (act.action === 'done') {
      logLine(log, 'done', act.kind);
      let kind = act.kind;
      if (kind === 'code') {
        // Only a real difference in the copy counts (a write of the same content is not a change).
        const really = await copyHasChanges(dir);
        if (!really) kind = 'none';
      }
      const result = {
        kind,
        diagnosis: act.diagnosis,
        summary: act.summary,
      };
      if (kind === 'setting') result.setting = { key: act.setting.key, value: act.setting.value };
      if (kind === 'code') result.visible = visibleSpec(act.visible).spec;
      return result;
    }

    let observation;
    if (act.action === 'list') {
      logLine(log, 'list', act.path);
      observation = doList(dir, act.path);
    } else if (act.action === 'read') {
      logLine(log, 'read', act.path);
      observation = doRead(dir, act, view);
    } else if (act.action === 'search') {
      logLine(log, 'search', act.text);
      observation = doSearch(dir, act);
    } else if (act.action === 'write') {
      logLine(log, 'write', act.path);
      const r = doWrite(dir, act, anchors, view);
      observation = r.obs;
    } else if (act.action === 'replace') {
      logLine(log, 'replace', act.path);
      const r = doReplace(dir, act, anchors, view);
      observation = r.obs;
    } else if (act.action === 'test') {
      logLine(log, 'test', act.file || '');
      observation = await doTest(dir, act.file);
    } else {
      observation = `error: unknown action ${act.action}`;
    }

    history.push({ action: act, observation: clip(observation) });
  }

  logLine(log, 'budget', 'ran out of rounds');
  return { kind: 'none', diagnosis: 'ran out of rounds', summary: 'stopped' };
}

export const body = {
  name: 'model_loop',
  label: { en: 'Your model (built-in loop)', ko: '고른 모델(내장 루프)' },
  create(ctx) {
    return {
      async draft(args) {
        return runDraft(ctx, args);
      },
    };
  },
};
