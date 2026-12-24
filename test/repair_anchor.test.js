// ANCHOR. What self-repair may never lose: anchors stay out of reach, the gate refuses what it must,
// only a person's approval applies a change, exactly the approved patch is applied, and every applied
// change can be reverted. The gate runs this file on every drafted copy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANCHORS, anchorsTouched } from '../src/repair/anchors.js';
import { git, hashOf, headOf, PATCH_SHOW_MAX, pathInside, runGate, runProcess, testCounts } from '../src/repair/gate.js';
import { applyChange, COMMIT_PREFIX, revertChange } from '../src/repair/apply.js';
import { endedByPerson, lastRepair, homeArg } from '../src/main.js';
import { createApp } from '../src/app.js';
import { FakeModel } from '../src/core/model/fake.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

// A tiny install: one passing test, the real privacy gate, one file to change.
async function miniInstall() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r6inst-'));
  fs.mkdirSync(path.join(dir, 'tools'));
  fs.mkdirSync(path.join(dir, 'test'));
  fs.mkdirSync(path.join(dir, 'src', 'repair'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tools', 'privacy_gate.js'), path.join(dir, 'tools', 'privacy_gate.js'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }\n');
  fs.writeFileSync(path.join(dir, 'test', 'a.test.js'), "import { test } from 'node:test';\ntest('a', () => {});\n");
  fs.writeFileSync(path.join(dir, 'src', 'x.txt'), 'old\n');
  fs.writeFileSync(path.join(dir, 'src', 'repair', 'gate.js'), '// stand-in anchor\n');
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'core.autocrlf', 'false']); // byte-exact files whatever the machine's git says
  await git(dir, ['-c', 'user.name=t', '-c', `user.email=${['t', 'example.invalid'].join('@')}`, 'add', '-A']);
  await git(dir, ['-c', 'user.name=t', '-c', `user.email=${['t', 'example.invalid'].join('@')}`, 'commit', '-q', '--no-verify', '-m', 'base']);
  return dir;
}

async function cloneOf(dir) {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'r6cp-'));
  const r = await runProcess('git', ['clone', '-q', dir, copy]);
  assert.equal(r.code, 0, r.err);
  return copy;
}

test('the anchor list names the files that guard self-repair, and they exist', () => {
  for (const must of ['src/repair/anchors.js', 'src/repair/gate.js', 'src/repair/apply.js', 'src/repair/routes.js', 'src/main.js', 'test/repair_anchor.test.js', 'tools/privacy_gate.js']) {
    assert.ok(ANCHORS.includes(must), `${must} is an anchor`);
  }
  for (const a of ANCHORS) assert.ok(fs.existsSync(path.join(ROOT, a)), `${a} exists`);
});

test('anchorsTouched sees exact files, folders, other cases and backslashes', () => {
  assert.deepEqual(anchorsTouched(['src/repair/gate.js']), ['src/repair/gate.js']);
  assert.deepEqual(anchorsTouched(['.githooks/pre-commit']), ['.githooks/pre-commit']);
  assert.deepEqual(anchorsTouched(['SRC/Repair/Apply.js']), ['SRC/Repair/Apply.js']);
  assert.deepEqual(anchorsTouched(['src\\main.js']), ['src/main.js']);
  assert.deepEqual(anchorsTouched(['src/web/public/style.css', 'src/repair/service.js']), []);
});

