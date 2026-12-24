// ANCHOR. The gate a drafted change must pass before a person is even asked:
//   - something changed, and no anchor (src/repair/anchors.js) is touched
//   - every changed path stays inside the install
//   - the whole test suite passes in the changed copy, and no fewer tests pass than before
//     (tests rewritten to check less are seen only by the person who reads the patch)
//   - the patch can be read as it is: plain text, no invisible or direction-changing characters
//   - the privacy gate is clean in the changed copy
// It runs the install's own (anchored) tools, never the copy's.
// It never trusts the copy's git: a body can write the copy's .git (config that runs commands on
// `git add` or `git diff`, or rewrites the patch after the checks — found by a security review). The
// gate makes its own clean clone of the install at the card's base, mirrors the copy's files into it
// (never .git, never links) and takes the files, the patch, the tests and the privacy check from that
// one tree. What was checked is what is applied.
// The result carries the exact patch and its hash: approval applies that patch and nothing else.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { anchorsTouched, normalize } from './anchors.js';

export const TEST_TIMEOUT_MS = 10 * 60 * 1000;
// A patch longer than this cannot be shown in full in the window, so it cannot be approved.
export const PATCH_SHOW_MAX = 200_000;
export const SECRET_ENV = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|_PASS|_PAT|CREDENTIALS?|DATABASE_URL|_DSN|CONNECTION_STRING|WEBHOOK(_URL)?)$/i;
// git options for every command the gate runs on a tree a body touched: no command-running monitor,
// no external diff or text conversion, no color or prefixes a person's own git config may set.
const SAFE_GIT = ['-c', 'core.fsmonitor=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', '-c', 'diff.relative=false'];
// --text: a file marked binary (by .gitattributes or by its content) is still shown line by line.
const SAFE_DIFF = ['--no-ext-diff', '--no-textconv', '--no-color', '--text'];

// -> { code, out, err } ; never throws for a non-zero exit (the caller decides)
export function runProcess(cmd, args, { cwd, timeoutMs = 120000, input } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      // A clean environment for the child: no inherited test-runner context (a nested `node --test`
      // would report to a parent instead of printing its summary) and no injected options.
      // No color either: a colored summary cannot be counted (FORCE_COLOR is set by some launchers).
      const env = { ...process.env, NODE_OPTIONS: '', NO_COLOR: '1' };
      delete env.NODE_TEST_CONTEXT;
      delete env.FORCE_COLOR;
      // Nothing of the running app either: RELEASE6_CHILD made a test's approval exit the test run
      // under the supervisor (found by a drafting body), and RELEASE6_HOME would point tests at the
      // person's own folder.
      for (const k of Object.keys(env)) if (k.startsWith('RELEASE6_')) delete env[k];
      // No keys or tokens: drafted code and tests run here before anyone approved them.
      for (const k of Object.keys(env)) if (SECRET_ENV.test(k)) delete env[k];
      child = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
    } catch (e) {
      resolve({ code: -1, out: '', err: String(e.message) });
      return;
    }
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding('utf8'); // whole characters: a chunk edge must not split one
    child.stdout.on('data', (d) => (out += d));
    child.stderr.setEncoding('utf8'); // whole characters: a chunk edge must not split one
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: err + String(e.message) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code === null ? -1 : code, out, err });
    });
    // A child that ends without reading its input breaks the pipe (EPIPE on Linux and macOS); its exit
    // code tells what happened, so the pipe's own error must not take the app down.
    child.stdin.on('error', () => {});
    child.stdin.end(input || '');
  });
}

