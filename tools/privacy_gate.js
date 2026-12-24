#!/usr/bin/env node
// Privacy gate — blocks personal data from entering this repository.
//
// Two kinds of checks:
//   1. Built-in patterns (generic: emails, keys, tokens, private addresses, absolute user paths, ids).
//   2. A private term list that lives only on the developer's machine (never in a repo).
//      Default path: ~/.release6_private/terms.txt  (override: RELEASE6_PRIVATE_TERMS).
//      One term per line, '#' comments, 'w:' prefix = whole-word match only.
//
// Fails closed: if the private list is missing, repo/staged scans refuse to pass.
// Never prints a private term — only "private term #N".
//
// Usage:
//   node tools/privacy_gate.js --repo                 scan tracked + untracked (not ignored) files
//   node tools/privacy_gate.js --staged               scan staged content + staged file names + author
//   node tools/privacy_gate.js --commit-msg <file>    scan a commit message
//   node tools/privacy_gate.js --paths <p>...         scan given files (used by tests)
//   node tools/privacy_gate.js --self-test            plant every private term in a temp file and check each is caught
//   --no-private                                      skip the private list (tests only)

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------- built-in patterns ----------
// Each rule: id, regex (global), optional allow(match) -> true to ignore.
const ALLOWED_EMAIL_DOMAINS = /@(example\.(com|org|net)|[a-z0-9.-]+\.invalid|[a-z0-9.-]+\.test|localhost)$/i;
const ALLOWED_EMAILS = /^noreply@anthropic\.com$/i;

