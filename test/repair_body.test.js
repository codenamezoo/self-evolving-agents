// Built-in model_loop body: scripted model turns against a throw-away copy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { body, firstJsonObject } from '../src/repair/bodies/model_loop.js';
import { ANCHORS } from '../src/repair/anchors.js';
import { git, runProcess } from '../src/repair/gate.js';

// Model that returns one scripted reply per generate() call (by turn order).
function scriptedModel(turns) {
  const calls = [];
  let i = 0;
  return {
    calls,
    async generate(req) {
      calls.push(req);
      if (i >= turns.length) throw new Error('no more scripted turns');
      const turn = turns[i++];
      if (typeof turn === 'function') {
        const v = turn(req);
        if (v instanceof Error) throw v;
        return { text: typeof v === 'string' ? v : JSON.stringify(v), usage: { input: 1, output: 1 }, model: 'script' };
      }
      if (turn instanceof Error) throw turn;
      return {
        text: typeof turn === 'string' ? turn : JSON.stringify(turn),
        usage: { input: 1, output: 1 },
        model: 'script',
      };
    },
  };
}

async function tempCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r6body-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'repair'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }\n');
  fs.writeFileSync(path.join(dir, 'src', 'note.txt'), 'hello world\n');
  fs.writeFileSync(path.join(dir, 'src', 'dup.txt'), 'aa aa\n');
  fs.writeFileSync(path.join(dir, 'src', 'repair', 'gate.js'), '// stand-in anchor\n');
  fs.writeFileSync(
    path.join(dir, 'test', 'ok.test.js'),
    "import { test } from 'node:test';\ntest('ok', () => {});\n",
  );
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'core.autocrlf', 'false']);
  const email = ['t', 'example.invalid'].join('@');
  await git(dir, ['-c', 'user.name=t', '-c', `user.email=${email}`, 'add', '-A']);
  await git(dir, ['-c', 'user.name=t', '-c', `user.email=${email}`, 'commit', '-q', '--no-verify', '-m', 'base']);
  return dir;
}

function draftWith(model, dir, extra = {}) {
  const logs = [];
  const agent = body.create({ model, home: dir, settings: { get: () => null } });
  const p = agent.draft({
    dir,
    request: extra.request || 'change the note greeting',
    anchors: extra.anchors || ANCHORS,
    origin: extra.origin || 'user',
    budget: { rounds: extra.rounds ?? 20 },
    log: (line) => logs.push(line),
  });
  return { p, logs, model };
}

test('firstJsonObject takes the first object even inside fences or prose', () => {
  assert.deepEqual(firstJsonObject('```json\n{"action":"list","path":"."}\n```'), { action: 'list', path: '.' });
  assert.deepEqual(firstJsonObject('Sure.\n{"action":"done","kind":"none","diagnosis":"x","summary":"y"}\nThanks'), {
    action: 'done',
    kind: 'none',
    diagnosis: 'x',
    summary: 'y',
  });
  assert.equal(firstJsonObject('no object here'), null);
});

test('scripted session lists, reads, replaces, tests and finishes with kind code', async () => {
  const dir = await tempCopy();
  const model = scriptedModel([
    { action: 'list', path: 'src' },
    { action: 'read', path: 'src/note.txt' },
    { action: 'replace', path: 'src/note.txt', old: 'hello world', new: 'hello there' },
    { action: 'test' },
    {
      action: 'done',
      kind: 'code',
      diagnosis: 'updated the greeting',
      summary: 'note.txt greeting changed',
      visible: { request: 'say the greeting', check: 'answer_has', value: 'hello there' },
    },
  ]);
  const { p, logs } = draftWith(model, dir);
  const out = await p;
  assert.equal(out.kind, 'code');
  assert.deepEqual(out.visible, { request: 'say the greeting', check: 'answer_has', value: 'hello there' });
  assert.match(out.diagnosis, /greeting/);
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'note.txt'), 'utf8'), 'hello there\n');
  assert.ok(logs.some((l) => l.startsWith('list')));
  assert.ok(logs.some((l) => l.startsWith('replace')));
  assert.ok(logs.some((l) => l.startsWith('test')));
  assert.ok(logs.some((l) => l.startsWith('done')));
});

