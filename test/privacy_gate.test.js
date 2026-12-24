// Canary tests for the privacy gate. Every canary is assembled at runtime so this file
// itself stays clean under the gate (the repo scan runs over it too).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileTerms, loadTerms, scanFile, scanText } from '../tools/privacy_gate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE = path.join(ROOT, 'tools', 'privacy_gate.js');
const j = (...p) => p.join('');

// Fake private terms (invented — not anyone's data).
const FAKE_TERMS = ['Zorblax Quintavelle', '가나다라마바', 'w:Mxyq', 'Hollowmere-17'];

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'r6test-'));
}

function termsFile(dir, terms = FAKE_TERMS) {
  const f = path.join(dir, 'terms.txt');
  fs.writeFileSync(f, ['# fake list', ...terms].join('\n') + '\n');
  return f;
}

function compiled(dir) {
  return compileTerms(loadTerms(termsFile(dir)));
}

const CANARIES = {
  email: j('zorblax', '@', 'quintmail', '.com'),
  'google-api-key': j('AI', 'za', 'B'.repeat(35)),
  'openai-style-key': j('s', 'k-', 'Q'.repeat(24)),
  'github-token': j('gh', 'p_', 'R'.repeat(30)),
  'slack-token': j('xo', 'xb-', '1234567890-abc'),
  'telegram-bot-token': j('123456789', ':', 'A'.repeat(35)),
  'private-key': j('-----BEGIN ', 'RSA PRIVATE', ' KEY-----'),
  'cursor-key': j('ke', 'y_', 'a'.repeat(48)),
  jwt: j('ey', 'J', 'a'.repeat(12), '.', 'ey', 'J', 'b'.repeat(12), '.', 'c'.repeat(12)),
  'tailnet-host': j('pc-name', '.tail0abc', '.ts', '.net'),
  'cgnat-ip': j('100', '.101.', '2.3'),
  'lan-ip': j('192', '.168.', '0.12'),
  'windows-abs-path': j('C', ':', '\\', 'Users', '\\', 'someone', '\\', 'notes.txt'),
  'user-home-path': j(' /', 'home', '/', 'someone/notes'),
  'msys-drive-path': j(' /', 'c', '/', 'Users/someone'),
  'hex32-id': j('0123456789abcdef', '0123456789abcdef'),
  uuid: j('01234567', '-89ab-', 'cdef-', '0123-', '456789abcdef'),
  'kr-phone': j('010', '-1234-', '5678'),
  'kr-rrn': j('900101', '-', '1234567'),
};

for (const [rule, canary] of Object.entries(CANARIES)) {
  test(`built-in rule catches ${rule}`, () => {
    const f = scanText(`const x = "${canary}";`, 'canary.js', []);
    assert.ok(f.some((x) => x.rule === rule), `${rule} not caught: ${JSON.stringify(f)}`);
  });
}

test('windows paths with forward slashes are caught too', () => {
  const f = scanText(`const p = "${j('D', ':', '/', 'work', '/', 'notes.md')}";`, 'p.js', []);
  assert.ok(f.some((x) => x.rule === 'windows-abs-path'));
});

test('allowed placeholders pass', () => {
  const text = [
    j('user', '@', 'example.com'),
    j('dev', '@', 'release6.invalid'),
    j('noreply', '@', 'anthropic.com'),
    'http://127.0.0.1:4870',
    'const p = path.join(os.homedir(), "release6-home");',
  ].join('\n');
  assert.deepEqual(scanText(text, 'ok.js', []), []);
});

test('private terms: plain, case, full-width, separators, Korean', () => {
  const dir = tmpdir();
  const c = compiled(dir);
  const variants = [
    'hello zorblax quintavelle',
    'ZORBLAX QUINTAVELLE',
    'Ｚｏｒｂｌａｘ Ｑｕｉｎｔａｖｅｌｌｅ', // full-width, NFKC folds it
    'zorblax_quintavelle',
    'zorblax-quintavelle',
    '이름은 가나다라마바 입니다',
    'hollowmere 17',
  ];
  for (const v of variants) {
    const f = scanText(v, 'x.txt', c);
    assert.ok(f.some((x) => x.rule.startsWith('private term')), `missed: ${v}`);
  }
});

