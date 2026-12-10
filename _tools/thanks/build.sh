#!/usr/bin/env bash
# Build + encrypt the private wedding thank-you page.
#
#   _tools/thanks/build.sh [SOURCE_DIR]
#
# SOURCE_DIR (default: _private/thanks, which is gitignored) must contain:
#   index.src.html   the editable page
#   layers/          painting layers from make-layers.py (manifest.json, background.webp,
#                    groups/*.webp), inlined where the page says __LAYERS_JSON__
#   card-web-2400px.jpg  only if the page uses __PAINTING_DATA_URL__
# Every image is inlined as a base64 data URL, so it is encrypted too.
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
case "$SRC/" in "$REPO"/_private/*|"$REPO"/_private/) ;; "$REPO"/*)
  echo "Refusing: source folder is inside the repo but not in _private/ (it could get committed)." >&2; exit 1;; esac

if [ -z "${STATICRYPT_PASSWORD:-}" ]; then
  read -rsp "Page password (paste from password manager): " STATICRYPT_PASSWORD; echo
fi
[ ${#STATICRYPT_PASSWORD} -ge 24 ] || { echo "Password looks too short; aborting." >&2; exit 1; }
export STATICRYPT_PASSWORD

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# 1. Inline the painting as base64 data URLs (plaintext only ever lives in $TMP).
node -e '
  const fs = require("fs"), path = require("path");
  const [srcDir, out] = process.argv.slice(1);
  let html = fs.readFileSync(path.join(srcDir, "index.src.html"), "utf8");
  const dataUrl = (file, type) => "data:" + type + ";base64," + fs.readFileSync(file).toString("base64");
  if (html.includes("__PAINTING_DATA_URL__")) {
    html = html.split("__PAINTING_DATA_URL__").join(dataUrl(path.join(srcDir, "card-web-2400px.jpg"), "image/jpeg"));
  }
  if (html.includes("__LAYERS_JSON__")) {
    const dir = path.join(srcDir, "layers");
    const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    const layers = {
      width: m.width, height: m.height,
      background: dataUrl(path.join(dir, m.background), "image/webp"),
      groups: m.groups.map(g => ({ names: g.names, x: g.x, y: g.y, w: g.w, h: g.h, feetY: g.feetY,
                                   src: dataUrl(path.join(dir, g.file), "image/webp") })),
    };
    html = html.replace("__LAYERS_JSON__", () => JSON.stringify(layers));
  }
  if (/__[A-Z_]+__/.test(html.replace(/__proto__/g, ""))) { console.error("Unreplaced placeholder in page"); process.exit(1); }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
' "$SRC" "$TMP/plain/index.html"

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
  if (/data:image\/(jpeg|webp|png);base64/.test(html)) { console.error("Plain image found in output; aborting"); process.exit(1); }
  fs.writeFileSync(out, html);
' "$TMP/enc/index.html" "$REPO/_tools/thanks/prompt-head.html" "$OUT_DIR/index.html"

echo
echo "Encrypted page written to thanks/index.html ($(wc -c < "$OUT_DIR/index.html" | tr -d " ") bytes)."
echo "Commit thanks/index.html (and .staticrypt.json if it is new), then push."
echo "QR / auto-unlock link:"
grep -Eo "https://[^ ]*#staticrypt_pwd=[^ ]*" "$TMP/staticrypt.log" | tail -1
