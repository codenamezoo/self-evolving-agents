// Starting the app on a computer we do not know: a taken or reserved port, the first browser open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { FakeModel } from '../src/core/model/fake.js';
import { openCommand, openBrowser } from '../src/core/open.js';
import { Ledger } from '../src/core/ledger.js';
import { answersAs, markRunning, runningPort } from '../src/core/running.js';
import { git, headOf } from '../src/repair/gate.js';
import { COMMIT_PREFIX } from '../src/repair/apply.js';
import { ALREADY_OPEN, NOT_THE_CODE } from '../src/main.js';
import { listenWithKey } from './window_key.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r6start-'));

function occupy() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

test('a taken port: the default moves to a free port, a chosen port fails loudly', async () => {
  const blocker = await occupy();
  const busy = blocker.address().port;
  const a = await createApp({ home: home(), env: {}, fake: new FakeModel() });
  const b = await createApp({ home: home(), env: {}, fake: new FakeModel() });
  try {
    const moved = await a.server.listen(busy, { fallback: true });
    assert.notEqual(moved, busy);
    await assert.rejects(b.server.listen(busy), (e) => e.code === 'EADDRINUSE');
  } finally {
    await a.server.close();
    blocker.close();
  }
});

test('settings know a stored value from a declared default', async () => {
  const app = await createApp({ home: home(), env: {}, fake: new FakeModel() });
  assert.equal(app.settings.isSet('core.port'), false);
  app.settings.set('core.port', 5123);
  assert.equal(app.settings.isSet('core.port'), true);
  assert.throws(() => app.settings.isSet('no.such'), /unknown setting/);
});

test('the browser opener takes only this machine\'s own address', () => {
  assert.deepEqual(openCommand('http://127.0.0.1:4870', 'win32'), ['cmd.exe', ['/c', 'start', '""', 'http://127.0.0.1:4870']]);
  assert.deepEqual(openCommand('http://127.0.0.1:4870/', 'darwin'), ['open', ['http://127.0.0.1:4870/']]);
  assert.deepEqual(openCommand('http://127.0.0.1:4870', 'linux'), ['xdg-open', ['http://127.0.0.1:4870']]);
  for (const bad of ['http://example.com', 'http://127.0.0.1:4870/&calc', 'file:///x', 'http://127.0.0.1:4870 & calc']) {
    assert.throws(() => openCommand(bad, 'win32'), /refusing/);
  }
  // a machine with no opener: no throw, the address is printed anyway
  const seen = [];
  openBrowser('http://127.0.0.1:4870', (cmd, args) => {
    seen.push(cmd);
    return { on() {}, unref() {} };
  });
  assert.equal(seen.length, 1);
  assert.doesNotThrow(() => openBrowser('http://127.0.0.1:4870', () => { throw new Error('no opener'); }));
});

test('a settings file that cannot be read is kept aside, the defaults are used, and the app says so', async () => {
  const h = home();
  fs.writeFileSync(path.join(h, 'settings.json'), '{"core.port": 69');
  const app = await createApp({ home: h, env: {}, fake: new FakeModel() });
  assert.equal(app.settings.isSet('core.port'), false);
  const kept = fs.readdirSync(h).filter((f) => f.startsWith('settings.unreadable-'));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(h, kept[0]), 'utf8'), '{"core.port": 69');
  assert.ok(app.chief.notifications().some((n) => n.text.includes(kept[0])), 'the person is told, with the name of the kept file');
  // a readable file says nothing
  const h2 = home();
  fs.writeFileSync(path.join(h2, 'settings.json'), '\uFEFF{"core.port": 5123}'); // with the mark some editors add
  const ok = await createApp({ home: h2, env: {}, fake: new FakeModel() });
  assert.equal(ok.settings.get('core.port'), 5123);
  assert.equal(ok.chief.notifications().length, 0);
});

test('a ledger line cut off by a crash does not swallow the next one', () => {
  const dir = home();
  const now = () => new Date('2026-05-01T00:00:00Z');
  const file = path.join(dir, '2026-05.jsonl');
  fs.writeFileSync(file, '{"id":"x","ts":"20');
  const l = new Ledger(dir, { now });
  l.append('a.b', { n: 1 });
  l.append('a.b', { n: 2 });
  assert.deepEqual([...l.entries({ kind: 'a.b' })].map((e) => e.n), [1, 2]);
  assert.equal(fs.readFileSync(file, 'utf8').split('\n').length, 4, 'one line end added, once');
});

