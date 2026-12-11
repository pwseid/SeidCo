#!/bin/bash
# Double-click to download everything guests have sent through the page into media/guest-uploads/.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then echo "Node.js is needed: https://nodejs.org (LTS)"; read -r -p "Press Return to close."; exit 1; fi
node get-uploads.mjs "$@"
echo
read -r -p "Press Return to close."
