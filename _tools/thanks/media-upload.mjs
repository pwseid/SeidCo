#!/usr/bin/env node
// Upload wedding photos and video to Cloudflare R2, encrypted, for the private thank-you page.
//
//   node media-upload.mjs                (run from the folder that holds media-keys.json and media/)
//   node media-upload.mjs --local DIR    (test: write the encrypted files to DIR instead of R2)
//
// Sort files into media/:
//   shared/            general wedding photos (everyone with the page sees them)
//   guestpix/          copies of the GuestPix photos (everyone)
//   honeymoon/<n place>/  honeymoon postcards, one folder per stop in order ("1 Venice"); "main …" = the front
//   video/             the wedding video(s)
//   groups/<names>/    photos for one group only (only their personal QR link can open them)
// Run it again whenever you add or remove files: it only uploads what changed, and the page
// picks up the new photos by itself (no page rebuild needed).
//
// Every file is encrypted (AES-GCM; the video as AES-128 HLS) before it leaves the Mac. The keys
// live in media-keys.json (private) and inside the password-locked page.
// R2 credentials: asked for once, then kept in the macOS Keychain (item "seid-wedding R2").
// Needs: macOS (sips), Node 18+, and ffmpeg for video (brew install ffmpeg).

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import readline from 'node:readline';

const HERE = process.cwd();
const args = process.argv.slice(2);
const LOCAL = args.includes('--local') ? path.resolve(args[args.indexOf('--local') + 1]) : null;
const KEYS = JSON.parse(fs.readFileSync(path.join(HERE, 'media-keys.json'), 'utf8'));
const MEDIA = path.join(HERE, 'media');
const STATE_FILE = path.join(MEDIA, '.upload-state.json');
const PHOTO_EXT = /\.(jpe?g|png|heic|heif|tiff?|webp)$/i;
const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|avi)$/i;
const FULL = 2400, THUMB = 520;
// The honeymoon postcards use the shared photos' key under their own id (worked out the same way here
// and in the page build, so media-keys.json needs no new entry).
const honeymoonColl = () => KEYS.collections.honeymoon || { id: crypto.createHash('sha256').update('honeymoon:' + KEYS.collections.shared.id).digest('hex').slice(0, 24), key: KEYS.collections.shared.key };
const has = cmd => spawnSync('which', [cmd]).status === 0;

// ---------- folders ----------
const folderName = label => {
  const parts = label.split(' / ').map(s => s.replace(/[\\/:*?"<>|]/g, '').trim());
  return parts.length < 2 ? parts[0] : parts.slice(0, -1).join(', ') + ' & ' + parts[parts.length - 1];
};
// Guest photos can be sorted into these tabs (subfolders of media/guestpix); anything left loose shows under "All".
const GUEST_TABS = ['Welcome Meetup', 'Wedding Day', 'Boat Cruise'];
function ensureFolders() {
  for (const d of ['shared', 'guestpix', 'video', 'groups', 'honeymoon']) fs.mkdirSync(path.join(MEDIA, d), { recursive: true });
  for (const t of GUEST_TABS) fs.mkdirSync(path.join(MEDIA, 'guestpix', t), { recursive: true });
  for (const label of Object.keys(KEYS.groups)) fs.mkdirSync(path.join(MEDIA, 'groups', folderName(label)), { recursive: true });
}
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const listFiles = (dir, re) => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true })
  .filter(e => e.isFile() && !e.name.startsWith('.') && re.test(e.name)).map(e => e.name).sort(byName);
// files directly in dir, then one level of subfolders (as "Sub/file.jpg"), subfolders in `order` first
const listTree = (dir, re, order = []) => {
  if (!fs.existsSync(dir)) return [];
  const subs = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name)
    .sort((a, b) => { const ia = order.indexOf(a), ib = order.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || byName(a, b); });
  return [...listFiles(dir, re), ...subs.flatMap(sd => listFiles(path.join(dir, sd), re).map(f => sd + '/' + f))];
};

// ---------- crypto ----------
const seal = (buf, keyB64) => {               // iv(12) | ciphertext | tag(16): what WebCrypto AES-GCM expects
  const key = Buffer.from(keyB64, 'base64'), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv(key.length === 16 ? 'aes-128-gcm' : 'aes-256-gcm', key, iv);
  return Buffer.concat([iv, c.update(buf), c.final(), c.getAuthTag()]);
};
const rid = () => crypto.randomBytes(9).toString('hex');

