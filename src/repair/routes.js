// ANCHOR. The only door through which a change reaches the install: a person's approval in the window.
//
//   GET  /api/repair/cards                 -> { cards: [card view] }      newest first
//   GET  /api/repair/cards/:id             -> card view | 404
//   POST /api/repair/cards/:id/start       {}       -> { ok }   waiting -> drafting (spends tokens)
//   POST /api/repair/cards/:id/stop        {}       -> { ok }   drafting -> stopped
//   POST /api/repair/cards/:id/approve     { hash } -> { ok, commit, restart: true }
//   POST /api/repair/cards/:id/reject      {}       -> { ok }   a waiting, ready or refused card
//   POST /api/repair/cards/:id/revert      {}       -> { ok, commit, restart: true }
//
// State changes need JSON and the same origin (the server checks before calling here).
// approve applies exactly the patch whose hash the person was shown; then the app restarts.

import { applyChange, revertChange } from './apply.js';

const CARD_PATH = /^\/api\/repair\/cards\/([0-9a-f-]{36})(?:\/(start|stop|approve|reject|revert))?$/;

// -> true when handled. ctx: { app, req, res, path, readJson, send, allowStateChange }
export async function repairRoute({ app, req, res, path: p, readJson, send, allowStateChange }) {
  if (!p.startsWith('/api/repair/')) return false;
  const repair = app.repair;
  const say = (key, params = {}) => app.exit.t(key, params);
  if (!repair) {
    send(res, 404, { error: 'not found' });
    return true;
  }
  if (req.method === 'GET' && p === '/api/repair/cards') {
    send(res, 200, { cards: repair.list().map((c) => repair.view(c)) });
    return true;
  }
  const m = CARD_PATH.exec(p);
  if (!m) {
    send(res, 404, { error: 'not found' });
    return true;
  }
  const [, id, action] = m;
  const card = repair.get(id);
  if (!card) {
    send(res, 404, { error: 'not found' });
    return true;
  }
  if (!action) {
    if (req.method !== 'GET') send(res, 404, { error: 'not found' });
    else send(res, 200, repair.view(card));
    return true;
  }
  if (req.method !== 'POST') {
    send(res, 404, { error: 'not found' });
    return true;
  }
  if (!allowStateChange(req, res)) return true;
  const body = await readJson(req);
  try {
    if (action === 'start') {
      repair.start(id);
      send(res, 200, { ok: true });
    } else if (action === 'stop') {
      repair.stop(id);
      send(res, 200, { ok: true });
    } else if (action === 'approve') {
      // Drafted on an older install (another change landed since): re-check it on this one first.
      if (card.status === 'ready' && repair.recheck) {
        const r = await repair.recheck(id);
        if (!r.same) {
          send(res, 202, { ok: false, rechecking: true });
          return true;
        }
      }
      const { commit } = await applyChange({ installDir: repair.installDir, card, approvedHash: body.hash });
      repair.record(id, { status: 'applied', commit, appliedAt: new Date().toISOString() });
      app.ledger.append('repair.applied', { card: id, commit });
      send(res, 200, { ok: true, commit, restart: true });
      app.requestRestart();
    } else if (action === 'reject') {
      if (!['waiting', 'ready', 'refused'].includes(card.status)) throw Object.assign(new Error('not waiting for a decision'), { refused: true });
      repair.record(id, { status: 'rejected' });
      app.ledger.append('repair.rejected', { card: id });
      send(res, 200, { ok: true });
    } else {
      if (card.status !== 'applied') throw Object.assign(new Error('only an applied change can be reverted'), { refused: true });
      const { commit } = await revertChange({ installDir: repair.installDir, commit: card.commit });
      repair.record(id, { status: 'reverted', revertCommit: commit });
      app.ledger.append('repair.reverted', { card: id, commit });
      send(res, 200, { ok: true, commit, restart: true });
      app.requestRestart();
    }
  } catch (e) {
    if (!e.refused) throw e;
    send(res, 409, { error: say('repair.refused', { reason: e.message }) });
  }
  return true;
}