test('whole-word term does not fire inside other words, fires alone', () => {
  const dir = tmpdir();
  const c = compiled(dir);
  assert.ok(!scanText('xmxyqz', 'a.txt', c).some((x) => x.rule.startsWith('private term')));
  assert.ok(scanText('name: Mxyq.', 'a.txt', c).some((x) => x.rule.startsWith('private term')));
});

test('private term is never printed', () => {
  const dir = tmpdir();
  const f = scanText('Zorblax Quintavelle', 'a.txt', compiled(dir));
  assert.ok(!JSON.stringify(f).toLowerCase().includes('zorblax'));
});

test('file names are scanned', () => {
  const dir = tmpdir();
  const p = path.join(dir, 'zorblax-quintavelle.md');
  fs.writeFileSync(p, 'clean\n');
  const f = scanFile(p, 'zorblax-quintavelle.md', compiled(dir));
  assert.ok(f.some((x) => x.where.includes('file name')));
});

test('binary files are blocked', () => {
  const dir = tmpdir();
  const p = path.join(dir, 'shot.png');
  fs.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
  assert.ok(scanFile(p, 'shot.png', []).some((x) => x.rule === 'binary-file'));
  const pdf = path.join(dir, 'doc.pdf'); // text-only bytes: caught by extension, not by NUL
  fs.writeFileSync(pdf, '%PDF-1.4 plain text body\n');
  assert.ok(scanFile(pdf, 'doc.pdf', []).some((x) => x.rule === 'binary-file'));
  const q = path.join(dir, 'data.txt');
  fs.writeFileSync(q, Buffer.from([0x61, 0, 0x62]));
  assert.ok(scanFile(q, 'data.txt', []).some((x) => x.rule === 'binary-file'));
});

function run(args, env = {}) {
  return spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

test('fails closed when the private list is missing', () => {
  const r = run(['--paths', GATE], { RELEASE6_PRIVATE_TERMS: path.join(tmpdir(), 'nope.txt') });
  assert.equal(r.status, 2);
});

test('cli: commit message with a canary is blocked, clean one passes', () => {
  const dir = tmpdir();
  const env = { RELEASE6_PRIVATE_TERMS: termsFile(dir) };
  const bad = path.join(dir, 'msg1');
  fs.writeFileSync(bad, `fix thing for Zorblax Quintavelle\n`);
  assert.equal(run(['--commit-msg', bad], env).status, 1);
  const good = path.join(dir, 'msg2');
  fs.writeFileSync(good, `P0 skeleton\n\nCo-Authored-By: Claude Opus 5.5 <${j('noreply', '@', 'anthropic.com')}>\n`);
  assert.equal(run(['--commit-msg', good], env).status, 0);
});

test('cli: staged scan catches content, file name and author in a throwaway repo', () => {
  const dir = tmpdir();
  const env = { RELEASE6_PRIVATE_TERMS: termsFile(dir) };
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  g('init', '-q');
  g('config', 'user.name', 'dev');
  g('config', 'user.email', j('dev', '@', 'r6.invalid'));
  const runIn = (args, extra = {}) =>
    spawnSync(process.execPath, [GATE, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env, ...extra } });

  fs.writeFileSync(path.join(repo, 'a.txt'), 'clean text\n');
  g('add', 'a.txt');
  assert.equal(runIn(['--staged']).status, 0, 'clean staged should pass');

  fs.writeFileSync(path.join(repo, 'b.txt'), `key ${CANARIES['google-api-key']}\n`);
  g('add', 'b.txt');
  assert.equal(runIn(['--staged']).status, 1, 'staged canary must block');
  g('rm', '-q', '--cached', 'b.txt');

  fs.writeFileSync(path.join(repo, 'hollowmere-17.txt'), 'clean\n');
  g('add', 'hollowmere-17.txt');
  assert.equal(runIn(['--staged']).status, 1, 'staged file name must block');
  g('rm', '-q', '--cached', 'hollowmere-17.txt');

  assert.equal(runIn(['--staged'], { GIT_AUTHOR_NAME: 'Zorblax Quintavelle' }).status, 1, 'author must block');
});

test('self-test fails on an empty list', () => {
  const dir = tmpdir();
  const r = run(['--self-test'], { RELEASE6_PRIVATE_TERMS: termsFile(dir, []) });
  assert.equal(r.status, 1);
});

test('self-test catches every planted term', () => {
  const dir = tmpdir();
  const r = run(['--self-test'], { RELEASE6_PRIVATE_TERMS: termsFile(dir) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /4\/4/);
});
