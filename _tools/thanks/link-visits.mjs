// Shows how often each card's link has been opened, and lets you switch a link off (or back on).
// A switched-off link shows "This link isn't active anymore" instead of the page.
//   node link-visits.mjs            (from the folder that holds media-keys.json and guests.json)
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';

const HERE = process.cwd();
const K = JSON.parse(fs.readFileSync(path.join(HERE, 'media-keys.json'), 'utf8')).upload;
if (!K || !K.url || !K.admin) { console.log('The upload service is not set up yet. Run "Set up guest uploads" first.'); process.exit(1); }
const api = K.url.replace(/\/$/, ''), auth = { authorization: 'Bearer ' + K.admin };
const G = JSON.parse(fs.readFileSync(path.join(HERE, 'guests.json'), 'utf8'));
const cards = [];
for (const g of G.groups) for (const c of (g.cards && g.cards.length ? g.cards : [{ code: g.code, names: null }]))
  cards.push({ code: c.code.toLowerCase(), who: c.names ? c.names.join(' & ') : g.label.replace(/ \/ /g, ' & ') });

const day = s => s ? new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + new Date(s).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
async function get() {
  const r = await fetch(api + '/links', { headers: auth });
  if (!r.ok) throw new Error('the service answered ' + r.status + (r.status === 404 || r.status === 401 ? ' (run "Set up guest uploads" once to update it)' : ''));
  return r.json();
}
function show({ opens, off }) {
  const rows = cards.map(c => ({ ...c, v: opens[c.code] || null, off: off.includes(c.code) }));
  rows.sort((a, b) => (b.v ? b.v.n : 0) - (a.v ? a.v.n : 0) || a.who.localeCompare(b.who));
  console.log('\n  #   opens  last opened        card');
  rows.forEach((r, i) => console.log(`${String(i + 1).padStart(3)}   ${String(r.v ? r.v.n : 0).padStart(5)}  ${day(r.v && r.v.last).padEnd(17)}  ${r.who}${r.off ? '   [SWITCHED OFF' + (r.v && r.v.blocked ? `, turned away ${r.v.blocked}×` : '') + ']' : ''}`));
  const other = Object.entries(opens).filter(([c]) => !cards.some(x => x.code === c));
  const n = other.reduce((s, [, v]) => s + (v ? v.n : 0), 0);
  if (n) console.log(`\n  ${n} visit${n === 1 ? '' : 's'} without a card's own code (they see "This link isn't active").`);
  const seen = rows.filter(r => r.v).length;
  console.log(`\n  ${seen} of ${rows.length} cards opened so far.`);
  return rows;
}
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
try {
  let rows = show(await get());
  for (;;) {
    const a = (await rl.question('\nType a number to switch that link off or back on, r and a number (like r12) to reset its visits,\nor just press Return to finish: ').catch(() => '')).trim().toLowerCase();
    if (!a) break;
    const reset = a.startsWith('r');
    const r = rows[+a.replace(/^r\s*/, '') - 1]; if (!r) { console.log('No card with that number.'); continue; }
    if (reset) {
      const ok = (await rl.question(`Reset the visits for ${r.who}? Their next visit will notify you again. (y/n) `).catch(() => '')).trim().toLowerCase().startsWith('y');
      if (!ok) continue;
      const res = await fetch(api + '/links/reset', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ code: r.code }) });
      console.log(res.ok ? `${r.who}: visits reset.` : `That didn't work (${res.status}${res.status === 401 ? '; run "Set up guest uploads" once to update the service' : ''}).`);
      rows = show(await get()); continue;
    }
    const yes = (await rl.question(`${r.off ? 'Switch back ON' : 'Switch OFF'} the link for ${r.who}? (y/n) `)).trim().toLowerCase().startsWith('y');
    if (!yes) continue;
    const res = await fetch(api + '/links/off', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ code: r.code, off: !r.off }) });
    if (!res.ok) { console.log('That didn\'t work (' + res.status + ').'); continue; }
    console.log(`${r.who}: link is now ${r.off ? 'ON' : 'OFF'}.`);
    rows = show(await get());
  }
} catch (e) { console.log('\nCouldn\'t reach the service: ' + e.message); }
rl.close();
