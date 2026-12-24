// The install commands: nothing that starts with the computer, one placeholder for the public address,
// and both scripts parse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SCRIPTS = ['install.ps1', 'install.sh'];

test('the installers never add anything that starts with the computer', () => {
  const autostart = [/CurrentVersion\\Run/i, /\\Startup\b/i, /Register-ScheduledTask/i, /schtasks/i, /crontab/i, /systemctl\s+enable/i, /LaunchAgents/i, /\.config\/autostart/i];
  for (const f of SCRIPTS) {
    const text = read(f);
    for (const re of autostart) assert.doesNotMatch(text, re, `${f} must not touch ${re}`);
  }
});

test('the public address is the same in every file that names it (the placeholder until it is published)', () => {
  const seen = new Set();
  for (const f of [...SCRIPTS, 'README.md', 'README.ko.md', 'src/core/search/providers.js']) {
    const urls = read(f).match(/github(?:usercontent)?\.com\/[^\s'")]+/g) || [];
    assert.ok(urls.length, `${f} names it`);
    for (const u of urls) seen.add(u.split('/').slice(1, 3).join('/').match(/^[\w./-]+/)[0].replace(/\.*$/, '').replace(/\.git$/, ''));
  }
  assert.equal(seen.size, 1, [...seen].join(' · '));
});

test('install.sh parses (sh -n)', { skip: spawnSync('sh', ['-c', 'exit 0']).status !== 0 && 'no sh here' }, () => {
  const r = spawnSync('sh', ['-n', path.join(ROOT, 'install.sh')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('install.ps1 parses (Windows PowerShell)', { skip: process.platform !== 'win32' && 'not Windows' }, () => {
  const file = path.join(ROOT, 'install.ps1').replace(/'/g, "''");
  const cmd = `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message }; exit 1 }`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
