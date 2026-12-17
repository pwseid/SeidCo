// Sends the list of cards (code, names, private link) to the upload service, so the wedding inbox
// (seid.co/wedding/inbox/) can list every card and open anyone's page. Run by "Set up guest uploads".
//   node send-cards.mjs     (from the folder that holds media-keys.json, guests.json and build/qr-links.csv)
import fs from 'node:fs';
import path from 'node:path';

const HERE = process.cwd();
const K = JSON.parse(fs.readFileSync(path.join(HERE, 'media-keys.json'), 'utf8')).upload;
if (!K || !K.url || !K.admin) { console.log('The upload service is not set up yet.'); process.exit(1); }
const G = JSON.parse(fs.readFileSync(path.join(HERE, 'guests.json'), 'utf8'));
const cards = [];
for (const g of G.groups) for (const c of (g.cards && g.cards.length ? g.cards : [{ code: g.code, names: null }]))
  cards.push({ code: String(c.code).toLowerCase(), who: c.names ? c.names.join(' & ') : g.label.replace(/ \/ /g, ' & '), link: '' });

// the private links (with the page password in them) come from build/qr-links.csv, when it's there
const csvPath = path.join(HERE, 'build', 'qr-links.csv');
if (fs.existsSync(csvPath)) {
  const rows = [];
  for (const line of fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).filter(Boolean)) {
    const cells = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ',') { cells.push(cur); cur = ''; } else cur += ch;
    }
    cells.push(cur); rows.push(cells);
  }
  const head = rows.shift().map(h => h.trim().toLowerCase()), ci = head.indexOf('code'), li = head.indexOf('qr_link');
  for (const r of rows) { const c = cards.find(x => x.code === String(r[ci] || '').toLowerCase()); if (c && li >= 0) c.link = r[li] || ''; }
}
const r = await fetch(K.url.replace(/\/$/, '') + '/cards', { method: 'POST', headers: { authorization: 'Bearer ' + K.admin, 'content-type': 'application/json' }, body: JSON.stringify({ cards }) });
console.log(r.ok ? `Sent the list of ${cards.length} cards to your wedding inbox.` : `Couldn't send the card list (the service answered ${r.status}).`);
