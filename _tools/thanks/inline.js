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
const config = JSON.parse(read(p('config.json')));
delete config._note;
const data = {
  config,
  card: { w: web.width, h: web.height, bg: dataUrl(p('web', web.background)) },
  boatPhoto: dataUrl(p('web', web.boatPhoto)),
  backdrop: dataUrl(p('web', web.backdrop)),
  groups: web.groups.map(g => ({
    label: g.label, names: g.names, x: g.x, y: g.y, w: g.w, h: g.h, feetY: g.feetY, src: dataUrl(p('web', g.file)),
  })),
};

const css = read(p('src', 'style.css')).replace('__FONT_CAVEAT__', () => dataUrl(p('src', 'fonts', 'caveat-latin.woff2'))); // only if the CSS asks for it
const js = read(p('src', 'app.js')) + '\n' + read(p('src', 'photo.js'));
const json = JSON.stringify(data).replace(/</g, '\\u003c');

let html = read(p('src', 'index.html'));
for (const [k, v] of [['/*__CSS__*/', css], ['__DATA__', json], ['/*__JS__*/', js.replace(/<\/script/gi, '<\\/script')]]) {
  if (!html.includes(k)) { console.error('Placeholder ' + k + ' missing from src/index.html'); process.exit(1); }
  html = html.replace(k, () => v);
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log(`Inlined page: ${(html.length / 1e6).toFixed(2)} MB plaintext`);
