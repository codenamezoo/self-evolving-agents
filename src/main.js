#!/usr/bin/env node
// ANCHOR. Supervisor: runs the app (src/run.js) as a child process.
//   - exit code 75 from the app = restart (after an approved change was applied or reverted)
//   - if the app dies before it comes up, does not come up in time, or dies right after, and the newest commit is a change made by self-repair,
//     the supervisor reverts that commit itself and starts the app again (once per start)
//   - 77 = this personal folder already has a running app, 78 = something outside the code is in the way (the
//     port is taken, a personal file does not load), or the person stopped it: nothing is reverted
//   - any other exit ends the supervisor with the same code

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { git } from './repair/gate.js';
import { COMMIT_PREFIX, revertChange } from './repair/apply.js';

export const RESTART = 75;
export const ALREADY_OPEN = 77;
export const NOT_THE_CODE = 78;
const HOLD_MS = 60000;
const START_LIMIT_MS = 120000; // to come up
const SLOW_MS = 15000; // still not up: say what happens next
const SETTLE_MS = 20000; // a crash this soon after coming up counts as not having started
const SRC = path.dirname(fileURLToPath(import.meta.url));
const INSTALL = path.dirname(SRC);

// Ctrl+C reaches the app too, and it can end before this process hears of it: the way it ended tells.
const CTRL_C = 0xc000013a; // Windows' exit code for it
export function endedByPerson({ code, signal, stopped }) {
  return stopped || signal === 'SIGINT' || signal === 'SIGTERM' || signal === 'SIGHUP' || code === CTRL_C;
}

// Newest commit, if it is an applied change (not a revert): { commit, subject } | null
export async function lastRepair(dir) {
  try {
    const [commit, subject] = (await git(dir, ['log', '-1', '--format=%H%n%s'])).trim().split('\n');
    if (subject.startsWith(COMMIT_PREFIX) && !subject.startsWith(`${COMMIT_PREFIX}revert `)) return { commit, subject };
  } catch {
    // not a git repository: nothing to revert
  }
  return null;
}

// open: ask the app to open the browser (first start only; after a restart the open page reloads itself)
function start(mark, open) {
  fs.rmSync(mark, { force: true });
  return spawn(process.execPath, [path.join(SRC, 'run.js')], {
    stdio: 'inherit',
    env: { ...process.env, RELEASE6_CHILD: '1', RELEASE6_BOOT_MARK: mark, RELEASE6_OPEN: open ? '1' : '' },
  });
}

export async function supervise({ open = false, startLimitMs = Number(process.env.RELEASE6_START_LIMIT_MS) || START_LIMIT_MS } = {}) {
  // In the personal folder, not a shared temp folder another account could write to (security review).
  // Worked out here, not through src/core/home.js: the supervisor imports nothing a change can touch.
  const home = path.resolve(process.env.RELEASE6_HOME || path.join(os.homedir(), 'release6-home'));
  fs.mkdirSync(home, { recursive: true });
  const mark = path.join(home, `.boot-${process.pid}.json`);
  let revertedOnce = false;
  let first = true;
  let stopped = false; // the person asked (Ctrl+C): not a crash
  for (;;) {
    const child = start(mark, open && first);
    first = false;
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => {
      stopped = true;
      child.kill(sig);
    });
    const slow = setTimeout(() => {
      if (!fs.existsSync(mark)) console.error(`[supervisor] still starting. If it is not up ${Math.round(startLimitMs / 1000)} seconds after the start, the newest approved change is taken back; leave this window open`);
    }, Math.min(SLOW_MS, startLimitMs / 2));
    const limit = setTimeout(() => {
      if (fs.existsSync(mark)) return;
      console.error('[supervisor] the app did not come up in time; stopping it');
      child.kill('SIGKILL');
    }, startLimitMs);
    const [code, signal] = await new Promise((resolve) => child.on('exit', (c, s) => resolve([c === null ? 1 : c, s])));
    clearTimeout(slow);
    clearTimeout(limit);
    if (code === RESTART) continue;
    const up = fs.existsSync(mark) ? Date.now() - fs.statSync(mark).mtimeMs : -1;
    const cameUp = up >= SETTLE_MS || (up >= 0 && code === 0);
    const codeAtFault = !endedByPerson({ code, signal, stopped }) && ![ALREADY_OPEN, NOT_THE_CODE].includes(code);
    const change = !cameUp && !revertedOnce && codeAtFault ? await lastRepair(INSTALL) : null;
    if (change) {
      console.error(`[supervisor] the app did not start after "${change.subject}" — reverting it`);
      await revertChange({ installDir: INSTALL, commit: change.commit });
      revertedOnce = true;
      continue;
    }
    fs.rmSync(mark, { force: true });
    // Started from a shortcut, this window closes with the process: leave the reason on screen long enough to read.
    if (open && !cameUp && code !== 0 && code !== ALREADY_OPEN && !endedByPerson({ code, signal, stopped }) && process.stdout.isTTY) {
      console.error('[supervisor] the app did not start (the reason is above); this window closes in a minute');
      await new Promise((r) => setTimeout(r, HOLD_MS));
    }
    process.exit(code);
  }
}

// --home <folder>: the personal folder for this run, the same as RELEASE6_HOME (a shortcut cannot set the
// environment). The app process inherits it.
export function homeArg(argv) {
  const i = argv.indexOf('--home');
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? path.resolve(argv[i + 1]) : null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = homeArg(process.argv);
  if (home) process.env.RELEASE6_HOME = home;
  await supervise({ open: process.argv.includes('--open') });
}
