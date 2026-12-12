// Make the media keys file once (never commit it; it unlocks every photo):
//   R2_BASE=https://pub-….r2.dev R2_ENDPOINT=https://<account>.r2.cloudflarestorage.com R2_BUCKET=<name> \
//   node _tools/thanks/media-keys.js _private/thank-you
// (the bucket details are only needed the first time; later runs just add keys for new groups)
// One random id + AES key per collection: shared wedding photos, GuestPix copies, the video,
// and one per group (only that group's personal link can open it).
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const dir = process.argv[2];
if (!dir) { console.error('usage: media-keys.js <private-folder>'); process.exit(1); }
const file = path.join(dir, 'media-keys.json');
const keys = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {
  _note: 'PRIVATE. Keys for the encrypted photos/video on Cloudflare R2. Never share or commit this file. Losing it means re-uploading everything.',
  base: process.env.R2_BASE,
  endpoint: process.env.R2_ENDPOINT,
  bucket: process.env.R2_BUCKET,
  collections: {},
  groups: {},
};
if (!keys.base || !keys.endpoint || !keys.bucket) { console.error('Set R2_BASE, R2_ENDPOINT and R2_BUCKET the first time.'); process.exit(1); }
const mk = (bytes = 32) => ({ id: crypto.randomBytes(12).toString('hex'), key: crypto.randomBytes(bytes).toString('base64') });
for (const c of ['shared', 'guestpix']) keys.collections[c] = keys.collections[c] || mk();
keys.collections.video = keys.collections.video || mk(16);  // HLS uses AES-128
const guests = JSON.parse(fs.readFileSync(path.join(dir, 'guests.json'), 'utf8'));
for (const g of guests.groups) keys.groups[g.label] = keys.groups[g.label] || mk();
// a card with its own photo folder (cards[].photos = folder label) gets its own key too
for (const g of guests.groups) for (const c of g.cards || []) if (c.photos) keys.groups[c.photos] = keys.groups[c.photos] || mk();
fs.writeFileSync(file, JSON.stringify(keys, null, 2) + '\n');
console.log('Media keys:', file, `(${Object.keys(keys.groups).length} groups)`);