// ---------- R2 (S3 API, SigV4) ----------
let CREDS = null;
// One prompt at a time, with plain terminal echo (no readline line editing): the uploads run in
// parallel, so the keys are asked for once, up front, before anything else starts.
async function ask(q, hidden) {
  process.stdout.write(q);
  const tty = process.stdin.isTTY;
  if (hidden && tty) spawnSync('stty', ['-echo'], { stdio: ['inherit', 'ignore', 'ignore'] });
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  const a = await new Promise(r => rl.once('line', r)); rl.close();
  if (hidden && tty) { spawnSync('stty', ['echo'], { stdio: ['inherit', 'ignore', 'ignore'] }); process.stdout.write('\n'); }
  return String(a).replace(/\s+/g, '');
}
const KC = ['-s', 'seid-wedding R2', '-a', 'r2'];
function fromKeychain() {
  try {
    const v = execFileSync('security', ['find-generic-password', ...KC, '-w'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const [id, secret] = v.split(':'); if (id && secret) return { id, secret };
  } catch (e) { /* not saved yet */ }
  return null;
}
async function askKeys() {
  console.log('\nR2 keys (from the API token you made in Cloudflare > R2). They are saved in your Mac Keychain, not in any file.');
  const id = await ask('Paste the Access Key ID, then press Return: ');
  const secret = await ask('Paste the Secret Access Key (it stays hidden), then press Return: ', true);
  return { id, secret };
}
// Check the keys with one tiny upload before doing any work; ask again if R2 refuses them.
async function login() {
  if (process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY) { CREDS = { id: process.env.R2_ACCESS_KEY_ID, secret: process.env.R2_SECRET_ACCESS_KEY }; return; }
  let c = fromKeychain(), saved = !!c;
  for (let tries = 0; ; tries++) {
    if (!c) { c = await askKeys(); saved = false; }
    CREDS = c;
    const r = await rawPut('check/ok', Buffer.from('ok'), 'text/plain', 'no-cache');
    if (r.ok) break;
    if (r.status !== 401 && r.status !== 403) throw new Error(`Could not reach R2 (${r.status}). Check the internet connection and try again.\n${(r.body || '').slice(0, 300)}`);
    console.log(saved ? 'R2 did not accept the saved keys. Please enter them again.' : 'R2 did not accept those keys. Please check them and try again.');
    if (saved) { try { execFileSync('security', ['delete-generic-password', ...KC], { stdio: 'ignore' }); } catch (e) {} }
    c = null;
    if (tries >= 2) throw new Error('R2 refused the keys three times. Make a new API token (Object Read & Write, bucket seid-wedding) and run this again.');
  }
  if (!saved) {
    try { execFileSync('security', ['add-generic-password', '-U', ...KC, '-w', CREDS.id + ':' + CREDS.secret]); console.log('Keys OK, saved in Keychain as "seid-wedding R2".'); }
    catch (e) { console.log('Keys OK. (Could not save them to Keychain; you will be asked again next time.)'); }
  } else console.log('Keys OK.');
}
async function creds() { if (!CREDS) throw new Error('not logged in'); return CREDS; }
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
export function signV4({ method, url, headers, body, id, secret, region = 'auto', service = 's3', now = new Date() }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ''), day = amzDate.slice(0, 8);
  const h = { ...headers, host: u.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': headers['x-amz-content-sha256'] || sha256(body || '') };
  const names = Object.keys(h).map(k => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const canonPath = u.pathname.split('/').map(s => encodeURIComponent(decodeURIComponent(s))).join('/');
  const canonQuery = [...u.searchParams].map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)]).sort().map(([k, v]) => k + '=' + v).join('&');
  const creq = [method, canonPath, canonQuery, names.map(n => n + ':' + lower[n]).join('\n') + '\n', names.join(';'), lower['x-amz-content-sha256']].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const sts = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(creq)].join('\n');
  const kS = hmac(hmac(hmac(hmac('AWS4' + secret, day), region), service), 'aws4_request');
  const sig = crypto.createHmac('sha256', kS).update(sts).digest('hex');
  return { ...lower, authorization: `AWS4-HMAC-SHA256 Credential=${id}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` };
}
async function rawPut(key, body, type, cache) {
  const c = await creds(), url = `${KEYS.endpoint}/${KEYS.bucket}/${key}`;
  const headers = signV4({ method: 'PUT', url, headers: { 'content-type': type, 'cache-control': cache }, body, id: c.id, secret: c.secret });
  delete headers.host;
  try { const r = await fetch(url, { method: 'PUT', headers, body }); return { ok: r.ok, status: r.status, body: r.ok ? '' : await r.text() }; }
  catch (e) { return { ok: false, status: 0, body: String(e && e.cause || e) }; }
}
async function put(key, body, type = 'application/octet-stream', cache = 'public, max-age=31536000, immutable') {
  if (LOCAL) { const f = path.join(LOCAL, key); await fsp.mkdir(path.dirname(f), { recursive: true }); await fsp.writeFile(f, body); return; }
  for (let attempt = 1; ; attempt++) {
    const r = await rawPut(key, body, type, cache);
    if (r.ok) return;
    if (r.status === 403 || r.status === 401) throw new Error('R2 refused the upload (' + r.status + '). Run this again to re-check the keys.\n' + r.body.slice(0, 300));
    if (attempt >= 4) throw new Error(`Upload failed for ${key}: ${r.status} ${r.body.slice(0, 300)}`);
    await new Promise(res => setTimeout(res, 1000 * attempt));
  }
}
async function del(key) {
  if (LOCAL) { await fsp.rm(path.join(LOCAL, key), { force: true }); return; }
  const c = await creds(), url = `${KEYS.endpoint}/${KEYS.bucket}/${key}`;
  const headers = signV4({ method: 'DELETE', url, headers: {}, body: '', id: c.id, secret: c.secret }); delete headers.host;
  await fetch(url, { method: 'DELETE', headers }).catch(() => {});
}
async function pool(items, n, fn) {
  let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

// ---------- images ----------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'seid-media-'));
function resize(src, out, max, q) {
  if (has('sips')) {     // macOS: keeps the photo's orientation tag, which browsers honour
    const dim = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', src]).toString();
    const w = +(/pixelWidth: (\d+)/.exec(dim) || [])[1], h = +(/pixelHeight: (\d+)/.exec(dim) || [])[1];
    const a = ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(q)];
    if (Math.max(w, h) > max) a.push('-Z', String(max));
    execFileSync('sips', [...a, src, '--out', out], { stdio: 'ignore' });
  } else {               // anywhere else (tests): Pillow
    execFileSync('python3', ['-c', `import sys
from PIL import Image, ImageOps
im = ImageOps.exif_transpose(Image.open(sys.argv[1])).convert('RGB'); im.thumbnail((${max}, ${max}))
im.save(sys.argv[2], 'JPEG', quality=${q})`, src, out]);
  }
  return fs.readFileSync(out);
}

