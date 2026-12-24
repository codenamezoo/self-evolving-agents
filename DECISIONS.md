# Design decisions

[한국어](DECISIONS.ko.md)

Why the code is the way it is. Each entry says what was decided and why; where a choice has a known
cost, the cost is written too. Rules for changing code are in [CODING.md](CODING.md).

## Principles — when two collide, the higher one wins

1. **Personal data does not leave.** The repository holds nothing about any real person. Everything
   about the user lives in one personal folder outside the app (moving it moves the assistant; deleting
   it makes it forget). One exception: an approved change is a commit in the app folder, titled with
   the first words of the request.
2. **The system changes itself — its own code included.** That is the point of the project. A change
   is applied only after tests pass and the person approves, and it can always be undone. What it
   cannot change is the approval path, the undo path and the checks on them (the *anchors*).
3. **If it does not know, it says so.** No claim without a source; what was not done is reported as
   not done. A silent substitute is worse than a wrong answer, because nobody notices it.
4. **One command to install, at most one key.** A new computer gets a first answer within ten minutes.
5. **Work nobody asked for is off by default.** When turned on, it runs inside a daily budget.
6. **Do not build what others do well.** Models, search and storage are swappable.
7. **The same fact in one place.** Adding a feature means changing one place.

## Shape

- **One app process, no dependencies.** A small supervisor starts it and undoes a change that cannot
  start. Window, chief and modules run in one process. Fewer moving
  parts to install, nothing to audit in `node_modules`, and the self-repair copy is cheap to make.
- **Everything is declared once.** A module declares its capabilities (with input and output schemas),
  its settings and the slots it uses in `module.js`. The chief, the settings page (a field for every
  setting; the common ones have a fixed place) and the checks all read the same declaration. Adding a module is adding a folder.
- **Modules never call each other.** The chief plans, routes and combines. A module that lacks
  something says what is missing (`gaps`) instead of reaching into another module.
- **Code decides what code can decide.** Dates, counts, matching, schema checks and the gate are code.
  The model does language work, and its output is checked before use.
- **Results carry their evidence.** Every module result has `status`, `evidence` and `gaps`; `partial`
  must say what is missing.
- **A request is read in its conversation.** Each request the person makes carries their last six
  turns of the last hour (their words and what was answered, clipped). The plan, the step inputs and
  the answer see them to understand "that" or "every day"; facts still come only from step results.
  A change request takes only the person's own earlier words, never the answers (which may hold text
  from pages).

## Words and languages

- Everything the assistant says goes through one exit (`src/core/exit.js`) with a key in both English and
  Korean catalogs; a test checks that both have the same keys and placeholders. Changing the language
  takes effect at once, without a restart. The technical lines on a change card, the installers and the
  supervisor's console are English only.
- Everything inside (code, prompts, records) is English, so one prompt serves every user language.

## Models

- **The user picks the model; there is no default.** Three paths ship: OpenAI-compatible (covers local
  servers such as Ollama and LM Studio, and hosted ones), Gemini and Anthropic, with the user's own key.
  More paths are files in the personal folder, declared the same way.
- **No path that sends requests through a person's consumer chat subscription.** Providers' terms
  generally allow third-party apps only through their APIs. A user can still add their own path as a
  personal file; the repository does not ship one.
- **A fallback model, used only when the main one fails.** Once it steps in, it finishes that
  job; the answer, the record and the window say so. A missing key is not a failure: the person is told.
- **Every call goes through one slot** with a daily token budget. Background work has a separate, smaller
  budget. One request and one change card each have their own limit too. A drafter that runs its own
  model (a CLI) asks the slot how much is left, is cut the moment it goes over, and records what it used
  in the same ledger. The check after a change (below) is counted afterwards: it runs even when the day is
  used up. Re-read cache counts at a tenth,
  as it is billed. A drafted change may not suggest the budget settings.
- **A change card waits for the person.** Drafting spends many tokens, and the planner may make a card the
  person did not expect (a request for something the app cannot do yet). So every card, asked for or
  noticed, waits until the person presses Start drafting; a drafting card can be stopped.
- **Local models are not enough for multi-step planning yet.** In our measurements, small local models
  answered single questions well but did not produce valid multi-step plans. The fallback exists for
  simple work and outages, not as the main planner.

## Search

- **Search works without a key; a key makes it better.** The default, Free, asks keyless sources in
  order until it has three results: Mwmbl (a small open index), then Wikipedia in the user's language,
  then news from Bing's public RSS (real article addresses, dated). A question the planner marks
  `recent` (news, new products, prices) asks news first.
- **Not worse than the bare model.** When the steps find nothing, the answer may add what the model
  knows, in its own part marked as unchecked and possibly out of date, never mixed with sourced facts.
  A module's own line for the user (for example, how to start a change card) reaches the answer; ids
  and status codes do not.
  Six keyed services ship as one descriptor each (Daum via Kakao, Tavily, Exa, Brave, You.com,
  LangSearch); more are files in the personal folder.
- **A keyed choice that has no key or fails falls back to Free, and says so** in the answer and the
  record. Free failing is a failure; it does not fall back to anything.
- **Not shipped:** scraping a search engine's pages (DuckDuckGo refused nearly every request from a home
  computer in our measurements, and it is not an API), public SearXNG instances (none answered JSON),
  Naver (no new sign-ups for its developer API; its terms forbid feeding results to AI), Google
  Programmable Search (closed to new customers).
- Wikipedia is asked with a `User-Agent` that names the app, as Wikimedia asks.

## Lines to the phone

- **One exit, send-only: Telegram.** Every line said to the user (brief, reminders, change news)
  goes to the window and, if turned on, to the user's own bot and chat. No reading replies: a
  two-way chat would be a second window with its own login, which is a bigger thing.
