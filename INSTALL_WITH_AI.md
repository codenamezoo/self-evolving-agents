# Installing self-evolving-agents (short name: release6) — instructions for an AI agent

This file is written for an AI agent (Claude Code, Codex, Gemini CLI or similar) that a person asked to
install release6 on their computer. Follow it step by step, check each result, and talk to the person at
the points marked **Ask**. If you are a person, you can follow it too, or use the one-line installers in
[README.md](README.md#install).

## What "done" looks like

- The app is in one folder and running; its window opens in the person's browser.
- A language and a model are chosen. If the model needs a key, the person entered it **themselves** in
  the window's **Settings**.
- One question got an answer (step 6).
- You told the person: where the app and their personal folder are, how to start and stop it, and how to
  remove it.

## Rules for you

1. **Ask before installing anything else.** Node.js, git and Ollama are the person's choice. Say what you
   would install and with which command, and wait for a yes.
2. **Never handle the person's keys.** Do not ask them to paste an API key or a bot token into this
   conversation, do not put one on a command line, in a file you write or in an environment variable you
   set. The person enters keys in the app's **Settings** window (it stores them in the personal folder,
   `secrets/<provider>.key`, and sends each only to its own service). The window key the app prints
   (`?t=…`) is different: it only opens this app's window on this computer, and you may use it.
3. **Nothing starts with the computer.** Do not add a service, a scheduled task, a login item, a startup
   entry or a cron job. The app runs while its process runs.
4. **Do not change the person's security settings** (firewall, execution policy beyond this one process,
   antivirus) and do not turn on the setting `repair.self_apply`. Changes the app drafts wait for the person to
   approve them; that is the default and should stay so.
5. **Report what failed, as it failed.** If a step does not give the result written here, stop, show the
   person the output, and say what you would try next.

## 1. Look at the computer

- The operating system (Windows, macOS or Linux).
- `node --version` must print `v24` or newer. `git --version` must work.
- Is anything already listening on port **4870** (the default)? If so the app takes a free port by
  itself, remembers it and prints the address it took. If the person wants a fixed port, check that one too:
  the app does not move away from it.