// Full resolution for downloads: a JPEG is kept exactly as it is; anything else (TIFF, HEIC, PNG…)
// becomes a full-size JPEG at top quality (a 4K TIFF still: ~24 MB → ~2.5 MB, looks the same).
function original(src, out) {
  if (/\.jpe?g$/i.test(src)) return fs.readFileSync(src);
  return resize(src, out, 100000, 95);
}

// ---------- state ----------
const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
const target = LOCAL ? 'local:' + LOCAL : 'r2';
state[target] = state[target] || {};
const S = state[target];
const save = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1));
const sig = f => { const s = fs.statSync(f); return s.size + ':' + Math.round(s.mtimeMs); };

async function syncPhotos(name, dir, coll, tabs) {
  const files = tabs ? listTree(dir, PHOTO_EXT, tabs) : listFiles(dir, PHOTO_EXT);
  const st = (S[coll.id] = S[coll.id] || {});
  // a photo only moved into (or between) tab folders keeps its upload: same file name, size and date
  for (const f of files) if (!st[f]) {
    const was = Object.keys(st).find(k => !files.includes(k) && path.basename(k) === path.basename(f) && st[k].sig === sig(path.join(dir, f)));
    if (was) { st[f] = st[was]; delete st[was]; }
  }
  let added = 0, removed = 0;
  for (const f of Object.keys(st)) if (!files.includes(f) || st[f].sig !== sig(path.join(dir, f))) {
    if (!files.includes(f) || st[f].sig !== sig(path.join(dir, f))) {
      await del(`p/${coll.id}/${st[f].id}.t`); await del(`p/${coll.id}/${st[f].id}.f`); if (st[f].o) await del(`p/${coll.id}/${st[f].id}.o`);
      delete st[f]; if (!files.includes(f)) removed++;
    }
  }
  const todo = files.filter(f => !st[f]);
  await pool(todo, 3, async f => {
    const src = path.join(dir, f), id = rid(), tmp = path.join(TMP, id);
    const full = resize(src, tmp + '-f.jpg', FULL, 82), thumb = resize(src, tmp + '-t.jpg', THUMB, 72);
    await put(`p/${coll.id}/${id}.t`, seal(thumb, coll.key));
    await put(`p/${coll.id}/${id}.f`, seal(full, coll.key));
    st[f] = { id, sig: sig(src) }; added++; save();
    process.stdout.write(`\r  ${name}: ${added}/${todo.length} new`);
  });
  if (todo.length) process.stdout.write('\n');
  // the full-resolution copy that "Save photo" downloads (photos uploaded before this existed get it now)
  const noOrig = files.filter(f => st[f] && !st[f].o);
  let og = 0;
  await pool(noOrig, 3, async f => {
    const src = path.join(dir, f), tmp = path.join(TMP, st[f].id);
    await put(`p/${coll.id}/${st[f].id}.o`, seal(original(src, tmp + '-o.jpg'), coll.key));
    st[f].o = 1; og++; save();
    process.stdout.write(`\r  ${name}: full-resolution copies ${og}/${noOrig.length}`);
  });
  if (noOrig.length) process.stdout.write('\n');
  const items = files.filter(f => st[f]).map(f => ({ f: st[f].id, ...(f.includes('/') ? { s: f.split('/')[0] } : {}), ...(st[f].o ? { o: 1 } : {}), ...(/^main\b/i.test(path.basename(f)) ? { m: 1 } : {}) }));
  await put(`m/${coll.id}`, seal(Buffer.from(JSON.stringify({ v: 1, items })), coll.key), 'application/octet-stream', 'no-cache');
  console.log(`  ${name}: ${items.length} photo${items.length === 1 ? '' : 's'}${added ? `, ${added} new` : ''}${removed ? `, ${removed} removed` : ''}`);
}

