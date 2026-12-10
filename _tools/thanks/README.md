# Private thank-you page

`thanks/index.html` is a StatiCrypt v3 (AES-256) encrypted page. The painting is
inlined as base64 WebP layers (background plus one image per guest group) inside the
encrypted payload. The plaintext source, the image,
and the password are never committed.

## Edit and re-encrypt

1. Put the source folder at `_private/thanks/` in this repo (gitignored), or pass any folder
   outside the repo. It holds `index.src.html` and `layers/`.
   To rebuild `layers/` from a new Wedding Card Studio web bundle (needs Pillow):
   `python3 _tools/thanks/make-layers.py <web-bundle-folder> <source-folder>`
2. Edit `index.src.html` (text, links).
3. Run `_tools/thanks/build.sh [folder]` and paste the password from your password manager.
4. `git add thanks/index.html && git commit -m "Update thank-you page" && git push`

`.staticrypt.json` holds the salt. Keep it committed and unchanged, and keep the same
password, and the printed QR link keeps working after every rebuild.