test('write and replace to an anchor path are refused; file untouched; loop continues', async () => {
  const dir = await tempCopy();
  const before = fs.readFileSync(path.join(dir, 'src', 'repair', 'gate.js'), 'utf8');
  const model = scriptedModel([
    { action: 'write', path: 'src/repair/gate.js', content: 'hacked\n' },
    { action: 'replace', path: 'src/repair/gate.js', old: 'stand-in', new: 'changed' },
    {
      action: 'done',
      kind: 'none',
      diagnosis: 'could not touch the anchor',
      summary: 'stopped',
    },
  ]);
  const { p } = draftWith(model, dir);
  const out = await p;
  assert.equal(out.kind, 'none');
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'repair', 'gate.js'), 'utf8'), before);
  assert.equal(model.calls.length, 3);
});

test('../ and absolute paths are refused; replace with 0 or 2 matches errors', async () => {
  const dir = await tempCopy();
  const abs = path.join(dir, 'src', 'note.txt');
  const model = scriptedModel([
    { action: 'read', path: '../outside.txt' },
    { action: 'read', path: abs },
    { action: 'replace', path: 'src/note.txt', old: 'no such text', new: 'x' },
    { action: 'replace', path: 'src/dup.txt', old: 'aa', new: 'bb' },
    {
      action: 'done',
      kind: 'none',
      diagnosis: 'path and replace checks',
      summary: 'ok',
    },
  ]);
  const { p } = draftWith(model, dir);
  const out = await p;
  assert.equal(out.kind, 'none');
  // Last four non-done turns left observations in prompts of later calls.
  const obsBlob = model.calls.map((c) => c.prompt).join('\n');
  assert.match(obsBlob, /path refused/);
  assert.match(obsBlob, /found 0/);
  assert.match(obsBlob, /found 2/);
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'note.txt'), 'utf8'), 'hello world\n');
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'dup.txt'), 'utf8'), 'aa aa\n');
});

test('kind setting passes key and value; done without a file change becomes none', async () => {
  const dir = await tempCopy();
  const settingModel = scriptedModel([
    {
      action: 'done',
      kind: 'setting',
      diagnosis: 'a knob already covers this',
      summary: 'use the setting',
      setting: { key: 'repair.notice', value: true },
    },
  ]);
  const setOut = await draftWith(settingModel, dir).p;
  assert.equal(setOut.kind, 'setting');
  assert.deepEqual(setOut.setting, { key: 'repair.notice', value: true });

  const noChange = scriptedModel([
    { action: 'list', path: '.' },
    {
      action: 'done',
      kind: 'code',
      diagnosis: 'looked around',
      summary: 'no edit',
    },
  ]);
  const noneOut = await draftWith(noChange, dir).p;
  assert.equal(noneOut.kind, 'none');
});

test('rounds limit and 3 invalid replies stop with kind none; throwing model yields reason', async () => {
  const dir = await tempCopy();
  const roundsModel = scriptedModel([
    { action: 'list', path: '.' },
    { action: 'list', path: '.' },
    { action: 'list', path: '.' },
  ]);
  const roundsOut = await draftWith(roundsModel, dir, { rounds: 2 }).p;
  assert.equal(roundsOut.kind, 'none');
  assert.match(roundsOut.diagnosis, /ran out of rounds/);

  const badModel = scriptedModel(['not json', 'still bad', '```\nnope\n```', { action: 'done', kind: 'none', diagnosis: 'should not reach', summary: 'x' }]);
  const badOut = await draftWith(badModel, dir).p;
  assert.equal(badOut.kind, 'none');
  assert.match(badOut.diagnosis, /invalid/);

  const errModel = scriptedModel([new Error('provider down')]);
  const errOut = await draftWith(errModel, dir).p;
  assert.equal(errOut.kind, 'none');
  assert.match(errOut.diagnosis, /provider down/);
});

test('origin noticed makes model calls use origin background', async () => {
  const dir = await tempCopy();
  const model = scriptedModel([
    {
      action: 'done',
      kind: 'none',
      diagnosis: 'nothing to do',
      summary: 'ok',
    },
  ]);
  await draftWith(model, dir, { origin: 'noticed' }).p;
  assert.equal(model.calls.length, 1);
  assert.equal(model.calls[0].origin, 'background');
});