// ---------- video: AES-128 HLS in two sizes, plus an encrypted poster ----------
const RENDITIONS = [{ n: '1080', h: 1080, v: '5500k', max: '6500k', bw: 6200000 }, { n: '540', h: 540, v: '1400k', max: '1800k', bw: 1600000 }];
async function syncVideo(dir, coll) {
  const files = listFiles(dir, VIDEO_EXT);
  const st = (S[coll.id] = S[coll.id] || {});
  for (const f of Object.keys(st)) if (!files.includes(f) || st[f].sig !== sig(path.join(dir, f))) {
    await pool(st[f].keys || [], 6, k => del(k)); delete st[f];
  }
  const todo = files.filter(f => !st[f]);
  if (todo.length && !has('ffmpeg')) { console.log('  video: skipped. Install ffmpeg first:  brew install ffmpeg'); }
  else for (const f of todo) {
    const src = path.join(dir, f), id = rid(), work = path.join(TMP, 'v-' + id); fs.mkdirSync(work);
    console.log(`  video: preparing ${f} (this takes a while)…`);
    const keyFile = path.join(work, 'k.bin'); fs.writeFileSync(keyFile, Buffer.from(coll.key, 'base64'));
    const vt = spawnSync('ffmpeg', ['-hide_banner', '-encoders']).stdout.toString().includes('h264_videotoolbox');
    const keys = [];
    for (const r of RENDITIONS) {
      const out = path.join(work, r.n); fs.mkdirSync(out);
      const info = path.join(work, r.n + '.keyinfo');
      fs.writeFileSync(info, `key\n${keyFile}\n${crypto.randomBytes(16).toString('hex')}\n`);
      const venc = vt ? ['-c:v', 'h264_videotoolbox', '-b:v', r.v, '-maxrate', r.max, '-allow_sw', '1'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-b:v', r.v, '-maxrate', r.max, '-bufsize', r.max];
      const res = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-vf', `scale=-2:'min(${r.h},ih)'`, ...venc,
        '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-g', '48', '-c:a', 'aac', '-b:a', '160k', '-ac', '2',
        '-hls_time', '6', '-hls_playlist_type', 'vod', '-hls_key_info_file', info,
        '-hls_segment_filename', path.join(out, 's%04d.ts'), path.join(out, 'index.m3u8')], { stdio: ['ignore', 'inherit', 'inherit'] });
      if (res.status !== 0) throw new Error('ffmpeg failed on ' + f);
    }
    const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', src]).stdout.toString();
    const pj = JSON.parse(probe || '{}'), sw = pj.streams && pj.streams[0] ? pj.streams[0].width : 1920, sh = pj.streams && pj.streams[0] ? pj.streams[0].height : 1080;
    let master = '#EXTM3U\n#EXT-X-VERSION:3\n';
    for (const r of RENDITIONS) { const h = Math.min(r.h, sh), w = Math.round((sw * h) / sh / 2) * 2; master += `#EXT-X-STREAM-INF:BANDWIDTH=${r.bw},RESOLUTION=${w}x${h},CODECS="avc1.640028,mp4a.40.2"\n${r.n}/index.m3u8\n`; }
    const base = `v/${coll.id}/${id}`;
    const up = [[`${base}/master.m3u8`, Buffer.from(master), 'application/vnd.apple.mpegurl']];
    for (const r of RENDITIONS) for (const n of fs.readdirSync(path.join(work, r.n))) {
      up.push([`${base}/${r.n}/${n}`, fs.readFileSync(path.join(work, r.n, n)), n.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t']);
    }
    const posterJpg = path.join(work, 'poster.jpg');
    spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(Math.min(8, (+pj.format?.duration || 16) / 2)), '-i', src, '-frames:v', '1', '-vf', 'scale=1280:-2', posterJpg]);
    if (fs.existsSync(posterJpg)) up.push([`p/${coll.id}/${id}.poster`, seal(fs.readFileSync(posterJpg), coll.key), 'application/octet-stream']);
    let done = 0;
    await pool(up, 6, async ([k, b, t]) => { await put(k, b, t); keys.push(k); process.stdout.write(`\r  video: uploading ${++done}/${up.length}`); });
    process.stdout.write('\n');
    st[f] = { id, sig: sig(src), keys, title: f.replace(/\.[^.]+$/, ''), dur: Math.round(+pj.format?.duration || 0), poster: fs.existsSync(posterJpg) }; save();
    fs.rmSync(work, { recursive: true, force: true });
  }
  const items = files.filter(f => st[f]).map(f => ({ id: st[f].id, title: st[f].title, dur: st[f].dur, poster: st[f].poster }));
  await put(`m/${coll.id}`, seal(Buffer.from(JSON.stringify({ v: 1, items })), coll.key), 'application/octet-stream', 'no-cache');
  console.log(`  video: ${items.length} video${items.length === 1 ? '' : 's'}`);
}

