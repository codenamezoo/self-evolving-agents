// ANCHOR. Applying an approved change to the install, and taking one back.
//
// applyChange: only a card that passed the gate, only the exact patch the person approved (by hash),
// only onto the commit the change was drafted from, only into a clean install. The change becomes one
// commit of the install's own git repository, so it can always be reverted.
// revertChange: a new commit that undoes one applied change.
//
// Only src/repair/routes.js (a person's approval) may call these (test/repair_anchor.test.js).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, hashOf, headOf, patchOf, runProcess } from './gate.js';

export const COMMIT_PREFIX = 'repair ';
// The person's own git may sign commits or change spaces; neither belongs in the app's own history.
const PLAIN = ['-c', 'commit.gpgsign=false', '-c', 'apply.whitespace=nowarn', '-c', 'core.hooksPath='];
const IDENTITY = [...PLAIN, '-c', 'user.name=release6 repair', '-c', `user.email=${['repair', 'localhost'].join('@')}`];

function refuse(reason) {
  return Object.assign(new Error(reason), { refused: true });
}

export { headOf };

// Puts a clean install back to `head` (both callers checked that nothing was uncommitted), so a step
// that failed half-way never leaves conflict marks or an uncommitted change in the running code.
async function restore(installDir, head, run) {
  await git(installDir, ['reset', '--hard', '--quiet', head], run);
}

// card: { id, title, status, base, patch, gate: { ok, hash } }   approvedHash: what the person saw
// One change at a time: two approvals at once could otherwise undo each other half-way.
let last = Promise.resolve();
function inTurn(work) {
  const mine = last.then(work, work);
  last = mine.catch(() => {});
  return mine;
}

export const applyChange = (args) => inTurn(() => applyOne(args));
export const revertChange = (args) => inTurn(() => revertOne(args));

async function applyOne({ installDir, card, approvedHash, run = runProcess }) {
  if (!card || card.status !== 'ready') throw refuse('the change is not waiting for approval');
  if (!card.gate || card.gate.ok !== true) throw refuse('the change did not pass the gate');
  if (typeof card.patch !== 'string' || !card.patch) throw refuse('the change has no patch');
  const hash = hashOf(card.patch);
  if (hash !== card.gate.hash || hash !== approvedHash) throw refuse('the patch is not the one that was checked and shown');
  if ((await headOf(installDir, run)) !== card.base) throw refuse('the install changed since this was drafted; draft it again');
  const dirty = await git(installDir, ['status', '--porcelain', '--untracked-files=no'], run);
  if (dirty.trim()) throw refuse('the install has uncommitted changes');

  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r6apply-')), 'change.patch');
  fs.writeFileSync(file, card.patch);
  try {
    const check = await run('git', ['-C', installDir, ...PLAIN, 'apply', '--check', '--index', file], { timeoutMs: 120000 });
    if (check.code !== 0) throw refuse(`the patch does not apply: ${(check.err || check.out).trim().slice(0, 300)}`);
    await git(installDir, [...PLAIN, 'apply', '--index', file], run);
    if (hashOf(await patchOf(installDir, run)) !== hash) throw refuse('what went in is not exactly the approved patch; nothing was changed');
    const title = String(card.title || '').replace(/\s+/g, ' ').slice(0, 120);
    // --no-verify: the gate already ran the same privacy check on this exact patch.
    await git(installDir, [...IDENTITY, 'commit', '--no-verify', '-m', `${COMMIT_PREFIX}${card.id}: ${title}`], run);
  } catch (e) {
    await restore(installDir, card.base, run);
    throw e;
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
  return { commit: await headOf(installDir, run) };
}

async function revertOne({ installDir, commit, run = runProcess }) {
  if (!/^[0-9a-f]{40}$/.test(String(commit))) throw refuse('not a commit');
  const msg = await git(installDir, ['log', '-1', '--format=%s', commit], run);
  if (!msg.startsWith(COMMIT_PREFIX)) throw refuse('only changes made by self-repair are reverted here');
  const dirty = await git(installDir, ['status', '--porcelain', '--untracked-files=no'], run);
  if (dirty.trim()) throw refuse('the install has uncommitted changes');
  const head = await headOf(installDir, run);
  try {
    const r = await run('git', ['-C', installDir, ...IDENTITY, 'revert', '--no-commit', commit], { timeoutMs: 120000 });
    if (r.code !== 0) throw refuse('a later change builds on this one; undo the later one first');
    await git(installDir, [...IDENTITY, 'commit', '--no-verify', '-m', `${COMMIT_PREFIX}revert ${commit.slice(0, 12)}`], run);
  } catch (e) {
    await restore(installDir, head, run);
    throw e;
  }
  return { commit: await headOf(installDir, run) };
}
