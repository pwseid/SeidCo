#!/bin/bash
# Double-click to encrypt and upload everything in the media/ folder next to this file to Cloudflare R2.
# The first run asks for your R2 Access Key ID and Secret (hidden) and keeps them in your Keychain.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then echo "Node.js is needed: https://nodejs.org (LTS)"; read -r -p "Press Return to close."; exit 1; fi
node media-upload.mjs "$@"
echo
read -r -p "Press Return to close."
