#!/usr/bin/env node
// Mutation check: break the code on purpose and make sure the tests notice.
// Each mutant copies the repo (without .git) to a temp folder, applies one exact replacement,
// runs the given test files, and expects them to FAIL. A mutant whose tests still pass "survived".
//
//   node tools/mutate.js test/mutants.js           run all mutant groups
//   node tools/mutate.js test/mutants.js gate      run one group

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function copyRepo(dest) {
  fs.cpSync(ROOT, dest, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(ROOT, src);
      return !(rel === '.git' || rel.startsWith(`.git${path.sep}`) || rel.startsWith(`node_modules`));
    },
  });
}

export function runMutant(m, tests) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r6mut-'));
  try {
    copyRepo(dir);
    const file = path.join(dir, m.file);
    const src = fs.readFileSync(file, 'utf8');
    const count = src.split(m.from).length - 1;
    if (count !== 1) return { ...m, result: `bad mutant (pattern found ${count} times)` };
    fs.writeFileSync(file, src.replace(m.from, m.to));
    const r = spawnSync(process.execPath, ['--test', ...tests], { cwd: dir, encoding: 'utf8', timeout: 120000 });
    return { ...m, result: r.status === 0 ? 'SURVIVED' : 'killed' };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const spec = process.argv[2];
  const only = process.argv[3];
  if (!spec) {
    console.error('usage: mutate.js <mutants module> [group]');
    process.exit(2);
  }
  const { groups } = await import(pathToFileURL(path.resolve(spec)).href);
  let bad = 0;
  let total = 0;
  for (const g of groups) {
    if (only && g.name !== only) continue;
    for (const m of g.mutants) {
      const r = runMutant({ file: g.file, ...m }, m.tests || g.tests);
      total++;
      // An equivalent mutant cannot be killed by any test; it is listed with its reason, not counted as a gap.
      if (r.result === 'SURVIVED' && m.equivalent) r.result = 'equivalent';
      if (r.result !== 'killed' && r.result !== 'equivalent') bad++;
      console.log(`${r.result.padEnd(10)} ${g.name}: ${m.name}${m.equivalent && r.result === 'equivalent' ? ` — ${m.equivalent}` : ''}`);
    }
  }
  console.log(`mutants: ${total - bad}/${total} killed or equivalent`);
  process.exit(bad ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