- Off by default; the token is a secret, the chat id a setting; the record says sent or why not,
  never the text or the token. A failing exit never stops the line in the window.

## Memory

- Three kinds of record, kept apart because they change differently: **records** (what happened,
  when; one is removed only when the person says to forget it), **knowledge** (what is true now, Markdown, history kept when it changes) and
  **cards** (notes about one document). One writer per place.

## Self-repair

- **A change is drafted in a throw-away copy** of the install (a git clone), never in the running app.
- **A change says how to see it worked, and is checked once it is in.** With a code change the drafter
  gives one request and one of four closed checks (the answer has a text, lacks it, the outcome is
  done / asks first / failed, the plan uses a capability) — or says why none can show it. After the
  restart the app runs that request with the new code on a throw-away copy of the personal folder (no
  change cards, no activity log, nothing to the phone, no self-apply) and compares. Not seen: reverted and
  the person is told. The check could not run (model down): kept and said so. What it spends counts
  as background work. A drafted change without a check never goes in by itself (the testing switch);
  it waits for a person. No model judges the result; the tests the drafter wrote are not the only
  witness any more.
- **Bodies are swappable.** A *body* is the agent that drafts the change. The built-in one drives the
  user's own model through a fixed set of file actions that code checks one by one; others are personal
  files.
- **The gate is code, and it is an anchor.** Something changed; no anchor file changed; every path is
  inside the app; the whole suite passes in the copy and no fewer tests pass than before; the privacy
  check passes; the patch is short enough to show in full and has no
  character a reader could not see. The gate's child processes get a cleaned
  environment (no inherited test, color or app variables — each once made every change fail in
  acceptance testing — and no keys).
- **The gate does not trust the copy's git.** A drafting agent can write anything in its copy,
  including `.git` (a config there can run commands on `git add` or print a different patch). The gate
  clones the install itself, copies only the drafted files into that clone, and takes the file list,
  the patch, the tests and the privacy check from it. Found by a security review before release.
- **A change request is the person's own words.** The planner may restate a request, but the card is
  made from the job's own text, so a page the assistant read cannot ask for a change.
- **Approval is bound to a hash** of the exact change. Applying checks the hash again; anything else needs
  a new approval.
- **Applying is a commit in the install's own git history.** The supervisor restarts the app; if it does
  not come up, the supervisor reverts the last change once — unless the reason is outside the code (the port is taken,
  the app is already running). Every change can be undone with git.
- **Settings before code.** If an existing setting already does what was asked, the body proposes the
  setting instead of a code change.
- **Noticing problems by itself is off by default.** When on, it counts crashes in the record — of a whole
  request or of one step (code, no model): the same crash three times in seven days becomes one change card. Deliberate "I don't know"
  answers and budget stops are not crashes.
- **The request that asked for a change is not asked again.** "Fix this" asked twice would only make
  another card; the change's own check (above) uses a request the drafter wrote for it.
- **Each install is its own repository.** Changes stay local. Sending changes back upstream is not built:
  it is the easiest way for personal data to leak.

- **Anchors guard against accidents, not against hostile code that a person approves.** An applied
  change runs inside the app. The person reading the patch is the real boundary.

Known cost: tests that a body writes run on the host, as the user, during drafting and in the gate —
before approval (keys are removed from their environment). There is no container isolation yet (the `isolation` slot is declared, not built).
See [SECURITY.md](SECURITY.md).

## Privacy

- **Written for publication.** Examples and test data are invented; nothing comes from anyone's real
  records.
- **A privacy gate runs inside the self-repair gate, and on every commit where the hooks are on:** keys, emails, ids, absolute
  paths of a real machine, plus an optional list of private words that each developer keeps on their own
  machine (never in the repository). A planted-canary test checks that it catches what it should.
- **Before publishing, a reviewer who knows nothing about the authors** reads the repository and its
  history and tries to find who wrote it.

## Window and network

- **The window shows the system at work.** The Talk view's round table seats the chief and every module
  that has a capability (one the assistant built for itself too). Each request keeps its minutes: the
  council call, who said what it holds (in characters), the plan (which module does what), each step's
  start and end, a question, the answer. Names and counts only, never content. The window plays the
  minutes back in order, so a step that ended between two looks is still seen.
- The window listens on `127.0.0.1` only, refuses requests whose `Host` is not this machine (DNS
  rebinding), and state-changing requests must be JSON and same-origin (cross-site forms).
- **The window needs its key.** `127.0.0.1` is shared by every program and every account on the
  computer, so every API call except the health check and the page's own words needs a random key made
  once in the personal folder. The start address
  carries it once; the page keeps it for its tab and sends it as a header, as scripts do. Not a cookie:
  a browser sends those to every port of `127.0.0.1`.
- If the default port is taken or reserved (Windows reserves port ranges that change between boots),
  the app moves to a free port and remembers it. A port the user chose, or one already remembered, never
  moves: the app stops and says why.
- **One app per personal folder.** Started again, it opens the window of the one that runs. A settings
  file that cannot be read is kept under another name, and the app starts with the defaults and says so.
- Pages are fetched through one door (`src/core/net.js`): public addresses only, checked at lookup and
  again at connect time (DNS rebinding), every redirect checked, bodies capped.

## Install

- One command per platform. It checks Node.js and git, clones the app into one folder and starts it.
  It never adds anything that starts with the computer (a test scans the installers for that).
- Node.js and git are required rather than bundled: git is what makes every change undoable.

## Tests

- `node --test`, fake model, no network. Contract tests check every module's declaration.
- **Mutants** (`test/mutants.js`) break the gate, anchors, approval, supervisor, privacy check, the port
  fallback and the installers on purpose; the tests must catch every one.
- Scenario tests drive the window's API end to end in both languages.