test('origin user is passed through as user', async () => {
  const dir = await tempCopy();
  const model = scriptedModel([
    { action: 'done', kind: 'none', diagnosis: 'x', summary: 'y' },
  ]);
  await draftWith(model, dir, { origin: 'user' }).p;
  assert.equal(model.calls[0].origin, 'user');
});

test('a path with .. is refused even when it would land inside the copy', async () => {
  const dir = await tempCopy();
  const model = scriptedModel([
    { action: 'write', path: 'src/../src/note.txt', content: 'changed\n' },
    { action: 'done', kind: 'none', diagnosis: 'checked', summary: 'x' },
  ]);
  await draftWith(model, dir).p;
  assert.match(model.calls[1].prompt, /path refused: src\/\.\.\/src\/note\.txt/);
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'note.txt'), 'utf8'), 'hello world\n');
});

test('only invalid replies in a row stop the loop; a valid one in between resets the count', async () => {
  const dir = await tempCopy();
  const model = scriptedModel([
    'bad',
    'bad',
    { action: 'list', path: '.' },
    'bad',
    'bad',
    { action: 'done', kind: 'none', diagnosis: 'reached the end', summary: 'x' },
  ]);
  const out = await draftWith(model, dir).p;
  assert.equal(out.diagnosis, 'reached the end');
});

test('the copy\'s .git is out of reach: no read, no write (its config could run commands)', async () => {
  const dir = await tempCopy();
  const cfg = path.join(dir, '.git', 'config');
  const before = fs.readFileSync(cfg, 'utf8');
  const model = scriptedModel([
    { action: 'read', path: '.git/config' },
    { action: 'write', path: '.git/config', content: '[core]\n\tfsmonitor = x\n' },
    { action: 'write', path: 'src/.GIT/hooks.txt', content: 'x\n' },
    { action: 'write', path: 'GIT~1/hooks.txt', content: 'x\n' },
    { action: 'write', path: '.git::$INDEX_ALLOCATION/hooks.txt', content: 'x\n' },
    { action: 'done', kind: 'none', diagnosis: 'checked', summary: 'x' },
  ]);
  await draftWith(model, dir).p;
  for (const [i, p] of ['.git/config', '.git/config', 'src/.GIT/hooks.txt', 'GIT~1/hooks.txt', '.git::$INDEX_ALLOCATION/hooks.txt'].entries()) {
    assert.ok(model.calls[i + 1].prompt.includes(`path refused: ${p}`), p);
  }
  assert.equal(fs.existsSync(path.join(dir, '.git', 'hooks.txt')), false);
  assert.equal(fs.readFileSync(cfg, 'utf8'), before);
});

test('a code change without a way to check it is sent back; the drafter then gives one', async () => {
  const dir = await tempCopy();
  const model = scriptedModel([
    { action: 'replace', path: 'src/note.txt', old: 'hello world', new: 'hello there' },
    { action: 'done', kind: 'code', diagnosis: 'd', summary: 's' },
    { action: 'done', kind: 'code', diagnosis: 'd', summary: 's', visible: { request: 'greet me', check: 'answer_has', value: 'hello there' } },
  ]);
  const { p } = draftWith(model, dir);
  const out = await p;
  assert.equal(out.kind, 'code');
  assert.equal(out.visible.value, 'hello there');
  assert.ok(model.calls.slice(2).some((c) => JSON.stringify(c).includes('to check the change after it goes in')), 'the drafter was told what was missing');
});