export const RULES = [
  {
    id: 'email',
    re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    allow: (m) => ALLOWED_EMAIL_DOMAINS.test(m) || ALLOWED_EMAILS.test(m),
  },
  { id: 'google-api-key', re: /AIza[0-9A-Za-z_-]{35}/g },
  { id: 'openai-style-key', re: /\bsk-[A-Za-z0-9_-]{20,}/g },
  { id: 'anthropic-token', re: /\bsk-ant-[A-Za-z0-9_-]{10,}/g },
  { id: 'github-token', re: /\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'telegram-bot-token', re: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g },
  { id: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { id: 'cursor-key', re: /\bkey_[0-9a-f]{40,}\b/g },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { id: 'tailnet-host', re: /\b[a-z0-9-]+\.ts\.net\b/gi },
  { id: 'cgnat-ip', re: /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g },
  { id: 'lan-ip', re: /\b(192\.168|10\.\d{1,3}|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g },
  // Absolute paths reveal folder and user names. Code must build paths at runtime.
  { id: 'windows-abs-path', re: /\b[A-Za-z]:[\\/]{1,2}[^\s'"`<>|]+/g },
  { id: 'user-home-path', re: /(^|[\s'"`(=])\/(home|Users)\/[A-Za-z0-9._-]+/g },
  { id: 'msys-drive-path', re: /(^|[\s'"`(=])\/[a-z]\/Users[^\s'"`]*/g },
  // 32-hex and UUIDs: page, document and session ids. Tests must build such strings at runtime.
  { id: 'hex32-id', re: /\b[0-9a-f]{32}\b/gi },
  { id: 'uuid', re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi },
  { id: 'kr-phone', re: /\b01[016789][-. ]?\d{3,4}[-. ]?\d{4}\b/g },
  { id: 'kr-rrn', re: /\b\d{6}-[1-4]\d{6}\b/g },
];

// Files that are not text cannot be scanned for hidden metadata here: block them.
const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tif', '.tiff', '.heic',
  '.pdf', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.hwp', '.hwpx', '.zip', '.7z', '.gz',
  '.mp3', '.wav', '.m4a', '.mp4', '.mov', '.sqlite', '.db',
]);

// ---------- private terms ----------
export function defaultTermsPath() {
  return process.env.RELEASE6_PRIVATE_TERMS || path.join(os.homedir(), '.release6_private', 'terms.txt');
}

function norm(s) {
  return s.normalize('NFKC').toLocaleLowerCase('en-US');
}

export function loadTerms(file) {
  if (!file || !fs.existsSync(file)) return null;
  const terms = [];
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('w:')) terms.push({ word: true, text: norm(line.slice(2).trim()) });
    else terms.push({ word: false, text: norm(line) });
  }
  return terms.filter((t) => t.text.length > 0);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Compile once: whole-word terms use letter/digit boundaries (Unicode aware).
function compileTerms(terms) {
  return terms.map((t, i) => ({
    n: i + 1,
    word: t.word,
    text: t.text,
    re: t.word ? new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(t.text)}(?![\\p{L}\\p{N}_])`, 'u') : null,
  }));
}

// Text is also checked with separators removed, so "a b c" does not slip past as "a-b-c" or "a_b_c".
function squash(s) {
  return s.replace(/[\s\-_.·]+/g, '');
}

// ---------- scanning ----------
export function scanText(text, where, compiled) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, idx) => {
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(line)) !== null) {
        const hit = m[0].trim();
        if (!(rule.allow && rule.allow(hit))) {
          findings.push({ where, line: idx + 1, rule: rule.id, sample: hit.slice(0, 12) });
        }
        if (m[0].length === 0) rule.re.lastIndex++;
      }
    }
  });
  if (compiled && compiled.length) {
    const flat = norm(text);
    const flatSquashed = squash(flat);
    for (const t of compiled) {
      let hit = false;
      if (t.word) hit = t.re.test(flat);
      else hit = flat.includes(t.text) || (squash(t.text).length >= 4 && flatSquashed.includes(squash(t.text)));
      if (hit) {
        const line = 1 + lineOf(flat, t);
        findings.push({ where, line, rule: `private term #${t.n}`, sample: '' });
      }
    }
  }
  return findings;
}

function lineOf(flat, t) {
  const lines = flat.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (t.word ? t.re.test(lines[i]) : lines[i].includes(t.text)) return i;
  }
  return 0; // found only across separators — report line 1
}

export function scanFile(file, display, compiled) {
  const out = [];
  const name = display || file;
  out.push(...scanText(name, `${name} (file name)`, compiled));
  const ext = path.extname(file).toLowerCase();
  if (BINARY_EXT.has(ext)) {
    out.push({ where: name, line: 0, rule: 'binary-file', sample: ext });
    return out;
  }
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) {
    out.push({ where: name, line: 0, rule: 'binary-file', sample: 'NUL byte' });
    return out;
  }
  out.push(...scanText(buf.toString('utf8'), name, compiled));
  return out;
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function repoRoot() {
  return git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
}

export function scanRepo(root, compiled) {
  const files = git(['ls-files', '-co', '--exclude-standard', '-z'], root).split('\0').filter(Boolean);
  const out = [];
  for (const rel of files) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    out.push(...scanFile(abs, rel, compiled));
  }
  return out;
}

export function scanStaged(root, compiled) {
  const out = [];
  const files = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], root).split('\0').filter(Boolean);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r6gate-'));
  try {
    for (const rel of files) {
      const content = execFileSync('git', ['show', `:${rel}`], { cwd: root });
      const p = path.join(tmp, 'staged' + path.extname(rel));
      fs.writeFileSync(p, content);
      out.push(...scanFile(p, rel, compiled));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  out.push(...scanAuthor(root, compiled));
  return out;
}

export function scanAuthor(root, compiled) {
  let ident = '';
  for (const key of ['user.name', 'user.email']) {
    try {
      ident += git(['config', key], root).trim() + '\n';
    } catch {
      /* unset */
    }
  }
  for (const v of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
    if (process.env[v]) ident += process.env[v] + '\n';
  }
  return scanText(ident, 'commit author', compiled);
}

// ---------- self test against the real private list ----------
export function selfTest(compiled) {
  let missed = 0;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r6self-'));
  try {
    for (const t of compiled) {
      const p = path.join(tmp, 'plant.txt');
      fs.writeFileSync(p, `const note = "prefix ${t.text} suffix";\n`);
      const f = scanFile(p, 'plant.txt', [t]);
      if (!f.some((x) => x.rule === `private term #${t.n}`)) {
        missed++;
        console.error(`self-test: private term #${t.n} not caught`);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return missed;
}

// ---------- cli ----------
function report(findings) {
  for (const f of findings) {
    const s = f.sample ? ` [${f.sample}…]` : '';
    console.error(`privacy-gate: ${f.where}:${f.line} ${f.rule}${s}`);
  }
}

export function main(argv) {
  const args = argv.slice(2);
  const noPrivate = args.includes('--no-private');
  let compiled = [];
  if (!noPrivate) {
    const terms = loadTerms(defaultTermsPath());
    if (!terms) {
      console.error('privacy-gate: private term list not found — refusing to pass (set RELEASE6_PRIVATE_TERMS).');
      return 2;
    }
    compiled = compileTerms(terms);
  }

  if (args.includes('--self-test')) {
    const missed = selfTest(compiled);
    console.log(`privacy-gate self-test: ${compiled.length - missed}/${compiled.length} private terms caught`);
    return missed === 0 && compiled.length > 0 ? 0 : 1;
  }

  let findings = [];
  if (args.includes('--repo')) findings = scanRepo(repoRoot(), compiled);
  else if (args.includes('--staged')) findings = scanStaged(repoRoot(), compiled);
  else if (args.includes('--commit-msg')) {
    const f = args[args.indexOf('--commit-msg') + 1];
    findings = scanText(fs.readFileSync(f, 'utf8'), 'commit message', compiled);
  } else if (args.includes('--paths')) {
    const ps = args.slice(args.indexOf('--paths') + 1).filter((a) => !a.startsWith('--'));
    for (const p of ps) findings.push(...scanFile(p, path.basename(p), compiled));
  } else {
    console.error('usage: privacy_gate.js --repo | --staged | --commit-msg <file> | --paths <p>... | --self-test');
    return 2;
  }
  report(findings);
  if (findings.length) {
    console.error(`privacy-gate: BLOCKED — ${findings.length} finding(s).`);
    return 1;
  }
  console.log('privacy-gate: clean');
  return 0;
}

export { compileTerms };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv);
}
