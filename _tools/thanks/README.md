# Private thank-you page (seid.co/thanks/)

`thanks/index.html` is a StatiCrypt v3 (AES-256) encrypted page. Every image, the font and
all guest names are inlined inside the encrypted payload. The page source, the images and
the password are never committed: they live in `_private/thank-you/`, which is gitignored.

## Rebuild after an edit (one command)

1. Put the source folder at `_private/thank-you/` in this repo (see its README).
2. Edit `_private/thank-you/config.json` (links, captions, closing line) or the code in `src/`.
3. Run `_tools/thanks/build.sh`.
   - The password comes from `$STATICRYPT_PASSWORD`, else the macOS Keychain item
     `seid.co thank-you page`, else you are asked to paste it.
   - `_tools/thanks/build.sh --preview` writes an unencrypted preview to
     `_private/thank-you/build/preview.html` for checking locally. Never upload it.
   - Each build also writes `_private/thank-you/build/qr-links.csv`: one personal QR link per group
     (`?g=<code>` from `_private/thank-you/guests.json`) that greets them by name. Keep it private.
4. `git add thanks/index.html && git commit -m "Update thank-you page" && git push`

Files here: `build.sh` (the one command), `prepare-assets.py` (WebP copies of the images; needs
Pillow only when the images change), `inline.js` (bundles everything into one HTML file),
`prompt-head.html` (noindex + styling for the password prompt).

`.staticrypt.json` holds the salt. Keep it committed and unchanged, and keep the same password,
and the printed QR link keeps working after every rebuild.
