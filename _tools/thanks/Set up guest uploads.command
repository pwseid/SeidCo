#!/bin/bash
# Double-click ONCE to put the guest upload service on your Cloudflare account.
# It signs in to Cloudflare in your browser (click Allow), makes a private bucket
# "seid-wedding-uploads", deploys the little service in upload-worker/, and saves its
# address and passwords into media-keys.json. Safe to run again (it reuses what's there).
cd "$(dirname "$0")" || exit 1
set -e
if ! command -v node >/dev/null; then echo "Node.js is needed: https://nodejs.org (LTS)"; read -r -p "Press Return to close."; exit 1; fi
W="npx --yes wrangler@4"
pause() { echo; read -r -p "Press Return to close."; }
trap 'echo; echo "Something went wrong (see above)."; pause' ERR

# 1. two random passwords: one the page uses to send files, one only this Mac uses to fetch them
node -e '
const fs=require("fs"),c=require("crypto");const k=JSON.parse(fs.readFileSync("media-keys.json","utf8"));
k.upload=k.upload||{};const r=()=>c.randomBytes(24).toString("base64url");
k.upload.token=k.upload.token||r();k.upload.admin=k.upload.admin||r();k.upload.ntfy=k.upload.ntfy||("seid-wedding-"+c.randomBytes(9).toString("hex"));
fs.writeFileSync("media-keys.json",JSON.stringify(k,null,2)+"\n");'

echo "== Signing in to Cloudflare (a browser window opens; click Allow) =="
$W whoami 2>/dev/null | grep -q "associated with the email" || $W login

cd upload-worker
echo "== Making the private bucket (an 'already exists' message is fine) =="
$W r2 bucket create seid-wedding-uploads || true

echo "== Deploying the upload service =="
$W deploy | tee /tmp/seid-deploy.log
URL=$(grep -Eo 'https://[a-zA-Z0-9.-]+\.workers\.dev' /tmp/seid-deploy.log | head -1)
[ -n "$URL" ] || { echo "Couldn't find the service address in the output above."; false; }

echo "== Setting its passwords =="
node -p 'require("../media-keys.json").upload.token' | $W secret put UPLOAD_TOKEN
node -p 'require("../media-keys.json").upload.admin' | $W secret put ADMIN_TOKEN
node -p 'require("../media-keys.json").upload.ntfy' | $W secret put NTFY_TOPIC
# phone alerts through the Bark iPhone app, when its key is in media-keys.json (upload.bark)
BARK=$(node -p 'require("../media-keys.json").upload.bark || ""')
if [ -n "$BARK" ]; then printf '%s' "$BARK" | $W secret put BARK_KEY; fi
# the password for the wedding inbox (seid.co/wedding/inbox/): chosen once here, kept in this Mac's Keychain
INBOX_KC="seid.co wedding inbox"
INBOX_PW=$(security find-generic-password -s "$INBOX_KC" -w 2>/dev/null || true)
if [ -z "$INBOX_PW" ]; then
  echo
  echo "== Choose a password for your wedding inbox (seid.co/wedding/inbox/) =="
  echo "   You and Summer type it once on each phone. At least 10 characters. It isn't shown as you type."
  while :; do
    read -rsp "   Password: " INBOX_PW; echo
    read -rsp "   Same again: " INBOX_PW2; echo
    if [ "$INBOX_PW" != "$INBOX_PW2" ]; then echo "   Those didn't match. Try again."; continue; fi
    if [ ${#INBOX_PW} -lt 10 ]; then echo "   Please use at least 10 characters."; continue; fi
    break
  done
  security add-generic-password -U -s "$INBOX_KC" -a inbox -w "$INBOX_PW"
  echo "   Saved in your Keychain as \"$INBOX_KC\"."
fi
printf '%s' "$INBOX_PW" | $W secret put DASH_PASSWORD
unset INBOX_PW INBOX_PW2
cd ..
node -e 'const fs=require("fs");const k=JSON.parse(fs.readFileSync("media-keys.json","utf8"));k.upload.url=process.argv[1];fs.writeFileSync("media-keys.json",JSON.stringify(k,null,2)+"\n");' "$URL"

echo "== Checking it =="
code=$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $(node -p 'require("./media-keys.json").upload.admin')" "$URL/list" || true)
[ "$code" = 200 ] && echo "All set: $URL" || echo "The service answered $code; it can take a minute to start. Try \"Get guest uploads\" in a bit."
echo
if [ -n "$(node -p 'require("./media-keys.json").upload.bark || ""')" ]; then
  echo "Phone notifications go to the Bark app on your iPhone."
else
  echo "Phone notifications: install the free ntfy app (iPhone/Android), tap +, and subscribe to:"
  echo "  $(node -p 'require("./media-keys.json").upload.ntfy')"
  echo "(keep that name private; anyone who has it sees the notifications)"
fi
# the list of cards for the inbox ("View page" and visits for every card)
[ -f send-cards.mjs ] && [ -f guests.json ] && { node send-cards.mjs || true; }
echo "Wedding inbox (notes, page visits, photos sent): https://seid.co/wedding/inbox/"
pause
