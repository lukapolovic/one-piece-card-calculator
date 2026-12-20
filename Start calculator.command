#!/bin/bash
# macOS: double-click to start the One Piece card calculator.
# Close this window or press Ctrl+C to stop it.
cd "$(dirname "$0")" || exit 1

# Find Node.js when it comes from nvm, Homebrew or the nodejs.org installer.
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. Install it from https://nodejs.org and try again."
  read -r -p "Press Return to close."
  exit 1
fi
node server.js --open
