#!/usr/bin/env bash
# Build + encrypt the private wedding thank-you page.
#
#   _tools/thanks/build.sh [SOURCE_DIR]
#
# SOURCE_DIR (default: _private/thanks, which is gitignored) must contain:
#   index.src.html        the editable page, with __PAINTING_DATA_URL__ where the painting goes
#   card-web-2400px.jpg   the painting (gets inlined as base64, so it is encrypted too)
#
# Password: taken from $STATICRYPT_PASSWORD, otherwise you are prompted (paste it
# from your password manager). It is never written to disk.
#
# Output: thanks/index.html (encrypted; the only file that gets committed) and the
# auto-unlock share link printed at the end. Salt comes from .staticrypt.json at
# the repo root, so re-encrypting keeps the printed QR link working.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="${1:-$REPO/_private/thanks}"
SRC="$(cd "$SRC" && pwd)"
URL="https://seid.co/thanks/"
OUT_DIR="$REPO/thanks"
STATICRYPT_VERSION="3.5.4"

[ -f "$SRC/index.src.html" ] || { echo "Missing $SRC/index.src.html" >&2; exit 1; }
[ -f "$SRC/card-web-2400px.jpg" ] || { echo "Missing $SRC/card-web-2400px.jpg" >&2; exit 1; }
case "$SRC/" in "$REPO"/_private/*|"$REPO"/_private/) ;; "$REPO"/*)
  echo "Refusing: source folder is inside the repo but not in _private/ (it could get committed)." >&2; exit 1;; esac

if [ -z "${STATICRYPT_PASSWORD:-}" ]; then
  read -rsp "Page password (paste from password manager): " STATICRYPT_PASSWORD; echo
fi
[ ${#STATICRYPT_PASSWORD} -ge 24 ] || { echo "Password looks too short; aborting." >&2; exit 1; }
export STATICRYPT_PASSWORD

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# 1. Inline the painting as a base64 data URL (plaintext only ever lives in $TMP).
node -e '
  const fs = require("fs");
  const [src, img, out] = process.argv.slice(1);
  const html = fs.readFileSync(src, "utf8");
  if (!html.includes("__PAINTING_DATA_URL__")) { console.error("index.src.html has no __PAINTING_DATA_URL__"); process.exit(1); }
  const data = "data:image/jpeg;base64," + fs.readFileSync(img).toString("base64");
  fs.mkdirSync(require("path").dirname(out), { recursive: true });
  fs.writeFileSync(out, html.split("__PAINTING_DATA_URL__").join(data));
' "$SRC/index.src.html" "$SRC/card-web-2400px.jpg" "$TMP/plain/index.html"

# 2. Encrypt (AES-256 via StatiCrypt v3), styled to match the page.
cd "$REPO"
npx --yes "staticrypt@$STATICRYPT_VERSION" "$TMP/plain/index.html" \
  --config .staticrypt.json \
  -d "$TMP/enc" \
  --remember 0 \
  --template-title "Thank you!" \
  --template-instructions "This page is just for our wedding guests. Scan the QR code on your thank-you card to open it." \
  --template-placeholder "Password" \
  --template-button "Open" \
  --template-remember "Remember me on this device" \
  --template-error "That password didn't work. Try scanning the QR code again." \
  --template-color-primary "#3d5f9e" \
  --template-color-secondary "#f9e3d6"
[ -f "$TMP/enc/index.html" ] || { echo "StatiCrypt produced no output" >&2; exit 1; }

# The share link is a separate StatiCrypt call (with --share it only prints the link).
npx --yes "staticrypt@$STATICRYPT_VERSION" "$TMP/plain/index.html" \
  --config .staticrypt.json \
  --share "$URL" --share-remember > "$TMP/staticrypt.log"

# 3. Add noindex + watercolor styling to the password prompt's <head>.
mkdir -p "$OUT_DIR"
node -e '
  const fs = require("fs");
  const [enc, head, out] = process.argv.slice(1);
  let html = fs.readFileSync(enc, "utf8");
  const marker = "<meta charset=\"utf-8\" />";
  if (!html.includes(marker)) { console.error("StatiCrypt template changed; cannot inject head"); process.exit(1); }
  html = html.replace(marker, marker + "\n" + fs.readFileSync(head, "utf8"));
  if (html.includes("data:image/jpeg;base64")) { console.error("Plain image found in output; aborting"); process.exit(1); }
  fs.writeFileSync(out, html);
' "$TMP/enc/index.html" "$REPO/_tools/thanks/prompt-head.html" "$OUT_DIR/index.html"

echo
echo "Encrypted page written to thanks/index.html ($(wc -c < "$OUT_DIR/index.html" | tr -d " ") bytes)."
echo "Commit thanks/index.html (and .staticrypt.json if it is new), then push."
echo "QR / auto-unlock link:"
grep -Eo "https://[^ ]*#staticrypt_pwd=[^ ]*" "$TMP/staticrypt.log" | tail -1
