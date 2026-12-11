#!/bin/bash
# Double-click to tag who's in each wedding photo, then file them into the group folders.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then echo "Node.js is needed: https://nodejs.org (LTS)"; read -r -p "Press Return to close."; exit 1; fi
node tag-photos.mjs "$@"