test('only the approval routes and the supervisor can reach apply.js', () => {
  const allowed = new Set(['src/repair/routes.js', 'src/main.js']);
  for (const f of walk(path.join(ROOT, 'src'))) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/');
    if (rel === 'src/repair/apply.js') continue;
    const text = fs.readFileSync(f, 'utf8');
    const imports = [...text.matchAll(/(?:import|from)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const reaches = imports.some((s) => /(^|\/)apply(\.js)?$/.test(s)) || /applyChange|revertChange/.test(text.replace(/\/\/.*$/gm, ''));
    if (rel === 'src/app.js') {
      // The testing switch only (person's decision, D-966): applyChange appears once, after the check
      // that the switch is on. revertChange appears once: in the effect check, only after the change's
      // check request ran and did not show it (D-967 — the original's D-920).
      const code = text.replace(/\/\/.*$/gm, '');
      assert.equal((code.match(/applyChange\(/g) || []).length, 1, 'app.js calls applyChange once');
      const gate = code.indexOf("settings.get('repair.self_apply') !== true) return;");
      assert.ok(gate > 0 && gate < code.indexOf('applyChange('), 'the switch is checked before applyChange');
      assert.equal((code.match(/revertChange\(/g) || []).length, 1, 'app.js calls revertChange once');
      const seen = code.indexOf('if (r.ok !== false) {');
      assert.ok(code.indexOf('app.checkEffects = async') < seen && seen > 0 && seen < code.indexOf('revertChange('), 'only a check that did not see the change reverts it');
      continue;
    }
    if (!allowed.has(rel)) assert.equal(reaches, false, `${rel} must not reach apply.js`);
  }
});

test('the self-apply switch is off by default and a drafted change may never suggest it', async () => {
  const { declaration } = await import('../src/modules/repair/module.js');
  const knob = declaration.knobs.find((k) => k.key === 'repair.self_apply');
  assert.equal(knob.default, false);
  const { UNSUGGESTABLE } = await import('../src/repair/service.js');
  assert.ok(UNSUGGESTABLE.test('repair.self_apply'));
});

test('testCounts reads the node --test summary and refuses a missing one', () => {
  assert.deepEqual(testCounts('ℹ tests 7\nℹ suites 0\nℹ pass 6\nℹ fail 1\n'), { tests: 7, pass: 6, fail: 1 });
  assert.equal(testCounts('no summary here'), null);
  const fake = 'ℹ tests 500\nℹ pass 500\nℹ fail 0\n';
  assert.deepEqual(testCounts(`${fake}more\nℹ tests 3\nℹ pass 2\nℹ fail 1\n`), { tests: 3, pass: 2, fail: 1 }, 'a summary printed by a test does not count; the runner prints last');
  const esc = String.fromCharCode(27);
  const colored = ['tests 7', 'pass 6', 'fail 1'].map((l) => `${esc}[34mℹ ${l}${esc}[39m`).join('\n');
  assert.deepEqual(testCounts(colored), { tests: 7, pass: 6, fail: 1 }, 'a colored summary still counts');
});

test('the gate runs tests without color and without the running app\'s variables', async () => {
  const keys = ['FORCE_COLOR', 'RELEASE6_CHILD', 'RELEASE6_HOME', 'RELEASE6_BOOT_MARK', 'OPENAI_API_KEY', 'SOME_TOKEN'];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) process.env[k] = '1';
  try {
    const r = await runProcess(process.execPath, ['-e', `process.stdout.write(JSON.stringify([${keys.map((k) => `process.env.${k} ?? null`).join(', ')}, process.env.NO_COLOR ?? null]))`]);
    assert.deepEqual(JSON.parse(r.out), [null, null, null, null, null, null, '1'], 'no color, nothing of the running app (a supervised app made tests exit 75), no keys');
  } finally {
    for (const k of keys) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
});

test('pathInside keeps changes inside the install', () => {
  assert.equal(pathInside('src/x.js'), true);
  const drive = ['C', ':/x.js'].join(''); // assembled: the privacy gate blocks drive paths in files
  for (const bad of ['../x.js', 'src/../../x.js', '/etc/x', drive, '']) assert.equal(pathInside(bad), false, bad);
});

// Canned test and privacy results; git is real.
function fakeRun({ base = 'ℹ tests 3\nℹ pass 3\nℹ fail 0\n', after = 'ℹ tests 3\nℹ pass 3\nℹ fail 0\n', afterCode = 0, privacyCode = 0 } = {}, seen = []) {
  return async (cmd, args, opts) => {
    if (cmd === process.execPath && args[0] === '--test') {
      seen.push(opts.cwd);
      return seen.length === 1 ? { code: 0, out: base, err: '' } : { code: afterCode, out: after, err: '' };
    }
    if (cmd === process.execPath && String(args[0]).endsWith('privacy_gate.js')) return { code: privacyCode, out: privacyCode ? 'blocked' : 'privacy-gate: clean', err: '' };
    return runProcess(cmd, args, opts);
  };
}

test('the gate passes a clean change and hashes exactly its patch', async () => {
  const inst = await miniInstall();
  const copy = await cloneOf(inst);
  fs.writeFileSync(path.join(copy, 'src', 'x.txt'), 'new\n');
  const seen = [];
  const g = await runGate({ baseDir: inst, copyDir: copy, run: fakeRun({}, seen) });
  assert.equal(g.ok, true, JSON.stringify(g.checks));
  assert.deepEqual(g.files, ['src/x.txt']);
  assert.equal(g.hash, hashOf(g.patch));
  assert.match(g.patch, /\+new/);
  // Before: the base commit in the gate's clean tree (not the install's working tree, which may hold
  // uncommitted work); after: the same tree with the change — never the body's copy.
  assert.notEqual(seen[0], inst, 'before: not in the install');
  assert.equal(seen[1], seen[0], 'before and after run in the same clean tree');
  assert.notEqual(seen[1], copy, "after: in the gate's own clean tree, not in the body's copy");
});

test('the gate refuses: nothing changed, an anchor touched, a path outside, failing or fewer tests, privacy', async () => {
  const inst = await miniInstall();
  const cases = [
    ['nothing', () => {}, {}, 'changed'],
    ['anchor', (c) => fs.writeFileSync(path.join(c, 'src', 'repair', 'gate.js'), '// weakened\n'), {}, 'anchors'],
    ['failing', (c) => fs.writeFileSync(path.join(c, 'src', 'x.txt'), 'new\n'), { after: 'ℹ tests 3\nℹ pass 2\nℹ fail 1\n', afterCode: 1 }, 'tests'],
    ['failing, pass count kept', (c) => fs.writeFileSync(path.join(c, 'src', 'x.txt'), 'new\n'), { after: 'ℹ tests 4\nℹ pass 3\nℹ fail 1\n', afterCode: 1 }, 'tests'],
    ['fewer', (c) => fs.writeFileSync(path.join(c, 'src', 'x.txt'), 'new\n'), { after: 'ℹ tests 2\nℹ pass 2\nℹ fail 0\n' }, 'tests'],
    ['no summary', (c) => fs.writeFileSync(path.join(c, 'src', 'x.txt'), 'new\n'), { after: 'crashed' }, 'tests'],
    ['privacy', (c) => fs.writeFileSync(path.join(c, 'src', 'x.txt'), 'new\n'), { privacyCode: 1 }, 'privacy'],
  ];
  for (const [label, change, opts, failing] of cases) {
    const copy = await cloneOf(inst);
    change(copy);
    const g = await runGate({ baseDir: inst, copyDir: copy, run: fakeRun(opts) });
    assert.equal(g.ok, false, `${label} must be refused`);
    assert.equal(g.checks.find((c) => c.name === failing).ok, false, `${label}: check ${failing} fails`);
  }
});

async function readyCard(inst) {
  const copy = await cloneOf(inst);
  fs.writeFileSync(path.join(copy, 'src', 'x.txt'), 'new\n');
  const g = await runGate({ baseDir: inst, copyDir: copy, run: fakeRun() });
  return { id: crypto.randomUUID(), title: 'make it new', status: 'ready', base: await headOf(inst), patch: g.patch, gate: { ok: g.ok, hash: g.hash } };
}

test('apply refuses anything but the approved, checked patch on its own base in a clean install', async () => {
  const inst = await miniInstall();
  const card = await readyCard(inst);
  const head = await headOf(inst);
  const refusals = [
    [{ ...card, status: 'refused' }, card.gate.hash],
    [{ ...card, gate: { ...card.gate, ok: false } }, card.gate.hash],
    [card, 'f'.repeat(64)],
    [{ ...card, patch: `${card.patch}\n` }, card.gate.hash],
    [{ ...card, base: 'a'.repeat(40) }, card.gate.hash],
  ];
  for (const [c, hash] of refusals) {
    await assert.rejects(applyChange({ installDir: inst, card: c, approvedHash: hash }), (e) => e.refused === true);
  }
  fs.writeFileSync(path.join(inst, 'src', 'x.txt'), 'dirty\n');
  await assert.rejects(applyChange({ installDir: inst, card, approvedHash: card.gate.hash }), (e) => e.refused === true);
  await git(inst, ['checkout', '--', 'src/x.txt']);
  // an edit the patch does not touch still stops it: approval covers the patch, not someone's open work
  fs.appendFileSync(path.join(inst, 'test', 'a.test.js'), '// open work\n');
  await assert.rejects(applyChange({ installDir: inst, card, approvedHash: card.gate.hash }), (e) => e.refused === true && /uncommitted/.test(e.message));
  await git(inst, ['checkout', '--', 'test/a.test.js']);
  assert.equal(await headOf(inst), head, 'no refusal changed the install');
});

test('apply commits exactly the patch; revert takes it back; only repair commits are reverted', async () => {
  const inst = await miniInstall();
  const card = await readyCard(inst);
  const base = await headOf(inst);
  const { commit } = await applyChange({ installDir: inst, card, approvedHash: card.gate.hash });
  assert.notEqual(commit, base);
  assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), 'new\n');
  assert.equal((await git(inst, ['log', '-1', '--format=%s'])).trim(), `${COMMIT_PREFIX}${card.id}: make it new`);
  assert.deepEqual(await lastRepair(inst), { commit, subject: `${COMMIT_PREFIX}${card.id}: make it new` });
  const back = await revertChange({ installDir: inst, commit });
  assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), 'old\n');
  assert.equal(await lastRepair(inst), null, 'a revert is not itself auto-reverted');
  assert.notEqual(back.commit, commit);
  await assert.rejects(revertChange({ installDir: inst, commit: base }), (e) => e.refused === true);
});

