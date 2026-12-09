// ══════════════════════════════════════════════════════════════════════
//  SOURCING — RFQs out to brokers (netCOMPONENTS sellers), replies back in, AI ranking, vendor scorecard
//  Dec 2026. Mounted by index.js under /sourcing/* (session required). Cron: scheduled() → syncReplies.
//
//  Flow:  RFQ (code S1042) → /sellers ranks every NC seller → rep reviews → browser sends Gmail from the rep's
//         own mailbox with  Subject "[IT-S1042] RFQ …"  +  Reply-To: rep, sourcing+S1042@intransittech.com
//         → sourcing@ is an alias of John's mailbox → cron reads it with the hub token (gmail.modify),
//         labels it "Sourcing/S1042 MPN", AI-extracts price/qty/DC/lead/flags → src_quotes → /analyze ranks.
//
//  Vendor key = email domain (free-mail domains like 126.com/qq.com/gmail.com → the full address),
//  so one broker = one row whether we met them through NC, ICS, or a cold email.
// ══════════════════════════════════════════════════════════════════════

const RADAR = 'https://intransit-radar.intransit-sales.workers.dev';
const HUB = 'https://intransit-hub.intransit-sales.workers.dev';
const SOURCING_ADDR = 'sourcing@intransittech.com';
const ANTHROPIC_API = 'https://api.anthropic.com/v1/messages';
const MODEL_FAST = 'claude-haiku-5-5';     // reply extraction, input parsing — high volume, cheap
const MODEL_SMART = 'claude-sonnet-5-5';   // best-option analysis, vendor summaries — low volume
const CODE_BASE = 1000;                    // rfq id 1 → S1001
const FREE_MAIL = /^(?:vip\.)?(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mac|qq|126|163|139|188|sina|sohu|yeah|foxmail|aliyun|tom|21cn|hotmail\.co|naver|daum|hanmail|rediffmail|mail|gmx|protonmail|proton|zoho)\./i;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS src_rfqs (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, created_by TEXT, created_at TEXT,
     customer TEXT, mpn TEXT, mfr TEXT, qty INTEGER, target REAL, need_by TEXT, dc_req TEXT, notes TEXT, show_target INTEGER DEFAULT 0,
     status TEXT DEFAULT 'draft', award_quote_id INTEGER, ai_json TEXT, ai_at TEXT, updated_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_src_rfqs_mpn ON src_rfqs (mpn)`,
  `CREATE TABLE IF NOT EXISTS src_sends (id INTEGER PRIMARY KEY AUTOINCREMENT, rfq_id INTEGER, vendor_key TEXT, vendor_name TEXT, sid INTEGER,
     email TEXT, channel TEXT, sent_by TEXT, sent_at TEXT, gmail_id TEXT, thread_id TEXT, status TEXT, listing TEXT,
     replied_at TEXT, reply_hours REAL, followups INTEGER DEFAULT 0, last_followup_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_src_sends_rfq ON src_sends (rfq_id)`,
  `CREATE INDEX IF NOT EXISTS idx_src_sends_vendor ON src_sends (vendor_key)`,
  `CREATE TABLE IF NOT EXISTS src_quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, rfq_id INTEGER, send_id INTEGER, vendor_key TEXT, vendor_name TEXT,
     email TEXT, gmail_id TEXT, thread_id TEXT, received_at TEXT, kind TEXT, mpn TEXT, mfr TEXT, qty INTEGER, price REAL, currency TEXT,
     dc TEXT, lead_time TEXT, lead_days INTEGER, condition TEXT, coo TEXT, packaging TEXT, moq INTEGER, terms TEXT, valid TEXT,
     flags TEXT, summary TEXT, excerpt TEXT, has_attachment INTEGER, risk INTEGER, created_at TEXT, status TEXT DEFAULT 'active')`,
  `CREATE INDEX IF NOT EXISTS idx_src_quotes_rfq ON src_quotes (rfq_id)`,
  `CREATE INDEX IF NOT EXISTS idx_src_quotes_vendor ON src_quotes (vendor_key)`,
  `CREATE TABLE IF NOT EXISTS src_inbox (gmail_id TEXT PRIMARY KEY, rfq_id INTEGER, vendor_key TEXT, from_addr TEXT, subject TEXT,
     received_at TEXT, kind TEXT, processed_at TEXT, error TEXT)`,
  `CREATE TABLE IF NOT EXISTS src_vendors (vendor_key TEXT PRIMARY KEY, name TEXT, sid INTEGER, emails TEXT, country TEXT,
     tag TEXT, tag_reason TEXT, tag_by TEXT, tag_at TEXT, ai_summary TEXT, ai_at TEXT, profile TEXT, updated_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_src_vendors_sid ON src_vendors (sid)`,
  `CREATE TABLE IF NOT EXISTS src_events (id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_key TEXT, rfq_id INTEGER, quote_id INTEGER,
     type TEXT, value REAL, note TEXT, by_email TEXT, at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_src_events_vendor ON src_events (vendor_key)`,
  `CREATE TABLE IF NOT EXISTS src_state (k TEXT PRIMARY KEY, v TEXT)`,
  // ERAI company lookup per vendor (filled from John's logged-in ERAI session; ERAI has no API for us)
  `CREATE TABLE IF NOT EXISTS src_erai (vendor_key TEXT PRIMARY KEY, company TEXT, city TEXT, member INTEGER, a INTEGER, d INTEGER, rp INTEGER, it INTEGER, ai INTEGER,
     found INTEGER, query TEXT, checked_at TEXT)`,
];
let _schemaOk = false;
async function ensureSchema(env) {
  if (_schemaOk) return;
  for (const s of SCHEMA) await env.DB.prepare(s).run();
  await env.DB.prepare('ALTER TABLE src_quotes ADD COLUMN questions TEXT').run().catch(() => {});   // Dec 9: what the vendor asked us
  await env.DB.prepare('ALTER TABLE src_vendors ADD COLUMN est_year INTEGER').run().catch(() => {});  // Dec 9: year founded (NC profile)
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS src_po_hist (vkey TEXT PRIMARY KEY, crm_ids TEXT, crm_name TEXT, pos INTEGER, total REAL, first_po TEXT, last_po TEXT, last_po_num TEXT, updated_at TEXT)`).run();   // Dec 9: CRM purchase history (pushed from RDS02)
  await env.DB.prepare('ALTER TABLE src_vendors ADD COLUMN nc_year INTEGER').run().catch(() => {});
  await env.DB.prepare('ALTER TABLE src_rfqs ADD COLUMN ai_chat TEXT').run().catch(() => {});   // Dec 9: Ask-AI chat per RFQ   // Dec 9: year registered on netCOMPONENTS
  _schemaOk = true;
}

// ── helpers ───────────────────────────────────────────────────────────
const nowIso = () => new Date().toISOString();
const codeOf = id => 'S' + (CODE_BASE + id);
const idOfCode = c => { const m = String(c || '').match(/S?(\d{4,})/i); return m ? +m[1] - CODE_BASE : null; };
const mpnKey = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const num = v => { const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, '')); return isFinite(n) ? n : null; };
const clip = (s, n) => String(s || '').slice(0, n);
export function vendorKeyOf(email) {
  const e = String(email || '').trim().toLowerCase();
  const d = e.split('@')[1] || '';
  if (!d) return '';
  return FREE_MAIL.test(d) ? e : d;
}
function parseJsonLoose(t) {
  if (!t) return null;
  const s = String(t).replace(/^```(?:json)?/m, '').replace(/```\s*$/m, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}
async function claude(env, model, system, user, maxTokens = 1200) {
  const r = await fetch(ANTHROPIC_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('AI ' + r.status + ' ' + clip(JSON.stringify(j.error || j), 200));
  return (j.content || []).map(c => c.text || '').join('');
}
// Worker→worker on the same account must go through service bindings (a plain fetch to *.workers.dev returns CF error 1042)
const viaBinding = (svc, url, init) => (svc ? svc.fetch(new Request(url, init)) : fetch(url, init));
async function radar(env, path) {
  const r = await viaBinding(env.RADAR, RADAR + path, { headers: { Authorization: 'Bearer ' + env.HUB_SECRET, 'User-Agent': 'intransit-worker-sourcing' } });
  const t = await r.text();
  if (!r.ok) throw new Error('Radar ' + r.status + ' ' + clip(t, 200));
  return JSON.parse(t);
}
async function hubGmailToken(env) {
  const r = await viaBinding(env.HUB, HUB + '/api/gmail-token', { headers: { Authorization: 'Bearer ' + env.HUB_SECRET, 'User-Agent': 'intransit-worker-sourcing' } });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error('hub gmail token unavailable (' + r.status + ')');
  return j.access_token;
}
async function gmail(tok, path, opts = {}) {
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path, {
    ...opts, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (!r.ok) throw new Error('Gmail ' + r.status + ' ' + clip(await r.text(), 160));
  return r.json();
}
const st = async (env, k, d = null) => ((await env.DB.prepare('SELECT v FROM src_state WHERE k = ?').bind(k).first()) || { v: d }).v;
const setSt = (env, k, v) => env.DB.prepare('INSERT OR REPLACE INTO src_state (k, v) VALUES (?, ?)').bind(k, String(v)).run();

// ── vendor stats (one SQL pass for many vendors) ──────────────────────
async function vendorStats(env, keys) {
  const out = {};
  keys = [...new Set(keys.filter(Boolean))];
  for (let i = 0; i < keys.length; i += 80) {
    const part = keys.slice(i, i + 80), qs = part.map(() => '?').join(',');
    const sends = await env.DB.prepare(`SELECT vendor_key, COUNT(*) n, SUM(replied_at IS NOT NULL) replied, AVG(reply_hours) avg_h, MAX(sent_at) last_sent
        FROM src_sends WHERE vendor_key IN (${qs}) GROUP BY vendor_key`).bind(...part).all();
    const quotes = await env.DB.prepare(`SELECT vendor_key, COUNT(*) n, SUM(kind = 'quote') quotes, SUM(kind = 'no_stock') nostock, AVG(risk) risk
        FROM src_quotes WHERE vendor_key IN (${qs}) GROUP BY vendor_key`).bind(...part).all();
    const wins = await env.DB.prepare(`SELECT q.vendor_key, COUNT(*) n FROM src_rfqs r JOIN src_quotes q ON q.id = r.award_quote_id
        WHERE q.vendor_key IN (${qs}) GROUP BY q.vendor_key`).bind(...part).all();
    const ev = await env.DB.prepare(`SELECT vendor_key, SUM(type = 'rating' AND value > 0) up, SUM(type = 'rating' AND value < 0) down,
        SUM(type = 'quality_issue') quality, SUM(type = 'po') pos FROM src_events WHERE vendor_key IN (${qs}) GROUP BY vendor_key`).bind(...part).all();
    const v = await env.DB.prepare(`SELECT vendor_key, name, country, tag, tag_reason, ai_summary, est_year, nc_year FROM src_vendors WHERE vendor_key IN (${qs})`).bind(...part).all();
    for (const k of part) out[k] = { sent: 0, replied: 0, avg_h: null, quotes: 0, nostock: 0, wins: 0, up: 0, down: 0, quality: 0, pos: 0 };
    for (const r of sends.results || []) Object.assign(out[r.vendor_key], { sent: r.n, replied: r.replied || 0, avg_h: r.avg_h, last_sent: r.last_sent });
    for (const r of quotes.results || []) Object.assign(out[r.vendor_key], { quotes: r.quotes || 0, nostock: r.nostock || 0, risk: r.risk });
    for (const r of wins.results || []) out[r.vendor_key].wins = r.n;
    for (const r of ev.results || []) Object.assign(out[r.vendor_key], { up: r.up || 0, down: r.down || 0, quality: r.quality || 0, pos: r.pos || 0 });
    const er = await env.DB.prepare(`SELECT * FROM src_erai WHERE vendor_key IN (${qs})`).bind(...part).all();
    for (const r of er.results || []) out[r.vendor_key].erai = { found: !!r.found, company: r.company, city: r.city, member: !!r.member,
      a: r.a || 0, d: r.d || 0, rp: r.rp || 0, it: r.it || 0, ai: r.ai || 0,
      // ERAI codes (John): A alerts, D disputes, RP reported bad parts = active negatives; AI archived incidents; IT identity theft (someone posing as them)
      reports: (r.a || 0) + (r.d || 0) + (r.rp || 0), archived: r.ai || 0, how: r.query || '', checked_at: r.checked_at };
    for (const r of v.results || []) Object.assign(out[r.vendor_key], { name: r.name, country: r.country, tag: r.tag, tag_reason: r.tag_reason, ai_summary: r.ai_summary, est_year: r.est_year || null, nc_year: r.nc_year || null });
    const nameKeys = {};
    const qn = await env.DB.prepare(`SELECT vendor_key, vendor_name FROM src_quotes WHERE vendor_key IN (${qs}) GROUP BY vendor_key, vendor_name`).bind(...part).all();
    for (const r of qn.results || []) { const nk = normCo(r.vendor_name || ''); if (nk && nk.length >= 5 && !String(r.vendor_name).includes('@')) nameKeys['name:' + nk] = nameKeys['name:' + nk] || r.vendor_key; }
    for (const k of part) { const nk = normCo(out[k].name || ''); if (nk && nk.length >= 4) nameKeys['name:' + nk] = k; }
    const pk = part.concat(Object.keys(nameKeys));
    const phRows = [];
    for (let j = 0; j < pk.length; j += 90) { const ch = pk.slice(j, j + 90); const ph = await env.DB.prepare(`SELECT * FROM src_po_hist WHERE vkey IN (${ch.map(() => '?').join(',')})`).bind(...ch).all(); phRows.push(...(ph.results || [])); }
    phRows.sort((x, y) => String(x.vkey).startsWith('name:') - String(y.vkey).startsWith('name:'));   // domain matches first
    for (const r of phRows) {
      const k = out[r.vkey] ? r.vkey : nameKeys[r.vkey]; if (!k) continue;
      if (out[k].po_hist && String(r.vkey).startsWith('name:')) continue;   // a domain match beats a name match
      out[k].po_hist = { pos: r.pos, total: r.total, first: r.first_po, last: r.last_po, last_num: r.last_po_num, crm_name: r.crm_name, by_name: String(r.vkey).startsWith('name:') };
    }
  }
  return out;
}

// ── seller ranking: explainable points, no AI cost per search ─────────
// Returns 0-100 plus the reasons that moved it. Blacklisted sellers stay visible (greyed) but are never pre-selected.
function dcYear(dc) {
  const s = String(dc || '').trim(); if (!s) return null;
  let m = s.match(/^(20\d{2})/); if (m) return +m[1];
  m = s.match(/^(\d{2})\+?$/) || s.match(/^(\d{2})\d{2}\+?$/); if (m) return 2000 + +m[1];
  return null;
}
function scoreSeller(s, need, stats, prof) {
  let pts = 40; const why = [];
  const yr = new Date().getFullYear();
  // stock fit
  if (need && s.qty) {
    if (s.qty >= need) { pts += 18; why.push('covers full qty'); }
    else { const r = s.qty / need; pts += Math.round(18 * r); why.push(`${Math.round(r * 100)}% of qty`); }
  }
  if (s.section === 'instock') { pts += 6; why.push(s.auth ? 'authorized stock' : 'in-stock listing'); } else why.push('brokered listing');
  if (s.auth) pts += 4;
  // freshness
  const up = Date.parse(s.uploaded); const age = isFinite(up) ? (Date.now() - up) / 864e5 : null;
  if (age != null) { if (age <= 7) { pts += 8; why.push('uploaded this week'); } else if (age <= 30) pts += 5; else if (age <= 90) pts += 2; else { pts -= 4; why.push('stale upload'); } }
  const y = dcYear(s.dc); if (y && y >= yr - 2) { pts += 5; why.push('DC ' + s.dc); } else if (y && y < yr - 5) { pts -= 3; why.push('old DC ' + s.dc); }
  // marketplace reputation
  if (s.sqrs) { pts += Math.round((s.sqrs - 3) * 5); if (s.sqrs >= 4.2) why.push('SQRS ' + s.sqrs + '★'); if (s.sqrs < 3) why.push('low SQRS ' + s.sqrs + '★'); }
  if (s.reg && yr - s.reg >= 10) { pts += 4; why.push('on NC since ' + s.reg); } else if (s.reg && yr - s.reg <= 1) { pts -= 4; why.push('new on NC (' + s.reg + ')'); }
  if (prof && prof.certs && prof.certs.some(c => /AS ?9120|AS ?6081|ISO ?9001/i.test(c))) { pts += 4; why.push(prof.certs.filter(c => /AS|ISO/i.test(c)).map(c => c.split(':')[0]).slice(0, 2).join('+')); }
  // our history with them
  if (stats) {
    if (stats.sent >= 3) {
      const rr = stats.replied / stats.sent;
      pts += Math.round((rr - 0.4) * 20);
      why.push(`replied ${stats.replied}/${stats.sent}`);
      if (stats.avg_h != null && stats.avg_h <= 6) { pts += 4; why.push('fast (' + Math.round(stats.avg_h) + 'h)'); }
    } else if (stats.replied) why.push(`replied ${stats.replied}/${stats.sent}`);
    if (stats.wins) { pts += Math.min(10, stats.wins * 5); why.push(stats.wins + ' won'); }
    if (stats.up) { pts += Math.min(8, stats.up * 4); why.push('👍' + stats.up); }
    if (stats.down) { pts -= Math.min(20, stats.down * 8); why.push('👎' + stats.down); }
    if (stats.quality) { pts -= Math.min(40, stats.quality * 20); why.push('⚠ ' + stats.quality + ' quality issue' + (stats.quality > 1 ? 's' : '')); }
    if (stats.tag === 'preferred') { pts += 15; why.unshift('★ preferred'); }
    if (stats.tag === 'blacklist') { pts = 0; why.unshift('⛔ blacklisted' + (stats.tag_reason ? ': ' + stats.tag_reason : '')); }
    // John Dec 9: active ERAI reports (alerts / disputes / bad parts) = huge red flag, 99% of the time not an option
    const er = stats.erai;
    if (er && er.found && er.reports > 0) { pts = Math.min(pts, 5); why.unshift('⛔ ERAI ' + er.reports + ' report' + (er.reports > 1 ? 's' : '')); }
  }
  return { score: Math.max(0, Math.min(100, Math.round(pts))), why };
}

// ── /sourcing/sellers?mpn=&qty=&rfq= ──────────────────────────────────
// Dec 8 2026 v2 (John): netCOMPONENTS + IC Source + franchise (FindChips) in ONE list, variants (-REEL, -R7 …) included with the
// exact MPN each seller lists, the same lot listed on NC and ICS collapsed into one line (redundancy), several emails per seller.
const CO_WORDS = /\b(limited|ltd|co|company|inc|incorporated|llc|l\.l\.c|corp|corporation|gmbh|srl|s\.r\.l|sl|s\.l|pte|plc|bv|b\.v|ag|sa|s\.a|kg|group|the|intl|international)\b/g;
export function normCo(n) {
  return String(n || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[.,&'"’]/g, ' ').replace(CO_WORDS, ' ').replace(/[^a-z0-9一-鿿]+/g, ' ').trim().replace(/\s+/g, ' ');
}
const ageDays = l => l.age_days != null ? l.age_days : (isFinite(Date.parse(l.uploaded)) ? Math.max(0, Math.round((Date.now() - Date.parse(l.uploaded)) / 864e5)) : null);
// supplier age: est_year = founded (NC profile), nc_year = joined netCOMPONENTS. Only for vendors we already track or that have an NC id.
async function rememberAge(env, rows) {
  const yr = new Date().getFullYear(), ok = y => (y = parseInt(y, 10)) > 1900 && y <= yr ? y : null;
  const st = [];
  for (const r of rows) {
    const est = ok(r.est), nc = ok(r.nc);
    if (!r.vk || (!est && !nc) || (/^(nc|co):/.test(r.vk) && !r.sid)) continue;
    st.push(env.DB.prepare(`INSERT INTO src_vendors (vendor_key, name, sid, est_year, nc_year, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(vendor_key) DO UPDATE SET est_year = COALESCE(excluded.est_year, src_vendors.est_year), nc_year = COALESCE(MIN(excluded.nc_year, COALESCE(src_vendors.nc_year, 9999)), src_vendors.nc_year),
      sid = COALESCE(src_vendors.sid, excluded.sid), name = COALESCE(src_vendors.name, excluded.name)`).bind(r.vk, clip(r.name, 120), +r.sid || null, est, nc, nowIso()));
  }
  for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
}

async function sellers(env, mpn, need, rfqId, profilesCap) {
  if (!mpn) throw new Error('mpn required');
  const want = mpnKey(mpn);
  const q = encodeURIComponent(mpn);
  const [nc, ics, fr] = await Promise.all([
    radar(env, '/api/src/sellers?mpn=' + q).catch(e => ({ rows: [], error: String(e.message || e) })),
    radar(env, '/api/src/ics-sellers?mpn=' + q).catch(e => ({ rows: [], error: String(e.message || e) })),
    radar(env, '/api/src/franchise?mpn=' + q).catch(e => ({ rows: [], error: String(e.message || e) })),
  ]);
  // every listing whose part STARTS WITH the MPN (exact + packaging/suffix variants)
  const rel = r => mpnKey(r.part).startsWith(want);
  const L = [
    ...(nc.rows || []).filter(rel).map(r => ({ src: 'NC', part: r.part, exact: mpnKey(r.part) === want, qty: r.qty || 0, dc: r.dc || '', mfr: r.mfr || '', ctr: String(r.ctr || '').replace(/<.*$/, '').trim(),
      region: r.region, section: r.section, auth: !!r.auth, uploaded: r.uploaded, desc: r.desc || '', price: r.price, supplier: r.supplier, sid: r.sid, mrfq: r.mrfq, sqrs: r.sqrs, reg: r.reg })),
    ...(ics.rows || []).filter(rel).map(r => ({ src: 'ICS', part: r.part, exact: mpnKey(r.part) === want, qty: r.qty || 0, dc: r.dc || '', mfr: r.mfr || '', ctr: r.ctr || '',
      region: r.region, section: r.franchise ? 'franchise' : r.section, auth: !!r.franchise, uploaded: r.uploaded, age_days: r.age_days, price: r.price, supplier: String(r.supplier || '').replace(/\s*\(F\)\s*$/, ''), cid: r.cid })),
    ...(fr.rows || []).filter(rel).filter(r => r.qty > 0 || r.authorized).map(r => ({ src: 'FC', part: r.part, exact: mpnKey(r.part) === want, qty: r.qty || 0, dc: '', mfr: r.mfr || '', ctr: '',
      section: r.authorized ? 'franchise' : 'instock', auth: !!r.authorized, price: r.price, currency: r.currency, breaks: r.breaks, link: r.link, supplier: r.supplier })),
  ];
  // group by company (name normalized across platforms), collapse identical lots (same part + qty) listed on several platforms
  const ent = x => String(x || '').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  for (const l of L) l.supplier = ent(l.supplier);
  const G = new Map();
  for (const l of L) {
    const k = normCo(l.supplier); if (!k) continue;
    let s = G.get(k);
    if (!s) G.set(k, s = { key: k, supplier: l.supplier, sids: new Set(), cids: new Set(), lots: new Map(), srcs: new Set(), franchise: false });
    if (l.src === 'NC' && l.supplier.length >= s.supplier.length) s.supplier = l.supplier;   // NC names are the most complete
    if (l.sid) s.sids.add(l.sid); if (l.cid) s.cids.add(l.cid);
    s.srcs.add(l.src); if (l.section === 'franchise') s.franchise = true;
    let lk = mpnKey(l.part) + '|' + l.qty;
    if (!s.lots.has(lk) && l.qty > 0) {
      for (const [k2, o] of s.lots) if (mpnKey(o.part) === mpnKey(l.part) && !o.srcs.includes(l.src) && o.qty > 0 && Math.abs(o.qty - l.qty) / Math.max(o.qty, l.qty) <= 0.12) {
        lk = k2; o.qty_alt = Math.min(o.qty, l.qty); o.qty = Math.max(o.qty, l.qty); l.qty = o.qty; break;
      }
    }
    const cur = s.lots.get(lk);
    if (!cur) s.lots.set(lk, { ...l, srcs: [l.src] });
    else {
      if (!cur.srcs.includes(l.src)) cur.srcs.push(l.src);
      for (const f of ['dc', 'mfr', 'ctr', 'desc', 'price']) if (!cur[f] && l[f]) cur[f] = l[f];
      if ((Date.parse(l.uploaded) || 0) > (Date.parse(cur.uploaded) || 0)) cur.uploaded = l.uploaded;
      if (l.section === 'instock' && cur.section === 'brokered') cur.section = 'instock';
      cur.dup = true;
    }
  }
  let list = [...G.values()].map(s => {
    const lots = [...s.lots.values()].sort((a, b) => (b.exact - a.exact) || b.qty - a.qty);
    const exactLots = lots.filter(l => l.exact);
    const best = exactLots[0] || lots[0];
    const nl = lots.find(l => l.src === 'NC' || l.srcs.includes('NC'));
    return {
      key: s.key, supplier: s.supplier, sid: [...s.sids][0] || null, cid: [...s.cids][0] || null, srcs: [...s.srcs], franchise: s.franchise,
      listings: lots.map(l => ({ part: l.part, exact: l.exact, qty: l.qty, qty_alt: l.qty_alt || null, dc: l.dc, mfr: l.mfr, srcs: l.srcs, section: l.section, uploaded: l.uploaded || null,
        age: ageDays(l), ctr: l.ctr, region: l.region || null, price: l.price ?? null, currency: l.currency || null, link: l.link || null, desc: l.desc || '' })),
      qty: exactLots.reduce((a, l) => a + l.qty, 0), qty_all: lots.reduce((a, l) => a + l.qty, 0),
      variant_only: !exactLots.length, variants: [...new Set(lots.filter(l => !l.exact).map(l => l.part))],
      part: best.part, dc: best.dc, section: best.section, auth: lots.some(l => l.auth), uploaded: best.uploaded, ctr: best.ctr || (nl && nl.ctr) || '',
      price: lots.map(l => l.price).filter(x => x > 0).sort((a, b) => a - b)[0] || null, currency: best.currency || null, link: lots.find(l => l.link)?.link || null,
      sqrs: (nl && nl.sqrs) || L.find(x => x.sid && s.sids.has(x.sid))?.sqrs || null, reg: L.find(x => x.sid && s.sids.has(x.sid))?.reg || null,
      mrfq: L.some(x => x.sid && s.sids.has(x.sid) && x.mrfq), dup_lots: lots.filter(l => l.dup).length,
    };
  });
  // NC profiles (emails, certs, terms) for the most promising sellers that have an NC id; cached ones are free
  const order = list.filter(s => s.sid && !s.franchise).map(s => [s.sid, scoreSeller({ ...s, qty: s.qty || s.qty_all }, need, null, null).score]).sort((a, b) => b[1] - a[1]).map(x => x[0]);
  const prof = order.length ? await radar(env, `/api/src/suppliers?ids=${order.slice(0, 60).join(',')}&cap=${profilesCap}`).catch(e => ({ suppliers: {}, error: String(e.message || e) })) : { suppliers: {} };
  const P = prof.suppliers || {};
  // emails for sellers without an NC profile: IC Source want-to-buy posts + vendors we already know by name
  const noProf = list.filter(s => !(s.sid && P[s.sid] && !P[s.sid].error));
  const known = noProf.length ? await viaBinding(env.RADAR, RADAR + '/api/src/known-emails', { method: 'POST', headers: { Authorization: 'Bearer ' + env.HUB_SECRET, 'Content-Type': 'application/json', 'User-Agent': 'intransit-worker-sourcing' },
    body: JSON.stringify({ names: noProf.map(s => s.supplier).slice(0, 80) }) }).then(r => r.json()).catch(() => ({})) : {};
  // IC Source "Send Email" addresses already looked up (cached, no IC Source page loads here — the UI's Load-more fetches new ones)
  const icsCids = list.filter(s => s.cid).map(s => s.cid);
  const icsMail = icsCids.length ? await radar(env, `/api/src/ics-emails?mpn=${q}&max=0&cids=${icsCids.slice(0, 120).join(',')}`).catch(() => ({ emails: {} })) : { emails: {} };
  for (const s of list) if (s.cid && (icsMail.emails || {})[s.cid]) known[s.supplier] = [...new Set([...(known[s.supplier] || []), ...icsMail.emails[s.cid]])];
  const keyBySid = {}, vByName = {};
  const sids = list.map(x => x.sid).filter(Boolean);
  for (let i = 0; i < sids.length; i += 90) {
    const part = sids.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT vendor_key, sid FROM src_vendors WHERE sid IN (${part.map(() => '?').join(',')})`).bind(...part).all();
    for (const x of r.results || []) keyBySid[x.sid] = x.vendor_key;
  }
  const vrows = (await env.DB.prepare('SELECT vendor_key, name, emails FROM src_vendors WHERE name IS NOT NULL').all()).results || [];
  for (const v of vrows) vByName[normCo(v.name)] = v;
  for (const s of list) {
    const p = s.sid && P[s.sid] && !P[s.sid].error ? P[s.sid] : null;
    s.profile = p ? { emails: p.emails, certs: p.certs, countries: p.countries, established: p.established, min_order: (p.offices || []).map(o => o.min_order).find(Boolean) || null,
      pay_terms: (p.offices || []).map(o => o.pay_terms).filter(Boolean)[0] || '', sales: (p.offices || []).flatMap(o => o.sales).slice(0, 8), website: (p.offices || [])[0]?.website || '' } : null;
    const kv = vByName[s.key];
    const em = [...new Set([...((p && p.emails) || []), ...(known[s.supplier] || []), ...String(kv?.emails || '').split(',').map(x => x.trim().toLowerCase()).filter(x => x.includes('@'))])];
    s.emails = em;
    s.email = em.find(e => /^sales\d*@/.test(e)) || em.find(e => /sales|rfq|quote/.test(e.split('@')[0])) || em[0] || null;
    s.vendor_key = (s.sid && keyBySid[s.sid]) || kv?.vendor_key || (s.email ? vendorKeyOf(s.email) : (s.sid ? 'nc:' + s.sid : 'co:' + s.key));
  }
  await rememberAge(env, list.map(s => ({ vk: s.vendor_key, name: s.supplier, sid: s.sid, est: s.profile && s.profile.established, nc: s.reg }))).catch(() => {});
  const stats = await vendorStats(env, list.map(s => s.vendor_key));
  let sentTo = new Set();
  if (rfqId) { const r = await env.DB.prepare('SELECT vendor_key FROM src_sends WHERE rfq_id = ?').bind(rfqId).all(); sentTo = new Set((r.results || []).map(x => x.vendor_key)); }
  for (const s of list) {
    const sc = scoreSeller({ ...s, qty: s.qty || s.qty_all }, need, stats[s.vendor_key], s.profile);
    let score = sc.score; const why = sc.why;
    if (s.variant_only) { score = Math.max(0, score - 6); why.unshift('variant only: ' + s.variants.slice(0, 2).join(', ')); }
    else if (s.variants.length) why.push('+ ' + s.variants.slice(0, 2).join(', '));
    if (s.srcs.includes('NC') && s.srcs.includes('ICS')) why.push(s.dup_lots ? 'same lot on NC + ICS' : 'on NC + ICS');
    if (s.franchise) why.unshift('franchise / online');
    s.score = score; s.why = why; s.stats = stats[s.vendor_key];
    s.already_sent = sentTo.has(s.vendor_key);
    s.blacklisted = stats[s.vendor_key]?.tag === 'blacklist';
    s.erai_bad = !!(stats[s.vendor_key]?.erai?.found && stats[s.vendor_key].erai.reports > 0);
  }
  list.sort((a, b) => (a.franchise - b.franchise) || b.score - a.score || b.qty - a.qty);
  // default selection: best 10 brokers we can email, not blacklisted, not already sent on this RFQ (franchise = buy online, never pre-picked)
  let picked = 0;
  for (const s of list) { s.pick = !s.franchise && !s.blacklisted && !s.erai_bad && !s.already_sent && !!s.email && picked < 10; if (s.pick) picked++; }
  const fran = list.filter(s => s.franchise);
  return {
    mpn, need, fetched_at: nowIso(), sellers: list,
    sources: { nc: { rows: (nc.rows || []).length, kept: L.filter(l => l.src === 'NC').length, error: nc.error || null, note: nc.note || null },
               ics: { rows: (ics.rows || []).length, kept: L.filter(l => l.src === 'ICS').length, error: ics.error || null, note: ics.note || null },
               fc: { rows: (fr.rows || []).length, kept: L.filter(l => l.src === 'FC').length, error: fr.error || null, note: fr.note || null } },
    listings: L.length, profiles_pending: list.filter(x => !x.franchise && !(x.emails && x.emails.length) && (x.sid || x.cid)).length,
    market: summarizeMarket(list.filter(s => !s.franchise), fran),
  };
}
function summarizeMarket(list, fran) {
  const prices = list.map(s => s.price).filter(Boolean).sort((a, b) => a - b);
  const fp = (fran || []).filter(s => s.price && (!s.currency || s.currency === 'USD')).map(s => s.price).sort((a, b) => a - b);
  return { sellers: list.length, total_qty: list.reduce((a, s) => a + (s.qty || 0), 0), total_qty_all: list.reduce((a, s) => a + (s.qty_all || 0), 0),
    instock_sellers: list.filter(s => s.section === 'instock').length, both_platforms: list.filter(s => s.srcs.includes('NC') && s.srcs.includes('ICS')).length,
    franchise: (fran || []).length, franchise_stock: (fran || []).reduce((a, s) => a + (s.qty || 0), 0), franchise_low: fp[0] || null,
    low_price: prices[0] || null, median_price: prices.length ? prices[Math.floor(prices.length / 2)] : null };
}

// ── RFQ CRUD ──────────────────────────────────────────────────────────
async function createRfq(env, b, by) {
  const mpn = clip(String(b.mpn || '').trim().toUpperCase(), 60);
  if (!mpn) throw new Error('Part number required');
  const r = await env.DB.prepare(`INSERT INTO src_rfqs (created_by, created_at, customer, mpn, mfr, qty, target, need_by, dc_req, notes, show_target, status, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?, 'draft', ?)`).bind(by, nowIso(), clip(b.customer, 120), mpn, clip(b.mfr, 60), +b.qty || null, num(b.target),
    clip(b.need_by, 20), clip(b.dc_req, 40), clip(b.notes, 1000), b.show_target ? 1 : 0, nowIso()).run();
  const id = r.meta.last_row_id;
  await env.DB.prepare('UPDATE src_rfqs SET code = ? WHERE id = ?').bind(codeOf(id), id).run();
  return getRfq(env, id);
}
async function listRfqs(env, q) {
  const where = [], args = [];
  if (q.status && q.status !== 'all') { where.push('r.status = ?'); args.push(q.status); }
  if (q.mine) { where.push('r.created_by = ?'); args.push(q.mine); }
  if (q.owners) { where.push(`LOWER(r.created_by) IN (${q.owners.map(() => '?').join(',')})`); args.push(...q.owners); }
  if (q.search) { where.push('(r.mpn LIKE ? OR r.customer LIKE ? OR r.code LIKE ?)'); const s = '%' + q.search + '%'; args.push(s, s, s); }
  const rows = await env.DB.prepare(`SELECT r.*, (SELECT COUNT(*) FROM src_sends s WHERE s.rfq_id = r.id) sent,
      (SELECT COUNT(DISTINCT vendor_key) FROM src_quotes q WHERE q.rfq_id = r.id) replied,
      (SELECT COUNT(*) FROM src_quotes q WHERE q.rfq_id = r.id AND q.kind = 'quote' AND q.price > 0) quotes,
      (SELECT MIN(price) FROM src_quotes q WHERE q.rfq_id = r.id AND q.kind = 'quote' AND q.price > 0 AND q.status = 'active' AND COALESCE(q.currency,'USD') = 'USD' AND COALESCE(q.risk,0) < 70) best_price,
      (SELECT MAX(received_at) FROM src_quotes q WHERE q.rfq_id = r.id) last_reply
      FROM src_rfqs r ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.id DESC LIMIT 300`).bind(...args).all();
  return { rfqs: (rows.results || []).map(r => ({ ...r, ai_json: undefined, ai_headline: (parseJsonLoose(r.ai_json) || {}).headline || null })) };
}
async function teamMarket(env, owners, search) {
  // other reps' parts: MPN + quote stats only (no code, customer, target, notes, owner)
  const args = [...owners]; let extra = '';
  if (search) { extra = ' AND r.mpn LIKE ?'; args.push('%' + search + '%'); }
  const rows = (await env.DB.prepare(`SELECT r.mpn, MAX(r.qty) qty, COUNT(DISTINCT q.vendor_key) vendors,
      SUM(q.kind = 'quote' AND q.price > 0) quotes,
      MIN(CASE WHEN q.kind = 'quote' AND q.price > 0 AND q.status = 'active' AND COALESCE(q.currency,'USD') = 'USD' AND COALESCE(q.risk,0) < 70 THEN q.price END) best_price,
      MAX(q.received_at) last_reply
      FROM src_rfqs r JOIN src_quotes q ON q.rfq_id = r.id
      WHERE LOWER(r.created_by) NOT IN (${owners.map(() => '?').join(',')})${extra}
      GROUP BY UPPER(r.mpn) ORDER BY last_reply DESC LIMIT 100`).bind(...args).all()).results || [];
  return rows;
}
async function getRfq(env, id) {
  const r = await env.DB.prepare('SELECT * FROM src_rfqs WHERE id = ?').bind(id).first();
  if (!r) throw new Error('RFQ not found');
  const sends = (await env.DB.prepare('SELECT * FROM src_sends WHERE rfq_id = ? ORDER BY id').bind(id).all()).results || [];
  const quotes = (await env.DB.prepare('SELECT * FROM src_quotes WHERE rfq_id = ? ORDER BY (kind = \'quote\') DESC, price IS NULL, price, received_at').bind(id).all()).results || [];
  const stats = await vendorStats(env, [...sends.map(s => s.vendor_key), ...quotes.map(q => q.vendor_key)]);
  return { rfq: { ...r, ai: parseJsonLoose(r.ai_json), ai_json: undefined, ai_chat: safeArr(r.ai_chat) }, sends, quotes: quotes.map(q => ({ ...q, flags: safeArr(q.flags), questions: safeArr(q.questions) })), vendors: stats,
    team_quotes: await teamQuotes(env, r.mpn, [r.id]) };
}
const safeArr = s => { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
async function updateRfq(env, id, b, by) {
  const cur = await env.DB.prepare('SELECT * FROM src_rfqs WHERE id = ?').bind(id).first();
  if (!cur) throw new Error('RFQ not found');
  const f = {};
  for (const k of ['customer', 'mfr', 'need_by', 'dc_req', 'notes', 'status']) if (b[k] !== undefined) f[k] = clip(b[k], k === 'notes' ? 1000 : 120);
  if (b.qty !== undefined) f.qty = +b.qty || null;
  if (b.target !== undefined) f.target = num(b.target);
  if (b.show_target !== undefined) f.show_target = b.show_target ? 1 : 0;
  if (b.award_quote_id !== undefined) {
    f.award_quote_id = +b.award_quote_id || null;
    if (f.award_quote_id) {
      f.status = 'awarded';
      const q = await env.DB.prepare('SELECT vendor_key, price FROM src_quotes WHERE id = ? AND rfq_id = ?').bind(f.award_quote_id, id).first();
      if (!q) throw new Error('Quote not on this RFQ');
      await env.DB.prepare('INSERT INTO src_events (vendor_key, rfq_id, quote_id, type, value, note, by_email, at) VALUES (?,?,?,?,?,?,?,?)')
        .bind(q.vendor_key, id, f.award_quote_id, 'po', q.price, 'Awarded ' + cur.code, by, nowIso()).run();
    }
  }
  const keys = Object.keys(f);
  if (keys.length) await env.DB.prepare(`UPDATE src_rfqs SET ${keys.map(k => k + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`).bind(...keys.map(k => f[k]), nowIso(), id).run();
  return getRfq(env, id);
}

// The browser sends from the rep's own Gmail, then logs each result here
async function logSends(env, id, list, by) {
  const rfq = await env.DB.prepare('SELECT id, status FROM src_rfqs WHERE id = ?').bind(id).first();
  if (!rfq) throw new Error('RFQ not found');
  const st = [];
  for (const s of (list || []).slice(0, 60)) {
    // several addresses for one seller go out as ONE email ("a@x.com, b@x.com"); the vendor is keyed on the first
    const first = String(s.email || '').split(',')[0].trim();
    const vk = s.vendor_key && !/^(nc|co):/.test(s.vendor_key) ? s.vendor_key : vendorKeyOf(first) || s.vendor_key;
    st.push(env.DB.prepare(`INSERT INTO src_sends (rfq_id, vendor_key, vendor_name, sid, email, channel, sent_by, sent_at, gmail_id, thread_id, status, listing)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, vk, clip(s.vendor_name, 120), +s.sid || null, clip(String(s.email || '').toLowerCase(), 300), s.channel || 'gmail', by, nowIso(),
      s.gmail_id || null, s.thread_id || null, s.status || 'sent', clip(JSON.stringify(s.listing || {}), 600)));
    // remember the vendor (name, NC id, emails) so the next search maps the seller to its history
    st.push(env.DB.prepare(`INSERT INTO src_vendors (vendor_key, name, sid, emails, country, updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(vendor_key) DO UPDATE SET name = COALESCE(src_vendors.name, excluded.name), sid = COALESCE(src_vendors.sid, excluded.sid),
        emails = CASE WHEN instr(COALESCE(src_vendors.emails,''), excluded.emails) > 0 THEN src_vendors.emails ELSE trim(COALESCE(src_vendors.emails,'') || ',' || excluded.emails, ',') END,
        country = COALESCE(src_vendors.country, excluded.country), updated_at = excluded.updated_at`)
      .bind(vk, clip(s.vendor_name, 120), +s.sid || null, clip(String(s.email || '').toLowerCase().replace(/\s+/g, ''), 300), clip(s.country, 40), nowIso()));
  }
  if (rfq.status === 'draft') st.push(env.DB.prepare("UPDATE src_rfqs SET status = 'sent', updated_at = ? WHERE id = ?").bind(nowIso(), id));
  for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
  return getRfq(env, id);
}
async function markFollowups(env, id, sendIds) {
  for (const sid of (sendIds || []).slice(0, 60))
    await env.DB.prepare('UPDATE src_sends SET followups = followups + 1, last_followup_at = ? WHERE id = ? AND rfq_id = ?').bind(nowIso(), +sid, id).run();
  return getRfq(env, id);
}

// ── AI: paste anything (customer email, BOM, chat) → RFQ lines ────────
async function parseInput(env, text) {
  const sys = `You extract electronic-component sourcing lines from pasted text (customer RFQ emails, BOMs, chat, spreadsheets).
Return ONLY JSON: {"lines":[{"mpn":"","mfr":"","qty":0,"target":null,"dc_req":"","notes":""}],"customer":"","need_by":""}
Rules: mpn exactly as written (keep dashes/suffixes, drop spaces); qty integer pcs ("2.5k"→2500, "1 reel" → leave 0 and note it);
target = unit price in USD if given, else null; ignore our own signature/quoted history; max 50 lines; never invent parts.`;
  const out = await claude(env, MODEL_FAST, sys, clip(text, 12000), 2000);
  const j = parseJsonLoose(out) || { lines: [] };
  j.lines = (j.lines || []).filter(l => l && l.mpn).slice(0, 50);
  return j;
}

// ── replies: sourcing@ (alias of John's mailbox) → src_quotes ─────────
function b64dec(s) {
  const bin = atob(String(s || '').replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder('utf-8').decode(bytes);
}
function walkParts(p, acc) {
  if (!p) return acc;
  const mt = (p.mimeType || '').toLowerCase();
  if (p.filename && p.body && (p.body.attachmentId || p.body.size)) acc.files.push({ name: p.filename, type: mt, size: p.body.size || 0 });
  else if (mt === 'text/plain' && p.body?.data) acc.plain.push(b64dec(p.body.data));
  else if (mt === 'text/html' && p.body?.data) acc.html.push(b64dec(p.body.data));
  for (const c of p.parts || []) walkParts(c, acc);
  return acc;
}
function htmlToText(h) {
  return String(h || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
    .replace(/<td[^>]*>/gi, ' | ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
// cut quoted history: everything from the first "On … wrote:" / "From:" header / "-----Original" / Chinese 发件人 / line of ">" quotes
export function newestPart(t) {
  const lines = String(t || '').split(/\r?\n/);
  const out = [];
  for (const l of lines) {
    if (/^\s*(On .{6,120}wrote:|-{2,}\s*Original Message|From:\s.+|发件人[:：]|寄件者[:：]|\*From:\*|________________)/i.test(l) && out.join('').trim().length > 4) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').trim();
}
const hdr = (m, n) => ((m.payload?.headers || []).find(h => h.name.toLowerCase() === n.toLowerCase()) || {}).value || '';
function codeFromMsg(m) {
  const to = [hdr(m, 'To'), hdr(m, 'Cc'), hdr(m, 'Delivered-To'), hdr(m, 'X-Original-To')].join(' ');
  const a = to.match(/sourcing\+S?(\d{4,})@/i); if (a) return +a[1] - CODE_BASE;
  const s = hdr(m, 'Subject').match(/IT-S(\d{4,})/i); if (s) return +s[1] - CODE_BASE;
  return null;
}
const EXTRACT_SYS = `You read a broker/supplier's reply to our RFQ for electronic components and extract the offer.
Return ONLY JSON:
{"kind":"quote|no_stock|question|declined|auto_reply|other",
 "offers":[{"mpn":"","mfr":"","qty":0,"price":0,"currency":"USD","dc":"","lead_time":"","lead_days":null,"condition":"","coo":"","packaging":"","moq":0,"terms":"","valid":""}],
 "flags":["short red-flag phrases"], "risk":0, "summary":"one short line in English", "language":"en",
 "questions":["each thing the sender asks US, as one clear English question"]}
Rules:
- price = UNIT price as a number in the stated currency; convert "RMB"/"CNY"/"¥" → currency "CNY" (do not convert the number). If only an extended total is given, divide by qty.
- One offer per distinct price/DC/condition option. Empty offers for no_stock/question/declined/auto_reply.
- lead_days: integer days if derivable ("stock"→0, "3-5 days"→5, "2 weeks"→14).
- condition: new/original, new/non-original packaging, refurbished, pulls, unknown.
- flags (be strict, these protect us from counterfeits and bad deals): "refurbished/pulls", "no COC", "100% prepayment required", "price far below market",
  "date code mismatch", "different part number offered", "lead time not stock", "partial qty only", "photos not offered", "MOQ above our qty", "escrow only", "new/unknown company".
- Only add a flag the reply text actually supports ("photos not offered" only if they refuse or never could; "escrow only" only if they insist on escrow; 可以拍照 = photos offered).
- risk 0-100 = counterfeit/deal risk from the text (0 = franchised-like clean offer, 100 = obvious scam).
- questions: every question or request the sender puts to us (target price? quantity? end customer? datasheet? photos OK? payment terms? which packaging? accept older DC?),
  rewritten as short, clear English questions (translate if needed). Empty array if they ask nothing.
- Never invent numbers. If unclear, leave null/empty.`;
async function extractReply(env, rfq, body, subject, fromAddr, files, note = '') {
  const user = `${note ? note + '\n' : ''}OUR RFQ ${rfq ? rfq.code : '(unknown)'}: MPN ${rfq?.mpn || '?'}${rfq?.mfr ? ' (' + rfq.mfr + ')' : ''}, qty ${rfq?.qty || '?'}${rfq?.target ? ', our target $' + rfq.target : ''}.
FROM: ${fromAddr}
SUBJECT: ${subject}
ATTACHMENTS: ${files.length ? files.map(f => f.name).join(', ') : 'none'}
--- REPLY (newest part) ---
${clip(body, 6000)}`;
  const out = await claude(env, MODEL_FAST, EXTRACT_SYS, user, 2000);
  const j = parseJsonLoose(out);
  if (j) return j;
  // Dec 9: Delsheng 2-lot quote came back unreadable → retry once on the smarter model
  const out2 = await claude(env, MODEL_SMART, EXTRACT_SYS, user, 2500).catch(() => '');
  return parseJsonLoose(out2) || { kind: 'other', offers: [], flags: [], summary: 'could not parse' };
}
async function labelId(env, tok, name) {
  const cacheKey = 'label:' + name;
  const c = await st(env, cacheKey); if (c) return c;
  const all = await gmail(tok, 'labels');
  let l = (all.labels || []).find(x => x.name === name);
  if (!l) l = await gmail(tok, 'labels', { method: 'POST', body: JSON.stringify({ name, labelListVisibility: 'labelShow', messageListVisibility: 'show' }) }).catch(() => null);
  if (l) await setSt(env, cacheKey, l.id);
  return l ? l.id : null;
}
export async function syncReplies(env, opts = {}) {
  await ensureSchema(env);
  const tok = await hubGmailToken(env);
  const days = opts.days || 21;
  // Open RFQs: their codes are searched explicitly (Gmail's subject:"IT-S" misses "回复：[IT-S1002]"),
  // and their MPNs pull in offers that never carried our code (IC Source RFQ responses, cortracker quotes,
  // WTB replies, replies to a rep's direct email).
  const open = (await env.DB.prepare(`SELECT id, code, mpn, created_at FROM src_rfqs WHERE status IN ('sent','quoted') AND created_at >= ? ORDER BY id DESC LIMIT 40`)
    .bind(new Date(Date.now() - days * 864e5).toISOString()).all()).results || [];
  const codeTerms = open.map(r => `"IT-${r.code}"`).join(' OR ');
  // opts.q: test-only override (server-to-server key only, see router) — e.g. a reply we sent ourselves
  const q = opts.q || `(deliveredto:${SOURCING_ADDR} OR to:${SOURCING_ADDR} OR subject:"IT-S"${codeTerms ? ' OR ' + codeTerms : ''}) newer_than:${days}d -from:intransittech.com`;
  const ids = [];
  const hint = new Map();          // gmail id → rfq found by MPN search (used only when the mail has no code)
  let pageToken = '';
  for (let p = 0; p < 5; p++) {
    const r = await gmail(tok, 'messages?maxResults=100&q=' + encodeURIComponent(q) + (pageToken ? '&pageToken=' + pageToken : ''));
    for (const m of r.messages || []) ids.push(m.id);
    if (!r.nextPageToken) break; pageToken = r.nextPageToken;
  }
  if (!opts.q) {
    for (const r of open) {
      if (!r.mpn || r.mpn.length < 5) continue;
      const since = Math.max(1, Math.ceil((Date.now() - Date.parse(r.created_at)) / 864e5) + 3);
      const mq = `"${r.mpn.replace(/"/g, '')}" newer_than:${Math.min(since, days)}d -from:intransittech.com -subject:"Request for Quote from your Website" -subject:"IT-S"`;
      const res = await gmail(tok, 'messages?maxResults=60&q=' + encodeURIComponent(mq)).catch(() => ({}));
      for (const m of res.messages || []) { if (!hint.has(m.id)) hint.set(m.id, r.id); if (!ids.includes(m.id)) ids.push(m.id); }
    }
  }
  const done = new Set();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT gmail_id FROM src_inbox WHERE gmail_id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
    for (const x of r.results || []) done.add(x.gmail_id);
  }
  const todo = ids.filter(id => !done.has(id)).slice(0, opts.max || 25);   // AI cost + CPU: 25 per run, the next run picks up the rest
  const res = { found: ids.length, new: todo.length, quotes: 0, errors: 0, items: [] };
  for (const gid of todo) {
    try {
      const m = await gmail(tok, 'messages/' + gid + '?format=full');
      let from = hdr(m, 'From');
      const subject = hdr(m, 'Subject');
      const addrOf = s => ((s.match(/<([^>]+)>/) || [])[1] || s).trim().toLowerCase();
      // portal mail (IC Source autosend, cortracker noreply …): the seller is in Reply-To
      const robot = /(^|[<\s"])(no-?reply|do-?not-?reply|autosend|notifications?|mailer)[^@]*@/i.test(from);
      if (robot && hdr(m, 'Reply-To')) {
        const ics = subject.match(/RFQ response on \S+ from (.+)$/i);
        from = (ics ? '"' + ics[1].trim() + '" ' : '') + '<' + addrOf(hdr(m, 'Reply-To').split(',')[0]) + '>';
      }
      const fromAddr = addrOf(from);
      const received = new Date(+m.internalDate || Date.now()).toISOString();
      const coded = codeFromMsg(m);
      const rid = coded || hint.get(gid) || null;
      const rfq = rid ? await env.DB.prepare('SELECT * FROM src_rfqs WHERE id = ?').bind(rid).first() : null;
      const parts = walkParts(m.payload, { plain: [], html: [], files: [] });
      const plain = parts.plain.join('\n');
      // some portals (cortracker…) send a one-line "use an HTML mail reader" text part — read the HTML instead
      const full = (plain.trim().length > 200 && !/sent in the HTML format|HTML compatible/i.test(plain)) || !parts.html.length ? plain : htmlToText(parts.html.join('\n'));
      const newest = newestPart(full);
      // "please see quote / see attached": the offer sits in the quoted part, so give the AI that too
      const body = robot ? clip(full, 6000) : newest.length > 300 ? newest : clip(newest + '\n--- earlier in this email ---\n' + full, 5000);
      const vk = vendorKeyOf(fromAddr);
      if (!rfq) {
        await env.DB.prepare('INSERT OR REPLACE INTO src_inbox (gmail_id, rfq_id, vendor_key, from_addr, subject, received_at, kind, processed_at, error) VALUES (?,?,?,?,?,?,?,?,?)')
          .bind(gid, null, vk, fromAddr, clip(subject, 200), received, 'unmatched', nowIso(), rid ? 'rfq ' + rid + ' not found' : 'no code').run();
        continue;
      }
      const x = await extractReply(env, rfq, body, subject, fromAddr, parts.files,
        coded ? '' : 'NOTE: this email was found by searching the MPN, it does not carry our RFQ code. It IS a seller offer (kind "quote") when a supplier quotes this MPN OR a packaging/suffix variant of it (e.g. -REEL, -R7, /TR, #PBF, -ND: same part, different packaging): replies to our IC Source "WTB" / "WTS match" emails, IC Source "RFQ response" emails, portal quotes, and replies to direct emails from John asking for the part all count. Supplier asking us for details/target = "question". Only return "other" for marketing, newsletters, a BUYER asking US to sell them parts, or a clearly different part.');
      // found by MPN only (no code): keep it only when it is really a seller answering about this part
      if (!coded && !['quote', 'no_stock', 'declined', 'question'].includes(x.kind)) {
        await env.DB.prepare('INSERT OR REPLACE INTO src_inbox (gmail_id, rfq_id, vendor_key, from_addr, subject, received_at, kind, processed_at, error) VALUES (?,?,?,?,?,?,?,?,?)')
          .bind(gid, rfq.id, vk, fromAddr, clip(subject, 200), received, 'ignored', nowIso(), 'mpn match, not an offer: ' + (x.kind || '?')).run();
        continue;
      }
      // match to the send: same vendor key first, then the same thread
      let send = await env.DB.prepare('SELECT * FROM src_sends WHERE rfq_id = ? AND vendor_key = ? ORDER BY id LIMIT 1').bind(rfq.id, vk).first();
      if (!send && m.threadId) send = await env.DB.prepare('SELECT * FROM src_sends WHERE rfq_id = ? AND thread_id = ? LIMIT 1').bind(rfq.id, m.threadId).first();
      const vname = send?.vendor_name || ((from.match(/^"?([^"<]+?)"?\s*</) || [])[1] || '').trim() || vk;
      const vkey = send?.vendor_key || vk;
      const stmts = [];
      const kind = ['quote', 'no_stock', 'question', 'declined', 'auto_reply', 'other'].includes(x.kind) ? x.kind : 'other';
      const offers = kind === 'quote' && (x.offers || []).length ? x.offers.slice(0, 6) : [{}];
      for (const o of offers) {
        stmts.push(env.DB.prepare(`INSERT INTO src_quotes (rfq_id, send_id, vendor_key, vendor_name, email, gmail_id, thread_id, received_at, kind, mpn, mfr, qty, price, currency,
            dc, lead_time, lead_days, condition, coo, packaging, moq, terms, valid, flags, summary, excerpt, has_attachment, risk, created_at, questions)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
          rfq.id, send?.id || null, vkey, clip(vname, 120), fromAddr, gid, m.threadId || null, received, kind,
          clip(o.mpn || rfq.mpn, 60), clip(o.mfr, 60), +o.qty || null, num(o.price), clip(o.currency || 'USD', 8), clip(o.dc, 30), clip(o.lead_time, 60),
          Number.isFinite(+o.lead_days) && o.lead_days !== null ? +o.lead_days : null, clip(o.condition, 60), clip(o.coo, 40), clip(o.packaging, 60),
          +o.moq || null, clip(o.terms, 120), clip(o.valid, 60), JSON.stringify((x.flags || []).slice(0, 8)), clip(x.summary, 300), clip(body, 1500),
          parts.files.length ? 1 : 0, Number.isFinite(+x.risk) ? Math.max(0, Math.min(100, +x.risk)) : null, nowIso(),
          JSON.stringify((x.questions || []).filter(Boolean).slice(0, 6).map(q => clip(q, 200)))));
      }
      if (send && !send.replied_at && kind !== 'auto_reply')
        stmts.push(env.DB.prepare('UPDATE src_sends SET replied_at = ?, reply_hours = ?, status = ? WHERE id = ?')
          .bind(received, Math.max(0, (Date.parse(received) - Date.parse(send.sent_at)) / 36e5), kind, send.id));
      if (rfq.status === 'sent' && kind === 'quote') stmts.push(env.DB.prepare("UPDATE src_rfqs SET status = 'quoted', updated_at = ? WHERE id = ?").bind(nowIso(), rfq.id));
      stmts.push(env.DB.prepare('INSERT OR REPLACE INTO src_inbox (gmail_id, rfq_id, vendor_key, from_addr, subject, received_at, kind, processed_at, error) VALUES (?,?,?,?,?,?,?,?,NULL)')
        .bind(gid, rfq.id, vkey, fromAddr, clip(subject, 200), received, kind, nowIso()));
      await env.DB.batch(stmts);
      // label in John's mailbox: "Sourcing/S1042 C2M0080120D" — sorts every reply for one RFQ together
      try {
        const lid = await labelId(env, tok, 'Sourcing/' + rfq.code + ' ' + rfq.mpn);
        if (lid) await gmail(tok, 'messages/' + gid + '/modify', { method: 'POST', body: JSON.stringify({ addLabelIds: [lid] }) });
      } catch (e) { /* labels are a convenience */ }
      res.quotes += kind === 'quote' ? offers.length : 0;
      res.items.push({ rfq: rfq.code, from: fromAddr, kind, price: offers[0]?.price ?? null });
    } catch (e) {
      res.errors++;
      await env.DB.prepare('INSERT OR REPLACE INTO src_inbox (gmail_id, processed_at, error) VALUES (?,?,?)').bind(gid, nowIso(), clip(String(e.message || e), 300)).run().catch(() => {});
    }
  }
  await setSt(env, 'last_sync', nowIso());
  return res;
}

// ── AI: best options for one RFQ ──────────────────────────────────────
async function analyzeRfq(env, id) {
  const d = await getRfq(env, id);
  const r = d.rfq;
  const quotes = d.quotes.filter(q => q.status === 'active');
  if (!quotes.length) throw new Error('No replies yet to analyze');
  const vend = d.vendors;
  // Dec 9: 88 replies overflowed the answer → only priced offers go in full (cheapest 45, compact); the rest are counted
  const toUsd = q => q.price == null ? null : (String(q.currency || 'USD').toUpperCase() === 'CNY' ? q.price / 7.2 : q.price);
  const priced = quotes.filter(q => q.price != null).sort((a, b) => toUsd(a) - toUsd(b));
  const offers = priced.slice(0, 45);
  const other = {}; quotes.filter(q => q.price == null).forEach(q => { other[q.kind] = (other[q.kind] || 0) + 1; });
  const lines = offers.map(q => {
    const v = vend[q.vendor_key] || {}, e = v.erai, h = v.po_hist;
    return `#${q.id} ${clip(q.vendor_name, 40)} | ${q.mpn || r.mpn} | ${q.price} ${q.currency || 'USD'} | qty ${q.qty ?? '-'} | dc ${q.dc || '-'} | lead ${q.lead_time || '-'} | cond ${q.condition || '-'} | coo ${q.coo || '-'} | risk ${q.risk ?? '-'}${(q.flags || []).length ? ' | flags ' + q.flags.slice(0, 3).join('; ') : ''}` +
      ` | hist ${v.wins || 0} won${h ? ', ' + h.pos + ' POs with us' : ''}${e && e.found ? ', ERAI ' + (e.member ? 'member' : 'listed') + (e.reports ? ' ' + e.reports + ' reports' : '') : ''}${v.tag ? ', TAG ' + v.tag : ''}`;
  }).join('\n') + (priced.length > offers.length ? `\n(+${priced.length - offers.length} more priced offers, all more expensive than the above)` : '') +
    (Object.keys(other).length ? '\nNon-priced replies: ' + Object.entries(other).map(([k, n]) => n + ' ' + k).join(', ') : '');
  if (!offers.length) throw new Error('No priced offers yet to analyze (' + quotes.length + ' replies, none with a price)');
  const sys = `You are the senior buyer at Intransit Technologies, an independent electronic-components distributor (AS/ISO style quality, counterfeit avoidance matters).
Pick the best supplier options for one RFQ. Weigh landed unit price, covering the qty, date code, lead time, condition, payment terms, risk flags and the supplier's history with us.
A price far below the others is a counterfeit warning, not a win. Blacklisted suppliers are never recommended.
ACTIVE ERAI REPORTS ("ERAI ... reports" in the line = alerts, disputes or reported bad parts) are a HUGE red flag: 99% of the time not an option. Never put them in best or backup; list them under avoid with "ERAI reports". Archived-only ERAI history is a caution, not a block. CNY prices: assume ~7.2 CNY per USD when comparing and say so.
Return ONLY JSON:
{"headline":"one line, e.g. 'Best: Yung Kung $15.50 DC19, 2,500 pcs stock'",
 "best":[{"quote_id":0,"why":"short"}], "backup":[{"quote_id":0,"why":"short"}], "avoid":[{"quote_id":0,"why":"short"}],
 "vs_target":"how the best price compares to our target / customer price",
 "counter":[{"quote_id":0,"suggested_price":0,"why":"short"}],
 "next_steps":["short imperative steps"], "questions_to_ask":[{"quote_id":0,"question":"short"}]}
Limits: best max 3, backup max 4, avoid max 6, counter max 3, next_steps max 4, questions_to_ask max 4. Each "why" under 15 words.
An offer for a different part number (e.g. -REEL vs cut tape) is fine if it is the same die and packaging the customer accepts: say so.`;
  const user = `RFQ ${r.code}: ${r.mpn}${r.mfr ? ' (' + r.mfr + ')' : ''}, need ${r.qty || '?'} pcs${r.target ? ', our target $' + r.target : ''}${r.dc_req ? ', DC req ' + r.dc_req : ''}${r.need_by ? ', need by ' + r.need_by : ''}${r.customer ? ', for ' + r.customer : ''}.
${r.notes ? 'Notes: ' + r.notes + '\n' : ''}REPLIES:
${lines}`;
  const out = await claude(env, MODEL_SMART, sys, clip(user, 16000), 3500);
  const j = parseJsonLoose(out);
  if (!j) throw new Error('AI analysis could not be read, try Re-analyze (' + clip(String(out || ''), 80) + ')');
  // never recommend a vendor with active ERAI reports, whatever the AI said
  const bad = new Set(quotes.filter(q => { const e = (vend[q.vendor_key] || {}).erai; return e && e.found && e.reports > 0; }).map(q => q.id));
  if (bad.size) {
    const moved = [];
    for (const k of ['best', 'backup']) j[k] = (j[k] || []).filter(x => { if (bad.has(+x.quote_id)) { moved.push(x); return false; } return true; });
    j.avoid = (j.avoid || []).concat(moved.filter(x => !(j.avoid || []).some(a => +a.quote_id === +x.quote_id)).map(x => ({ quote_id: x.quote_id, why: 'ERAI active reports \u2014 not an option' })));
    j.counter = (j.counter || []).filter(x => !bad.has(+x.quote_id));
  }
  await env.DB.prepare('UPDATE src_rfqs SET ai_json = ?, ai_at = ? WHERE id = ?').bind(JSON.stringify(j), nowIso(), id).run();
  return { ...(await getRfq(env, id)) };
}

// ── AI: free-form questions about one RFQ's replies (Dec 9). Chat kept on the RFQ (last 30 turns). ──
async function askRfq(env, id, b) {
  const qText = clip(String(b.question || '').trim(), 1000);
  if (!qText) throw new Error('Type a question');
  const d = await getRfq(env, id);
  const r = d.rfq, vend = d.vendors;
  const quotes = d.quotes.filter(q => q.status === 'active');
  const toUsd = q => q.price == null ? 9e9 : (String(q.currency || 'USD').toUpperCase() === 'CNY' ? q.price / 7.2 : q.price);
  const rows = quotes.slice().sort((a, b) => toUsd(a) - toUsd(b)).slice(0, 110).map(q => {
    const v = vend[q.vendor_key] || {}, e = v.erai, h = v.po_hist;
    const age = v.est_year || v.nc_year ? (new Date().getFullYear() - (v.est_year || v.nc_year)) + 'y' : '-';
    return `#${q.id} ${clip(q.vendor_name, 36)} <${q.email || ''}> | ${q.kind} | ${q.mpn || r.mpn} | ${q.price != null ? q.price + ' ' + (q.currency || 'USD') : '-'} | qty ${q.qty ?? '-'} | moq ${q.moq ?? '-'} | dc ${q.dc || '-'} | lead ${q.lead_time || '-'} | cond ${q.condition || '-'} | coo ${q.coo || '-'} | pkg ${q.packaging || '-'} | terms ${clip(q.terms, 40) || '-'} | risk ${q.risk ?? '-'}` +
      ` | ${clip(v.country || '', 20) || '-'} | age ${age} | ${h ? h.pos + ' POs with us ($' + Math.round(h.total) + ', last ' + h.last + ')' : 'never bought'} | ERAI ${e ? (e.found ? (e.member ? 'member' : 'listed') + (e.reports ? ', ' + e.reports + ' active reports' : '') + (e.ai ? ', ' + e.ai + ' archived' : '') + (e.it ? ', identity theft x' + e.it : '') : 'not in ERAI') : 'not checked'}` +
      `${(q.flags || []).length ? ' | flags ' + q.flags.slice(0, 3).join('; ') : ''}${(q.questions || []).length ? ' | they ask: ' + q.questions.slice(0, 2).join(' / ') : ''} | says: ${clip(q.summary || q.excerpt, 140)}`;
  });
  const prev = Array.isArray(r.ai_chat) ? r.ai_chat : safeArr(r.ai_chat);
  const chat = prev.slice(-10);
  const sys = `You are the senior buyer at Intransit Technologies, an independent electronic-components distributor. Answer the rep's question about the supplier replies for ONE RFQ, using ONLY the data given.
Be direct and short (plain text, max ~180 words; short bullet lines are fine). Name vendors with their price, and refer to replies as #id when useful. If the data does not say, say so; never invent stock, prices or history.
A price far below the cluster is a counterfeit warning. Vendors with active ERAI reports are a HUGE red flag (99% of the time not an option): always warn and never recommend them. CNY ≈ 7.2 per USD. Reply #ids are database ids (not sequential); the list below is ALL active replies. -REEL / -TR suffixes are packaging variants of the same part.`;
  const ctx = `RFQ ${r.code}: ${r.mpn}${r.mfr ? ' (' + r.mfr + ')' : ''}, need ${r.qty || '?'} pcs${r.target ? ', target $' + r.target : ''}${r.dc_req ? ', DC req ' + r.dc_req : ''}${r.need_by ? ', need by ' + r.need_by : ''}.
${r.notes ? 'Notes: ' + r.notes + '\n' : ''}${r.ai ? 'Earlier AI pick: ' + clip(r.ai.headline, 200) + '\n' : ''}REPLIES (${quotes.length}, cheapest first):
${rows.join('\n')}`;
  const convo = chat.map(c => `Q: ${c.q}\nA: ${c.a}`).join('\n\n');
  const user = clip(ctx, 70000) + (convo ? '\n\nEARLIER IN THIS CHAT:\n' + clip(convo, 4000) : '') + '\n\nQUESTION: ' + qText;
  const ans = String(await claude(env, MODEL_SMART, sys, user, 1200) || '').trim() || 'No answer came back, try again.';
  const next = prev.concat([{ q: qText, a: ans, by: (b.by || ''), at: nowIso() }]).slice(-30);
  await env.DB.prepare('UPDATE src_rfqs SET ai_chat = ? WHERE id = ?').bind(JSON.stringify(next), id).run();
  return { answer: ans, chat: next };
}

// ── AI: draft a counter / follow-up / PO request (text only, the rep sends it) ──
async function draftMessage(env, id, b) {
  const d = await getRfq(env, id);
  const q = b.quote_id ? d.quotes.find(x => x.id === +b.quote_id) : null;
  const kind = b.kind || 'counter';
  const sys = `You write short, polite, professional emails from an electronic-components buyer to a broker/supplier. Plain text, no subject line, no signature (it is added later).
Keep it under 90 words. If the supplier wrote in Chinese, add a short Chinese translation below the English. Never reveal our customer's name.`;
  const ask = {
    counter: `Counter-offer: their price ${q?.price} ${q?.currency || 'USD'} for ${q?.qty || d.rfq.qty} pcs ${d.rfq.mpn}. Ask if they can do ${b.price || '(a better price)'}. Ask them to confirm DC, condition and photos.`,
    followup: `Polite follow-up: we sent RFQ ${d.rfq.code} for ${d.rfq.qty || ''} pcs ${d.rfq.mpn} and have not heard back. Ask for price, qty, DC, lead time.`,
    po: `Tell them we would like to proceed with ${q?.qty || d.rfq.qty} pcs ${d.rfq.mpn} at ${q?.price} ${q?.currency || 'USD'} (DC ${q?.dc || 'as quoted'}). Ask them to hold the stock, send a PI/invoice with bank details, photos and COC, and confirm ship date.`,
    questions: `Ask these clarifying questions about their offer: ${(b.questions || []).join('; ') || 'date code, condition, packaging, COO, photos'}.`,
  }[kind] || 'Write a short note.';
  const text = await claude(env, MODEL_FAST, sys, ask + (q ? `\nTheir reply was: ${clip(q.excerpt, 800)}` : ''), 500);
  return { text: text.trim(), to: q?.email || null, thread_id: q?.thread_id || null, kind };
}

// ── vendors ───────────────────────────────────────────────────────────
async function listVendors(env, q) {
  const where = [], args = [];
  if (q.tag) { where.push('v.tag = ?'); args.push(q.tag); }
  if (q.search) { where.push('(v.name LIKE ? OR v.vendor_key LIKE ? OR v.emails LIKE ?)'); const s = '%' + q.search + '%'; args.push(s, s, s); }
  const rows = (await env.DB.prepare(`SELECT v.vendor_key, v.name, v.sid, v.emails, v.country, v.tag, v.tag_reason, v.ai_summary, v.updated_at FROM src_vendors v
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY v.updated_at DESC LIMIT 500`).bind(...args).all()).results || [];
  // also vendors that only ever replied (never in src_vendors)
  const stats = await vendorStats(env, rows.map(r => r.vendor_key));
  const out = rows.map(r => {
    const s = stats[r.vendor_key] || {};
    const rr = s.sent ? s.replied / s.sent : null;
    const grade = s.tag === 'blacklist' ? 'F' : s.quality ? 'D' : (s.sent < 3 && !s.wins) ? '—' :
      (rr >= 0.7 && (s.wins || s.up) && !s.down) ? 'A' : rr >= 0.5 ? 'B' : rr >= 0.25 ? 'C' : 'D';
    return { ...r, stats: s, reply_rate: rr, grade };
  });
  return { vendors: out };
}
async function getVendor(env, key) {
  const v = await env.DB.prepare('SELECT * FROM src_vendors WHERE vendor_key = ?').bind(key).first();
  const stats = (await vendorStats(env, [key]))[key];
  const events = (await env.DB.prepare('SELECT * FROM src_events WHERE vendor_key = ? ORDER BY id DESC LIMIT 100').bind(key).all()).results || [];
  const quotes = (await env.DB.prepare(`SELECT q.*, r.code, r.mpn rfq_mpn, r.qty rfq_qty, r.award_quote_id FROM src_quotes q JOIN src_rfqs r ON r.id = q.rfq_id
      WHERE q.vendor_key = ? ORDER BY q.id DESC LIMIT 100`).bind(key).all()).results || [];
  const sends = (await env.DB.prepare(`SELECT s.*, r.code, r.mpn FROM src_sends s JOIN src_rfqs r ON r.id = s.rfq_id WHERE s.vendor_key = ? ORDER BY s.id DESC LIMIT 100`).bind(key).all()).results || [];
  return { vendor: v || { vendor_key: key }, stats, events, quotes: quotes.map(q => ({ ...q, flags: safeArr(q.flags) })), sends };
}
async function tagVendor(env, b, by) {
  const key = String(b.vendor_key || '').toLowerCase().trim();
  if (!key) throw new Error('vendor_key required');
  const tag = ['preferred', 'blacklist', 'neutral', ''].includes(b.tag) ? (b.tag || null) : null;
  await env.DB.prepare(`INSERT INTO src_vendors (vendor_key, name, tag, tag_reason, tag_by, tag_at, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(vendor_key) DO UPDATE SET tag = excluded.tag, tag_reason = excluded.tag_reason, tag_by = excluded.tag_by, tag_at = excluded.tag_at,
      name = COALESCE(src_vendors.name, excluded.name), updated_at = excluded.updated_at`)
    .bind(key, clip(b.name, 120) || null, tag === 'neutral' ? null : tag, clip(b.reason, 300), by, nowIso(), nowIso()).run();
  await env.DB.prepare('INSERT INTO src_events (vendor_key, type, value, note, by_email, at) VALUES (?,?,?,?,?,?)')
    .bind(key, 'tag', null, (tag || 'cleared') + (b.reason ? ': ' + clip(b.reason, 300) : ''), by, nowIso()).run();
  return getVendor(env, key);
}
async function addEvent(env, b, by) {
  const key = String(b.vendor_key || '').toLowerCase().trim();
  if (!key) throw new Error('vendor_key required');
  const type = ['rating', 'note', 'quality_issue', 'po', 'late', 'great'].includes(b.type) ? b.type : 'note';
  await env.DB.prepare('INSERT INTO src_events (vendor_key, rfq_id, quote_id, type, value, note, by_email, at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(key, +b.rfq_id || null, +b.quote_id || null, type, b.value != null ? +b.value : null, clip(b.note, 1000), by, nowIso()).run();
  await env.DB.prepare('INSERT OR IGNORE INTO src_vendors (vendor_key, name, updated_at) VALUES (?,?,?)').bind(key, clip(b.name, 120) || null, nowIso()).run();
  return getVendor(env, key);
}
async function summarizeVendor(env, key) {
  const d = await getVendor(env, key);
  const s = d.stats || {};
  const sys = `You summarize an electronic-components supplier for a buying team in 2-3 short sentences: reliability, speed, price level, quality risk, and when to use or avoid them.
Be concrete (numbers). If there is little history, say so. Return plain text.`;
  const user = `Supplier ${d.vendor.name || key} (${key})${d.vendor.country ? ', ' + d.vendor.country : ''}${d.vendor.tag ? ', tagged ' + d.vendor.tag + ' (' + (d.vendor.tag_reason || '') + ')' : ''}.
Stats: RFQs sent ${s.sent || 0}, replied ${s.replied || 0}, avg reply ${s.avg_h ? Math.round(s.avg_h) + 'h' : '-'}, quotes ${s.quotes || 0}, no-stock ${s.nostock || 0}, won ${s.wins || 0}, 👍${s.up || 0} 👎${s.down || 0}, quality issues ${s.quality || 0}.
Recent quotes: ${d.quotes.slice(0, 12).map(q => `${q.code} ${q.mpn} ${q.price ?? '-'}${q.currency || ''} dc ${q.dc || '-'} ${q.kind}${q.award_quote_id === q.id ? ' (WON)' : ''}${q.flags.length ? ' flags:' + q.flags.join('/') : ''}`).join(' | ') || 'none'}
Team notes: ${d.events.filter(e => e.note).slice(0, 15).map(e => `${e.type}${e.value != null ? '(' + e.value + ')' : ''}: ${e.note}`).join(' | ') || 'none'}`;
  const text = (await claude(env, MODEL_SMART, sys, clip(user, 8000), 300)).trim();
  await env.DB.prepare(`INSERT INTO src_vendors (vendor_key, ai_summary, ai_at, updated_at) VALUES (?,?,?,?)
      ON CONFLICT(vendor_key) DO UPDATE SET ai_summary = excluded.ai_summary, ai_at = excluded.ai_at`).bind(key, text, nowIso(), nowIso()).run();
  return getVendor(env, key);
}

// ── dashboard numbers ─────────────────────────────────────────────────
async function overview(env) {
  const o = await env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM src_rfqs WHERE status IN ('draft','sent','quoted')) open_rfqs,
      (SELECT COUNT(*) FROM src_sends WHERE sent_at > datetime('now','-7 day')) sent_7d,
      (SELECT COUNT(*) FROM src_quotes WHERE created_at > datetime('now','-7 day') AND kind = 'quote') quotes_7d,
      (SELECT COUNT(*) FROM src_inbox WHERE kind = 'unmatched') unmatched,
      (SELECT COUNT(*) FROM src_vendors WHERE tag = 'blacklist') blacklisted,
      (SELECT COUNT(*) FROM src_vendors WHERE tag = 'preferred') preferred`).first();
  return { ...o, last_sync: await st(env, 'last_sync') };
}

// ── router ────────────────────────────────────────────────────────────
// ── who may see an RFQ (Dec 9 2026, John) ─────────────────────────────
// An RFQ (customer, target, notes, who we emailed) belongs to the rep who created it. Visible to: that rep,
// their manager's team scope (sessionScope in index.js: CKaren / CMancilla / MPerezfreye see the MX team), and
// the admin (John — ADMIN and FJohn are the same login). Vendor QUOTES (vendor, price, qty, DC) are shared with
// everyone as "team quotes" so the whole team sees the market, but never with the customer / target / notes.
function seeAll(session) { return !session || !session.scope; }
function canSeeRfq(session, rfq) {
  if (!rfq) return false;
  if (seeAll(session)) return true;
  return session.scope.emails.has(String(rfq.created_by || '').toLowerCase());
}
function scopeEmails(session) { return seeAll(session) ? null : [...session.scope.emails]; }
// shared view of quotes on one part number, from RFQs the caller may NOT open: no customer / target / notes / email text
async function teamQuotes(env, mpn, excludeRfqIds, days = 120) {
  const k = mpnKey(mpn); if (k.length < 4) return [];
  const rows = (await env.DB.prepare(`SELECT q.id, q.rfq_id, q.vendor_key, q.vendor_name, q.kind, q.mpn, q.mfr, q.qty, q.price, q.currency, q.dc, q.lead_time,
      q.condition, q.coo, q.moq, q.risk, q.received_at, r.mpn rfq_mpn, r.created_by
      FROM src_quotes q JOIN src_rfqs r ON r.id = q.rfq_id
      WHERE q.status = 'active' AND q.kind IN ('quote','no_stock') AND q.received_at > ? ORDER BY q.received_at DESC LIMIT 400`)
    .bind(new Date(Date.now() - days * 864e5).toISOString()).all()).results || [];
  const ex = new Set(excludeRfqIds || []);
  const stats = await vendorStats(env, rows.map(r => r.vendor_key));
  return rows.filter(r => !ex.has(r.rfq_id) && (mpnKey(r.rfq_mpn) === k || mpnKey(r.mpn).startsWith(k) || k.startsWith(mpnKey(r.rfq_mpn))))
    .slice(0, 100).map(r => ({ ...r, rfq_id: undefined, created_by: undefined, by: String(r.created_by || '').split('@')[0], erai: (stats[r.vendor_key] || {}).erai || null, country: (stats[r.vendor_key] || {}).country || null }));
}

export async function handleSourcing(request, env, session, url, json) {
  await ensureSchema(env);
  const p = url.pathname.replace(/^\/sourcing/, '') || '/';
  const by = (session && session.email || '').toLowerCase();
  const m = request.method;
  const body = async () => (m === 'GET' ? {} : await request.json().catch(() => ({})));
  try {
    if (p === '/overview' && m === 'GET') return json(await overview(env));
    if (p === '/rfqs' && m === 'GET') {
      const out = await listRfqs(env, { status: url.searchParams.get('status'), search: url.searchParams.get('q'), mine: url.searchParams.get('mine') === '1' ? by : null, owners: scopeEmails(session) });
      out.see_all = seeAll(session);
      if (!seeAll(session)) out.team = await teamMarket(env, scopeEmails(session), url.searchParams.get('q'));
      return json(out);
    }
    if (p === '/market' && m === 'GET') {   // shared quotes on a part number (no customer / target / notes)
      const mpn = url.searchParams.get('mpn') || '';
      const own = seeAll(session) ? [] : ((await env.DB.prepare(`SELECT id FROM src_rfqs WHERE created_by IN (${scopeEmails(session).map(() => '?').join(',')})`).bind(...scopeEmails(session)).all()).results || []).map(r => r.id);
      return json({ mpn, quotes: await teamQuotes(env, mpn, own, 365) });
    }
    if (p === '/rfqs' && m === 'POST') return json(await createRfq(env, await body(), by));
    if (p === '/parse' && m === 'POST') return json(await parseInput(env, (await body()).text || ''));
    if (p === '/sellers' && m === 'GET') return json(await sellers(env, url.searchParams.get('mpn') || '', +url.searchParams.get('qty') || 0, +url.searchParams.get('rfq') || 0, Math.min(20, +url.searchParams.get('cap') || 12)));
    if (p === '/signature' && m === 'GET') {   // the rep's real Gmail signature (John's mailbox via hub token; cached 12h)
      if (!seeAll(session)) return json({ signature: null });   // admin only: the hub token is the admin mailbox
      const cached = parseJsonLoose(await st(env, 'gmail_sig', ''));
      if (cached && cached.at && Date.now() - Date.parse(cached.at) < 12 * 3600e3 && !url.searchParams.get('fresh')) return json({ signature: cached.html, at: cached.at });
      try {
        const tok = await hubGmailToken(env);
        const r = await gmail(tok, 'settings/sendAs');
        const list = (r && r.sendAs) || [];
        const def = list.find(x => x.isDefault) || {};
        const html = def.signature || '';
        if (html) await setSt(env, 'gmail_sig', JSON.stringify({ html, at: nowIso() }));
        return json({ signature: html || (cached && cached.html) || null, at: nowIso() });
      } catch (e) { return json({ signature: (cached && cached.html) || null, error: String(e.message || e) }); }
    }
    if (p === '/po-history' && m === 'POST') {   // RDS02 script pushes CRM PO totals per vendor: {rows:[{crm_id,name,emails[],www,pos,total,first_po,last_po,last_po_num}], replace:true}
      if (!seeAll(session)) return json({ error: 'Admin only' }, 403);
      const b = await body();
      const agg = {};
      const add = (k, r) => {
        if (!k) return; const a = agg[k] || (agg[k] = { ids: [], name: r.name, pos: 0, total: 0, first: null, last: null, lastNum: '' });
        a.ids.push(r.crm_id); a.pos += +r.pos || 0; a.total += +r.total || 0;
        if (r.first_po && (!a.first || r.first_po < a.first)) a.first = r.first_po;
        if (r.last_po && (!a.last || r.last_po > a.last)) { a.last = r.last_po; a.lastNum = String(r.last_po_num || ''); a.name = r.name; }
      };
      for (const r of (b.rows || [])) {
        if (!(+r.pos > 0)) continue;
        const keys = new Set();
        for (const e of (r.emails || [])) { const k = vendorKeyOf(e); if (k) keys.add(k); }
        const w = String(r.www || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[\/?#]/)[0].trim();
        if (w && w.includes('.') && !FREE_MAIL.test(w)) keys.add(w);
        const nk = normCo(r.name || ''); if (nk && nk.length >= 4) keys.add('name:' + nk);
        for (const k of keys) add(k, r);
      }
      const st = [];
      if (b.replace) st.push(env.DB.prepare('DELETE FROM src_po_hist'));
      for (const [k, a] of Object.entries(agg)) st.push(env.DB.prepare(`INSERT OR REPLACE INTO src_po_hist (vkey, crm_ids, crm_name, pos, total, first_po, last_po, last_po_num, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
        .bind(k, [...new Set(a.ids)].join(','), clip(a.name, 120), a.pos, Math.round(a.total * 100) / 100, a.first, a.last, clip(a.lastNum, 40), nowIso()));
      for (let i = 0; i < st.length; i += 80) await env.DB.batch(st.slice(i, i + 80));
      return json({ ok: true, vendors_in: (b.rows || []).length, keys: Object.keys(agg).length });
    }
    if (p === '/reparse' && m === 'POST') {   // re-read replies stored as "could not parse" (from their saved email text)
      if (!seeAll(session)) return json({ error: 'Admin only' }, 403);
      const b = await body();
      const rows = (await env.DB.prepare(`SELECT q.*, r.code, r.mpn rmpn, r.qty rqty, r.target, r.mfr rmfr FROM src_quotes q JOIN src_rfqs r ON r.id = q.rfq_id
          WHERE ${b.quote_id ? 'q.id = ?' : "q.summary = 'could not parse'"} ORDER BY q.id LIMIT 15`).bind(...(b.quote_id ? [+b.quote_id] : [])).all()).results || [];
      const done = [];
      for (const q of rows) {
        const x = await extractReply(env, { code: q.code, mpn: q.rmpn, qty: q.rqty, target: q.target, mfr: q.rmfr }, q.excerpt || '', '', q.email || '', []);
        if (!x || x.summary === 'could not parse') { done.push({ id: q.id, ok: false }); continue; }
        const kind = ['quote', 'no_stock', 'question', 'declined', 'auto_reply', 'other'].includes(x.kind) ? x.kind : 'other';
        const offers = kind === 'quote' && (x.offers || []).length ? x.offers.slice(0, 6) : [{}];
        const st2 = [env.DB.prepare('DELETE FROM src_quotes WHERE id = ?').bind(q.id)];
        for (const o of offers) st2.push(env.DB.prepare(`INSERT INTO src_quotes (rfq_id, send_id, vendor_key, vendor_name, email, gmail_id, thread_id, received_at, kind, mpn, mfr, qty, price, currency,
            dc, lead_time, lead_days, condition, coo, packaging, moq, terms, valid, flags, summary, excerpt, has_attachment, risk, created_at, questions, status)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
          q.rfq_id, q.send_id, q.vendor_key, q.vendor_name, q.email, q.gmail_id, q.thread_id, q.received_at, kind,
          clip(o.mpn || q.rmpn, 60), clip(o.mfr, 60), +o.qty || null, num(o.price), clip(o.currency || 'USD', 8), clip(o.dc, 30), clip(o.lead_time, 60),
          Number.isFinite(+o.lead_days) && o.lead_days !== null ? +o.lead_days : null, clip(o.condition, 60), clip(o.coo, 40), clip(o.packaging, 60),
          +o.moq || null, clip(o.terms, 120), clip(o.valid, 60), JSON.stringify((x.flags || []).slice(0, 8)), clip(x.summary, 300), q.excerpt,
          q.has_attachment || 0, Number.isFinite(+x.risk) ? Math.max(0, Math.min(100, +x.risk)) : null, nowIso(),
          JSON.stringify((x.questions || []).filter(Boolean).slice(0, 6).map(t => clip(t, 200))), q.status || 'active'));
        await env.DB.batch(st2);
        done.push({ id: q.id, ok: true, kind, offers: offers.length, summary: x.summary });
      }
      return json({ done });
    }
    if (p === '/age-backfill' && m === 'POST') {   // admin: run each RFQ's seller search once so supplier ages get stored
      if (!seeAll(session)) return json({ error: 'Admin only' }, 403);
      const after = +((await body()).after || 0);
      const rs = (await env.DB.prepare('SELECT id, mpn, qty FROM src_rfqs WHERE id > ? ORDER BY id LIMIT 3').bind(after).all()).results || [];
      for (const r of rs) await sellers(env, r.mpn, r.qty || 0, r.id, 20).catch(() => null);
      const n = await env.DB.prepare('SELECT COUNT(*) n FROM src_vendors WHERE est_year IS NOT NULL OR nc_year IS NOT NULL').first();
      return json({ last: rs.length ? rs[rs.length - 1].id : null, with_age: n.n });
    }
    if (p === '/contacts' && m === 'GET') {   // NC profiles only (no new marketplace search): {sid: {emails, certs, …}}
      const ids = (url.searchParams.get('ids') || '').split(',').map(x => +x).filter(Boolean).slice(0, 60);
      const pr = ids.length ? await radar(env, `/api/src/suppliers?ids=${ids.join(',')}&cap=${Math.min(20, +url.searchParams.get('cap') || 12)}`) : { suppliers: {} };
      const out = {};
      for (const [sid, x] of Object.entries(pr.suppliers || {})) if (!x.error) out[sid] = { emails: x.emails || [], certs: x.certs || [], countries: x.countries || [], established: x.established || null,
        min_order: (x.offices || []).map(o => o.min_order).find(Boolean) || null, pay_terms: (x.offices || []).map(o => o.pay_terms).filter(Boolean)[0] || '', sales: (x.offices || []).flatMap(o => o.sales).slice(0, 8) };
      // IC Source vendors: the "Send Email" form per company (1 IC Source search + 2 light requests per vendor; cached afterwards)
      const cids = (url.searchParams.get('cids') || '').split(',').map(x => +x).filter(Boolean).slice(0, 40);
      const mpnQ = url.searchParams.get('mpn') || '';
      const icsOut = cids.length && mpnQ ? await radar(env, `/api/src/ics-emails?mpn=${encodeURIComponent(mpnQ)}&max=15&cids=${cids.join(',')}`).catch(e => ({ emails: {}, error: String(e.message || e) })) : { emails: {} };
      return json({ contacts: out, ics: icsOut.emails || {}, ics_error: icsOut.error || null, pending: (pr.pending || []).length });
    }
    if (p === '/sync' && m === 'POST') { const b = await body(); return json(await syncReplies(env, { days: +b.days || 21, max: Math.min(40, +b.max || 25), q: by === 'automation@intransittech.com' && b.q ? String(b.q) : null })); }
    if (p === '/erai' && m === 'POST') {   // bulk upsert of ERAI company lookups: {rows:[{vendor_key, found, company, city, member, a, d, rp, it, ai, query}]}
      const rows = ((await body()).rows || []).slice(0, 200);
      const st = rows.filter(r => r.vendor_key).map(r => env.DB.prepare(`INSERT OR REPLACE INTO src_erai (vendor_key, company, city, member, a, d, rp, it, ai, found, query, checked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(String(r.vendor_key).toLowerCase(), clip(r.company, 120), clip(r.city, 60), r.member ? 1 : 0, +r.a || 0, +r.d || 0, +r.rp || 0, +r.it || 0, +r.ai || 0, r.found ? 1 : 0, clip(r.query, 80), nowIso()));
      if (st.length) await env.DB.batch(st);
      return json({ ok: true, saved: st.length });
    }
    if (p === '/backfill-questions' && m === 'POST') {   // admin/server: fill src_quotes.questions from the stored email text
      if (!seeAll(session)) return json({ error: 'Admin only' }, 403);
      const rows = (await env.DB.prepare(`SELECT q.id, q.excerpt, q.vendor_name, q.email, r.code, r.mpn, r.qty, r.target, r.mfr FROM src_quotes q JOIN src_rfqs r ON r.id = q.rfq_id
          WHERE q.questions IS NULL AND q.excerpt IS NOT NULL AND q.excerpt != '' ORDER BY q.id LIMIT 25`).all()).results || [];
      let done = 0;
      for (const r of rows) {
        const x = await extractReply(env, { code: r.code, mpn: r.mpn, qty: r.qty, target: r.target, mfr: r.mfr }, r.excerpt, '', r.email || '', []).catch(() => null);
        await env.DB.prepare('UPDATE src_quotes SET questions = ? WHERE id = ?').bind(JSON.stringify(((x && x.questions) || []).filter(Boolean).slice(0, 6).map(q => clip(q, 200))), r.id).run();
        done++;
      }
      const left = await env.DB.prepare("SELECT COUNT(*) n FROM src_quotes WHERE questions IS NULL AND excerpt IS NOT NULL AND excerpt != ''").first();
      return json({ done, left: left.n });
    }
    if (p === '/vendors' && m === 'GET') return json(await listVendors(env, { tag: url.searchParams.get('tag'), search: url.searchParams.get('q') }));
    if (p === '/vendor' && m === 'GET') return json(await getVendor(env, (url.searchParams.get('key') || '').toLowerCase()));
    if (p === '/vendor/tag' && m === 'POST') return json(await tagVendor(env, await body(), by));
    if (p === '/vendor/event' && m === 'POST') return json(await addEvent(env, await body(), by));
    if (p === '/vendor/summary' && m === 'POST') return json(await summarizeVendor(env, ((await body()).vendor_key || '').toLowerCase()));
    if (p === '/extract-test' && m === 'POST') { const b = await body(); const rfq = b.rfq_id ? await env.DB.prepare('SELECT * FROM src_rfqs WHERE id = ?').bind(+b.rfq_id).first() : { code: 'S0000', mpn: b.mpn || '', qty: +b.qty || null, target: num(b.target) }; return json(await extractReply(env, rfq, newestPart(b.text || ''), b.subject || '', b.from || 'test@example.com', [])); }
    if (p === '/unmatched' && m === 'GET') return !seeAll(session) ? json({ items: [] }) : json({ items: (await env.DB.prepare("SELECT * FROM src_inbox WHERE kind = 'unmatched' OR error IS NOT NULL ORDER BY received_at DESC LIMIT 100").all()).results || [] });
    let mm = p.match(/^\/rfq\/(\d+)(\/[a-z]+)?$/);
    if (mm) {
      const id = +mm[1], sub = mm[2] || '';
      const own = await env.DB.prepare('SELECT id, created_by FROM src_rfqs WHERE id = ?').bind(id).first();
      if (!own) return json({ error: 'RFQ not found' }, 404);
      if (!canSeeRfq(session, own)) return json({ error: 'This RFQ belongs to another rep. Its vendor quotes are under Team quotes.' }, 403);
      if (!sub && m === 'GET') return json(await getRfq(env, id));
      if (!sub && m === 'PATCH') return json(await updateRfq(env, id, await body(), by));
      if (sub === '/sends' && m === 'POST') return json(await logSends(env, id, (await body()).sends, by));
      if (sub === '/followups' && m === 'POST') return json(await markFollowups(env, id, (await body()).send_ids));
      if (sub === '/analyze' && m === 'POST') return json(await analyzeRfq(env, id));
      if (sub === '/ask' && m === 'POST') { const b = await body(); return json(await askRfq(env, id, { ...b, by })); }
      if (sub === '/askclear' && m === 'POST') { await env.DB.prepare('UPDATE src_rfqs SET ai_chat = NULL WHERE id = ?').bind(id).run(); return json({ ok: true }); }
      if (sub === '/draft' && m === 'POST') return json(await draftMessage(env, id, await body()));
      if (sub === '/quote' && m === 'PATCH') {
        const b = await body();
        await env.DB.prepare('UPDATE src_quotes SET status = ? WHERE id = ? AND rfq_id = ?').bind(b.status === 'hidden' ? 'hidden' : 'active', +b.quote_id, id).run();
        return json(await getRfq(env, id));
      }
    }
    return json({ error: 'not found: ' + p }, 404);
  } catch (e) {
    return json({ error: String(e.message || e) }, /not found/i.test(String(e.message)) ? 404 : 400);
  }
}
