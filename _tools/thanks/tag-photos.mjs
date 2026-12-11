#!/usr/bin/env node
// Tag wedding photos with who's in them, fast, then file each photo into that group's folder.
//
//   node tag-photos.mjs ["/path/to/photos"]     (run from the folder that holds media-keys.json and web/)
//
// Opens a page in your browser: one big photo, every group's painted face beside it.
//   type a name + Return   tag the best match (again to untag)      1-9   tag a recent group
//   → / Space  next photo      ←  previous      R  same people as the previous photo
//   E  everyone's album (media/shared)      U  jump to the next untagged photo
// "File the photos" copies each tagged photo into media/groups/<names>/ (and media/shared for E),
// and removes copies it made earlier that you have since untagged. Then run Upload photos.
// Tags are saved as you go in media/tags.json, so you can stop and come back any time.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import readline from 'node:readline';

const HERE = process.cwd();
const MEDIA = path.join(HERE, 'media');
const TAGS = path.join(MEDIA, 'tags.json');
const CACHE = path.join(MEDIA, '.tag-cache');
const PHOTO_EXT = /\.(jpe?g|png|heic|heif|tiff?|webp)$/i;
const PORT = +(process.env.PORT || 5178);

const KEYS = JSON.parse(fs.readFileSync(path.join(HERE, 'media-keys.json'), 'utf8'));
const MAN = JSON.parse(fs.readFileSync(path.join(HERE, 'web', 'manifest.json'), 'utf8'));
const folderName = label => {
  const parts = label.split(' / ').map(s => s.replace(/[\\/:*?"<>|]/g, '').trim());
  return parts.length < 2 ? parts[0] : parts.slice(0, -1).join(', ') + ' & ' + parts[parts.length - 1];
};
const GROUPS = Object.keys(KEYS.groups).map(label => {
  const m = MAN.groups.find(g => g.label === label);
  return { label, folder: folderName(label), names: m ? m.names : label.split(' / '), face: m ? m.file : null };
}).sort((a, b) => a.folder.localeCompare(b.folder));
const SHARED = '★ Everyone';

const has = cmd => { try { execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch (e) { return false; } };
const SIPS = has('sips');
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => byName(a.name, b.name))) {
    if (e.name.startsWith('.')) continue;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r)); else if (PHOTO_EXT.test(e.name)) out.push(r);
  }
  return out;
}

let state = fs.existsSync(TAGS) ? JSON.parse(fs.readFileSync(TAGS, 'utf8')) : { dir: '', tags: {}, copied: {} };
const save = () => { fs.mkdirSync(MEDIA, { recursive: true }); fs.writeFileSync(TAGS + '.tmp', JSON.stringify(state, null, 1)); fs.renameSync(TAGS + '.tmp', TAGS); };

