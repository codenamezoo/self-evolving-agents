// The gate reads git's output in chunks; a character must never be split at a chunk edge (a Korean
// label in a drafted patch came out as two U+FFFD, and approval would have written that).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runProcess } from '../src/repair/gate.js';

test('runProcess keeps multi-byte characters whole across output chunks', async () => {
  const script = "process.stdout.write('a'.repeat(8191) + '매일 조사'.repeat(20000)); process.stderr.write('bbb' + '시각'.repeat(60000));";
  const r = await runProcess(process.execPath, ['-e', script], { timeoutMs: 60000 });
  assert.equal(r.code, 0);
  assert.equal(r.out.includes('�'), false, 'no broken character in stdout');
  assert.equal(r.err.includes('�'), false, 'no broken character in stderr');
  assert.equal(r.out.length, 8191 + 5 * 20000);
  assert.ok(r.out.endsWith('매일 조사'));
});

test('a child that ends without reading its input does not take the app down', async () => {
  const errors = [];
  const seen = (e) => errors.push(e.code);
  process.on('uncaughtException', seen);
  try {
    const r = await runProcess(process.execPath, ['-e', 'process.stdin.destroy(); process.exit(3)'], { input: 'x'.repeat(4 << 20), timeoutMs: 60000 });
    assert.equal(r.code, 3);
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    process.off('uncaughtException', seen);
  }
  assert.deepEqual(errors, []);
});
