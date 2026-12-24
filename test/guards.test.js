// Structure guards: rules that hold for every module, checked over the whole tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULES = path.join(ROOT, 'src', 'modules');
const CORE = path.join(ROOT, 'src', 'core');

function jsFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...jsFiles(p));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

export function importViolations(modulesDir = MODULES, coreDir = CORE) {
  const bad = [];
  for (const name of fs.readdirSync(modulesDir)) {
    const own = path.join(modulesDir, name);
    if (!fs.statSync(own).isDirectory()) continue;
    for (const file of jsFiles(own)) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        const spec = m[1] || m[2];
        if (!spec.startsWith('.')) continue; // node: built-ins and bare names are checked elsewhere (no dependencies)
        const target = path.resolve(path.dirname(file), spec);
        const inOwn = target === own || target.startsWith(own + path.sep);
        const inCore = target.startsWith(coreDir + path.sep);
        if (!inOwn && !inCore) bad.push(`${path.relative(ROOT, file)} -> ${spec}`);
      }
    }
  }
  return bad;
}

test('modules import only their own files and src/core (never each other, the chief or the web)', () => {
  assert.deepEqual(importViolations(), []);
});

test('the import guard itself catches a cross-module import', () => {
  const tmp = fs.mkdtempSync(path.join(ROOT, '.guardtmp-'));
  try {
    const mods = path.join(tmp, 'modules');
    fs.mkdirSync(path.join(mods, 'a'), { recursive: true });
    fs.mkdirSync(path.join(mods, 'b'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'core'));
    fs.writeFileSync(path.join(mods, 'a', 'index.js'), "import { x } from '../b/index.js';\nimport { y } from '../../core/schema.js';\n");
    fs.writeFileSync(path.join(mods, 'b', 'index.js'), "const m = await import('./own.js');\n");
    const bad = importViolations(mods, path.join(tmp, 'core'));
    assert.equal(bad.length, 1);
    assert.match(bad[0], /\.\.\/b\/index\.js/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('no dependencies: package.json has none', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});
