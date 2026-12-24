#!/bin/sh
# Install release6 on macOS or Linux.
#
#   curl -fsSL https://raw.githubusercontent.com/codenamezoo/self-evolving-agents/main/install.sh | sh
#
# Options (environment): RELEASE6_SOURCE (git url or folder), RELEASE6_DIR (install folder),
# RELEASE6_NO_START=1 (do not start it now).
#
# What it does: checks Node.js 24+ and git, clones the app into one folder and starts it (your browser
# opens). It never adds anything that starts with the computer. Your personal folder (settings,
# records, keys) is created by the app at ~/release6-home.
# To remove: delete the app folder and (only if you want) the personal folder.
set -eu

# Everything runs from main at the end, so a download cut off halfway runs nothing.
main() {

SOURCE="${RELEASE6_SOURCE:-https://github.com/codenamezoo/self-evolving-agents.git}"
DIR="${RELEASE6_DIR:-$HOME/.local/share/release6/app}"

say() { printf '[release6] %s\n' "$1"; }

if ! command -v node >/dev/null 2>&1; then
  say 'Node.js is missing (the app runs on Node.js 24 or newer): https://nodejs.org/en/download'
  exit 1
fi
MAJOR=$(node --version | sed 's/^v//; s/\..*//')
if [ "$MAJOR" -lt 24 ]; then
  say "Node.js $(node --version) is too old; version 24 or newer is needed: https://nodejs.org/en/download"
  exit 1
fi
if ! command -v git >/dev/null 2>&1; then
  say 'git is missing (the app keeps its own code in git so every change can be undone): https://git-scm.com/downloads'
  exit 1
fi

if [ -d "$DIR/.git" ]; then
  say "already installed in $DIR - updating"
  git -C "$DIR" pull --ff-only || say 'could not update: this copy has its own changes (approved repairs). It still works as it is.'
elif [ -d "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
  say "$DIR exists and is not an install of this app; choose another folder with RELEASE6_DIR"
  exit 1
else
  mkdir -p "$(dirname "$DIR")"
  say "getting the app from $SOURCE"
  git clone --quiet "$SOURCE" "$DIR"
fi

say "installed in $DIR"
if [ "${RELEASE6_NO_START:-}" = "1" ]; then
  say "start it with:  node \"$DIR/src/main.js\" --open"
else
  say 'starting - your browser opens; press Ctrl+C here to stop it'
  exec node "$DIR/src/main.js" --open
fi
}

main "$@"