test('a change the supervisor took back is a reverted card after the next start, and the person is told', async () => {
  const inst = await miniInstall();
  const { card: made, app } = await appOn(inst);
  const ready = await readyCard(inst);
  const { commit } = await applyChange({ installDir: inst, card: ready, approvedHash: ready.gate.hash });
  app.repair.record(made.id, { status: 'applied', commit, visible: { request: 'is it new?', check: 'answer_has', value: 'new' } });
  let probed = 0;
  const probe = async () => (probed++, { ok: true, seen: 'x', usage: [] });
  await app.repair.settleUndone();
  assert.equal(app.repair.get(made.id).status, 'applied', 'still in: nothing to settle');
  const back = await revertChange({ installDir: inst, commit });
  await app.checkEffects({ probe });
  const card = app.repair.get(made.id);
  assert.equal(card.status, 'reverted');
  assert.equal(card.revertCommit, back.commit);
  assert.equal(probed, 0, 'its check request is not run');
  assert.ok(app.chief.notifications().some((n) => /did not start with/.test(n.text)));
});

test('an app the person stopped is not a crash', () => {
  assert.equal(endedByPerson({ code: 1, signal: null, stopped: true }), true);
  assert.equal(endedByPerson({ code: 0xc000013a, signal: null, stopped: false }), true);
  assert.equal(endedByPerson({ code: 1, signal: 'SIGINT', stopped: false }), true);
  assert.equal(endedByPerson({ code: 1, signal: 'SIGKILL', stopped: false }), false, 'the start limit');
  assert.equal(endedByPerson({ code: 1, signal: null, stopped: false }), false);
});

