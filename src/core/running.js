// One app per personal folder: two would answer the same reminders and write the same files.
// The app writes its port here once it listens; a later start asks that port whether this folder's app is
// still there. The file can be stale (a crash, a power cut) and another account's program can hold the port
// by then, so the window's key is never sent: the app proves it has the key by signing a random value.
// The port is part of what is signed, so a program cannot pass on the answer of an app on another port.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const file = (home) => path.join(home, '.running.json');

export function markRunning(home, port) {
  fs.writeFileSync(file(home), `${JSON.stringify({ port, pid: process.pid })}\n`);
}

export function runningProof(token, port, nonce) {
  return crypto.createHmac('sha256', token).update(`release6 running ${port} ${nonce}`).digest('hex');
}

// Is the program on this port the app of the folder this key belongs to?
export async function answersAs(token, port, { fetchImpl = globalThis.fetch } = {}) {
  const nonce = crypto.randomBytes(16).toString('hex');
  try {
    const r = await fetchImpl(`http://127.0.0.1:${port}/api/running?nonce=${nonce}`, { redirect: 'error', signal: AbortSignal.timeout(3000) });
    return r.ok && (await r.json()).proof === runningProof(token, port, nonce);
  } catch {
    return false;
  }
}

// -> the port of the app already running on this folder, or null
export async function runningPort(home, token, options) {
  let port;
  try {
    port = JSON.parse(fs.readFileSync(file(home), 'utf8')).port;
  } catch {
    return null;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return (await answersAs(token, port, options)) ? port : null;
}
