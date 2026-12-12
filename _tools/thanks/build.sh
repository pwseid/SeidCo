#!/usr/bin/env bash
# Build + encrypt the private wedding thank-you page in one step.
#
#   _tools/thanks/build.sh              build, encrypt, write wedding/thanks/index.html, print the QR link
#   _tools/thanks/build.sh --preview    build an UNENCRYPTED preview into _private/thank-you/build/ only
#
# Source: _private/thank-you/ (gitignored; override with THANKS_SRC=/some/folder):
#   src/            page code (index.html, style.css, app.js, photo.js, fonts/)
#   config.json     text and links shown on the page
#   assets/         original images from the card app (card-layers/, boat photo, backdrop)
#   web/            small WebP copies, made from assets/ by prepare-assets.py (needs Pillow once)
# Every image, the font and all guest names are inlined into one HTML file, which is then
# encrypted, so nothing readable ever reaches the public repo.
#
# Password: $STATICRYPT_PASSWORD, else the macOS Keychain item "seid.co thank-you page",
# else you are asked to paste it. It is never written to disk.
# Salt: .staticrypt.json at the repo root. Keep it and the password unchanged and the printed
# QR link keeps working after every rebuild.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="${THANKS_SRC:-$REPO/_private/thank-you}"
SRC="$(cd "$SRC" && pwd)"
URL="https://seid.co/wedding/thanks/"
OUT_DIR="$REPO/wedding/thanks"
STATICRYPT_VERSION="3.5.4"
KEYCHAIN_SERVICE="seid.co thank-you page"
PREVIEW=0; [ "${1:-}" = "--preview" ] && PREVIEW=1

[ -f "$SRC/src/index.html" ] || { echo "Missing $SRC/src/index.html" >&2; exit 1; }
case "$SRC/" in "$REPO"/_private/*) ;; "$REPO"/*)
  echo "Refusing: source folder is inside the repo but not in _private/ (it could get committed)." >&2; exit 1;; esac
if git -C "$REPO" ls-files --error-unmatch "_private" >/dev/null 2>&1; then
  echo "Refusing: something under _private/ is tracked by git. Remove it from the index first." >&2; exit 1
fi

# 1. Small web copies of the images (skipped when up to date).
python3 "$REPO/_tools/thanks/prepare-assets.py" "$SRC"

# 2. Inline everything into one plaintext HTML file.
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PLAIN="$TMP/plain/index.html"
[ $PREVIEW = 1 ] && PLAIN="$SRC/build/preview.html"
node "$REPO/_tools/thanks/inline.js" "$SRC" "$PLAIN"

if [ $PREVIEW = 1 ]; then
  echo "Preview (NOT encrypted, never commit or upload it): $PLAIN"
  exit 0
fi

# 3. Password.
if [ -z "${STATICRYPT_PASSWORD:-}" ] && command -v security >/dev/null 2>&1; then
  STATICRYPT_PASSWORD="$(security find-generic-password -s "$KEYCHAIN_SERVICE" -w 2>/dev/null || true)"
fi
if [ -z "${STATICRYPT_PASSWORD:-}" ]; then
  read -rsp "Page password (paste from your password manager): " STATICRYPT_PASSWORD; echo
fi
[ ${#STATICRYPT_PASSWORD} -ge 24 ] || { echo "Password looks too short; aborting." >&2; exit 1; }
export STATICRYPT_PASSWORD

# 4. Encrypt (AES-256 via StatiCrypt v3), with a password prompt styled like the page.
cd "$REPO"
npx --yes "staticrypt@$STATICRYPT_VERSION" "$PLAIN" \
  --config .staticrypt.json \
  -d "$TMP/enc" \
  --remember 0 \
  --template-title "Thank you!" \
  --template-instructions "This page is just for our wedding guests. Scan the QR code on your thank-you card to open it." \
  --template-placeholder "Password" \
  --template-button "Open" \
  --template-remember "Remember me on this device" \
  --template-error "That password didn't work. Try scanning the QR code again." \
  --template-color-primary "#3f6aa8" \
  --template-color-secondary "#faf5ee" >/dev/null
[ -f "$TMP/enc/index.html" ] || { echo "StatiCrypt produced no output" >&2; exit 1; }

# The share link is a separate StatiCrypt call (with --share it only prints the link).
npx --yes "staticrypt@$STATICRYPT_VERSION" "$PLAIN" \
  --config .staticrypt.json \
  --share "$URL" --share-remember > "$TMP/staticrypt.log"

# 5. Add noindex + watercolor styling to the password prompt, and check nothing leaked.
mkdir -p "$OUT_DIR"
node -e '
  const fs = require("fs");
  const [enc, head, out, cfg] = process.argv.slice(1);
  let html = fs.readFileSync(enc, "utf8");
  const marker = "<meta charset=\"utf-8\" />";
  if (!html.includes(marker)) { console.error("StatiCrypt template changed; cannot inject head"); process.exit(1); }
  html = html.replace(marker, () => marker + "\n" + fs.readFileSync(head, "utf8"));
  if (/data:image\/(jpeg|webp|png);base64|data:font\//.test(html)) { console.error("Plain image or font found in output; aborting"); process.exit(1); }
  for (const g of JSON.parse(fs.readFileSync(cfg, "utf8")).groups)
    for (const n of g.names) {
      const name = n.replace(/\s*\([^)]*\)\s*/g, " ").trim();
      if (name.length >= 4 && new RegExp("\\b" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b").test(html)) {
        console.error("A guest name (" + name + ") appears in the encrypted page; aborting"); process.exit(1);
      }
    }
  fs.writeFileSync(out, html);
' "$TMP/enc/index.html" "$REPO/_tools/thanks/prompt-head.html" "$OUT_DIR/index.html" "$SRC/web/manifest.json"

# 6. Private list of every group's personal QR link (for the printed inserts). Never commit it.
LINK="$(grep -Eo "https://[^ ]*#staticrypt_pwd=[^ ]*" "$TMP/staticrypt.log" | tail -1)"
mkdir -p "$SRC/build"
node -e '
  const fs = require("fs");
  const [guests, link, out] = process.argv.slice(1);
  const [base, hash] = link.split("#");
  const rows = [["group", "code", "qr_link", "card"]];
  for (const g of JSON.parse(fs.readFileSync(guests, "utf8")).groups)
    for (const c of (g.cards && g.cards.length ? g.cards : [{ code: g.code, names: [g.label] }]))
      rows.push([g.label, c.code, base + "?g=" + c.code + "#" + hash, c.names.join(", ")]);
  rows.push(["(anyone, no personal greeting)", "", link, ""]);
  fs.writeFileSync(out, rows.map(r => r.map(v => "\"" + String(v).replace(/"/g, "\"\"") + "\"").join(",")).join("\n") + "\n");
' "$SRC/guests.json" "$LINK" "$SRC/build/qr-links.csv"

echo
echo "Encrypted page written to wedding/thanks/index.html ($(wc -c < "$OUT_DIR/index.html" | tr -d " ") bytes)."
echo "Next: git add wedding/thanks/index.html && git commit -m 'Update thank-you page' && git push"
echo
echo "Personal QR links for every card: $SRC/build/qr-links.csv (private)"
echo "General QR / auto-unlock link:"
grep -Eo "https://[^ ]*#staticrypt_pwd=[^ ]*" "$TMP/staticrypt.log" | tail -1
