#!/bin/bash
# Double-click to start the One Piece card calculator. Close this window or press Ctrl+C to stop it.
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -1)/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null; then
  echo "Node.js was not found. Install it from https://nodejs.org and try again."
  read -r -p "Press Return to close."
  exit 1
fi
node server.js --open