test('the key never reaches a program that took the old port', async () => {
  const h = home();
  const app = await createApp({ home: h, env: {}, fake: new FakeModel() });
  const real = await listenWithKey(app);
  const seen = [];
  // it hears everything, answers 200, and passes the question on to the real app
  const other = http.createServer(async (req, res) => {
    seen.push(req.url, JSON.stringify(req.headers));
    const r = await fetch(`http://127.0.0.1:${real}${req.url}`);
    res.end(await r.text());
  });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  try {
    markRunning(h, other.address().port);
    assert.equal(await runningPort(h, app.windowToken), null);
    assert.equal(seen.length, 2);
    assert.equal(seen.join(' ').includes(app.windowToken), false);
    assert.equal(await answersAs(app.windowToken, real), true);
    assert.equal((await fetch(`http://127.0.0.1:${real}/api/running?nonce=x`)).status, 400);
  } finally {
    await app.server.close();
    other.close();
  }
});

test('a running app is found by its own key only', async () => {
  const h = home();
  const app = await createApp({ home: h, env: {}, fake: new FakeModel() });
  assert.equal(await runningPort(h, app.windowToken), null, 'nothing recorded');
  const port = await listenWithKey(app);
  try {
    markRunning(h, port);
    assert.equal(await runningPort(h, app.windowToken), port);
    assert.equal(await runningPort(h, 'f'.repeat(64)), null, 'another folder\'s app on that port is not this one');
  } finally {
    await app.server.close();
  }
  assert.equal(await runningPort(h, app.windowToken), null, 'a stale record');
});

// The supervisor in a copy of the app whose newest commit is an approved change.
async function installCopy(runJs) {
  const inst = path.join(home(), 'app');
  fs.cpSync(path.join(ROOT, 'src'), path.join(inst, 'src'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(inst, 'package.json'));
  const commit = async (msg) => {
    await git(inst, ['add', '-A']);
    await git(inst, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', msg]);
    return headOf(inst);
  };
  await git(inst, ['init', '-q']);
  if (!runJs) return { inst, head: await commit(`${COMMIT_PREFIX}x: a good change`) };
  // the change under test is the newest commit; the version before it simply ends well
  fs.writeFileSync(path.join(inst, 'src', 'run.js'), 'process.exit(0);\n');
  await commit('base');
  fs.writeFileSync(path.join(inst, 'src', 'run.js'), runJs);
  return { inst, head: await commit(`${COMMIT_PREFIX}x: a bad change`) };
}

function superviseIn(inst, h, extra = {}) {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('RELEASE6_'))), ...extra };
  const child = spawn(process.execPath, [path.join(inst, 'src', 'main.js'), '--home', h], { env, windowsHide: true });
  const r = { child, out: '' };
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { r.out += d; });
  r.code = new Promise((resolve) => child.on('close', resolve));
  return r;
}

test('a change that hangs at the start, or crashes right after it, is taken back', async () => {
  const mark = "import fs from 'node:fs';\nfs.writeFileSync(process.env.RELEASE6_BOOT_MARK, '{}');\n";
  const cases = [
    ['setInterval(() => {}, 1000);\n', { RELEASE6_START_LIMIT_MS: '1500' }],
    [`${mark}setTimeout(() => process.exit(1), 200);\n`, {}],
  ];
  await Promise.all(cases.map(async ([js, extra]) => {
    const { inst, head } = await installCopy(js);
    const r = superviseIn(inst, home(), extra);
    assert.equal(await r.code, 0, r.out);
    assert.match(r.out, /reverting it/);
    if (extra.RELEASE6_START_LIMIT_MS) assert.match(r.out, /still starting/);
    assert.notEqual(await headOf(inst), head);
  }));
  // one that ends by itself without an error is not a crash
  const { inst, head } = await installCopy(`${mark}process.exit(0);\n`);
  assert.equal(await superviseIn(inst, home()).code, 0);
  assert.equal(await headOf(inst), head);
});

