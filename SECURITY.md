# Security

[README](README.md) · [Design decisions](DECISIONS.md)

This assistant runs on your computer with your rights, holds your keys and personal records, and can
change its own code. This page says what protects you, and what does not yet.

## Reporting a problem

Please report security problems privately through the repository's **Security → Report a
vulnerability** page, not in a public issue.

## What is protected

**The window**
- It listens on `127.0.0.1` only.
- Every API call needs the window's key, except three that give nothing away: is the app up, the
  window's own words, and a second start asking whether this folder's app is already running (the app
  proves it holds the key without the key being sent). The key is a random value made once in `<personal folder>/secrets/`.
  The start address carries it once; the page keeps it for that browser tab, takes it out of the
  address, and sends it in the `x-release6-token` header, as scripts do. It is not a cookie: a browser
  sends cookies to every port of `127.0.0.1`, so another program could collect them.
- It refuses requests whose `Host` is not this machine (DNS rebinding).
- Requests that change anything must be JSON and same-origin. Cross-site forms, `no-cors` requests
  and `Origin: null` are refused.
- It sends no CORS headers, and its content security policy is strict (`frame-ancestors 'none'`).
- The page is built with `textContent`, never `innerHTML`.

**Keys**
- Keys are stored in `<personal folder>/secrets/`. Model and search keys are sent only to the address
  set for that provider; a redirect to another address is refused.
- The window never shows them again. The app does not write them to records or logs or put them in
  prompts. Your other settings, including a Telegram chat id, are part of what the model is told.
- Environment variables that look like keys (by name) are removed for every process the self-repair
  path starts.

**Pages the assistant reads** (`src/core/net.js`)
- Only http(s) to public addresses.
- The address is checked twice: when the name is looked up, and again at connect time, so a name
  cannot turn private between the check and the connection.
- Every redirect is checked.
- The body is capped, and each fetch, body included, has a time limit.
- When one request both reads a page and keeps a note or a memory page from it, what is kept is marked
  as coming from the web: it is never treated as your standing instruction, and it cannot replace a
  page you wrote. Cards kept from documents carry no such mark; they are never standing instructions. If you ask in a later message to
  keep something from an answer, it is kept as yours, without the mark: look at it first.

**Self-repair**
- A change is drafted in a throw-away copy.
- The gate never runs the copy's own git. It makes its own clean clone of the app and copies the
  drafted files into it, never `.git` and never links. The file list, the patch, the tests and the
  privacy check all come from that one tree, so what was checked is what gets applied.
- Protected files (*anchors*) cannot be changed: the gate, approval, apply, revert, the supervisor, the
  privacy check,
  `.gitattributes`, `.gitignore`, and the tests of these, of the window's key and of web access.
- The whole test suite must pass, and no fewer tests may pass than before.
- A patch too long to show in full cannot be approved. Nor can a binary file, or a patch with
  characters you could not see (control, direction-changing, blanks other than space and tab).
- You approve the exact patch. The approval is bound to its hash, and applying checks the hash, the
  base commit, a clean install, and that what went in is exactly the approved patch. Applying and undoing
  are all or nothing.
- If the newest approved change keeps the app from starting, or crashes it in the first seconds, the
  supervisor takes that change back. If the change hangs the start, that happens after two minutes; the
  console says so. Stopping the app before then keeps the change.
- A change request is your own words. Text the assistant read from a web page cannot become one.
  With *Notice problems by itself* on (it is off by default), the app also writes requests from its own
  error messages; nothing is drafted until you press start.
- A drafted change may suggest an ordinary setting. It may not suggest model or search addresses, the
  port, or self-repair settings.

**Privacy of the code itself.** A privacy check runs inside the self-repair gate, and on every commit
of a checkout that has turned the hooks on (see [CODING.md](CODING.md)).

## Known limits

These are not fixed yet. Decide with them in mind.

1. **Drafted code runs before you approve it.**
   - While drafting, and in the gate, the tests the drafting agent wrote run on your computer as you.
   - Keys are removed from their environment, but they can read and write your files, including the
     personal folder and the keys in it, and use the network.
   - There is no sandbox or container yet. The `isolation` slot is declared but not built.
   - What limits this today:
     - Nothing is drafted until you press start on a card.
     - The built-in drafting agent uses only the model you chose, through file actions that code checks.
   - **Use self-repair only with a model you trust.** A model can be wrong as well as hostile.

2. **The anchors guard against accidents, not against hostile code you approve.**
   - An approved change becomes part of the app and can do anything the app can.
   - The real safeguard is you reading the patch before you approve it. Look at changed tests too: the
     gate counts passing tests, so a test rewritten to check less still counts.
   - One setting, `repair.self_apply`, lets checked changes in without you. It is off, the window does
     not offer it, and a drafted change may not suggest it. Leave it off.

3. **The window's key is a file you own.**
   - Other accounts on the same computer cannot use the window without it. Programs running as you can
     read the key file, and so can an administrator.
   - Keep the app and the personal folder inside your user folder (the default). On Windows a folder
     elsewhere, for example on a second drive, can often be read and changed by other accounts; the
     app cannot prevent that.
   - On macOS and Linux, opening the browser shows the address with the key in the process list for a
     moment. If you share the computer, start without `--open` and paste the address.
   - Anyone who sees the start address (for example in a terminal you share) sees the key. Delete
     `secrets/window.token` and restart to make a new one.
   - An open tab keeps asking the same port. If you stop the app on a computer you share, close the tab
     too: another account's program could take the port and be given the key.

4. **Updates and approved changes.**
   - An install that has approved changes of its own cannot fast-forward to a new upstream version.
   - Merging a new version with your local changes is not built yet.

5. **Telegram sees what it carries.** With *Also send to Telegram* on, every line the assistant says to
   you (brief, reminders, change news) passes through Telegram's servers. It is off by default.

6. **What you configure is trusted.** That covers model and search addresses, personal providers,
   bodies and search providers (files in your personal folder that run as code), and pages you ask it
   to read.

7. **Pages can mislead the model.** To answer a question it searches the web and reads pages you did
   not choose. Their text goes to the model and can steer that answer, and the model can choose another
   page to open, whose address could carry something it knows about you. Marking (above) limits what
   stays afterwards; it does not stop this. Pages cannot approve changes or start a change request.