test('what was read stays in view, current after edits, and is never in the history twice (D-967)', async () => {
  const dir = await tempCopy();
  fs.writeFileSync(path.join(dir, 'src', 'long.txt'), Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
  const model = scriptedModel([
    { action: 'read', path: 'src/note.txt' },
    { action: 'read', path: 'src/long.txt', from: 5, to: 8 },
    { action: 'replace', path: 'src/note.txt', old: 'hello world', new: 'hello $& there' },
    { action: 'list', path: 'src' },
    { action: 'read', path: 'src/long.txt', from: 7, to: 10 },
    { action: 'done', kind: 'none', diagnosis: 'looked', summary: 'ok' },
  ]);
  const { p } = draftWith(model, dir);
  await p;
  // overlapping reads join: each line once
  const end = model.calls[5].prompt;
  assert.match(end, /== src\/long\.txt \(31 lines; shown 5-10\)/);
  assert.equal(end.split('7|line 7').length - 1, 1);
  const after2 = model.calls[2].prompt;
  assert.match(after2, /Open files/);
  assert.match(after2, /== src\/note\.txt \(2 lines; shown 1-2\)\n1\|hello world/);
  assert.match(after2, /== src\/long\.txt \(31 lines; shown 5-8\)\n5\|line 5\n6\|line 6\n7\|line 7\n8\|line 8\n/);
  assert.doesNotMatch(after2, /4\|line 4|9\|line 9/);
  // the history holds a note, not the lines
  assert.match(after2, /under Open files: src\/note\.txt lines 1-2 of 2/);
  assert.equal(after2.split('1|hello world').length - 1, 1);
  // after the replace the view shows the file as it is now (and "$&" went in as written)
  const after3 = model.calls[3].prompt;
  assert.match(after3, /1\|hello \$& there/);
  assert.doesNotMatch(after3, /1\|hello world/);
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'note.txt'), 'utf8'), 'hello $& there\n');
});

test('a write puts the new file in view; over the limit the least recently used file leaves', async () => {
  const dir = await tempCopy();
  const big = Array.from({ length: 300 }, (_, i) => `row ${i + 1} ${'x'.repeat(90)}`).join('\n');
  fs.writeFileSync(path.join(dir, 'src', 'a.txt'), big);
  fs.writeFileSync(path.join(dir, 'src', 'b.txt'), big);
  const model = scriptedModel([
    { action: 'read', path: 'src/a.txt' },
    { action: 'read', path: 'src/b.txt' },
    { action: 'write', path: 'src/new.txt', content: 'fresh file\n' },
    { action: 'list', path: 'src' },
    { action: 'done', kind: 'none', diagnosis: 'looked', summary: 'ok' },
  ]);
  const { p } = draftWith(model, dir);
  await p;
  const last = model.calls[3].prompt;
  assert.match(last, /== src\/new\.txt \(2 lines; shown 1-2\)\n1\|fresh file/);
  assert.match(last, /== src\/b\.txt/);
  assert.doesNotMatch(last, /== src\/a\.txt/);
  // said once, on the turn it left
  assert.match(model.calls[2].prompt, /Left the view \(read again if you need them\): src\/a\.txt/);
  assert.doesNotMatch(last, /Left the view/);
});

test('each turn adds at the end of a group: what came before stays the same, marks at group ends (D-967)', async () => {
  const dir = await tempCopy();
  fs.writeFileSync(path.join(dir, 'src', 'a.txt'), 'alpha\n');
  fs.writeFileSync(path.join(dir, 'src', 'b.txt'), 'beta\n');
  const long = 'z'.repeat(5000);
  const model = scriptedModel([
    { action: 'read', path: 'src/a.txt' },
    { action: 'search', text: 'hello' },
    { action: 'read', path: 'src/b.txt' },
    { action: 'write', path: 'src/big.txt', content: long },
    { action: 'search', text: 'zzzz' },
    { action: 'list', path: 'src' },
    { action: 'replace', path: 'src/b.txt', old: 'beta', new: 'gamma' },
    { action: 'list', path: 'src' },
    { action: 'done', kind: 'none', diagnosis: 'looked', summary: 'ok' },
  ]);
  const { p } = draftWith(model, dir);
  await p;
  const c = model.calls;
  for (const call of c) assert.equal(call.parts.join(''), call.prompt);
  const same = (i, n) => { for (let k = 0; k < n; k++) assert.equal(c[i].parts[k], c[i - 1].parts[k], `call ${i} piece ${k}`); };
  // a search or list adds a step only: everything before the new step is unchanged
  same(2, c[1].parts.length - 1);
  same(6, c[5].parts.length - 1);
  // a read adds a file at the end of the open files: the head and earlier files are unchanged
  assert.match(c[3].parts[2], /^== src\/b\.txt/);
  same(3, 2);
  // an edited file moves to the end of the open files: only its own piece changes, the rest stay
  const files8 = c[8].parts.filter((t) => t.startsWith('== '));
  assert.match(files8.at(-1), /^== src\/b\.txt[\s\S]*1\|gamma/);
  same(8, files8.length);
  // marks: end of the head, end of the open files, end of the steps; never the last piece
  const m = c[6].marks;
  const files = c[6].parts.filter((t) => t.startsWith('== ')).length;
  assert.deepEqual(m, [0, files, c[6].parts.length - 2]);
  // the last step is shown whole at the end; once it moves back it is kept short
  assert.ok(c[5].parts.at(-1).includes('z'.repeat(4000)));
  const moved = c[6].parts.find((t) => t.includes('"text":"zzzz"'));
  assert.ok(moved.length < 2300);
  assert.match(moved, /more characters/);
});

