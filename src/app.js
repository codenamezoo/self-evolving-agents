// Composition: builds the app from the personal folder and the declarations.
// Modules are plain objects in one process; they never call each other directly (the chief routes).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRegistry, loadDeclarations } from './core/declaration.js';
import { ensureHome, Settings, windowToken } from './core/home.js';
import { Ledger } from './core/ledger.js';
import { Exit, loadCatalogs } from './core/exit.js';
import { createProvider, ModelSlot } from './core/model/slot.js';
import { BUILTIN_PROVIDERS, loadPersonalProviders, buildProviders } from './core/model/providers.js';
import { Queue } from './core/queue.js';

// What the assistant should know about its own app. Labels are the ones the window shows.
export function appFacts({ registry, settings, model }) {
  const lang = settings.get('core.language') || 'en';
  const shown = (v) => (v === '' || v === null || v === undefined ? '(not set)' : String(v));
  const knobs = [...registry.knobs.values()].map((k) => {
    const label = (k.label && (k.label[lang] || k.label.en)) || k.key;
    return `- ${label} (${k.key}): ${shown(settings.get(k.key))}`;
  });
  let used = '';
  try {
    used = `\nTokens counted today: ${model.usedToday().all} (daily limit ${settings.get('core.budget.daily_tokens')}).`;
  } catch {
    used = '';
  }
  return `About this app: its window has three pages — Talk (this chat), Changes (change cards: start a draft, stop, approve, undo) and Settings. When the person asks for a setting to change, change it (core.change_setting) — except the model, search service, budgets, port, language, Telegram and change-drafting settings, which they change on the Settings page (tell them which one). The Telegram bot token is also entered on the Settings page.\nSettings now:\n${knobs.join('\n')}${used}\nWhen a setting already does what the person asks, use it (change it, or say which one on the Settings page) instead of proposing a change to the app.`;
}
import { BUILTIN_SEARCH_PROVIDERS, SearchSlot } from './core/search/slot.js';
import { publicFetch } from './core/net.js';
import { createPush, TELEGRAM_SECRET } from './core/push.js';
import { loadModuleCode, makeContext, ModuleHost } from './core/modules.js';
import { Chief } from './chief/chief.js';
import { createRunner } from './chief/runner.js';
import { localDay, systemOffsetMinutes } from './core/clock.js';
import { createServer } from './web/server.js';
import { createRepair, loadBodies } from './repair/service.js';
import { applyChange, revertChange } from './repair/apply.js';
import { probeEffect } from './repair/effect.js';
import { headOf } from './repair/gate.js';

const SRC = path.dirname(fileURLToPath(import.meta.url));

function readKey(home, env, providerName) {
  if (!providerName) return '';
  const envKey = `${providerName.toUpperCase()}_API_KEY`;
  // Printable characters only: a line break or a byte-order mark inside a key file made the call fail
  // with an error that quoted the key.
  const clean = (k) => String(k).replace(/[^\x21-\x7e]/g, '');
  if (env[envKey]) return clean(env[envKey]);
  const f = path.join(home, 'secrets', `${providerName}.key`);
  return fs.existsSync(f) ? clean(fs.readFileSync(f, 'utf8')) : '';
}