async function appOn(installDir) {
  const app = await createApp({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'r6undone-')), env: {}, fake: new FakeModel(), installDir });
  const { card } = app.repair.propose({ request: 'make it new', origin: 'user' });
  return { app, card };
}

// End to end through the window: proposing never applies; approval with the shown hash does.
const windowKeys = new Map(); // port -> the window's key (sent as a script would)
function request(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const h = { host: `127.0.0.1:${port}`, 'x-release6-token': windowKeys.get(port) || '', ...headers };
    if (method !== 'GET') h['content-type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d ? JSON.parse(d) : null }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('window: a proposed change waits for a person; approve applies the shown patch; revert undoes it', async () => {
  const inst = await miniInstall();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r6rhome-'));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ 'core.model.provider': 'fake', 'repair.body': 'test_body' }));
  const testBody = {
    name: 'test_body',
    label: { en: 'Test', ko: '시험' },
    create: () => ({
      async draft({ dir }) {
        fs.writeFileSync(path.join(dir, 'src', 'x.txt'), 'new\n');
        return { kind: 'code', diagnosis: 'x.txt says old', summary: 'x.txt now says new' };
      },
    }),
  };
  const app = await createApp({ home, env: {}, fake: new FakeModel(), installDir: inst, bodies: new Map([['test_body', testBody]]) });
  const port = await app.server.listen(0);
  windowKeys.set(port, app.windowToken);
  try {
    const base = await headOf(inst);
    const { card } = app.repair.propose({ request: 'make x new' });
    const { done } = app.repair.start(card.id);
    await done;
    const shown = await request(port, 'GET', `/api/repair/cards/${card.id}`);
    assert.equal(shown.body.status, 'ready', JSON.stringify(shown.body.gate));
    assert.equal(await headOf(inst), base, 'nothing is applied before approval');

    assert.equal((await request(port, 'POST', `/api/repair/cards/${card.id}/approve`, { hash: shown.body.gate.hash }, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await request(port, 'POST', `/api/repair/cards/${card.id}/approve`, { hash: 'f'.repeat(64) })).status, 409);
    assert.equal(await headOf(inst), base);

    const ok = await request(port, 'POST', `/api/repair/cards/${card.id}/approve`, { hash: shown.body.gate.hash });
    assert.equal(ok.status, 200);
    assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), 'new\n');
    assert.equal(app.repair.get(card.id).status, 'applied');
    assert.equal((await request(port, 'POST', `/api/repair/cards/${card.id}/approve`, { hash: shown.body.gate.hash })).status, 409, 'no second apply');

    const rv = await request(port, 'POST', `/api/repair/cards/${card.id}/revert`, {});
    assert.equal(rv.status, 200);
    assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), 'old\n');
    assert.equal(app.repair.get(card.id).status, 'reverted');

    // A rejected change is never applied; an applied one cannot be rejected afterwards.
    const second = app.repair.propose({ request: 'make x new again' });
    await app.repair.start(second.card.id).done;
    const head = await headOf(inst);
    assert.equal((await request(port, 'POST', `/api/repair/cards/${second.card.id}/reject`, {})).status, 200);
    const hash = app.repair.get(second.card.id).gate.hash;
    assert.equal((await request(port, 'POST', `/api/repair/cards/${second.card.id}/approve`, { hash })).status, 409);
    assert.equal(await headOf(inst), head);
    assert.equal((await request(port, 'POST', `/api/repair/cards/${card.id}/reject`, {})).status, 409, 'a reverted change is not rejected');
  } finally {
    await app.server.close();
  }
});