async function askDir() {
  if (process.argv[2]) return process.argv[2];
  if (state.dir && fs.existsSync(state.dir)) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = await new Promise(r => rl.question(`Photos folder: ${state.dir}\nPress Return to keep going with it, or drag another folder here and press Return: `, r)); rl.close();
    return a.trim() || state.dir;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await new Promise(r => rl.question('Drag the folder with all the wedding photos into this window, then press Return: ', r)); rl.close();
  return a.trim();
}
const unquote = s => s.replace(/^['"]|['"]$/g, '').replace(/\\(.)/g, '$1');

// smaller copies for the screen, made on demand and kept in media/.tag-cache
const making = new Map();
function sized(rel, max) {
  const key = crypto.createHash('sha1').update(rel + ':' + max).digest('hex').slice(0, 20);
  const out = path.join(CACHE, key + '.jpg');
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (making.has(out)) return making.get(out);
  const src = path.join(state.dir, rel);
  const p = new Promise((res, rej) => {
    fs.mkdirSync(CACHE, { recursive: true });
    const args = SIPS ? ['-s', 'format', 'jpeg', '-s', 'formatOptions', '78', '-Z', String(max), src, '--out', out]
      : ['-c', `import sys\nfrom PIL import Image, ImageOps\nim=ImageOps.exif_transpose(Image.open(sys.argv[1])).convert('RGB'); im.thumbnail((${max},${max})); im.save(sys.argv[2],'JPEG',quality=78)`, src, out];
    const c = spawn(SIPS ? 'sips' : 'python3', args, { stdio: 'ignore' });
    c.on('exit', code => (code === 0 ? res(out) : rej(new Error('resize failed'))));
  }).finally(() => making.delete(out));
  making.set(out, p);
  return p;
}

function fileThem() {
  let added = 0, removed = 0;
  const want = {};   // destination path -> source
  for (const [rel, labels] of Object.entries(state.tags)) for (const l of labels) {
    const destDir = l === SHARED ? path.join(MEDIA, 'shared') : path.join(MEDIA, 'groups', folderName(l));
    const base = rel.replace(/\//g, ' - ');
    want[path.join(destDir, base)] = path.join(state.dir, rel);
  }
  for (const dest of Object.keys(state.copied)) if (!want[dest]) {
    try { fs.unlinkSync(dest); removed++; } catch (e) { /* already gone */ }
    delete state.copied[dest];
  }
  for (const [dest, src] of Object.entries(want)) {
    if (fs.existsSync(dest)) { state.copied[dest] = 1; continue; }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest); state.copied[dest] = 1; added++;
  }
  save();
  return { added, removed };
}

const PAGE = fs.readFileSync(new URL('./tag-photos.html', import.meta.url), 'utf8');
function send(res, code, type, body) { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); }

async function main() {
  const dir = path.resolve(unquote(await askDir()));
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) { console.error('That folder was not found: ' + dir); process.exit(1); }
  if (state.dir !== dir) { state.dir = dir; save(); }
  const photos = walk(dir);
  console.log(`${photos.length} photos in ${dir}`);
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/') return send(res, 200, 'text/html; charset=utf-8', PAGE);
      if (u.pathname === '/data') return send(res, 200, 'application/json', JSON.stringify({ photos, tags: state.tags, groups: GROUPS, shared: SHARED }));
      if (u.pathname === '/face') {
        const g = GROUPS[+u.searchParams.get('i')]; if (!g || !g.face) return send(res, 404, 'text/plain', '');
        return send(res, 200, 'image/webp', fs.readFileSync(path.join(HERE, 'web', g.face)));
      }
      if (u.pathname === '/img') {
        const rel = u.searchParams.get('p'); if (!photos.includes(rel)) return send(res, 404, 'text/plain', '');
        const f = await sized(rel, +u.searchParams.get('s') === 1 ? 1800 : 360);
        return send(res, 200, 'image/jpeg', fs.readFileSync(f));
      }
      if (u.pathname === '/tag' && req.method === 'POST') {
        let body = ''; for await (const c of req) body += c;
        const { p, labels } = JSON.parse(body);
        if (!photos.includes(p)) return send(res, 400, 'text/plain', 'unknown photo');
        if (labels.length) state.tags[p] = labels; else delete state.tags[p];
        save(); return send(res, 200, 'application/json', '{"ok":true}');
      }
      if (u.pathname === '/file' && req.method === 'POST') return send(res, 200, 'application/json', JSON.stringify(fileThem()));
      send(res, 404, 'text/plain', 'not found');
    } catch (e) { send(res, 500, 'text/plain', String(e && e.message || e)); }
  });
  server.listen(PORT, '127.0.0.1', () => {
    const url = `http://localhost:${PORT}/`;
    console.log(`Tagging page: ${url}  (leave this window open; close it when you're done)`);
    if (process.platform === 'darwin' && !process.env.NO_OPEN) spawn('open', [url], { stdio: 'ignore', detached: true });
  });
}
main();