// Options for tests: fake (FakeModel), fakeFallback (FakeModel for the stand-in), fakeSearch (FakeSearch), fetchImpl (stand-in fetch),
// lookup (stand-in name lookup), runner (replaces the chief's runner), now (clock),
// installDir (the git repository self-repair changes; default: this install), bodies (extra drafting bodies).
export async function createApp({ home, env = process.env, test = false, fake, fakeFallback, fakeSearch, fetchImpl, lookup, runner, now, installDir = path.dirname(SRC), bodies: extraBodies } = {}) {
  ensureHome(home);
  const providers = buildProviders([
    ...BUILTIN_PROVIDERS,
    ...(await loadPersonalProviders(path.join(home, 'providers'), BUILTIN_PROVIDERS)),
  ]);
  const searchProviders = buildProviders([
    ...BUILTIN_SEARCH_PROVIDERS,
    ...(await loadPersonalProviders(path.join(home, 'search_providers'), BUILTIN_SEARCH_PROVIDERS)),
  ]);
  const bodies = await loadBodies(path.join(SRC, 'repair', 'bodies'), path.join(home, 'bodies'));
  for (const [name, b] of extraBodies || []) bodies.set(name, b);
  const registry = buildRegistry(await loadDeclarations(path.join(SRC, 'modules')), {
    'model.providers': ['', ...providers.keys()],
    'search.providers': ['', ...searchProviders.keys()],
    'repair.bodies': [...bodies.keys()],
  });
  const settings = new Settings(home, registry.knobs);
  const ledger = new Ledger(path.join(home, 'ledger'));
  const exit = new Exit({ catalogs: loadCatalogs(), language: () => settings.get('core.language'), test });
  // The main model and its stand-in are the same kind of choice; the stand-in is unset by default.
  const modelPath = (prefix) => {
    const providerName = settings.get(`${prefix}.provider`);
    return createProvider({
      providers,
      provider: providerName,
      name: settings.get(`${prefix}.name`),
      baseUrl: settings.get(`${prefix}.base_url`),
      key: readKey(home, env, providerName),
      fake: prefix === 'core.model.fallback' && fakeFallback ? fakeFallback : fake,
    });
  };
  const model = new ModelSlot({
    provider: () => modelPath('core.model'),
    fallback: () => (settings.get('core.model.fallback.provider') ? modelPath('core.model.fallback') : null),
    ledger,
    limits: () => ({
      daily: settings.get('core.budget.daily_tokens'),
      background: settings.get('core.budget.background_daily_tokens'),
      job: settings.get('core.budget.job_tokens'),
    }),
  });
  const search = new SearchSlot({
    providers: searchProviders,
    choice: () => {
      const provider = settings.get('core.search.provider');
      return { provider, baseUrl: settings.get('core.search.base_url'), key: readKey(home, env, provider) };
    },
    ledger,
    fakeSearch,
    fetchImpl: fetchImpl || globalThis.fetch,
    language: () => settings.get('core.language'),
  });
  // Modules reach public addresses only (core net.js). The search provider is the user's own
  // choice and may be a server on this machine, so it keeps the plain fetch.
  // Modules' door: pinned connections unless a test gives its own stand-in fetch.
  const moduleFetch = publicFetch({ ...(fetchImpl ? { fetchImpl } : {}), ...(lookup ? { lookup } : {}) });
  const queue = new Queue();
  const chief = new Chief({
    exit,
    ledger,
    queue,
    now,
    runner,
  });
  // Every line said to the user may also go to their phone (off unless they turn it on).
  const push = createPush({ settings, token: () => readKey(home, env, TELEGRAM_SECRET), fetchImpl: fetchImpl || globalThis.fetch, ledger });
  chief.onNote = (note) => push.send(note);
  if (settings.setAside) chief.notify({ module: 'core', message: { key: 'app.settings_set_aside', params: { file: settings.setAside } } });
  const repair = createRepair({ home, installDir, bodies, model, settings, ledger, notify: (n) => chief.notify(n), now });
  // Testing switch (repair.self_apply, off unless the person turns it on): a change that passed the
  // gate goes in through the same applyChange as the window's approval, without waiting for a click.
  // A card drafted on an older install is re-checked first; it comes back here when ready again.
  repair.hooks.onReady = async (card) => {
    if (settings.get('repair.self_apply') !== true) return;
    // Nothing goes in by itself without a way to see that it worked: such a card waits for a person.
    if (!card.visible) {
      ledger.append('repair.self_apply_held', { card: card.id, reason: 'no visible check' });
      return;
    }
    try {
      if ((await headOf(installDir)) !== card.base) {
        await repair.recheck(card.id);
        return;
      }
      const { commit } = await applyChange({ installDir, card, approvedHash: card.gate.hash });
      repair.record(card.id, { status: 'applied', commit, appliedAt: new Date().toISOString(), by: 'self_apply' });
      ledger.append('repair.applied', { card: card.id, commit, by: 'self_apply' });
      app.requestRestart();
    } catch (e) {
      ledger.append('repair.self_apply_failed', { card: card.id, error: String(e.message).slice(0, 300) });
    }
  };
  const host = new ModuleHost({
    registry,
    onCrash: (c) => ledger.append('module.crash', c),
    creators: await loadModuleCode(path.join(SRC, 'modules')),
    contextFor: (name) =>
      makeContext({
        name,
        home,
        settings,
        model,
        search,
        ledger,
        notify: (n) => chief.notify(n),
        fetchImpl: moduleFetch,
        now,
        // Only a module that declares the body slot may start changes to the system itself.
        repair: registry.modules.get(name).slots.includes('body') ? repair : undefined,
        // Only the core module changes settings from the chat (its own lock list keeps the doors).
        settingsDoor:
          name === 'core'
            ? {
                knob: (k) => registry.knobs.get(k),
                byLabel: (l) => [...registry.knobs.values()].find((k) => k.label && Object.values(k.label).some((x) => x.trim() === String(l).trim())),
                byPrefix: (given) => {
                  const g = String(given).trim();
                  const fits = [...registry.knobs.values()].filter((k) => g.startsWith(`${k.key}_`) || g.startsWith(`${k.key}.`));
                  return fits.length === 1 ? fits[0] : undefined;
                },
                get: (k) => settings.get(k),
                set: (k, v) => settings.set(k, v),
              }
            : undefined,
      }),
  });
  chief.host = host;
  if (!runner) {
    chief.runner = createRunner({
      model,
      host,
      ledger,
      language: () => settings.get('core.language'),
      today: () => localDay(now ? now() : new Date(), systemOffsetMinutes()),
      clock: () => {
        const at = now ? now() : new Date();
        const off = systemOffsetMinutes();
        const t = new Date(at.getTime() + off * 60000);
        const hm = `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
        return `${localDay(at, off)} (${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][t.getUTCDay()]}) ${hm}`;
      },
      say: (msg) => exit.message(msg).text,
      facts: () => appFacts({ registry, settings, model }),
    });
  }
  const app = { home, registry, settings, ledger, exit, model, search, queue, providers, searchProviders, host, chief, repair, bodies, push, windowToken: windowToken(home) };
  // After an approved change: the supervisor (src/main.js) restarts the app on exit code 75.
  // Without the supervisor (tests, a bare run) the change waits for the next start.
  // A restart takes no new request and waits (up to 3 minutes) for the running ones to finish, so a
  // request sent while a change goes in is answered or refused in words, never lost (D-966: one was).
  app.requestRestart = ({ waitMs = 180000, exit = (c) => process.exit(c) } = {}) => {
    chief.closing = true;
    if (!process.env.RELEASE6_CHILD && !app.restartExit) {
      ledger.append('repair.restart_needed', {});
      return Promise.resolve();
    }
    const doExit = app.restartExit || exit;
    const t0 = Date.now();
    return new Promise((resolve) => {
      const tick = () => {
        if (chief.busy() && Date.now() - t0 < waitMs) return setTimeout(tick, 250);
        ledger.append('app.restarting', { waitedMs: Date.now() - t0, cut: chief.busy() });
        setTimeout(() => {
          doExit(75);
          resolve();
        }, 300);
      };
      tick();
    });
  };
  // After a restart: each applied change with a visible check is tried once, in a copy of the home
  // (the original's effect check, D-920; effect.js). Seen -> kept. Not seen -> reverted and restarted.
  // The check could not run (model down) -> kept and said so; it is not the change's fault.
  // The person is told each time. Oldest first; after a revert the rest wait for the next start.
  app.checkEffects = async ({ probe = probeEffect } = {}) => {
    const tell = (key, card, params) => {
      try {
        chief.notify({ module: 'repair', message: { key, params: { title: card.title, ...params } } });
      } catch {
        // the card holds the result
      }
    };
    await repair.settleUndone();
    for (const card of repair.list().reverse()) {
      if (card.status !== 'applied' || card.effect || !card.visible || !card.visible.request) continue;
      let r;
      try {
        r = await probe({ home, spec: card.visible, createApp, env });
      } catch (e) {
        r = { ok: null, seen: `the check could not run: ${String(e.message).slice(0, 200)}`, usage: [] };
      }
      // What the check spent counts against the day, as background work.
      for (const u of r.usage || []) {
        const { id: _id, ts: _ts, kind: _kind, ...rest } = u;
        ledger.append('model.usage', { ...rest, origin: 'background', scope: 'effect' });
      }
      const effect = { ok: r.ok, seen: String(r.seen).slice(0, 300), at: new Date().toISOString() };
      ledger.append('repair.effect', { card: card.id, ok: r.ok });
      if (r.ok !== false) {
        repair.record(card.id, { effect });
        tell(r.ok ? 'repair.note_effect_ok' : 'repair.note_effect_unmeasured', card, { seen: effect.seen });
        continue;
      }
      try {
        const { commit } = await revertChange({ installDir, commit: card.commit });
        repair.record(card.id, { status: 'reverted', revertCommit: commit, effect });
        ledger.append('repair.reverted', { card: card.id, commit, by: 'effect_check' });
        tell('repair.note_effect_failed', card, { seen: effect.seen });
        app.requestRestart();
        return;
      } catch (e) {
        repair.record(card.id, { effect, error: `could not undo: ${String(e.message).slice(0, 300)}` });
        tell('repair.note_effect_undo_failed', card, { seen: effect.seen });
      }
    }
  };
  // Ticks (reminders, background work) run only when started — tests stay deterministic.
  app.startTicks = (everyMs = 60000) => {
    const timer = setInterval(() => {
      const at = now ? now() : new Date();
      host.tick(at);
      try {
        repair.notice(at);
      } catch (e) {
        ledger.append('repair.notice_error', { reason: String(e.message).slice(0, 300) });
      }
    }, everyMs);
    timer.unref();
    return () => clearInterval(timer);
  };
  app.server = createServer(app);
  return app;
}