test('a stop during the start, or a personal file that does not load, undoes nothing', async () => {
  const mark = process.platform === 'win32' ? 'process.exit(0xc000013a);\n' : "process.kill(process.pid, 'SIGINT'); setInterval(() => {}, 1000);\n";
  const [stopped, whole] = await Promise.all([installCopy(mark), installCopy()]);
  const h = home();
  fs.mkdirSync(path.join(h, 'providers'));
  fs.writeFileSync(path.join(h, 'providers', 'mine.js'), 'export const provider = {\n');
  fs.writeFileSync(path.join(h, 'settings.json'), '{"core.language":"ko"}');
  const [a, b] = [superviseIn(stopped.inst, home()), superviseIn(whole.inst, h)];
  await a.code;
  assert.doesNotMatch(a.out, /reverting/);
  assert.equal(await headOf(stopped.inst), stopped.head);
  assert.equal(await b.code, NOT_THE_CODE, b.out);
  assert.match(b.out, /개인 폴더의 파일을 읽을 수 없어.*mine[.]js/);
  assert.equal(await headOf(whole.inst), whole.head);
});

test('every fault of a personal file names the file; a card cut off half-way does not stop the start', async () => {
  const good = "{ name: 'mine', label: { en: 'x', ko: 'x' }, needsKey: false, defaultModel: '', defaultBaseUrl: '', create() {} }";
  const cases = [
    ['providers', 'export const other = 1;'],
    ['providers', "export const provider = { name: 'mine' };"],
    ['providers', `export const provider = ${good.replace("'mine'", "'gemini'")};`],
    ['bodies', 'export const other = 1;'],
  ];
  for (const [dir, js] of cases) {
    const h = home();
    fs.mkdirSync(path.join(h, dir));
    fs.writeFileSync(path.join(h, dir, 'mine.js'), js);
    await assert.rejects(createApp({ home: h, env: {}, fake: new FakeModel() }), (e) => e.personalFile === path.join(h, dir, 'mine.js'), js);
  }
  const h = home();
  fs.mkdirSync(path.join(h, 'repair', 'cards'), { recursive: true });
  fs.writeFileSync(path.join(h, 'repair', 'cards', 'x.json'), '{"id":"x","sta');
  assert.deepEqual((await createApp({ home: h, env: {}, fake: new FakeModel() })).repair.list(), []);
});

test('a taken port or a second start does not undo the last approved change', async () => {
  const { inst, head } = await installCopy();
  const run = (h) => superviseIn(inst, h);
  const blocker = await occupy();
  const h = home();
  const settings = (port) => fs.writeFileSync(path.join(h, 'settings.json'), JSON.stringify({ 'core.port': port }));
  settings(blocker.address().port);
  const taken = run(h);
  assert.equal(await taken.code, NOT_THE_CODE);
  assert.match(taken.out, new RegExp(`Port ${blocker.address().port} is used`));
  assert.doesNotMatch(taken.out, /EADDRINUSE|reverting/);
  assert.equal(await headOf(inst), head);

  const free = await occupy();
  const port = free.address().port;
  await new Promise((r) => free.close(r));
  blocker.close();
  settings(port);
  const first = run(h);
  try {
    for (let i = 0; i < 200 && !first.out.includes('Personal folder'); i++) await new Promise((r) => setTimeout(r, 50));
    const cards = path.join(h, 'repair', 'cards');
    const id = crypto.randomUUID();
    fs.writeFileSync(path.join(cards, `${id}.json`), JSON.stringify({ id, status: 'drafting', title: 'x', createdAt: 'x' }));
    const second = run(h);
    assert.equal(await second.code, ALREADY_OPEN);
    assert.match(second.out, /already running/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(cards, `${id}.json`), 'utf8')).status, 'drafting', 'the running app is still at it');
    // no record of the port (both started at the same moment): the port itself is asked
    const record = fs.readFileSync(path.join(h, '.running.json'));
    fs.rmSync(path.join(h, '.running.json'));
    const third = run(h);
    assert.equal(await third.code, ALREADY_OPEN);
    fs.writeFileSync(path.join(h, '.running.json'), record);
    assert.equal(await headOf(inst), head);
  } finally {
    first.child.kill('SIGTERM');
    // on Windows the signal ends the supervisor at once and leaves the app: end it by its recorded pid
    try {
      process.kill(JSON.parse(fs.readFileSync(path.join(h, '.running.json'), 'utf8')).pid);
    } catch {
      // already gone
    }
    await first.code;
  }
});
