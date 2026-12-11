// Downloads what guests sent through the page's "Share your photos" into media/guest-uploads/<who>/.
// Files already downloaded are skipped (media/guest-uploads/.downloaded.json), so run it as often as you like.
// Nothing is deleted from Cloudflare. Copy the ones you want on the page into media/guestpix/<tab>/
// and run "Upload photos".
//   node get-uploads.mjs            (from the folder that holds media-keys.json)
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const HERE = process.cwd();
const K = JSON.parse(fs.readFileSync(path.join(HERE, 'media-keys.json'), 'utf8')).upload;
if (!K || !K.url || !K.admin) { console.log('Guest uploads are not set up yet. Run "Set up guest uploads" first.'); process.exit(1); }
const OUT = path.join(HERE, 'media', 'guest-uploads');
const STATE = path.join(OUT, '.downloaded.json');
fs.mkdirSync(OUT, { recursive: true });
const done = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
const auth = { authorization: 'Bearer ' + K.admin };
const api = K.url.replace(/\/$/, '');
const safe = s => s.replace(/[\/\\:]/g, ' ').trim() || 'Someone';

async function list() {
  const all = []; let cursor = '';
  do {
    const r = await fetch(api + '/list' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), { headers: auth });
    if (!r.ok) throw new Error('list: HTTP ' + r.status);
    const j = await r.json(); all.push(...j.items); cursor = j.cursor;
  } while (cursor);
  return all;
}

const items = await list();
const fresh = items.filter(it => !done[it.key]);
console.log(`${items.length} file${items.length === 1 ? '' : 's'} sent so far, ${fresh.length} new.`);
let n = 0, bytes = 0;
for (const it of fresh) {
  // key = 2026-12-11/<who>/<rnd>-<file>
  const [, who, rest] = it.key.split('/');
  const name = rest.replace(/^[a-z2-9]{6}-/, '');
  const dir = path.join(OUT, safe(who));
  fs.mkdirSync(dir, { recursive: true });
  let dest = path.join(dir, name);
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(dir, name.replace(/(\.[^.]*)?$/, ` (${i})$1`));
  process.stdout.write(`  ${who}: ${name} (${(it.size / 1e6).toFixed(1)} MB)… `);
  const r = await fetch(api + '/get?key=' + encodeURIComponent(it.key), { headers: auth });
  if (!r.ok) { console.log('failed (HTTP ' + r.status + ')'); continue; }
  await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(dest + '.part'));
  fs.renameSync(dest + '.part', dest);
  done[it.key] = path.relative(OUT, dest);
  fs.writeFileSync(STATE, JSON.stringify(done, null, 2) + '\n');
  n++; bytes += it.size; console.log('ok');
}
console.log(n ? `Downloaded ${n} (${(bytes / 1e6).toFixed(0)} MB) into media/guest-uploads/.` : 'Nothing new.');