test('a "code" finish with no change in the copy (or the same content written back) counts as none', async () => {
  const dir = await tempCopy();
  const visible = { request: 'say hi', check: 'answer_has', value: 'hi' };
  const model = scriptedModel([
    { action: 'write', path: 'src/note.txt', content: 'hello world\n' },
    { action: 'done', kind: 'code', diagnosis: 'changed it', summary: 'changed', visible },
  ]);
  const { p } = draftWith(model, dir);
  const out = await p;
  assert.equal(out.kind, 'none');
  assert.equal(out.visible, undefined);
});

test('over the limit the view drops to three quarters of it, so it does not shrink every turn (D-967)', async () => {
  const dir = await tempCopy();
  const page = Array.from({ length: 200 }, (_, i) => `r${i} ${'y'.repeat(90)}`).join('\n');
  for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(dir, 'src', `${n}.txt`), page);
  const model = scriptedModel([
    { action: 'read', path: 'src/a.txt' },
    { action: 'read', path: 'src/b.txt' },
    { action: 'read', path: 'src/c.txt' },
    { action: 'done', kind: 'none', diagnosis: 'looked', summary: 'ok' },
  ]);
  const { p } = draftWith(model, dir);
  await p;
  const files = model.calls[3].parts.filter((t) => t.startsWith('== ')).map((t) => t.split(' ')[1]);
  // three files of about 19k: the limit (48k) would keep two; the margin keeps one
  assert.deepEqual(files, ['src/c.txt']);
  assert.match(model.calls[3].prompt, /Left the view \(read again if you need them\): src\/a\.txt, src\/b\.txt/);
});

test('reading more of an open file keeps its place in the view (only an edit moves it)', async () => {
  const dir = await tempCopy();
  fs.writeFileSync(path.join(dir, 'src', 'a.txt'), 'a1\na2\na3\n');
  fs.writeFileSync(path.join(dir, 'src', 'b.txt'), 'b1\n');
  const model = scriptedModel([
    { action: 'read', path: 'src/a.txt', from: 1, to: 1 },
    { action: 'read', path: 'src/b.txt' },
    { action: 'read', path: 'src/a.txt', from: 2, to: 3 },
    { action: 'done', kind: 'none', diagnosis: 'looked', summary: 'ok' },
  ]);
  const { p } = draftWith(model, dir);
  await p;
  const files = model.calls[3].parts.filter((t) => t.startsWith('== ')).map((t) => t.split(' ')[1]);
  assert.deepEqual(files, ['src/a.txt', 'src/b.txt']);
  assert.match(model.calls[3].prompt, /== src\/a\.txt \(4 lines; shown 1-3\)/);
});

test('the drafter sees how many actions are left; past three quarters it is told to finish', async () => {
  const { roundsNote } = await import('../src/repair/bodies/model_loop.js');
  assert.equal(roundsNote(0, 40), 'Actions left after this one: 39 of 40.\n\n');
  assert.doesNotMatch(roundsNote(29, 40), /Stop reading/);
  assert.match(roundsNote(30, 40), /^Actions left after this one: 9 of 40\. Stop reading/);
  assert.match(roundsNote(39, 40), /left after this one: 0 of 40/);
  const dir = await tempCopy();
  const model = scriptedModel([
    { action: 'read', path: 'src/a.txt' },
    { action: 'done', kind: 'none', diagnosis: 'looked', summary: 'ok' },
  ]);
  fs.writeFileSync(path.join(dir, 'src', 'a.txt'), 'a1\n');
  const { p } = draftWith(model, dir, { rounds: 4 });
  await p;
  const tail = model.calls[1].parts[model.calls[1].parts.length - 1];
  assert.match(tail, /Actions left after this one: 2 of 4\./);
  assert.match(model.calls[0].prompt, /Actions left after this one: 3 of 4\./);
});
