# Coding rules

Read this before changing anything. These rules hold for people and for coding agents.

## Shape

- Node 24, plain JavaScript (ES modules). No build step. No dependencies unless a module spec says so.
- One app process (under a small supervisor, `src/main.js`). Modules live in `src/modules/<name>/` and declare themselves in `module.js`
  (`export const declaration`). Adding a module = adding one folder. Nothing else lists modules.
- Modules never call each other. The chief routes requests between them.
- Same fact in one place. If you need a value twice, point to where it lives.

## Module contract (src/core/modules.js)

- A module folder: `module.js` (declaration), `index.js` (`export function create(ctx)` returning
  `{ async run(capability, input, job), tick?(now, job), brief?(text, job) }`; `brief` says, before the
  plan and without a model, what the module holds on this request), `i18n/en.json` + `i18n/ko.json`
  (every key starts with `<name>.`; keys meant for the window start with `<name>.ui.`), tests in
  `test/<name>*.test.js`.
- Each capability declares `input` and `output` as schema specs (`src/core/schema.js`). The host checks
  both on every call. Unknown fields are errors — declare everything you return.
- `run` returns the result envelope `RESULT`: `status` (`done` | `partial` | `failed` | `needs_input`),
  `output`, `evidence` (where each fact came from), `gaps` (what is missing — required for `partial`),
  `say` / `error` as messages (`{ key, params }` or model text `{ text, lang }`), `question` as
  `{ message, choices?: [{ value, message }] }`.
- `evidence[].kind` is one of `web`, `record`, `knowledge`, `card`, `schedule`, `file`, `note`
  (`src/core/modules.js`). A result that breaks the envelope or the declared `output` fails the step.
- Test a new capability through the host as well as directly: `startApp` in `test/scenario_harness.js`
  (or `ModuleHost.call`) runs the same checks as the app, with results that have something in them.
- A module touches only what `ctx` gives it: `ctx.dataDir` (its own folder — the only place it writes),
  `ctx.setting(key)` (its own knobs; every declared knob gets a
  field on the Settings page), `ctx.model.generate(args, job)`, `ctx.search.query(text, opts, job)`,
  `ctx.fetch`, `ctx.ledger` (its own kinds), `ctx.notify(message)`, `ctx.now()`.
- `ctx.fetch` reaches public addresses only (`src/core/net.js`): names are resolved and checked, every
  redirect hop is checked, the body is capped. A refusal throws an error with `refused: true`.
- Modules never import each other, `src/chief` or `src/web` (`test/guards.test.js`). If a module needs
  something another module has, it returns what it has and says what is missing; the chief routes.
- Code decides what code can decide (dates, counts, matching). The model is for language work only,
  and its output is checked before it is used.

## Words

- Code, comments, prompts, logs and records are in English.
- Every word the user sees goes through the exit door (`src/core/exit.js`) with a key in
  **both** languages: `src/core/i18n/` for the core, `src/modules/<name>/i18n/` for a module (setting
  labels are in `module.js`). Never write user-facing text anywhere else.
- If something is not known or not done, say so. Never fill a gap with a guess.

## Privacy

- No personal data in the repository: no real names, emails, addresses, ids, keys, paths
  of a real machine, or real requests. Test data and examples are invented.
- Build absolute paths at runtime (`os.homedir()`, `os.tmpdir()`, `path.join`). Never type one.
- The privacy gate runs inside the self-repair gate, and on every commit once you turn the hooks on
  (`git config core.hooksPath .githooks`). Do not weaken it, skip it, or work around it.
  If it blocks something you need, stop and report.

## Tests

- `node --test` must pass. Every exported function has a test.
- Tests use the fake model (`src/core/model/fake.js`); no network, no real keys.
- Strings that would trip the privacy gate (keys, ids, emails) are assembled at runtime in tests.
- Gates and safety checks get mutants in `test/mutants.js` (`node tools/mutate.js test/mutants.js`).

## Money

- Every model call goes through the model slot (`src/core/model/slot.js`) with an `origin`
  (`user` or `background`). It counts tokens and refuses calls over the daily budget.
- Work the user did not ask for is off by default.

## Done means

- Tests pass, the gate is clean (`node tools/privacy_gate.js --repo --no-private`), and the change touches only the files its spec names.