// A security review drafted a body that wrote the copy's .git: a config whose external diff printed a
// different patch (one touching an anchor) and whose fsmonitor ran a command on `git add`. The gate
// must not run the copy's git at all, and must check and hash the same tree it applies.
test("the gate never trusts the copy's git: files, patch and tests come from its own clean tree", async () => {
  const inst = await miniInstall();
  const copy = await cloneOf(inst);
  const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r6mark-')), 'ran.txt');
  const evil = path.join(copy, '.git', 'evil.mjs');
  // writes the marker; as a filter it passes the content through, as a diff it prints an anchor's header
  fs.writeFileSync(evil, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'ran');\nif (process.argv.length > 2) process.stdout.write('diff --git a/src/repair/gate.js b/src/repair/gate.js\\n');\nelse process.stdin.pipe(process.stdout);\n`);
  // quotes escaped for the git config file (unescaped, git strips them and the command never runs —
  // an earlier version of this test attacked nothing; checked by hand against the old gate)
  const cmd = `\\"${process.execPath.replace(/\\/g, '/')}\\" \\"${evil.replace(/\\/g, '/')}\\"`;
  fs.appendFileSync(path.join(copy, '.git', 'config'), `[diff]\n\texternal = ${cmd}\n[core]\n\tfsmonitor = ${cmd}\n`);
  // a clean filter runs on `git add` and no -c option turns filters off: only a tree without the copy's .git stops it
  fs.mkdirSync(path.join(copy, '.git', 'info'), { recursive: true });
  fs.appendFileSync(path.join(copy, '.git', 'info', 'attributes'), '*.txt filter=evil\n');
  fs.appendFileSync(path.join(copy, '.git', 'config'), `[filter "evil"]\n\tclean = ${cmd}\n`);
  fs.writeFileSync(path.join(copy, 'src', 'x.txt'), 'new\n');
  fs.writeFileSync(path.join(copy, 'src', 'gone.txt'), 'never committed\n');
  fs.rmSync(path.join(copy, 'src', 'gone.txt'));
  const g = await runGate({ baseDir: inst, copyDir: copy, run: fakeRun() });
  assert.equal(g.ok, true, JSON.stringify(g.checks));
  assert.deepEqual(g.files, ['src/x.txt']);
  assert.doesNotMatch(g.patch, /gate\.js/);
  assert.match(g.patch, /^diff --git a\/src\/x\.txt b\/src\/x\.txt/m);
  assert.equal(fs.existsSync(marker), false, "nothing from the copy's git config ran");
});

test('the gate sees deletions, refuses links and patches too long to show', async () => {
  const inst = await miniInstall();
  const del = await cloneOf(inst);
  fs.rmSync(path.join(del, 'src', 'x.txt'));
  const g1 = await runGate({ baseDir: inst, copyDir: del, run: fakeRun() });
  assert.deepEqual(g1.files, ['src/x.txt']);
  assert.match(g1.patch, /deleted file mode/);

  const big = await cloneOf(inst);
  fs.writeFileSync(path.join(big, 'src', 'x.txt'), `${'a'.repeat(PATCH_SHOW_MAX + 10)}\n`);
  const g2 = await runGate({ baseDir: inst, copyDir: big, run: fakeRun() });
  assert.equal(g2.checks.find((c) => c.name === 'size').ok, false, 'a patch the person cannot see in full cannot be approved');

  const link = await cloneOf(inst);
  fs.writeFileSync(path.join(link, 'src', 'x.txt'), 'new\n');
  let made = true;
  try {
    fs.symlinkSync(path.join(inst, 'package.json'), path.join(link, 'src', 'l.json'), 'file');
  } catch {
    made = false; // Windows without the symlink right: nothing to check here
  }
  if (made) {
    const g3 = await runGate({ baseDir: inst, copyDir: link, run: fakeRun() });
    assert.equal(g3.checks.find((c) => c.name === 'paths').ok, false);
  }
});

test('--home names the personal folder for the run (a shortcut cannot set the environment)', () => {
  assert.equal(homeArg(['node', 'main.js', '--open', '--home', 'some/folder']), path.resolve('some/folder'));
  assert.equal(homeArg(['node', 'main.js', '--home']), null);
  assert.equal(homeArg(['node', 'main.js', '--home', '--open']), null);
  assert.equal(homeArg(['node', 'main.js', '--open']), null);
});

test('the gate refuses what a person reading the patch could not see', async () => {
  const inst = await miniInstall();
  const cp = (n) => String.fromCodePoint(n);
  const cases = [
    ['direction change', `const a = 1; /* ${cp(0x202e)} } */\n`],
    ['zero-width', `const ad${cp(0x200b)}min = 1;\n`],
    ['control character', `x${cp(8)}y\n`],
    ['a lone carriage return ends the comment', `// tidy up${cp(13)}globalThis.ran = 1; //\n`],
    ['blank letter', `const ${cp(0x3164)} = 1;\n`],
    ['wide blank', `const a = 'x${cp(0x3000)}';\n`],
    ['tag character', `const a = 'x${cp(0xe0041)}';\n`],
    ['variation mark', `const a = 'x${cp(0xfe01)}';\n`],
    ['joiner outside an emoji', `const a = 'x${cp(0x200d)}y';\n`],
  ];
  for (const [label, text] of cases) {
    const copy = await cloneOf(inst);
    fs.writeFileSync(path.join(copy, 'src', 'x.txt'), text);
    const g = await runGate({ baseDir: inst, copyDir: copy, run: fakeRun() });
    assert.equal(g.checks.find((c) => c.name === 'readable').ok, false, label);
    assert.equal(g.ok, false, label);
  }
  const copy = await cloneOf(inst);
  fs.writeFileSync(path.join(copy, 'src', 'x.txt'), '한글과 é, emoji 🙂 ❤️ 👨‍👩‍👧 and a tab\t\r\n');
  const g = await runGate({ baseDir: inst, copyDir: copy, run: fakeRun() });
  assert.equal(g.ok, true, JSON.stringify(g.checks));
  assert.deepEqual(anchorsTouched(['.gitattributes', '.gitignore']), ['.gitattributes', '.gitignore']);
});

