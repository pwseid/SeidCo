#!/bin/bash
# Double-click to see how often each card's link has been opened, and to switch a link off or back on.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then echo "Node.js is needed: https://nodejs.org (LTS)"; read -r -p "Press Return to close."; exit 1; fi
node link-visits.mjs "$@"
echo
read -r -p "Press Return to close."
