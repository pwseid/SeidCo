// Inline the thank-you page source into one self-contained HTML file (still plaintext).
//   node _tools/thanks/inline.js <source-folder> <out.html>
// Called by build.sh. The output holds guest names and photos: it must only ever be
// encrypted (build.sh) or kept in the gitignored _private/ folder (--preview).
'use strict';
const fs = require('fs');
const path = require('path');

const [srcDir, out] = process.argv.slice(2);
if (!srcDir || !out) { console.error('usage: inline.js <source-folder> <out.html>'); process.exit(1); }
const p = (...a) => path.join(srcDir, ...a);
const read = f => fs.readFileSync(f, 'utf8');
const MIME = { '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2' };
const dataUrl = f => `data:${MIME[path.extname(f)]};base64,${fs.readFileSync(f).toString('base64')}`;

const web = JSON.parse(read(p('web', 'manifest.json')));
const plainName = n => n.replace(/\s*\([^)]*\)/g, '').trim();
const plainLabel = g => (g.label === 'Peter / Summer' ? g.label : g.names.map(plainName).join(' / '));
const config = JSON.parse(read(p('config.json')));
delete config._note;
// Personal links: one private code per group, kept stable in guests.json (created on first build).
const guestsFile = p('guests.json');
const guests = fs.existsSync(guestsFile) ? JSON.parse(read(guestsFile)) : {
  _note: 'One entry per group. code = the private code in that group\'s QR link (never change it once printed). ' +
    'note = optional personal message shown only to them. album = optional link to their own photo album.',
  groups: [],
};
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
const crypto = require('crypto');
const used = new Set(guests.groups.map(g => g.code));
const newCode = () => { let c; do { c = Array.from(crypto.randomBytes(6), b => ALPHA[b % ALPHA.length]).join(''); } while (used.has(c)); used.add(c); return c; };
let changed = !fs.existsSync(guestsFile);
for (const g of web.groups) {
  if (g.label === 'Peter / Summer' || guests.groups.some(x => x.label === g.label)) continue;
  guests.groups.push({ label: g.label, code: newCode(), note: '', album: '' }); changed = true;
}
if (changed) fs.writeFileSync(guestsFile, JSON.stringify(guests, null, 2) + '\n');
// Media on Cloudflare R2 (photos, video): keys from media-keys.json (made by media-keys.js).
const keysFile = p('media-keys.json');
const mkeys = fs.existsSync(keysFile) ? JSON.parse(read(keysFile)) : null;
// Each personal entry is sealed with its own code: the page only holds a hash of the code, so a guest
// can open their own entry (who they are, their note, their photos' key) but nobody else's.
const personal = {};
for (const x of guests.groups) {
  const i = web.groups.findIndex(g => g.label === x.label);
  if (i < 0) { console.error('guests.json: no group called "' + x.label + '" on the card; skipping it'); continue; }
  // one entry per thank-you card; every card of a group shares its spot in the painting and its photos
  for (const card of (x.cards && x.cards.length ? x.cards : [{ code: x.code }])) {
  const entry = { i, names: card.names || null, note: card.note || x.note || '', album: x.album || '', media: mkeys ? (card.photos ? [mkeys.groups[card.photos], mkeys.groups[x.label]].filter(Boolean) : mkeys.groups[x.label] || null) : null };
  const code = card.code.toLowerCase();
  const h = crypto.createHash('sha256').update('seid-thanks:' + code).digest('hex').slice(0, 32);
  const k = crypto.pbkdf2Sync(code, h, 150000, 32, 'sha256');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(entry), 'utf8'), c.final(), c.getAuthTag()]);
  if (personal[h]) { console.error('guests.json: code ' + code + ' is used twice'); process.exit(1); }
  personal[h] = { iv: iv.toString('base64'), ct: ct.toString('base64') };
  }
}

const data = {
  config,
  personal,
  media: mkeys ? { base: mkeys.base, shared: mkeys.collections.shared, guestpix: mkeys.collections.guestpix, video: mkeys.collections.video,
    // same rule as media-upload.mjs: the shared key under its own id
    honeymoon: mkeys.collections.honeymoon || { id: crypto.createHash('sha256').update('honeymoon:' + mkeys.collections.shared.id).digest('hex').slice(0, 24), key: mkeys.collections.shared.key } } : null,
  // guest uploads: only the address and the guests' token (never the admin token, which stays on the Mac)
  upload: mkeys && mkeys.upload && mkeys.upload.url ? { url: mkeys.upload.url, token: mkeys.upload.token } : null,
  card: { w: web.width, h: web.height, bg: dataUrl(p('web', web.background)) },
  boatPhoto: dataUrl(p('web', web.boatPhoto)),
  backdrop: dataUrl(p('web', web.backdrop)),
  backdropGarden: dataUrl(p('web', web.backdropGarden)),
  solo: { summer: dataUrl(p('web', web.solo.summer)), peter: dataUrl(p('web', web.solo.peter)) },
  photoCrop: web.photoCrop,
  bgEmpty: dataUrl(p('web', web.backgroundEmpty)),
  boat: { box: web.boat.box, hull: dataUrl(p('web', web.boat.hull)), railUpper: dataUrl(p('web', web.boat.railUpper)), railBow: dataUrl(p('web', web.boat.railBow)) },
  // guests can read this once the page is unlocked: plain first names only, none of our "(Patee)"-style tags
  groups: web.groups.map(g => ({
    label: plainLabel(g), names: g.names.map(plainName), x: g.x, y: g.y, w: g.w, h: g.h, feetY: g.feetY, src: dataUrl(p('web', g.file)),
  })),
};

const css = read(p('src', 'style.css')).replace('__FONT_CAVEAT__', () => dataUrl(p('src', 'fonts', 'caveat-latin.woff2'))); // only if the CSS asks for it
// prelude.js opens the visitor's own entry (async), then runs the page
const js = read(p('src', 'prelude.js')) + '\nwindow.__THANKS_MAIN__ = () => {\n' + read(p('src', 'app.js')) + '\n' + read(p('src', 'photo.js')) + '\n' + read(p('src', 'media.js')) + '\n' + (fs.existsSync(p('src', 'upload.js')) ? read(p('src', 'upload.js')) : '') + '\n' + (fs.existsSync(p('src', 'message.js')) ? read(p('src', 'message.js')) : '') + '\n};\nwindow.__THANKS_GO__();';
// no comments in what guests can read (they mention our own notes on who stands where)
const { spawnSync } = require('child_process');
function noComments(code) {
  const r = spawnSync('npx', ['--yes', 'terser@5.51.4', '--comments', 'false'], { input: code, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0 || !r.stdout) { console.error('Could not strip comments with terser (npx). Not building.\n' + (r.stderr || '')); process.exit(1); }
  return r.stdout;
}
const jsOut = noComments(js);
const cssOut = css.replace(/\/\*[\s\S]*?\*\//g, '');
const json = JSON.stringify(data).replace(/</g, '\\u003c');

let html = read(p('src', 'index.html')).replace(/<!--[\s\S]*?-->/g, '');
for (const [k, v] of [['/*__CSS__*/', cssOut], ['__DATA__', json], ['/*__JS__*/', jsOut.replace(/<\/script/gi, '<\\/script')]]) {
  if (!html.includes(k)) { console.error('Placeholder ' + k + ' missing from src/index.html'); process.exit(1); }
  html = html.replace(k, () => v);
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log(`Inlined page: ${(html.length / 1e6).toFixed(2)} MB plaintext`);