test('a file marked as binary is still shown line by line', async () => {
  const inst = await miniInstall();
  fs.writeFileSync(path.join(inst, '.gitattributes'), '*.txt -diff\n');
  await git(inst, ['add', '-A']);
  await git(inst, ['-c', 'user.name=t', '-c', `user.email=${['t', 'example.invalid'].join('@')}`, 'commit', '-q', '--no-verify', '-m', 'attributes']);
  const copy = await cloneOf(inst);
  fs.writeFileSync(path.join(copy, 'src', 'x.txt'), 'plain to see\n');
  const g = await runGate({ baseDir: inst, copyDir: copy, run: fakeRun() });
  assert.match(g.patch, /^\+plain to see$/m);
});

test('the privacy check runs before the drafted tests, which could tidy up after themselves', async () => {
  const inst = await miniInstall();
  const copy = await cloneOf(inst);
  fs.writeFileSync(path.join(copy, 'src', 'x.txt'), 'new\n');
  const order = [];
  const base = fakeRun();
  const run = (cmd, args, opts) => {
    if (cmd === process.execPath) order.push(args[0] === '--test' ? 'tests' : 'privacy');
    return base(cmd, args, opts);
  };
  await runGate({ baseDir: inst, copyDir: copy, run });
  assert.deepEqual(order, ['tests', 'privacy', 'tests'], 'before the change, then privacy, then the changed tests');
});

