// Guest uploads for the private thank-you page (seid.co/thanks/).
// The page sends photos and videos here; they land in a PRIVATE R2 bucket (no public URL), so
// nothing a guest uploads can be seen by anyone until Peter downloads it with "Get guest uploads".
//
//   guests (need UPLOAD_TOKEN, which lives only inside the password-locked page):
//     POST /put?name=&from=            small file in one go (≤ 90 MB)
//     POST /mpu/create  {name,from}    big file (videos): start a multipart upload
//     PUT  /mpu/part?key=&id=&n=       one part (≤ 90 MB; the page sends 50 MB parts)
//     POST /mpu/complete {key,id,parts}
//     POST /mpu/abort    {key,id}
//     POST /done {from,photos,videos}  after a batch: one phone notification for Peter (Bark or ntfy.sh)
//     POST /open {g,who}               the page asks on every visit: is this card's link on? (also counts it;
//                                      the first visit of a card sends Peter a notification with its names)
//     POST /message {id,g,who,text}    "Send us a note": kept under _msgs/ and sent to Peter's phone. The page
//                                      makes the id, so a resend after a dropped connection is never doubled.
//   Peter and Summer (ADMIN_TOKEN, kept only in media-keys.json on Peter's Mac, or the dashboard
//   password DASH_PASSWORD that the dashboard page at seid.co/wedding/inbox/ asks for):
//     GET  /messages                   every note, newest first
//     POST /messages/delete {id}       remove one note
//     POST /uploads/delete {keys}      remove photos/videos guests sent
//     GET  /cards  POST /cards {cards}  the list of cards (code, names, link), sent by "Set up guest uploads"
//     GET  /list?cursor=               what has been uploaded
//     GET  /get?key=                   download one file
//     GET  /links                      visits per card code, and which links are switched off
//     POST /links/off {code,off}       switch one card's link off (or back on)
//     POST /links/reset {code}         forget a card's visits (its next visit alerts Peter again)
//
// Secrets: UPLOAD_TOKEN, ADMIN_TOKEN, DASH_PASSWORD, BARK_KEY or NTFY_TOPIC (optional; wrangler secret put). Bucket binding: UP.
const MAX_FILE = 5 * 1024 ** 3;        // 5 GB per file (R2 multipart: up to 10,000 parts)
const MAX_PART = 90 * 1024 ** 2;       // below the Workers 100 MB request-body limit
const OK_EXT = /\.(jpe?g|png|heic|heif|gif|webp|tiff?|dng|raw|cr2|cr3|nef|arw|mov|mp4|m4v|3gp|avi|mkv|webm|hevc)$/i;

const json = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...h } });

function cors(req, env) {
  const o = req.headers.get('origin') || '';
  const allow = (env.ALLOW_ORIGINS || 'https://seid.co').split(',').map(s => s.trim());
  return allow.includes(o) ? {
    'access-control-allow-origin': o, 'vary': 'origin',
    'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-max-age': '86400',
  } : {};
}