export async function git(dir, args, run = runProcess) {
  const r = await run('git', ['-C', dir, ...args], { timeoutMs: 120000 });
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${(r.err || r.out).trim().slice(0, 300)}`);
  return r.out;
}

// Stages everything in a tree the gate made and returns the changed paths (relative, forward slashes).
// Ignored files are removed after staging, so the tests see exactly what the patch holds.
export async function changedFiles(dir, run = runProcess) {
  // Hash every file again rather than trust git's stat cache (copied files keep their times). Added
  // after a re-check under load once saw "nothing changed"; the cause is not confirmed (0 in 28 runs).
  await git(dir, [...SAFE_GIT, 'rm', '-r', '-q', '--cached', '--ignore-unmatch', '.'], run);
  await git(dir, [...SAFE_GIT, 'add', '-A'], run);
  await git(dir, [...SAFE_GIT, 'clean', '-ffdxq'], run);
  const out = await git(dir, [...SAFE_GIT, 'diff', ...SAFE_DIFF, '--cached', '--name-only', '-z', 'HEAD'], run);
  return out.split('\0').filter(Boolean).map(normalize);
}

export async function patchOf(dir, run = runProcess) {
  return git(dir, [...SAFE_GIT, 'diff', ...SAFE_DIFF, '--cached', '--binary', 'HEAD'], run);
}

// Copies the copy's working files into dir (a clean clone): never .git, never links; files the copy
// no longer has are deleted. -> the paths that were links or other non-files (refused by the caller)
export function mirrorTree(copyDir, dir) {
  const links = [];
  const seen = new Set();
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(copyDir, rel), { withFileTypes: true })) {
      if (e.name.toLowerCase() === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) links.push(r);
      else if (e.isDirectory()) walk(r);
      else if (e.isFile()) {
        seen.add(r);
        fs.mkdirSync(path.join(dir, path.dirname(r)), { recursive: true });
        fs.copyFileSync(path.join(copyDir, r), path.join(dir, r));
      } else links.push(r);
    }
  };
  walk('');
  const drop = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (e.name.toLowerCase() === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() && !e.isSymbolicLink()) drop(r);
      else if (!seen.has(r)) fs.rmSync(path.join(dir, r), { force: true });
    }
  };
  drop('');
  return links;
}

// A clean clone of the install at `base` (its own config, nothing from the copy).
export async function checkTree(baseDir, base, run = runProcess) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r6check-'));
  const r = await run('git', ['clone', '--quiet', '--no-hardlinks', baseDir, dir], { timeoutMs: 300000 });
  if (r.code !== 0) throw new Error(`git clone failed: ${(r.err || r.out).trim().slice(0, 300)}`);
  if (base) await git(dir, ['checkout', '--quiet', '--detach', base], run);
  return dir;
}

export async function headOf(dir, run = runProcess) {
  return (await git(dir, ['rev-parse', 'HEAD'], run)).trim();
}

// Characters a person reading the patch cannot see, or that show the line in another order than it runs
// (security review: a patch approved for what it seems to say). -> '' or what was found
// By Unicode property, not by list: control characters (a lone carriage return ends a comment line but is
// drawn as nothing), format characters, blanks other than space and tab, and variation marks. Whole emoji are left out first:
// they are joined with such characters.
const UNSEEN = /[[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Zs}\u2800\ufffd]--[\t ]]/v;
const EMOJI = /\p{RGI_Emoji}/gv;
export function unreadable(patch) {
  if (/^GIT binary patch$/m.test(patch)) return 'a binary file';
  for (const raw of patch.split('\n')) {
    if (/^( |-|@@)/.test(raw)) continue; // what was there already
    const line = raw.replace(/\r$/, '').replace(EMOJI, '');
    const m = UNSEEN.exec(line);
    if (m) return `character U+${m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} in "${line.replace(new RegExp(UNSEEN, 'gv'), '?').slice(0, 80)}" (write it as an escape)`;
  }
  return '';
}

export function hashOf(patch) {
  return crypto.createHash('sha256').update(patch).digest('hex');
}

// node --test summary -> { tests, pass, fail } (null when the summary is missing)
// The runner prints its summary last; a test that prints a summary of its own prints it earlier.
export function testCounts(output) {
  const plain = String(output || '').replace(/\u001b\[[0-9;]*m/g, '');
  const num = (name) => {
    const all = [...plain.matchAll(new RegExp(`^\\S*\\s*${name} (\\d+)\\s*$`, 'gm'))];
    return all.length ? Number(all[all.length - 1][1]) : null;
  };
  const tests = num('tests');
  const pass = num('pass');
  const fail = num('fail');
  if (tests === null || pass === null || fail === null) return null;
  return { tests, pass, fail };
}

export function pathInside(p) {
  const n = normalize(p);
  if (!n || path.isAbsolute(n) || /^[a-zA-Z]:/.test(n)) return false;
  return !n.split('/').some((part) => part === '..');
}

// baseDir: the install (its anchored tools run); copyDir: the drafted copy.
// -> { ok, checks: [{ name, ok, detail }], files, patch, hash }
// base: the install commit the copy was made from (default: the install's HEAD).
export async function runGate({ baseDir, copyDir, base, run = runProcess, testTimeoutMs = TEST_TIMEOUT_MS, baseCounts }) {
  const dir = await checkTree(baseDir, base, run);
  try {
    const before = baseCounts || testCounts((await run(process.execPath, ['--test'], { cwd: dir, timeoutMs: testTimeoutMs })).out);
    return await gateIn({ baseDir, dir, links: mirrorTree(copyDir, dir), run, testTimeoutMs, baseCounts: before });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function gateIn({ baseDir, dir, links, run, testTimeoutMs, baseCounts }) {
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail: String(detail).slice(0, 2000) });
  const files = await changedFiles(dir, run);
  const patch = files.length ? await patchOf(dir, run) : '';

  add('changed', files.length > 0, files.length ? `${files.length} file(s)` : 'nothing changed');
  const anchors = anchorsTouched(files);
  add('anchors', anchors.length === 0, anchors.join(', '));
  const outside = [...files.filter((f) => !pathInside(f)), ...links.map((l) => `${l} (link)`)];
  add('paths', outside.length === 0, outside.join(', '));
  add('size', patch.length <= PATCH_SHOW_MAX, `${patch.length} characters (the window shows ${PATCH_SHOW_MAX})`);
  const hidden = unreadable(patch);
  add('readable', !hidden, hidden);

  if (checks.every((c) => c.ok)) {
    // Before the tests: they are the change's own code and could tidy up what this looks for.
    // The private term list exists only on a developer's machine; an ordinary install checks the
    // built-in patterns (keys, emails, paths of this machine) and says that it did.
    const hasList = fs.existsSync(process.env.RELEASE6_PRIVATE_TERMS || path.join(os.homedir(), '.release6_private', 'terms.txt'));
    const g = await run(process.execPath, [path.join(baseDir, 'tools', 'privacy_gate.js'), '--repo', ...(hasList ? [] : ['--no-private'])], { cwd: dir, timeoutMs: 120000 });
    add('privacy', g.code === 0, `${hasList ? '' : '(built-in patterns only) '}${(g.out + g.err).trim().split('\n').slice(-5).join('\n')}`);
    const base = baseCounts;
    const r = await run(process.execPath, ['--test'], { cwd: dir, timeoutMs: testTimeoutMs });
    const now = testCounts(r.out);
    if (!base) add('tests', false, 'could not count the tests before the change');
    else if (!now) add('tests', false, `no test summary (exit ${r.code}): ${(r.err || r.out).slice(-500)}`);
    else {
      const ok = r.code === 0 && now.fail === 0 && now.pass >= base.pass;
      add('tests', ok, `before ${base.pass} passing · after ${now.pass} passing, ${now.fail} failing`);
    }
  }
  const ok = checks.length > 0 && checks.every((c) => c.ok);
  return { ok, checks, files, patch, hash: hashOf(patch) };
}
