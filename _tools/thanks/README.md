# Private thank-you page

`thanks/index.html` is a StatiCrypt v3 (AES-256) encrypted page. The painting is
inlined as base64 inside the encrypted payload. The plaintext source, the image,
and the password are never committed.

## Edit and re-encrypt

1. Put the source folder at `_private/thanks/` in this repo (gitignored), containing
   `index.src.html` and `card-web-2400px.jpg`. Or pass any folder outside the repo.
2. Edit `index.src.html` (text, links).
3. Run `_tools/thanks/build.sh [folder]` and paste the password from your password manager.
4. `git add thanks/index.html && git commit -m "Update thank-you page" && git push`

`.staticrypt.json` holds the salt. Keep it committed and unchanged, and keep the same
password, and the printed QR link keeps working after every rebuild.