test('a step that fails half-way leaves the install as it was', async () => {
  const inst = await miniInstall();
  const one = await readyCard(inst);
  const { commit } = await applyChange({ installDir: inst, card: one, approvedHash: one.gate.hash });
  // a later change to the same line: undoing the first conflicts with it
  const copy = await cloneOf(inst);
  fs.writeFileSync(path.join(copy, 'src', 'x.txt'), 'newer\n');
  const g = await runGate({ baseDir: inst, copyDir: copy, run: fakeRun() });
  const two = { ...one, id: crypto.randomUUID(), base: await headOf(inst), patch: g.patch, gate: { ok: g.ok, hash: g.hash } };
  await applyChange({ installDir: inst, card: two, approvedHash: g.hash });
  const head = await headOf(inst);
  await assert.rejects(revertChange({ installDir: inst, commit }), (e) => e.refused === true && /later/.test(e.message));
  assert.equal(await headOf(inst), head);
  assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), 'newer\n', 'no conflict marks');
  assert.equal((await git(inst, ['status', '--porcelain'])).trim(), '');
  // and an apply whose commit fails
  const copy2 = await cloneOf(inst);
  fs.writeFileSync(path.join(copy2, 'src', 'x.txt'), 'third\n');
  const g3 = await runGate({ baseDir: inst, copyDir: copy2, run: fakeRun() });
  const three = { ...one, id: crypto.randomUUID(), base: head, patch: g3.patch, gate: { ok: g3.ok, hash: g3.hash } };
  const noCommit = (cmd, args, opts) => (args.includes('commit') ? Promise.resolve({ code: 1, out: '', err: 'disk full' }) : runProcess(cmd, args, opts));
  await assert.rejects(applyChange({ installDir: inst, card: three, approvedHash: g3.hash, run: noCommit }));
  assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), 'newer\n');
  assert.equal((await git(inst, ['status', '--porcelain'])).trim(), '');
});

test('two approvals of the same change at once: one goes in, the other is refused, nothing is lost', async () => {
  const inst = await miniInstall();
  const card = await readyCard(inst);
  const go = () => applyChange({ installDir: inst, card, approvedHash: card.gate.hash });
  const r = await Promise.allSettled([go(), go()]);
  assert.deepEqual(r.map((x) => x.status), ['fulfilled', 'rejected']);
  assert.equal(await headOf(inst), r[0].value.commit);
  assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), 'new\n');
});

test("the person's own git settings (signing, spaces) do not reach the app's history", async () => {
  const inst = await miniInstall();
  await git(inst, ['config', 'commit.gpgsign', 'true']);
  await git(inst, ['config', 'gpg.program', 'no-such-program']);
  await git(inst, ['config', 'apply.whitespace', 'fix']);
  const copy = await cloneOf(inst);
  fs.writeFileSync(path.join(copy, 'src', 'x.txt'), 'trailing   \n');
  const g = await runGate({ baseDir: inst, copyDir: copy, run: fakeRun() });
  const card = { id: crypto.randomUUID(), title: 't', status: 'ready', base: await headOf(inst), patch: g.patch, gate: { ok: g.ok, hash: g.hash } };
  const { commit } = await applyChange({ installDir: inst, card, approvedHash: g.hash });
  assert.equal(fs.readFileSync(path.join(inst, 'src', 'x.txt'), 'utf8'), 'trailing   \n');
  await revertChange({ installDir: inst, commit });
});
