# Private thank-you page (seid.co/wedding/thanks/)

`wedding/thanks/index.html` is a StatiCrypt v3 (AES-256) encrypted page. Every image, the font and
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

## Photos and the wedding video (Cloudflare R2)

Photos and video are not in the page. They sit in the R2 bucket `seid-wedding`, every file
encrypted before upload, and the page decrypts them after it is unlocked. Keys are in
`_private/thank-you/media-keys.json` (gitignored, made once by `node _tools/thanks/media-keys.js _private/thank-you`)
and get built into the locked page. Each group's own photo key is sealed with that group's code,
so only their personal QR link opens "Photos of you".

- `media-upload.mjs` + `Upload photos.command`: copy both next to `media-keys.json`, sort files into
  `media/shared`, `media/guestpix`, `media/video`, `media/groups/<names>/`, double-click. It resizes
  (thumb 520 px, full 2400 px), encrypts, uploads only what changed, and removes what you deleted.
  Video becomes AES-128 HLS (1080p + 540p) with ffmpeg. R2 keys are asked once and kept in the Keychain.
- New photos show up without rebuilding the page. Rebuild only when `media-keys.json` or guests change.
- `thanks/vendor/hls.light.min.js` is hls.js 1.6.19 (Apache-2.0, see `hls.js-LICENSE.txt`), loaded only
  when someone presses play.

## Guest uploads ("Share your photos" on the page)

Guests send photos and videos (up to 5 GB each; videos go in 50 MB pieces) to a small Cloudflare
Worker (`upload-worker/`), which writes them into a **private** R2 bucket `seid-wedding-uploads`
(no public URL). The page carries only the Worker address and the guests' upload token, inside the
password lock. The admin token that lists and downloads files stays in `media-keys.json` on the Mac.

- `Set up guest uploads.command`: once. Signs in to Cloudflare in the browser (`wrangler login`),
  creates the bucket, deploys the Worker, sets its two secrets and saves `upload.{url,token,admin}`
  in `media-keys.json`. Then rebuild the page so the box appears.
- `Get guest uploads.command`: downloads new files into `media/guest-uploads/<who>/`
  (skips ones it already has). Copy the keepers into `media/guestpix/<tab>/` and run Upload photos.
- `Link visits.command`: how often each card's link was opened; type a number to switch that link off (it then shows "This link isn't active anymore") or back on. The page asks the service on every visit and opens anyway if the service can't be reached. Visits without a card's own code are turned away unless `config.json` has `"generalLink": true`.
- Local test: `wrangler dev` in `upload-worker/` with a `.dev.vars` holding UPLOAD_TOKEN and ADMIN_TOKEN,
  and `ALLOW_ORIGINS` including your local preview origin.
