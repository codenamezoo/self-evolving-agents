# self-evolving-agents

[한국어](README.ko.md)

*Its folders, shortcut and settings use the short name `release6`.*

A personal assistant that runs on your own computer. It keeps what it learns in one personal folder,
and it can change its own code — but a change is applied only after its tests pass and you approve it.

The story behind this project: [Stumbling Into RSI](https://wslee-portfolio.web.app/blog/2026-10-20-stumbling-into-rsi-part-1), an 18-part blog
series. In a hurry? Read [the conclusion](https://wslee-portfolio.web.app/blog/2026-12-24-stumbling-into-rsi-part-18).

- **Your computer, your folder.** One small Node.js program, a window in your browser at `127.0.0.1`, and one
  personal folder that holds everything about you (settings, schedule, notes, keys, records).
  Moving the folder moves the assistant; deleting it makes it forget. (Changes you approved to the app
  itself stay in the app folder, with the first words of what you asked for.)
- **Your model.** It uses the model you choose: a local server that speaks the OpenAI API (Ollama,
  LM Studio, llama.cpp, vLLM, ...), Gemini, or Anthropic, with your own key. There is no default and no
  account of ours in between.
- **It changes itself, with you.** Ask for a change to the assistant itself ("make the reminder say
  the place too"). A drafting agent edits a throw-away copy, the gate runs every test, and you see the
  change in the **Changes** view and approve it. If the new version does not start, or does not do what
  was asked, it is undone.
- **You can see it work.** The **Talk** view shows a round table: the chief and every module, who says
  what it holds, the plan, and the module at work. Each request shows its minutes (kept until the app
  restarts). A module the assistant builds for itself takes a seat.

Status: first public version. Expect rough edges.

## Install

### With your AI agent (easiest)

If you use an AI agent that can run commands on your computer (Claude Code, Codex, Gemini CLI or
similar), give it this:

> Install release6 on this computer by following
> https://github.com/codenamezoo/self-evolving-agents/blob/main/INSTALL_WITH_AI.md — ask me before installing anything else,
> and let me enter my API key myself in the app's Settings.

[INSTALL_WITH_AI.md](INSTALL_WITH_AI.md) tells it what to check, what to ask you, what never to do (handle
your keys, add anything that starts with the computer, turn on self-apply) and how to confirm the app
answers.

### By hand

You need **Node.js 24 or newer** and **git**.

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/codenamezoo/self-evolving-agents/main/install.ps1 | iex
```

macOS / Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/codenamezoo/self-evolving-agents/main/install.sh | sh
```

The installer checks Node.js and git (on Windows a downloaded copy can install them with winget:
`powershell -ExecutionPolicy Bypass -File install.ps1 -InstallPrereqs`), puts the app in one folder, adds one Start menu shortcut on Windows,
and starts the app. Your browser opens. It never adds anything that starts with your computer.

| | Windows | macOS / Linux |
|---|---|---|
| App | `%LOCALAPPDATA%\release6\app` | `~/.local/share/release6/app` |
| Personal folder | `%USERPROFILE%\release6-home` | `~/release6-home` |

Start it later from the Start menu, or with `node <app>/src/main.js --open`. Stop it by closing its
console window (or Ctrl+C there); closing the browser tab does not stop it. Reminders and the morning
brief come only while it runs.

To update, run the installer again. Once you have approved changes of your own, it cannot merge a new
version yet and leaves your copy as it is (see [SECURITY.md](SECURITY.md)).

The window opens with its key: the shortcut and `--open` carry it, and so does the address the app
prints when it starts. An address typed by hand without the key shows how to open it, nothing else.

Windows is the tested system. On Linux the install steps, the start and the test suite were run once in a
container that had only Node.js 22 (the installer itself asks for 24), not in daily use. macOS takes the same steps and has not been tried.

Measured in a clean Windows Sandbox with Node.js and git present: installed in 5 seconds, window up
in 6, first answer from a local 20B model 10 seconds later.

## First run

Open **Settings** and pick:

1. **Language** — English or 한국어.
2. **Model provider** and **model name**:
   - `openai` — any server that speaks the OpenAI API. The base address defaults to Ollama on this
     computer (`http://127.0.0.1:11434/v1`). A key is optional. For OpenAI itself or another service on
     the internet, put its address in **Model server** (`https://api.openai.com/v1`) before the key.
   - `gemini` or `anthropic` — enter your API key in Settings. It is stored in your personal folder
     (`secrets/<provider>.key`) and sent only to that provider. You can also set it in the environment
     (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`); one set there is used before the one
     in Settings.
3. Optionally a **stand-in** model: it steps in only when the main one fails, finishes that job, and
   the answer says so.

Then ask something in **Talk**. The rest is under **More settings**, also the settings of a module the
assistant built for itself.

Token limits (Settings) cap model use: the day (2,000,000), one request (300,000), one change
(500,000), and work you did not ask for (500,000, off by default). Re-read cache counts at a tenth.
A change to the app waits for you to press **Start drafting**, and you can stop it while it drafts.

## What it does

| Part | What it does |
|---|---|
| Chief | Plans each request, checks the plan, runs the steps, writes the answer. |
| Secretary | Schedule and reminders in your words ("next Tuesday 3 pm"); dates are worked out by a calculator in code. Optional morning brief. Its lines can also go to your Telegram. |
| Memory | Records (what happened, when), knowledge (what is true now, as Markdown), and cards (notes on one document). One writer. |
| Research | Reads web pages you name and, with a search provider, searches. Only public addresses; what a search finds is cited, page by page. HTML and plain text, the first part of a long page. |
| Changes | Self-repair: drafts, tests and applies changes to the assistant itself, with your approval. |
| Window | The browser window: Talk, Changes, Settings. |

If it does not know something or could not do it, it says so.

Web search works out of the box with **Free**: sources that need no key and no sign-up (Mwmbl, a
small open index, then Wikipedia, then news headlines from Bing's public news feed). A question about
news, new products or prices asks the news feed first. In our measurement 19 of 20 questions in
Korean and English got three or more results, but they are a usable floor, not a big search engine.
Your search words go to these sources as soon as you ask something that needs the web; choose no
search provider in Settings to turn that off. When a search finds nothing, the answer says so and may add what the model itself knows, marked as
unchecked.

**New chat** (next to Send) starts a fresh conversation; otherwise each request sees your last few
turns of the last hour.

With a key of your own, pick another service in Settings and paste the key: Daum (Kakao), Tavily, Exa,
Brave, You.com or LangSearch. If that key is missing or the service refuses, the search goes to Free
and the answer says so. Each service's terms apply to you as the key holder. Reading a page you give
it needs no search at all.

### On your phone

The morning brief, reminders and news about changes appear in the window. To get them on your phone
too, make a Telegram bot (talk to @BotFather), send it one message, look up your chat id (open
`https://api.telegram.org/bot<token>/getUpdates` in your browser: it is the number after `"chat":{"id":`),
and fill in Settings: turn on
*Also send to Telegram*, paste the bot token and your chat id, and press *Send a test*. It only
sends; it does not read replies.

## Changes (self-repair)

1. You ask for a change to the assistant, or — if you turn on **Notice problems by itself** (More settings) —
   it sees the same crash three times in seven days and proposes one.
2. A drafting agent (**Change drafter** in More settings; the built-in one uses your model) edits a copy of
   the app.
3. The gate checks: something changed; protected files (the gate itself, the approval and restart
   path, the privacy check) are untouched; every changed path is inside the app; no test fails and no
   fewer tests pass than before; the change is short enough to show in full and has no characters you
   could not see; the privacy check passes.
4. You read the change in **Changes** and approve it. Approval is bound to the exact change (a hash);
   a different change needs a new approval.
5. It is committed to the app's own git history, and the app restarts. If it does not come up, the
   supervisor reverts it once and starts the app again without it; the app then tells you.
6. Then the change's own check runs once. With the change, the drafter states one request and what the
   app must then do (the answer has or lacks a text, it asks first, the plan uses a capability) — or says
   why no request can show it, and then there is no such check. The
   app runs that request on a throw-away copy of your folder — your data and phone are not touched —
   and if the change does not show, it is reverted and you are told.

How often this works depends on the model. In the last test rounds a large hosted model carried out 13 of
16 requests; two of the other three were taken back by step 6, and one went in but did not work. A local
20B model carried out none of three: use one for talking, not for changing the app.

Every applied change can be undone: press **Revert** on it in **Changes**, or use git in the app folder.

## Extending

Everything is declared, so adding is adding one file or folder:

- **A model provider** — a file in `<personal folder>/providers/` exporting `provider`
  (`{ name, label, needsKey, defaultModel, defaultBaseUrl, create }`, see `src/core/model/providers.js`).
- **A search provider** — a file in `<personal folder>/search_providers/` exporting `provider`
  (the built-in ones in `src/core/search/providers.js` show the shape).
- **A drafting agent** — a file in `<personal folder>/bodies/` exporting `body` (see `src/repair/bodies/`).
- **A module** — a folder in `src/modules/<name>/` (see [CODING.md](CODING.md)).

Files in your personal folder stay on your machine and are never part of the repository. They are read
when the app starts; make the folder if it is not there.

## Privacy and security

- Nothing leaves your computer except calls to the model you chose and to the search provider (Free until you
  choose another), pages
  the assistant reads for you, and — only if you turn it on — its lines to your Telegram.
- The window listens on `127.0.0.1` only, refuses requests from other sites, and needs its key (made
  once in your personal folder) for everything but showing its empty page.
- See [SECURITY.md](SECURITY.md) for what is protected, what is not, and how to report a problem.

## Uninstall

Delete the app folder and, on Windows, the Start menu shortcut `release6`. Delete the personal
folder only if you want the assistant to forget everything.

## Development

```
npm test          # all tests (fake model, no network)
node tools/privacy_gate.js --repo --no-private   # privacy check over the repository
npm start         # start under the supervisor
node tools/mutate.js test/mutants.js   # mutants: the checks must catch broken code
```

`git config core.hooksPath .githooks` runs the privacy check on every commit; it then also wants your own
list of private words, and says where to put it.

Rules for changing the code: [CODING.md](CODING.md). Design decisions: [DECISIONS.md](DECISIONS.md).

## License

MIT — see [LICENSE](LICENSE).