// ---------- go ----------
async function main() {
  ensureFolders();
  if (!LOCAL) await login();
  console.log(LOCAL ? `Writing encrypted files to ${LOCAL}` : `Uploading to R2 bucket ${KEYS.bucket}`);
  await syncPhotos('wedding photos', path.join(MEDIA, 'shared'), KEYS.collections.shared);
  await syncPhotos('guest photos', path.join(MEDIA, 'guestpix'), KEYS.collections.guestpix, GUEST_TABS);
  // honeymoon postcards: one subfolder per stop ("1 Venice", "2 Alta Badia"…); a file named "main …" is the postcard front
  await syncPhotos('honeymoon', path.join(MEDIA, 'honeymoon'), honeymoonColl(), []);
  for (const [label, coll] of Object.entries(KEYS.groups)) {
    const dir = path.join(MEDIA, 'groups', folderName(label));
    if (listFiles(dir, PHOTO_EXT).length || (S[coll.id] && Object.keys(S[coll.id]).length)) await syncPhotos(folderName(label), dir, coll);
  }
  await syncVideo(path.join(MEDIA, 'video'), KEYS.collections.video);
  save();
  console.log('All done. The page shows the new photos the next time it is opened.');
}
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main().catch(e => { console.error('\n' + (e && e.message || e)); process.exitCode = 1; }).finally(() => fs.rmSync(TMP, { recursive: true, force: true }));
}