// same-length compare, so the token can't be guessed a character at a time
function same(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const bearer = req => (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');

// keep names tidy and safe: "2026-12-11/Melanie & Eric/k3j9x2-IMG_3194.jpeg"
const clean = (s, n) => String(s || '').normalize('NFC').replace(/[\u0000-\u001f\/\\:*?"<>|#%{}^~\[\]`]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
function newKey(name, from) {
  const file = clean(name, 120) || 'file';
  if (!OK_EXT.test(file)) return null;
  const who = clean(from, 80) || 'Someone';
  const day = new Date().toISOString().slice(0, 10);
  const rnd = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
  return `${day}/${who}/${rnd}-${file}`;
}
const typeOf = name => {
  const e = (name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase() || '';
  return ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', gif: 'image/gif', webp: 'image/webp',
    mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v', webm: 'video/webm' })[e] || 'application/octet-stream';
};
// a multipart key must be one this service made (date/who/rnd-file), never an arbitrary path
// link visits and switches live beside the uploads, under _links/ (never listed as uploads)
const LINKS = '_links/';
const codeOf = s => String(s || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 16) || '-';
async function readJSON(env, key, dflt) { const o = await env.UP.get(key); return o ? o.json().catch(() => dflt) : dflt; }
// A phone notification for Peter: through Bark (iPhone app; secret BARK_KEY) if set, else ntfy.sh (NTFY_TOPIC).
async function notify(env, title, body, tag) {
  if (env.BARK_KEY) return fetch(`https://api.day.app/${encodeURIComponent(env.BARK_KEY)}/${encodeURIComponent(title)}/${encodeURIComponent(body)}?group=wedding`);
  if (env.NTFY_TOPIC) return fetch('https://ntfy.sh/' + env.NTFY_TOPIC, { method: 'POST', headers: { title, tags: tag }, body });
}
// Peter's Mac (ADMIN_TOKEN) or the dashboard (DASH_PASSWORD). Wrong passwords are slowed down and, past
// 40 in an hour, the dashboard password stops working for the rest of that hour.
const MSGS = '_msgs/';
async function isAdmin(req, env) {
  const t = bearer(req);
  if (same(t, env.ADMIN_TOKEN)) return true;
  if (!env.DASH_PASSWORD || !t) return false;
  const k = '_auth/fails-' + new Date().toISOString().slice(0, 13) + '.json';
  const fails = await readJSON(env, k, 0);
  if (fails < 40 && same(t, env.DASH_PASSWORD)) return true;
  await env.UP.put(k, JSON.stringify(fails + 1));
  await new Promise(r => setTimeout(r, 600));
  return false;
}
const isOurKey = k => typeof k === 'string' && /^\d{4}-\d{2}-\d{2}\/[^/]{1,80}\/[a-z2-9]{6}-[^/]{1,120}$/.test(k);

// "Seattle, WA" in the US, "London, United Kingdom"-style elsewhere (country code only, to keep it short)
function placeOf(cf) {
  if (!cf) return '';
  const city = clean(cf.city, 60), reg = clean(cf.regionCode || cf.region, 40), ctry = clean(cf.country, 4);
  return [city, ctry === 'US' ? reg : (reg && city ? '' : reg), ctry && ctry !== 'US' ? ctry : ''].filter(Boolean).join(', ');
}

export default {
  async fetch(req, env, ctx) {
    const h = cors(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: h['access-control-allow-origin'] ? 204 : 403, headers: h });
    const u = new URL(req.url), q = u.searchParams, path = u.pathname;
    try {
      // ----- Peter -----
      if (path === '/messages/delete' || path === '/uploads/delete' || path === '/cards') {
        if (!await isAdmin(req, env)) return json({ error: 'not allowed' }, 401, h);
        if (path === '/cards') {
          if (req.method === 'POST') {
            const b = await req.json().catch(() => ({}));
            const cards = (Array.isArray(b.cards) ? b.cards : []).slice(0, 500).map(c => ({ code: codeOf(c.code), who: clean(c.who, 120), link: /^https:\/\/seid\.co\//.test(c.link || '') ? String(c.link).slice(0, 400) : '' }));
            await env.UP.put('_cards.json', JSON.stringify(cards));
            return json({ ok: true, n: cards.length }, 200, h);
          }
          return json({ cards: await readJSON(env, '_cards.json', []) }, 200, h);
        }
        const b = await req.json().catch(() => ({}));
        if (path === '/messages/delete') {
          if (!/^\d{13}-[a-z0-9]{6,16}$/.test(String(b.id || ''))) return json({ error: 'bad id' }, 400, h);
          await env.UP.delete(MSGS + b.id + '.json');
          return json({ ok: true }, 200, h);
        }
        const keys = (Array.isArray(b.keys) ? b.keys : []).map(String).filter(k => k && !k.startsWith('_')).slice(0, 1000);
        if (keys.length) await env.UP.delete(keys);
        return json({ ok: true, n: keys.length }, 200, h);
      }
      if (path === '/messages' && req.method === 'GET') {
        if (!await isAdmin(req, env)) return json({ error: 'not allowed' }, 401, h);
        const out = []; let cursor;
        do {
          const r = await env.UP.list({ prefix: MSGS, cursor, limit: 1000 });
          await Promise.all(r.objects.map(async o => { const m = await readJSON(env, o.key, null); if (m) out.push(m); }));
          cursor = r.truncated ? r.cursor : null;
        } while (cursor);
        out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
        return json({ messages: out }, 200, h);
      }
      if (path === '/links' || path === '/links/off' || path === '/links/reset') {
        if (!await isAdmin(req, env)) return json({ error: 'not allowed' }, 401, h);
        if (path === '/links/reset' && req.method === 'POST') {
          const b = await req.json().catch(() => ({}));
          await env.UP.delete(LINKS + 'opens/' + codeOf(b.code) + '.json');
          return json({ ok: true }, 200, h);
        }
        if (path === '/links/off' && req.method === 'POST') {
          const b = await req.json().catch(() => ({})), c = codeOf(b.code);
          const off = new Set(await readJSON(env, LINKS + 'off.json', []));
          b.off === false ? off.delete(c) : off.add(c);
          await env.UP.put(LINKS + 'off.json', JSON.stringify([...off]));
          return json({ ok: true, off: [...off] }, 200, h);
        }
        const opens = {}; let cursor;
        do {
          const r = await env.UP.list({ prefix: LINKS + 'opens/', cursor, limit: 1000 });
          await Promise.all(r.objects.map(async o => { opens[o.key.slice((LINKS + 'opens/').length, -5)] = await readJSON(env, o.key, null); }));
          cursor = r.truncated ? r.cursor : null;
        } while (cursor);
        return json({ opens, off: await readJSON(env, LINKS + 'off.json', []) }, 200, h);
      }
      if (path === '/list' || path === '/get') {
        if (!await isAdmin(req, env)) return json({ error: 'not allowed' }, 401, h);
        if (path === '/list') {
          const r = await env.UP.list({ cursor: q.get('cursor') || undefined, limit: 1000, include: ['customMetadata'] });
          return json({ items: r.objects.filter(o => !o.key.startsWith('_')).map(o => ({ key: o.key, size: o.size, uploaded: o.uploaded, from: o.customMetadata?.from || '' })), cursor: r.truncated ? r.cursor : null }, 200, h);
        }
        const key = q.get('key') || '';
        if (key.startsWith('_')) return json({ error: 'not found' }, 404, h);
        const o = await env.UP.get(key);
        if (!o) return json({ error: 'not found' }, 404, h);
        return new Response(o.body, { headers: { ...h, 'content-type': q.get('view') ? typeOf(key) : 'application/octet-stream', 'content-length': String(o.size) } });
      }

      // ----- guests -----
      if (!same(bearer(req), env.UPLOAD_TOKEN)) return json({ error: 'not allowed' }, 401, h);
      if (path === '/open' && req.method === 'POST') {
        const b = await req.json().catch(() => ({})), c = codeOf(b.g);
        const off = (await readJSON(env, LINKS + 'off.json', [])).includes(c);
        if (b.peek) return json({ off }, 200, h);   // Summer & Peter looking from the inbox: not counted, no alert
        const who = clean(b.who, 80);
        ctx.waitUntil((async () => {   // count the visit (a rare lost count is fine)
          const k = LINKS + 'opens/' + c + '.json', now = new Date().toISOString();
          const old = await readJSON(env, k, null), v = old || { n: 0, first: now };
          v.n++; v.last = now; if (off) v.blocked = (v.blocked || 0) + 1; if (who) v.who = who;
          // rough place of the visit (Cloudflare's city guess; the IP address itself is never stored)
          const place = placeOf(req.cf);
          if (place) { const ps = (v.places || []).filter(x => x.p !== place); ps.unshift({ p: place, n: 1 + (((v.places || []).find(x => x.p === place) || {}).n || 0), last: now }); v.places = ps.slice(0, 6); }
          await env.UP.put(k, JSON.stringify(v));
          // the first time a card's page is opened: one phone notification for Peter, with whose card it is
          if (!old && who && !off) await notify(env, 'Thank-you page opened', `${who} opened their thank-you page${place ? ' (' + place + ')' : ''}.`, 'envelope');
        })().catch(() => {}));
        return json({ off }, 200, h);
      }
      if (path === '/message' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const id = String(b.id || ''), text = String(b.text || '').replace(/\r\n?/g, '\n').trim().slice(0, 5000);
        if (!/^\d{13}-[a-z0-9]{6,16}$/.test(id) || !text) return json({ error: 'bad message' }, 400, h);
        const k = MSGS + id + '.json';
        if (await env.UP.head(k)) return json({ ok: true }, 200, h);   // already have it (a resend)
        const who = clean(b.who, 120) || 'Someone';
        await env.UP.put(k, JSON.stringify({ id, at: new Date().toISOString(), g: codeOf(b.g), who, text }));
        ctx.waitUntil(notify(env, `Note from ${who}`, text.length > 400 ? text.slice(0, 400) + '…' : text, 'love_letter').catch(() => {}));
        return json({ ok: true }, 200, h);
      }
      if (path === '/put' && req.method === 'POST') {
        const len = +req.headers.get('content-length') || 0;
        if (!len || len > MAX_PART) return json({ error: 'too big for one go' }, 413, h);
        const key = newKey(q.get('name'), q.get('from'));
        if (!key) return json({ error: 'only photos and videos, please' }, 415, h);
        await env.UP.put(key, req.body, { httpMetadata: { contentType: typeOf(key) }, customMetadata: { from: clean(q.get('from'), 80) } });
        return json({ ok: true, key }, 200, h);
      }
      if (path === '/mpu/create' && req.method === 'POST') {
        const b = await req.json();
        if (b.size && b.size > MAX_FILE) return json({ error: 'too big' }, 413, h);
        const key = newKey(b.name, b.from);
        if (!key) return json({ error: 'only photos and videos, please' }, 415, h);
        const m = await env.UP.createMultipartUpload(key, { httpMetadata: { contentType: typeOf(key) }, customMetadata: { from: clean(b.from, 80) } });
        return json({ key, id: m.uploadId }, 200, h);
      }
      if (path === '/mpu/part' && req.method === 'PUT') {
        const key = q.get('key'), n = +q.get('n');
        if (!isOurKey(key) || !(n >= 1 && n <= 10000)) return json({ error: 'bad part' }, 400, h);
        const len = +req.headers.get('content-length') || 0;
        if (!len || len > MAX_PART) return json({ error: 'part too big' }, 413, h);
        const p = await env.UP.resumeMultipartUpload(key, q.get('id')).uploadPart(n, req.body);
        return json({ n: p.partNumber, etag: p.etag }, 200, h);
      }
      if (path === '/mpu/complete' && req.method === 'POST') {
        const b = await req.json();
        if (!isOurKey(b.key) || !Array.isArray(b.parts)) return json({ error: 'bad request' }, 400, h);
        const parts = b.parts.map(p => ({ partNumber: +p.n, etag: String(p.etag) }));
        await env.UP.resumeMultipartUpload(b.key, b.id).complete(parts);
        return json({ ok: true, key: b.key }, 200, h);
      }
      if (path === '/mpu/abort' && req.method === 'POST') {
        const b = await req.json();
        if (isOurKey(b.key)) await env.UP.resumeMultipartUpload(b.key, b.id).abort().catch(() => {});
        return json({ ok: true }, 200, h);
      }
      if (path === '/done' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const n = k => Math.max(0, Math.min(9999, +b[k] || 0));
        const p = n('photos'), v = n('videos');
        if (p + v > 0) {
          const what = [p && `${p} photo${p === 1 ? '' : 's'}`, v && `${v} video${v === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
          ctx.waitUntil(notify(env, 'New wedding photos', `${clean(b.from, 80) || 'Someone'} sent ${what}. Run "Get guest uploads" to see them.`, 'camera').catch(() => {}));
        }
        return json({ ok: true }, 200, h);
      }
      return json({ error: 'not found' }, 404, h);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500, h);
    }
  },
};
