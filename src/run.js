// The app itself (started by the supervisor in src/main.js).
import fs from 'node:fs';
import { createApp } from './app.js';
import { ensureHome, resolveHome, savedLanguage, windowToken } from './core/home.js';
import { Exit, loadCatalogs } from './core/exit.js';
import { openBrowser } from './core/open.js';
import { answersAs, markRunning, runningPort } from './core/running.js';
import { ALREADY_OPEN, NOT_THE_CODE } from './main.js';

const home = resolveHome();
ensureHome(home);
const key = windowToken(home);
const words = new Exit({ catalogs: loadCatalogs(), language: () => savedLanguage(home) });
// The address carries the window's key once; the page keeps it for its tab.
const address = (p) => `http://127.0.0.1:${p}/?t=${key}`;
// Started twice (the shortcut pressed again): show the window that is already there. Asked before the app
// is built: building it closes the drafts a stopped app left half-way, and the running one may be drafting.
function alreadyOpen(p) {
  console.log(words.t('app.already_open', { url: address(p) }));
  if (process.env.RELEASE6_OPEN === '1') openBrowser(address(p));
  process.exit(ALREADY_OPEN);
}
const there = await runningPort(home, key);
if (there) alreadyOpen(there);
const app = await createApp({ home }).catch((e) => {
  if (!e.personalFile) throw e;
  console.error(words.t('app.personal_file', { path: e.personalFile, reason: e.message }));
  process.exit(NOT_THE_CODE);
});
// A port the person chose is kept or fails loudly; the default may move to a free port, which is then
// stored so a restart (after an approved change) comes back on the same address.
const wanted = app.settings.get('core.port');
const port = await app.server.listen(wanted).catch(async (e) => {
  if (!['EADDRINUSE', 'EACCES'].includes(e.code)) throw e;
  if (await answersAs(key, wanted)) alreadyOpen(wanted); // both started at the same moment
  if (!app.settings.isSet('core.port')) return app.server.listen(wanted, { fallback: true });
  console.error(app.exit.t('app.port_taken', { wanted, path: app.settings.file }));
  process.exit(NOT_THE_CODE);
});
markRunning(home, port);
if (port !== wanted) {
  app.settings.set('core.port', port);
  console.log(app.exit.t('app.port_moved', { wanted, port }));
}
app.startTicks();
// Changes that just went in are checked once, in a copy of the home (see app.checkEffects).
app.checkEffects().catch((e) => app.ledger.append('repair.effect_error', { reason: String(e.message).slice(0, 300) }));
const url = address(port);
console.log(app.exit.t('app.listening', { url }));
console.log(app.exit.t('app.home', { path: home }));
if (process.env.RELEASE6_OPEN === '1') openBrowser(url);
// Tells the supervisor this code came up (a change that cannot start is reverted by the supervisor).
if (process.env.RELEASE6_BOOT_MARK) fs.writeFileSync(process.env.RELEASE6_BOOT_MARK, JSON.stringify({ port, at: new Date().toISOString() }));