If Node.js 24+ or git is missing: **Ask** the person, then install with the usual tool for the system
(Windows: `winget install --id OpenJS.NodeJS.LTS -e` and `winget install --id Git.Git -e`; macOS: Homebrew
`brew install node git`; Linux: the distribution's packages or nodejs.org). Open a new terminal afterwards
so the new commands are found, and check the versions again.

## 2. Get the app

| | Windows | macOS / Linux |
|---|---|---|
| App folder (default) | `%LOCALAPPDATA%\release6\app` | `~/.local/share/release6/app` |
| Personal folder (default) | `%USERPROFILE%\release6-home` | `~/release6-home` |

The source is the repository's git address, or a local folder that holds a clone of it.

**Windows** — get `install.ps1` from the repository (its raw file, or the copy in a local clone) and run:

```
powershell -ExecutionPolicy Bypass -File install.ps1 -NoStart [-Source <git address or folder>] [-Dir <app folder>] [-PersonalFolder <folder>] [-NoShortcut]
```

`-Source` defaults to the public repository and `-Dir` to the app folder above (its parent folder is
made if missing). The installer does not touch the personal folder; step 3 makes it. Without `-NoShortcut` it
adds one Start-menu shortcut (ask the person whether they want it). `-InstallPrereqs` installs Node.js and
git with winget — only after the person said yes. If the installer notes that the personal folder is outside
the person's user folder, tell them: other accounts on the computer may be able to read it.

**macOS / Linux** — the installer takes the source, the app folder and "do not start" from the
environment:

```
curl -fsSL <repository>/raw/main/install.sh | RELEASE6_NO_START=1 [RELEASE6_SOURCE=<git address or folder>] [RELEASE6_DIR=<app folder>] sh
```

Or do it by hand on any system: `git clone <git address or folder> <app folder>`. Keep the `.git` folder:
the app keeps its own code in git so every change it makes can be undone. There is no build step and
nothing to install with npm.

Windows is the tested system. On Linux the installer, the start and the test suite were run in a
container only; macOS has not been tried. On both, check each result.

## 3. Choose the model and the language — **Ask**

Ask the person which model they want:

- **A key they already have** — Gemini, Anthropic or an OpenAI-compatible service: provider `gemini`,
  `anthropic` or `openai`, and a model name the service has. The person pastes the key in **Settings**
  after the start (step 5).
- **A model on this computer** — [Ollama](https://ollama.com) with a model they choose (for example a
  20B model if the computer has the memory for it): provider `openai` and the model's name. The base
  address defaults to Ollama on this computer (`http://127.0.0.1:11434/v1`; another server goes in
  `core.model.base_url`) and no key is needed. Installing Ollama and pulling a model
  is step-1 territory: ask first.

Write the choice into `<personal folder>/settings.json` before the first start (create the folder if it
does not exist; anything not written keeps its default):

```json
{ "core.language": "en", "core.model.provider": "openai", "core.model.name": "<model>" }
```

- `core.language` is `"en"` or `"ko"`.
- Add `"core.port": <number>` only if the person wants a fixed port. A port they chose (and one the
  app moved to) is kept: if another program has it, the app stops and says so instead of moving.
- The file is read when the app starts. After that, change settings in the window's **Settings**.
- For a service on the internet with provider `openai` (OpenAI itself, or another one), also set
  `"core.model.base_url"` (for OpenAI `https://api.openai.com/v1`). Without it, requests and the key go
  to the Ollama address on this computer.
- Never write a key into this file.

## 4. Start it

```
node "<app folder>/src/main.js" --open
```

Keep the quotes: a folder name may hold spaces.

- For a personal folder other than the default, add `--home <folder>` (the installer's `-PersonalFolder` puts
  it in the shortcut), or set `RELEASE6_HOME` in the same shell before starting
  (PowerShell `$env:RELEASE6_HOME = '<folder>'`, sh `RELEASE6_HOME=<folder> node …`). Starting it again
  later needs the same.
- Run it in its own terminal, or as a background process whose process id you keep (to stop it later).
  In PowerShell: `$p = Start-Process node -ArgumentList '"<app folder>/src/main.js" --open' -PassThru`, then
  `$p.Id`; add `-RedirectStandardOutput <file>` to read the address it prints.
  `main.js` watches a second node process (`src/run.js`, the app itself); stopping `main.js` stops both.
- `--open` opens the window in the browser. Leave it out when there is no browser; the app runs the same.

It prints two lines **in the app's language**: the window address with its key, and the personal folder.
Find the address by its shape, not its words: `http://127.0.0.1:<port>/?t=<key>`. The key is made once
and kept in the personal folder, so the address stays the same after a restart. A new browser tab
needs the address with the key; without it the page shows only how to open the window.

Check: `GET http://127.0.0.1:<port>/api/health` answers `{"ok":true,…}` (no key needed for this one).

## 5. The key, if the model needs one

Tell the person to open the window (the printed address), go to **Settings**, and paste their key for the
model. Wait until they say it is done. Do not read the key back from the personal folder.

## 6. Check that it answers

Either the person types a short question on the **Talk** page (the round table shows who works on it and
the answer appears below), or you check it yourself with the window key:

```
POST http://127.0.0.1:<port>/api/requests
  headers: content-type: application/json, x-release6-token: <key>
  body:    {"text": "What can you do?"}
→ 202 {"id": "<job>", "status": "queued", …}

GET  http://127.0.0.1:<port>/api/requests/<job>     (same token header; repeat every few seconds)
→ status "done" with the answer in answer.text, "failed" with the reason in error.text, or "needs_input"
  with a question for the person in question.text
```

A local model can take a minute for the first answer. If the reply says the model has no key or did not
answer, the reason is in the message: fix the setting in **Settings** and ask again.

## 7. Tell the person

- Where the app folder and the personal folder are, and that the personal folder holds everything that
  is theirs (settings, records, keys, memory).
- How to start it again: the Start-menu shortcut on Windows (if added), or
  `node "<app folder>/src/main.js" --open` (with `--home "<folder>"` if the personal folder is not the default).
- Starting it a second time only opens the window of the one that runs.
- How to stop it: close its terminal or press Ctrl+C there; if you started it in the background, stop
  that process by its id.
- How to remove it: stop it, delete the app folder and, on Windows, the Start-menu shortcut `release6`;
  delete the personal folder only if they want their data gone.
- That changes the app proposes itself wait on the **Changes** page for their approval.

## If something goes wrong

| What you see | What to do |
|---|---|
| `node` too old or missing | Step 1: ask, install Node.js 24+, open a new terminal. |
| Installer stops: the folder exists and is not an install | Choose another folder (`-Dir` / `RELEASE6_DIR`) or ask the person about the existing one. |
| Browser shows how to open the window | The address had no key: open the address the app printed. |
| `401` from `/api/…` | The `x-release6-token` header is missing or wrong: use the key from the printed address. |
| "No model key yet" | The person enters the key in Settings (step 5). |
| The model did not answer (HTTP 401/403) | The key is wrong or not allowed for that model: the person checks it in Settings. |
| The model did not answer (HTTP 404) | The model name is not one the service has: pick another in Settings. |
| The app stops: the port is used by another program | Choose another `core.port` in `settings.json`, or remove it so the app picks a free one. |
| A notice says the settings file could not be read | It was not valid JSON. The app kept it under another name and started with the defaults: write it again. |
