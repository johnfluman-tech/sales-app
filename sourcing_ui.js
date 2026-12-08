// ══════════════════════════════════════════════════════════════════════
//  SOURCING (🔎) — send RFQs to brokers, capture replies, AI best options, vendor scorecard   [Dec 2026]
//  Separate script block (like sales_tools.js): a bug here cannot blank the main app.
//  Backend: worker /sourcing/* (worker/sourcing.js, D1 src_* tables). Shared by the whole team.
//  Sending: the rep's OWN Gmail (gmail.compose, same token flow as Email Blast).
//    Subject "[IT-S1042] RFQ: MPN – qty"  ·  Reply-To: rep + sourcing+S1042@intransittech.com
//    sourcing@ is an alias of John's mailbox → worker cron (10 min) reads replies, AI extracts the offer.
// ══════════════════════════════════════════════════════════════════════
(function(){
'use strict';

var SRC = { tab:'rfqs', rfqs:[], ov:null, cur:null, sellers:null, sellerSel:{}, sellerEmail:{}, sending:null, vendors:null, vendor:null,
            filter:'open', q:'', compose:{ subject:'', body:'', cn:true, showTarget:false, edited:false }, busy:{} };
var SOURCING_DOMAIN = 'intransittech.com';
var CN_RE = /china|hong ?kong|taiwan|^cn$|^hk$|^tw$/i;

// ── helpers ───────────────────────────────────────────────────────────
function esc(s){ return (typeof escHtml === 'function') ? escHtml(s == null ? '' : String(s)) : String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
function myEmail(){ return (state.user && state.user.email) || ''; }
function fmtN(n){ return n == null || n === '' ? '—' : Number(n).toLocaleString('en-US'); }
function money(n, cur){ if (n == null || n === '') return '—'; var v = Number(n); var s = v >= 100 ? v.toFixed(2) : v >= 1 ? v.toFixed(2) : v.toFixed(4).replace(/0+$/,'').replace(/\.$/,''); return (cur && cur !== 'USD' ? cur + ' ' : '$') + s; }
function usd(q){ if (q.price == null) return null; if (!q.currency || q.currency === 'USD') return +q.price; if (q.currency === 'CNY' || q.currency === 'RMB') return +q.price / 7.2; if (q.currency === 'EUR') return +q.price * 1.08; return null; }
function ago(iso){ if (!iso) return '—'; var t = Date.parse(iso); if (isNaN(t)) return iso; var m = Math.round((Date.now()-t)/60000); if (m < 1) return 'just now'; if (m < 60) return m + 'm ago'; var h = Math.round(m/60); if (h < 48) return h + 'h ago'; return Math.round(h/24) + 'd ago'; }
function toast(m, t){ try { showToast(m, t || ''); } catch(e) { console.log(m); } }
function el(){ return document.getElementById('main-content'); }
async function api(path, method, body){
  var r = await fetch(CONFIG.WORKER_URL + '/sourcing' + path, {
    method: method || 'GET', credentials: 'include',
    headers: { 'X-Session-Token': sessionStorage.getItem('it_ss_token') || '', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  var j = await r.json().catch(function(){ return { error: 'HTTP ' + r.status }; });
  if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}
function btn(label, attrs, kind){
  var c = kind === 'primary' ? 'background:var(--blue);border:1px solid var(--blue-b);color:#fff' :
          kind === 'danger' ? 'background:transparent;border:1px solid var(--red);color:var(--red)' :
          kind === 'good' ? 'background:transparent;border:1px solid var(--green);color:var(--green)' :
          'background:var(--s3);border:1px solid var(--border-hi);color:var(--text)';
  return '<button ' + attrs + ' style="' + c + ';font-family:var(--mono);font-size:11px;padding:6px 10px;border-radius:var(--r2);cursor:pointer;white-space:nowrap">' + label + '</button>';
}
function chip(t, color){ return '<span style="display:inline-block;font-family:var(--mono);font-size:9.5px;padding:2px 6px;border-radius:9px;margin:1px 3px 1px 0;border:1px solid ' + (color || 'var(--border-hi)') + ';color:' + (color || 'var(--text-2)') + '">' + esc(t) + '</span>'; }
function statusChip(s){ var c = { draft:'var(--text-3)', sent:'var(--blue-b)', quoted:'var(--gold)', awarded:'var(--green)', closed:'var(--text-3)' }[s] || 'var(--text-2)'; return chip(String(s || '').toUpperCase(), c); }
function scoreDot(n){ var c = n >= 80 ? 'var(--green)' : n >= 65 ? 'var(--gold)' : n > 0 ? 'var(--orange)' : 'var(--red)'; return '<span style="display:inline-block;min-width:30px;text-align:center;font-family:var(--mono);font-size:11px;font-weight:600;padding:2px 5px;border-radius:4px;background:var(--s3);color:' + c + '">' + n + '</span>'; }
function riskChip(r){ if (r == null) return ''; var c = r >= 70 ? 'var(--red)' : r >= 40 ? 'var(--gold)' : 'var(--green)'; return chip('risk ' + r, c); }
function card(inner, extra){ return '<div style="background:var(--s1);border:1px solid var(--border);border-radius:var(--r2);padding:14px;margin-bottom:12px;max-width:100%;overflow-x:auto;' + (extra || '') + '">' + inner + '</div>'; }
function h3(t, right){ return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px"><div style="font-family:var(--mono);font-size:11px;letter-spacing:.08em;color:var(--text-2);text-transform:uppercase">' + t + '</div><div style="display:flex;gap:6px;flex-wrap:wrap">' + (right || '') + '</div></div>'; }
var INP = 'background:var(--s0);border:1px solid var(--border-hi);color:var(--text);border-radius:var(--r2);padding:7px 9px;font-size:13px;font-family:var(--font);width:100%';
function field(label, id, val, ph, type){ return '<label style="display:block;font-size:10px;color:var(--text-3);font-family:var(--mono);text-transform:uppercase;letter-spacing:.06em">' + label + '<input id="' + id + '" ' + (type ? 'type="' + type + '" ' : '') + 'value="' + esc(val == null ? '' : val) + '" placeholder="' + esc(ph || '') + '" style="' + INP + ';margin-top:3px"></label>'; }

// ── Gmail send (rep's own mailbox) — same consent flow as Email Blast ─
var COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';
var _tok = null, _tokExp = 0;
function composeToken(){
  return new Promise(function(resolve, reject){
    if (_tok && _tokExp > Date.now()) return resolve(_tok);
    var linked = localStorage.getItem('it_gmail_compose_' + (state.repId || ''));
    try {
      var tc = google.accounts.oauth2.initTokenClient({
        client_id: CONFIG.CLIENT_ID, scope: COMPOSE_SCOPE, hint: myEmail(),
        callback: function(resp){
          if (!resp || resp.error || !resp.access_token) { reject(new Error((resp && (resp.error_description || resp.error)) || 'Gmail permission not granted')); return; }
          _tok = resp.access_token; _tokExp = Date.now() + ((+resp.expires_in || 3500) - 60) * 1000;
          try { localStorage.setItem('it_gmail_compose_' + (state.repId || ''), '1'); } catch(e) {}
          resolve(_tok);
        }
      });
      tc.requestAccessToken({ prompt: linked ? '' : 'consent' });
    } catch(e) { reject(e); }
  });
}
function b64utf8(s){ return btoa(unescape(encodeURIComponent(s))); }
function b64url(s){ return b64utf8(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
function mime(o){
  var name = String(o.toName || '').replace(/["\r\n<>]/g,'');
  var lines = [
    'To: ' + (name ? '"' + name + '" <' + o.to + '>' : o.to),
    'Reply-To: ' + o.replyTo,
    'Subject: =?UTF-8?B?' + b64utf8(String(o.subject).replace(/[\r\n]+/g,' ')) + '?=',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '',
    b64utf8(o.html).replace(/(.{76})/g, '$1\r\n')
  ];
  if (o.inReplyTo) lines.splice(2, 0, 'In-Reply-To: ' + o.inReplyTo, 'References: ' + o.inReplyTo);
  return b64url(lines.join('\r\n'));
}
async function gmailSend(raw, threadId){
  var tok = await composeToken();
  var r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method:'POST', headers:{ Authorization:'Bearer ' + tok, 'Content-Type':'application/json' }, body: JSON.stringify(threadId ? { raw:raw, threadId:threadId } : { raw:raw }) });
  if (r.status === 401) { _tok = null; throw new Error('Gmail session expired, click again'); }
  if (!r.ok) { var t = await r.text().catch(function(){ return ''; }); throw new Error('Gmail ' + r.status + (r.status === 403 ? ' (add gmail.compose to the OAuth consent screen)' : '') + ' ' + t.slice(0,120)); }
  return r.json();
}
function sigHtml(){ try { return getSignatureForCurrentRep(true) || ''; } catch(e) { return ''; } }
function replyToFor(rfq){ return myEmail() + ', sourcing+' + rfq.code + '@' + SOURCING_DOMAIN; }

// ── RFQ email template ────────────────────────────────────────────────
function defaultCompose(rfq){
  var subj = '[IT-' + rfq.code + '] RFQ: ' + rfq.mpn + (rfq.qty ? ' – ' + fmtN(rfq.qty) + ' pcs' : '');
  var b = 'Hello,\n\nPlease quote your best price and availability for:\n\n' +
    'MPN: ' + rfq.mpn + '\n' + (rfq.mfr ? 'Mfr: ' + rfq.mfr + '\n' : '') + (rfq.qty ? 'Qty: ' + fmtN(rfq.qty) + ' pcs\n' : '') +
    (rfq.dc_req ? 'Date code: ' + rfq.dc_req + '\n' : '') + (SRC.compose.showTarget && rfq.target ? 'Target price: $' + rfq.target + '\n' : '') +
    '\nPlease include unit price, quantity available, date code, condition (new / original packaging), lead time and country of origin. Photos are appreciated.\n\n' +
    'Please reply to this email and keep [IT-' + rfq.code + '] in the subject.\n\nThank you,';
  return { subject: subj, body: b };
}
var CN_NOTE = '您好，请报以上型号的最优价格和库存（数量、批号、交期、是否原装、产地），可提供实物照片更好。回复时请保留邮件标题中的编号 [IT-{{CODE}}]。谢谢！';
function bodyHtml(rfq, text, vendorCountry){
  var html = esc(text).replace(/\r?\n/g, '<br>');
  if (SRC.compose.cn && CN_RE.test(vendorCountry || '')) html += '<br><br><span style="color:#444">' + esc(CN_NOTE.replace('{{CODE}}', rfq.code)) + '</span>';
  var sig = sigHtml();
  return '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">' + html + (sig ? '<br><br>' + sig : '<br>' + esc(state.user && state.user.name || '')) + '</div>';
}

// ── views ─────────────────────────────────────────────────────────────
window.renderSourcing = function(){
  var e = el(); if (!e) return;
  ensureClick();
  var tabs = [['rfqs','RFQs'],['new','+ New RFQ'],['vendors','Vendors'],['inbox','Unmatched']];
  var ov = SRC.ov || {};
  var head = '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">' +
    '<div style="display:flex;gap:4px;flex-wrap:wrap">' + tabs.map(function(t){
      var on = SRC.tab === t[0] || (t[0] === 'rfqs' && SRC.tab === 'rfq') || (t[0] === 'vendors' && SRC.tab === 'vendor');
      return '<button data-src="tab" data-k="' + t[0] + '" style="font-family:var(--mono);font-size:11px;padding:7px 12px;border-radius:var(--r2);cursor:pointer;border:1px solid ' + (on ? 'var(--blue-b)' : 'var(--border-hi)') + ';background:' + (on ? 'var(--blue-glow)' : 'transparent') + ';color:' + (on ? 'var(--text)' : 'var(--text-2)') + '">' + t[1] + (t[0] === 'inbox' && ov.unmatched ? ' (' + ov.unmatched + ')' : '') + '</button>';
    }).join('') + '</div>' +
    '<div style="display:flex;gap:10px;align-items:center;font-family:var(--mono);font-size:10.5px;color:var(--text-3);flex-wrap:wrap">' +
      '<span>' + fmtN(ov.open_rfqs) + ' open · ' + fmtN(ov.sent_7d) + ' sent 7d · ' + fmtN(ov.quotes_7d) + ' quotes 7d</span>' +
      '<span>replies synced ' + ago(ov.last_sync) + '</span>' + btn(SRC.busy.sync ? 'Syncing…' : '↻ Sync replies', 'data-src="sync"') + '</div></div>';
  var body = '';
  if (SRC.tab === 'rfqs') body = viewList();
  else if (SRC.tab === 'new') body = viewNew();
  else if (SRC.tab === 'rfq') body = viewRfq();
  else if (SRC.tab === 'vendors') body = viewVendors();
  else if (SRC.tab === 'vendor') body = viewVendor();
  else if (SRC.tab === 'inbox') body = viewInbox();
  e.innerHTML = '<div style="padding:' + (window.innerWidth < 700 ? '8px' : '16px') + ';max-width:1300px;min-width:0">' + head + body + '</div>';
  if (!SRC.ov && !SRC.busy.ov) loadOverview();
  if (SRC.tab === 'rfqs' && !SRC.loadedList && !SRC.busy.list) loadList();
};
function rerender(){ if (state.activeView === 'sourcing') window.renderSourcing(); }
async function loadOverview(){ SRC.busy.ov = true; try { SRC.ov = await api('/overview'); } catch(e) { SRC.ov = {}; } SRC.busy.ov = false; rerender(); }
async function loadList(){
  SRC.busy.list = true;
  try { var j = await api('/rfqs?status=' + (SRC.filter === 'open' ? 'all' : SRC.filter) + (SRC.q ? '&q=' + encodeURIComponent(SRC.q) : '')); SRC.rfqs = j.rfqs || []; SRC.loadedList = true; }
  catch(e) { toast('Sourcing: ' + e.message, 'error'); SRC.loadedList = true; }
  SRC.busy.list = false; rerender();
}

function viewList(){
  var rows = SRC.rfqs.filter(function(r){ return SRC.filter !== 'open' || ['draft','sent','quoted'].indexOf(r.status) >= 0; });
  var filters = ['open','all','awarded','closed'].map(function(f){ return '<button data-src="filter" data-k="' + f + '" style="font-family:var(--mono);font-size:10px;padding:4px 9px;border-radius:9px;cursor:pointer;border:1px solid ' + (SRC.filter === f ? 'var(--gold)' : 'var(--border-hi)') + ';background:transparent;color:' + (SRC.filter === f ? 'var(--gold)' : 'var(--text-2)') + '">' + f.toUpperCase() + '</button>'; }).join(' ');
  var search = '<input id="src-q" value="' + esc(SRC.q) + '" placeholder="Search MPN, customer, S-code…" style="' + INP + ';max-width:260px;padding:5px 8px;font-size:12px">';
  if (SRC.busy.list && !SRC.loadedList) return card('<div style="color:var(--text-3);font-size:12px">Loading RFQs…</div>');
  var list = rows.length ? rows.map(function(r){
    var best = r.best_price != null ? money(r.best_price) : '—';
    var vs = (r.best_price != null && r.target) ? (r.best_price <= r.target ? '<span style="color:var(--green)">≤ target</span>' : '<span style="color:var(--orange)">' + Math.round((r.best_price / r.target - 1) * 100) + '% over</span>') : '';
    return '<div data-src="open" data-id="' + r.id + '" style="cursor:pointer;display:grid;grid-template-columns:minmax(150px,1.3fr) minmax(110px,1fr) minmax(130px,1fr) minmax(160px,1.6fr);gap:10px;align-items:center;padding:10px 12px;border-bottom:1px solid var(--border)">' +
      '<div><div style="font-family:var(--mono);font-size:10px;color:var(--text-3)">' + esc(r.code) + ' · ' + esc(String(r.created_at || '').slice(0,10)) + ' · ' + esc((r.created_by || '').split('@')[0]) + '</div><div style="font-weight:600;color:var(--text);font-size:14px">' + esc(r.mpn) + '</div><div style="font-size:11px;color:var(--text-2)">' + fmtN(r.qty) + ' pcs' + (r.target ? ' · target $' + r.target : '') + (r.customer ? ' · ' + esc(r.customer) : '') + '</div></div>' +
      '<div>' + statusChip(r.status) + '</div>' +
      '<div style="font-family:var(--mono);font-size:11px;color:var(--text-2)">' + r.sent + ' sent · ' + r.replied + ' replied<br>' + r.quotes + ' quotes · best <b style="color:var(--text)">' + best + '</b> ' + vs + '</div>' +
      '<div style="font-size:11.5px;color:var(--text-2)">' + (r.ai_headline ? '✨ ' + esc(r.ai_headline) : (r.last_reply ? 'last reply ' + ago(r.last_reply) : '')) + '</div></div>';
  }).join('') : '<div style="color:var(--text-3);padding:24px;text-align:center;font-size:12px">No RFQs yet. Click <b>+ New RFQ</b> to source a part.</div>';
  return card(h3('Sourcing RFQs', filters + ' ' + search) + list, 'padding:10px 0 0 0;overflow-x:auto');
}

function viewNew(){
  var n = SRC.newForm || {};
  return card(h3('✨ Paste anything — customer email, BOM, chat') +
      '<textarea id="src-paste" placeholder="Paste a customer RFQ email or a list of parts. AI pulls out MPN, qty, target and makes one RFQ per line." style="' + INP + ';min-height:90px;font-size:12px">' + esc(SRC.pasteText || '') + '</textarea>' +
      '<div style="margin-top:8px;display:flex;gap:8px;align-items:center">' + btn(SRC.busy.parse ? 'Reading…' : 'Extract lines', 'data-src="parse"', 'primary') + '<span style="font-size:11px;color:var(--text-3)">or fill in one part below</span></div>' +
      (SRC.parsed && SRC.parsed.length ? '<div style="margin-top:12px;overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px">' +
        '<tr style="color:var(--text-3);font-family:var(--mono);font-size:10px;text-align:left"><th style="padding:4px">✓</th><th>MPN</th><th>MFR</th><th>QTY</th><th>TARGET</th><th>DC</th><th>NOTES</th></tr>' +
        SRC.parsed.map(function(l, i){ return '<tr style="border-top:1px solid var(--border)"><td style="padding:4px"><input type="checkbox" data-pl="' + i + '" checked></td><td style="color:var(--text);font-weight:600">' + esc(l.mpn) + '</td><td>' + esc(l.mfr || '') + '</td><td>' + fmtN(l.qty) + '</td><td>' + (l.target ? '$' + l.target : '') + '</td><td>' + esc(l.dc_req || '') + '</td><td style="color:var(--text-2)">' + esc(l.notes || '') + '</td></tr>'; }).join('') +
        '</table><div style="margin-top:8px">' + btn('Create ' + SRC.parsed.length + ' RFQ' + (SRC.parsed.length > 1 ? 's' : ''), 'data-src="createParsed"', 'primary') + '</div></div>' : '')) +
    card(h3('One part') +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px">' +
        field('Part number *', 'nf-mpn', n.mpn, 'C2M0080120D') + field('Manufacturer', 'nf-mfr', n.mfr, 'Wolfspeed') + field('Qty (pcs) *', 'nf-qty', n.qty, '2500', 'number') +
        field('Target $ / pc', 'nf-target', n.target, 'optional') + field('Customer (internal only)', 'nf-cust', n.customer, 'never sent to brokers') + field('Date code req.', 'nf-dc', n.dc_req, 'e.g. 2+ yrs') +
        field('Need by', 'nf-need', n.need_by, '', 'date') + '</div>' +
      '<label style="display:block;margin-top:10px;font-size:10px;color:var(--text-3);font-family:var(--mono);text-transform:uppercase">Notes<textarea id="nf-notes" style="' + INP + ';min-height:50px;margin-top:3px">' + esc(n.notes || '') + '</textarea></label>' +
      '<div style="margin-top:10px">' + btn(SRC.busy.create ? 'Creating…' : 'Create RFQ & find sellers →', 'data-src="create"', 'primary') + '</div>');
}

function viewRfq(){
  var d = SRC.cur; if (!d) return card('<div style="color:var(--text-3)">Loading…</div>');
  var r = d.rfq;
  var head = card('<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:flex-start">' +
    '<div><div style="font-family:var(--mono);font-size:10.5px;color:var(--text-3)">' + btn('← All RFQs', 'data-src="tab" data-k="rfqs"') + ' &nbsp;' + esc(r.code) + ' · created ' + esc(String(r.created_at || '').slice(0,10)) + ' by ' + esc((r.created_by || '').split('@')[0]) + '</div>' +
      '<div style="font-size:20px;font-weight:700;color:var(--text);margin-top:6px">' + esc(r.mpn) + ' ' + statusChip(r.status) + '</div>' +
      '<div style="font-size:12.5px;color:var(--text-2);margin-top:3px">' + fmtN(r.qty) + ' pcs' + (r.mfr ? ' · ' + esc(r.mfr) : '') + (r.target ? ' · target <b style="color:var(--text)">$' + r.target + '</b>' : '') + (r.dc_req ? ' · DC ' + esc(r.dc_req) : '') + (r.need_by ? ' · need by ' + esc(r.need_by) : '') + (r.customer ? ' · for ' + esc(r.customer) : '') + '</div>' +
      (r.notes ? '<div style="font-size:11.5px;color:var(--text-3);margin-top:3px">' + esc(r.notes) + '</div>' : '') + '</div>' +
    '<div style="display:flex;gap:6px;flex-wrap:wrap">' + btn('Edit', 'data-src="editRfq"') + (r.status !== 'closed' ? btn('Close', 'data-src="closeRfq"') : btn('Reopen', 'data-src="reopenRfq"')) + '</div></div>' +
    (SRC.editing ? '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-top:12px">' + field('Qty', 'ef-qty', r.qty, '', 'number') + field('Target $', 'ef-target', r.target) + field('Mfr', 'ef-mfr', r.mfr) + field('Customer', 'ef-cust', r.customer) + field('DC req', 'ef-dc', r.dc_req) + field('Need by', 'ef-need', r.need_by, '', 'date') +
      '<div style="align-self:end">' + btn('Save', 'data-src="saveRfq"', 'primary') + '</div></div>' : ''));
  return head + viewAnalysis(d) + viewQuotes(d) + viewSends(d) + viewSellers(d);
}

function viewAnalysis(d){
  var a = d.rfq.ai, qn = d.quotes.filter(function(q){ return q.status === 'active'; }).length;
  if (!qn) return '';
  var byId = {}; d.quotes.forEach(function(q){ byId[q.id] = q; });
  var nm = function(id){ var q = byId[id]; return q ? esc(q.vendor_name) + ' ' + money(q.price, q.currency) + (q.dc ? ' DC' + esc(q.dc) : '') : '#' + id; };
  var list = function(arr, color){ return (arr || []).map(function(x){ return '<div style="font-size:12px;margin:3px 0"><span style="color:' + color + '">●</span> <b style="color:var(--text)">' + nm(x.quote_id) + '</b> — <span style="color:var(--text-2)">' + esc(x.why) + '</span></div>'; }).join(''); };
  var inner = a ? (
    '<div style="font-size:15px;font-weight:600;color:var(--text);margin-bottom:8px">' + esc(a.headline || '') + '</div>' +
    list(a.best, 'var(--green)') + list(a.backup, 'var(--gold)') + list(a.avoid, 'var(--red)') +
    (a.vs_target ? '<div style="font-size:12px;color:var(--text-2);margin-top:8px">🎯 ' + esc(a.vs_target) + '</div>' : '') +
    ((a.counter || []).length ? '<div style="margin-top:8px;font-size:12px;color:var(--text-2)">Counter ideas: ' + a.counter.map(function(c){ return '<b style="color:var(--text)">' + nm(c.quote_id).split(' $')[0] + ' → $' + c.suggested_price + '</b> (' + esc(c.why) + ') ' + btn('Draft counter', 'data-src="draft" data-kind="counter" data-q="' + c.quote_id + '" data-price="' + c.suggested_price + '"'); }).join(' · ') + '</div>' : '') +
    ((a.next_steps || []).length ? '<div style="margin-top:8px;font-size:12px;color:var(--text-2)"><b>Next:</b> ' + a.next_steps.map(esc).join(' · ') + '</div>' : '') +
    '<div style="margin-top:6px;font-family:var(--mono);font-size:10px;color:var(--text-3)">analyzed ' + ago(d.rfq.ai_at) + ' · ' + qn + ' replies</div>'
  ) : '<div style="font-size:12px;color:var(--text-2)">' + qn + ' replies in. Let AI rank them on price, quantity, date code, lead time, risk flags and each vendor\'s history with us.</div>';
  return card(h3('✨ Best options', btn(SRC.busy.analyze ? 'Analyzing…' : (a ? 'Re-analyze' : 'Analyze replies'), 'data-src="analyze"', 'primary')) + inner, 'border-color:var(--border-acc)');
}

function viewQuotes(d){
  var qs = d.quotes.filter(function(q){ return q.status === 'active' || SRC.showHidden; });
  if (!d.quotes.length) return d.sends.length ? card(h3('Replies') + '<div style="font-size:12px;color:var(--text-3)">No replies yet. Replies to sourcing@ are pulled in every 10 minutes (or click ↻ Sync replies).</div>') : '';
  var tgt = d.rfq.target;
  var rows = qs.map(function(q){
    var v = d.vendors[q.vendor_key] || {}, u = usd(q);
    var isAward = d.rfq.award_quote_id === q.id;
    var px = q.price != null ? '<b style="color:var(--text);font-size:13px">' + money(q.price, q.currency) + '</b>' + (q.currency && q.currency !== 'USD' && u ? '<div style="font-size:10px;color:var(--text-3)">≈ $' + u.toFixed(2) + '</div>' : '') +
      (q.risk >= 70 || v.tag === 'blacklist' ? '<div style="font-size:10px;color:var(--red)">⚠ suspicious</div>' :
        tgt && u ? '<div style="font-size:10px;color:' + (u <= tgt ? 'var(--green)' : 'var(--orange)') + '">' + (u <= tgt ? '≤ target' : '+' + Math.round((u/tgt-1)*100) + '%') + '</div>' : '') : '<span style="color:var(--text-3)">' + esc(q.kind.replace('_',' ')) + '</span>';
    return '<tr style="border-top:1px solid var(--border);' + (q.status === 'hidden' ? 'opacity:.45;' : '') + (isAward ? 'background:var(--green-bg);' : '') + '">' +
      '<td style="padding:8px 6px;vertical-align:top;min-width:150px"><div style="color:var(--text);font-weight:600;cursor:pointer" data-src="vendor" data-k="' + esc(q.vendor_key) + '">' + esc(q.vendor_name) + (v.tag === 'preferred' ? ' ★' : v.tag === 'blacklist' ? ' ⛔' : '') + '</div><div style="font-size:10px;color:var(--text-3)">' + esc(q.email) + '<br>' + ago(q.received_at) + (v.sent ? ' · ' + v.replied + '/' + v.sent + ' replies' : '') + (v.wins ? ' · ' + v.wins + ' won' : '') + '</div></td>' +
      '<td style="padding:8px 6px;vertical-align:top;text-align:right">' + px + '</td>' +
      '<td style="padding:8px 6px;vertical-align:top;font-size:11.5px;color:var(--text-2)">' + fmtN(q.qty) + (q.moq ? '<div style="font-size:10px">MOQ ' + fmtN(q.moq) + '</div>' : '') + '</td>' +
      '<td style="padding:8px 6px;vertical-align:top;font-size:11.5px;color:var(--text-2)">' + esc(q.dc || '—') + '<div style="font-size:10px">' + esc(q.lead_time || '') + '</div></td>' +
      '<td style="padding:8px 6px;vertical-align:top;font-size:11px;color:var(--text-2);min-width:260px">' + esc(q.summary || '') + '<div>' + riskChip(q.risk) + (q.flags || []).map(function(f){ return chip(f, 'var(--orange)'); }).join('') + (q.condition ? chip(q.condition) : '') + (q.coo ? chip('COO ' + q.coo) : '') + (q.terms ? chip(q.terms) : '') + (q.has_attachment ? chip('📎 attachment') : '') + '</div>' +
        '<details style="margin-top:4px"><summary style="font-size:10px;color:var(--text-3);cursor:pointer">their email</summary><div style="white-space:pre-wrap;font-size:11px;color:var(--text-2);margin-top:4px;max-height:220px;overflow:auto">' + esc(q.excerpt || '') + '</div></details></td>' +
      '<td style="padding:8px 6px;vertical-align:top;white-space:nowrap;min-width:250px">' +
        (q.kind === 'quote' ? (isAward ? chip('AWARDED', 'var(--green)') : btn('Award', 'data-src="award" data-q="' + q.id + '"', 'good')) + '<br>' : '') +
        '<div style="display:flex;gap:4px;margin-top:4px;flex-wrap:wrap">' +
        (q.kind === 'quote' ? btn('Counter', 'data-src="draft" data-kind="counter" data-q="' + q.id + '"') + btn('PO', 'data-src="draft" data-kind="po" data-q="' + q.id + '"') : '') +
        btn('👍', 'data-src="rate" data-v="1" data-k="' + esc(q.vendor_key) + '" data-q="' + q.id + '"') + btn('👎', 'data-src="rate" data-v="-1" data-k="' + esc(q.vendor_key) + '" data-q="' + q.id + '"') +
        btn(q.status === 'hidden' ? 'Unhide' : 'Hide', 'data-src="hideq" data-q="' + q.id + '" data-st="' + (q.status === 'hidden' ? 'active' : 'hidden') + '"') + '</div></td></tr>';
  }).join('');
  var hidden = d.quotes.filter(function(q){ return q.status === 'hidden'; }).length;
  return card(h3('Replies (' + d.quotes.length + ')', hidden ? btn(SRC.showHidden ? 'Hide hidden' : 'Show ' + hidden + ' hidden', 'data-src="toggleHidden"') : '') +
    '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse"><tr style="color:var(--text-3);font-family:var(--mono);font-size:9.5px;text-align:left"><th style="padding:4px 6px">VENDOR</th><th style="text-align:right;padding:4px 6px">PRICE</th><th>QTY</th><th>DC / LEAD</th><th>AI READ</th><th></th></tr>' + rows + '</table></div>');
}

function viewSends(d){
  if (!d.sends.length) return '';
  var replied = {}; d.quotes.forEach(function(q){ replied[q.vendor_key] = true; });
  var silent = d.sends.filter(function(s){ return !s.replied_at && !replied[s.vendor_key]; });
  var rows = d.sends.map(function(s){
    var st = s.replied_at || replied[s.vendor_key] ? '<span style="color:var(--green)">replied ' + (s.reply_hours != null ? Math.round(s.reply_hours) + 'h' : '') + '</span>' : '<span style="color:var(--text-3)">no reply · ' + ago(s.sent_at) + (s.followups ? ' · followed up ×' + s.followups : '') + '</span>';
    return '<div style="display:flex;justify-content:space-between;gap:8px;font-size:11.5px;padding:5px 0;border-top:1px solid var(--border)"><span><b style="color:var(--text);cursor:pointer" data-src="vendor" data-k="' + esc(s.vendor_key) + '">' + esc(s.vendor_name || s.vendor_key) + '</b> <span style="color:var(--text-3)">' + esc(s.email) + ' · by ' + esc((s.sent_by || '').split('@')[0]) + '</span></span>' + st + '</div>';
  }).join('');
  return card(h3('Sent to ' + d.sends.length + ' sellers', silent.length ? btn(SRC.busy.follow ? 'Sending…' : 'Follow up ' + silent.length + ' silent', 'data-src="followup"') : '') + '<details' + (d.sends.length <= 12 ? ' open' : '') + '><summary style="font-size:11px;color:var(--text-3);cursor:pointer">' + silent.length + ' waiting · ' + (d.sends.length - silent.length) + ' replied</summary>' + rows + '</details>');
}

function viewSellers(d){
  var r = d.rfq, S = SRC.sellers;
  var find = btn(SRC.busy.sellers ? 'Searching netCOMPONENTS…' : (S ? 'Refresh sellers' : '🔎 Find sellers on netCOMPONENTS'), 'data-src="sellers"', S ? '' : 'primary');
  if (!S) return card(h3('Sellers', find) + '<div style="font-size:12px;color:var(--text-2)">Searches netCOMPONENTS for ' + esc(r.mpn) + ', pulls each seller\'s contact email, certifications and terms, and ranks them on stock fit, freshness, ratings and their history with us. You review, then send.</div>');
  var sel = SRC.sellerSel, picked = S.sellers.filter(function(s){ return sel[s.sid]; });
  var m = S.market || {};
  var rows = S.sellers.map(function(s){
    var emails = (s.profile && s.profile.emails) || [];
    var em = SRC.sellerEmail[s.sid] || s.email;
    var reach = emails.length ? (emails.length > 1 ? '<select data-src-em="' + s.sid + '" style="background:var(--s0);color:var(--text);border:1px solid var(--border-hi);font-size:10.5px;max-width:190px">' + emails.map(function(x){ return '<option' + (x === em ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('') + '</select>' : '<span style="font-size:10.5px;color:var(--text-2)">' + esc(emails[0]) + '</span>') :
      (s.profile ? '<span style="font-size:10px;color:var(--text-3)">no email listed</span>' : '<span style="font-size:10px;color:var(--text-3)">contact not loaded</span>');
    var st = s.stats || {};
    var dim = s.blacklisted || s.already_sent;
    return '<tr style="border-top:1px solid var(--border);' + (dim ? 'opacity:.5' : '') + '">' +
      '<td style="padding:6px"><input type="checkbox" data-src-sel="' + s.sid + '"' + (sel[s.sid] ? ' checked' : '') + (!emails.length || s.blacklisted ? ' disabled' : '') + '></td>' +
      '<td style="padding:6px">' + scoreDot(s.score) + '</td>' +
      '<td style="padding:6px;min-width:170px"><div style="color:var(--text);font-weight:600;font-size:12.5px;cursor:pointer" data-src="vendor" data-k="' + esc(s.vendor_key) + '">' + esc(s.supplier) + (st.tag === 'preferred' ? ' ★' : '') + (s.already_sent ? ' <span style="font-size:9.5px;color:var(--blue-b)">SENT</span>' : '') + '</div>' + reach + '</td>' +
      '<td style="padding:6px;text-align:right;font-family:var(--mono);font-size:11.5px;color:' + (r.qty && s.qty >= r.qty ? 'var(--green)' : 'var(--text-2)') + '">' + fmtN(s.qty) + '</td>' +
      '<td style="padding:6px;font-size:11px;color:var(--text-2)">' + esc(s.dc || '—') + '</td>' +
      '<td style="padding:6px;font-size:11px;color:var(--text-2)">' + esc(s.ctr || '') + '<div style="font-size:9.5px;color:var(--text-3)">' + (s.section === 'instock' ? (s.auth ? 'authorized' : 'in-stock') : 'brokered') + ' · ' + esc(s.uploaded || '') + '</div></td>' +
      '<td style="padding:6px;font-size:10.5px;color:var(--text-2);min-width:340px">' + (s.why || []).map(function(w){ return chip(w, /⛔|⚠|👎|low|stale|old|new on/.test(w) ? 'var(--orange)' : /★|won|👍|preferred|replied/.test(w) ? 'var(--green)' : null); }).join('') + (s.price ? chip('listed $' + s.price) : '') + '</td></tr>';
  }).join('');
  var actions = btn('Select top 10', 'data-src="selTop"') + btn('Clear', 'data-src="selNone"') + (S.profiles_pending ? btn(SRC.busy.more ? 'Loading…' : 'Load ' + Math.min(12, S.profiles_pending) + ' more contacts', 'data-src="moreContacts"') : '') + find;
  return card(h3('Sellers · ' + S.sellers.length + ' on netCOMPONENTS', actions) +
      '<div style="font-family:var(--mono);font-size:10.5px;color:var(--text-3);margin-bottom:8px">Market: ' + fmtN(m.total_qty) + ' pcs listed · ' + m.instock_sellers + ' in-stock · ' + m.auth_sellers + ' authorized' + (m.low_price ? ' · listed $' + m.low_price + '–' + m.median_price + ' (median)' : '') + ' · searched ' + ago(S.fetched_at) + '</div>' +
      '<div style="overflow-x:auto;max-height:520px;overflow-y:auto"><table style="width:100%;border-collapse:collapse"><tr style="color:var(--text-3);font-family:var(--mono);font-size:9.5px;text-align:left;position:sticky;top:0;background:var(--s1)"><th></th><th style="padding:4px 6px">SCORE</th><th>SELLER / SEND TO</th><th style="text-align:right">QTY</th><th>DC</th><th>WHERE</th><th>WHY</th></tr>' + rows + '</table></div>') +
    viewCompose(d, picked);
}

function viewCompose(d, picked){
  var r = d.rfq, c = SRC.compose;
  if (!c.edited || c.code !== r.code) { var dc = defaultCompose(r); c.subject = dc.subject; c.body = dc.body; c.code = r.code; c.showTarget = !!r.show_target; }
  var anyCn = picked.some(function(s){ return CN_RE.test(s.ctr || '') || ((s.profile && s.profile.countries) || []).some(function(x){ return CN_RE.test(x); }); });
  var prog = SRC.sending ? '<div style="margin-top:8px;font-family:var(--mono);font-size:11px;color:var(--text)">' + SRC.sending.i + ' / ' + SRC.sending.n + ' · ' + SRC.sending.ok + ' sent · ' + SRC.sending.bad + ' failed</div><div style="height:6px;background:var(--s3);border-radius:3px;margin-top:4px"><div style="height:6px;width:' + Math.round(SRC.sending.i * 100 / SRC.sending.n) + '%;background:var(--green);border-radius:3px"></div></div>' : '';
  return card(h3('Email to ' + picked.length + ' seller' + (picked.length === 1 ? '' : 's'), '') +
    '<input id="src-subj" value="' + esc(c.subject) + '" style="' + INP + ';font-weight:600">' +
    '<textarea id="src-body" style="' + INP + ';min-height:210px;margin-top:6px;font-size:12.5px;line-height:1.45">' + esc(c.body) + '</textarea>' +
    '<div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin-top:8px;font-size:11.5px;color:var(--text-2)">' +
      '<label><input type="checkbox" id="src-showtarget"' + (c.showTarget ? ' checked' : '') + (r.target ? '' : ' disabled') + '> include target price' + (r.target ? ' ($' + r.target + ')' : '') + '</label>' +
      '<label><input type="checkbox" id="src-cn"' + (c.cn ? ' checked' : '') + '> add Chinese line for CN/HK/TW sellers' + (anyCn ? '' : ' (none picked)') + '</label>' +
      '<span style="color:var(--text-3)">Sent from <b>' + esc(myEmail()) + '</b> · replies go to you + sourcing@ · your signature is added</span></div>' +
    '<div style="margin-top:10px;display:flex;gap:8px;align-items:center">' + btn(SRC.sending ? 'Sending…' : 'Send to ' + picked.length + ' seller' + (picked.length === 1 ? '' : 's') + ' →', 'data-src="send"' + (picked.length && !SRC.sending ? '' : ' disabled'), 'primary') +
      (SRC.sending ? btn('Stop', 'data-src="stopSend"', 'danger') : '') + '</div>' + prog);
}

function viewVendors(){
  var V = SRC.vendors;
  if (!V) { if (!SRC.busy.vendors) loadVendors(); return card('<div style="color:var(--text-3);font-size:12px">Loading vendors…</div>'); }
  var f = ['all','preferred','blacklist'].map(function(t){ return '<button data-src="vtag" data-k="' + t + '" style="font-family:var(--mono);font-size:10px;padding:4px 9px;border-radius:9px;cursor:pointer;border:1px solid ' + ((SRC.vtag || 'all') === t ? 'var(--gold)' : 'var(--border-hi)') + ';background:transparent;color:' + ((SRC.vtag || 'all') === t ? 'var(--gold)' : 'var(--text-2)') + '">' + t.toUpperCase() + '</button>'; }).join(' ');
  var gc = { A:'var(--green)', B:'var(--blue-b)', C:'var(--gold)', D:'var(--orange)', F:'var(--red)' };
  var rows = V.map(function(v){ var s = v.stats || {};
    return '<tr data-src="vendor" data-k="' + esc(v.vendor_key) + '" style="cursor:pointer;border-top:1px solid var(--border)">' +
      '<td style="padding:7px 6px;font-family:var(--mono);font-weight:700;color:' + (gc[v.grade] || 'var(--text-3)') + '">' + v.grade + '</td>' +
      '<td style="padding:7px 6px"><div style="color:var(--text);font-weight:600;font-size:12.5px">' + esc(v.name || v.vendor_key) + (v.tag === 'preferred' ? ' ★' : v.tag === 'blacklist' ? ' ⛔' : '') + '</div><div style="font-size:10px;color:var(--text-3)">' + esc(v.vendor_key) + (v.country ? ' · ' + esc(v.country) : '') + '</div></td>' +
      '<td style="text-align:right;font-family:var(--mono);font-size:11px">' + fmtN(s.sent) + '</td><td style="text-align:right;font-family:var(--mono);font-size:11px">' + (v.reply_rate != null ? Math.round(v.reply_rate * 100) + '%' : '—') + '</td>' +
      '<td style="text-align:right;font-family:var(--mono);font-size:11px">' + (s.avg_h != null ? Math.round(s.avg_h) + 'h' : '—') + '</td><td style="text-align:right;font-family:var(--mono);font-size:11px">' + fmtN(s.quotes) + '</td>' +
      '<td style="text-align:right;font-family:var(--mono);font-size:11px;color:var(--green)">' + (s.wins || '') + '</td><td style="text-align:center;font-size:11px">' + (s.up ? '👍' + s.up : '') + ' ' + (s.down ? '👎' + s.down : '') + (s.quality ? ' ⚠' + s.quality : '') + '</td>' +
      '<td style="font-size:11px;color:var(--text-2);padding:7px 6px">' + esc((v.tag_reason || v.ai_summary || '').slice(0, 120)) + '</td></tr>';
  }).join('');
  return card(h3('Vendor scorecard · ' + V.length, f + ' <input id="src-vq" value="' + esc(SRC.vq || '') + '" placeholder="Search vendor…" style="' + INP + ';max-width:200px;padding:5px 8px;font-size:12px">') +
    '<div style="font-size:11px;color:var(--text-3);margin-bottom:8px">Grades come from reply rate, wins, 👍/👎 and quality issues logged by the team. ⛔ blacklisted vendors are never pre-selected.</div>' +
    (V.length ? '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse"><tr style="color:var(--text-3);font-family:var(--mono);font-size:9.5px;text-align:left"><th style="padding:4px 6px">GR</th><th>VENDOR</th><th style="text-align:right">SENT</th><th style="text-align:right">REPLY</th><th style="text-align:right">SPEED</th><th style="text-align:right">QUOTES</th><th style="text-align:right">WON</th><th>TEAM</th><th>NOTE</th></tr>' + rows + '</table></div>' :
      '<div style="color:var(--text-3);font-size:12px;padding:16px;text-align:center">Vendors appear here once you send RFQs or tag one.</div>'));
}
async function loadVendors(){ SRC.busy.vendors = true; try { var t = SRC.vtag && SRC.vtag !== 'all' ? '&tag=' + SRC.vtag : ''; SRC.vendors = (await api('/vendors?q=' + encodeURIComponent(SRC.vq || '') + t)).vendors || []; } catch(e) { toast(e.message, 'error'); SRC.vendors = []; } SRC.busy.vendors = false; rerender(); }

function viewVendor(){
  var d = SRC.vendor; if (!d) return card('<div style="color:var(--text-3)">Loading…</div>');
  var v = d.vendor || {}, s = d.stats || {};
  var stat = function(l, x){ return '<div style="background:var(--s2);border-radius:var(--r2);padding:8px 10px;min-width:90px"><div style="font-family:var(--mono);font-size:9.5px;color:var(--text-3)">' + l + '</div><div style="font-size:16px;font-weight:600;color:var(--text)">' + x + '</div></div>'; };
  return card('<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">' +
      '<div>' + btn('← Back', 'data-src="back"') + '<div style="font-size:19px;font-weight:700;color:var(--text);margin-top:8px">' + esc(v.name || v.vendor_key) + (v.tag === 'preferred' ? ' <span style="color:var(--gold)">★ PREFERRED</span>' : v.tag === 'blacklist' ? ' <span style="color:var(--red)">⛔ BLACKLISTED</span>' : '') + '</div>' +
      '<div style="font-size:11px;color:var(--text-3)">' + esc(v.vendor_key) + (v.emails ? ' · ' + esc(v.emails) : '') + (v.country ? ' · ' + esc(v.country) : '') + (v.tag_reason ? '<br>Reason: ' + esc(v.tag_reason) + ' (' + esc((v.tag_by || '').split('@')[0]) + ')' : '') + '</div></div>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:flex-start">' + btn('★ Preferred', 'data-src="tagV" data-t="preferred"', 'good') + btn('⛔ Blacklist', 'data-src="tagV" data-t="blacklist"', 'danger') + (v.tag ? btn('Clear tag', 'data-src="tagV" data-t="neutral"') : '') + '</div></div>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' + stat('RFQS SENT', fmtN(s.sent)) + stat('REPLY RATE', s.sent ? Math.round(s.replied * 100 / s.sent) + '%' : '—') + stat('AVG REPLY', s.avg_h != null ? Math.round(s.avg_h) + 'h' : '—') + stat('QUOTES', fmtN(s.quotes)) + stat('NO STOCK', fmtN(s.nostock)) + stat('WON', fmtN(s.wins)) + stat('👍 / 👎', (s.up || 0) + ' / ' + (s.down || 0)) + stat('QUALITY ⚠', fmtN(s.quality)) + '</div>') +
    card(h3('✨ AI summary', btn(SRC.busy.vsum ? 'Writing…' : (v.ai_summary ? 'Refresh' : 'Summarize'), 'data-src="vsum"')) + '<div style="font-size:12.5px;color:var(--text-2);line-height:1.5">' + esc(v.ai_summary || 'No summary yet.') + '</div>') +
    card(h3('Log feedback') + '<div style="display:flex;gap:6px;flex-wrap:wrap">' + btn('👍 Good deal', 'data-src="vev" data-t="rating" data-v="1"', 'good') + btn('👎 Bad experience', 'data-src="vev" data-t="rating" data-v="-1"', 'danger') + btn('⚠ Quality issue', 'data-src="vev" data-t="quality_issue"', 'danger') + btn('⏰ Late', 'data-src="vev" data-t="late"') + btn('📝 Note', 'data-src="vev" data-t="note"') + '</div>' +
      (d.events.length ? '<div style="margin-top:10px">' + d.events.slice(0, 30).map(function(e){ return '<div style="font-size:11.5px;padding:4px 0;border-top:1px solid var(--border);color:var(--text-2)"><span style="font-family:var(--mono);font-size:10px;color:var(--text-3)">' + esc(String(e.at).slice(0,10)) + ' ' + esc((e.by_email || '').split('@')[0]) + '</span> <b>' + esc(e.type) + '</b>' + (e.value != null ? ' (' + e.value + ')' : '') + ' ' + esc(e.note || '') + '</div>'; }).join('') + '</div>' : '')) +
    card(h3('Quote history') + (d.quotes.length ? d.quotes.map(function(q){ return '<div style="font-size:11.5px;padding:5px 0;border-top:1px solid var(--border);display:flex;gap:10px;flex-wrap:wrap"><span style="font-family:var(--mono);color:var(--text-3)">' + esc(q.code) + '</span><b style="color:var(--text)">' + esc(q.rfq_mpn) + '</b><span>' + (q.price != null ? money(q.price, q.currency) : esc(q.kind)) + '</span><span>' + fmtN(q.qty) + ' pcs</span><span>DC ' + esc(q.dc || '—') + '</span>' + (q.award_quote_id === q.id ? chip('WON', 'var(--green)') : '') + riskChip(q.risk) + '<span style="color:var(--text-3)">' + ago(q.received_at) + '</span></div>'; }).join('') : '<div style="font-size:12px;color:var(--text-3)">No quotes yet.</div>'));
}

function viewInbox(){
  var I = SRC.inbox;
  if (!I) { if (!SRC.busy.inbox) (async function(){ SRC.busy.inbox = true; try { SRC.inbox = (await api('/unmatched')).items || []; } catch(e) { SRC.inbox = []; } SRC.busy.inbox = false; rerender(); })(); return card('<div style="color:var(--text-3);font-size:12px">Loading…</div>'); }
  return card(h3('Replies to sourcing@ we could not match to an RFQ') + (I.length ? I.map(function(x){ return '<div style="font-size:11.5px;padding:6px 0;border-top:1px solid var(--border)"><b style="color:var(--text)">' + esc(x.from_addr || '') + '</b> <span style="color:var(--text-2)">' + esc(x.subject || '') + '</span> <span style="font-family:var(--mono);font-size:10px;color:var(--text-3)">' + esc(String(x.received_at || x.processed_at || '').slice(0,16)) + (x.error ? ' · ' + esc(x.error) : '') + '</span></div>'; }).join('') : '<div style="font-size:12px;color:var(--text-3)">Nothing unmatched. 👍</div>'));
}

// ── actions ───────────────────────────────────────────────────────────
async function openRfq(id){
  SRC.tab = 'rfq'; SRC.cur = null; SRC.sellers = null; SRC.sellerSel = {}; SRC.sellerEmail = {}; SRC.editing = false; SRC.compose.edited = false; rerender();
  try { SRC.cur = await api('/rfq/' + id); } catch(e) { toast(e.message, 'error'); SRC.tab = 'rfqs'; }
  rerender();
}
async function refreshCur(){ if (!SRC.cur) return; try { SRC.cur = await api('/rfq/' + SRC.cur.rfq.id); } catch(e) {} rerender(); }
async function findSellers(cap){
  var r = SRC.cur.rfq; SRC.busy.sellers = true; rerender();
  try {
    var S = await api('/sellers?mpn=' + encodeURIComponent(r.mpn) + '&qty=' + (r.qty || 0) + '&rfq=' + r.id + '&cap=' + (cap || 12));
    SRC.sellers = S;
    SRC.sellerSel = {}; S.sellers.forEach(function(s){ if (s.pick) SRC.sellerSel[s.sid] = true; });
    if (!S.sellers.length) toast('No netCOMPONENTS listings for ' + r.mpn + (S.note ? ' (' + S.note + ')' : ''), 'error');
  } catch(e) { toast('Seller search: ' + e.message, 'error'); }
  SRC.busy.sellers = false; rerender();
}
async function sendRfqs(){
  var d = SRC.cur, r = d.rfq, S = SRC.sellers;
  readCompose();
  var list = S.sellers.filter(function(s){ return SRC.sellerSel[s.sid]; }).map(function(s){ return { s:s, email: SRC.sellerEmail[s.sid] || s.email }; }).filter(function(x){ return x.email; });
  if (!list.length) return;
  if (!confirm('Send this RFQ to ' + list.length + ' seller' + (list.length === 1 ? '' : 's') + ' from ' + myEmail() + '?')) return;
  try { await composeToken(); } catch(e) { toast(e.message, 'error'); return; }
  SRC.sending = { i:0, n:list.length, ok:0, bad:0, stop:false }; rerender();
  var logs = [];
  for (var i = 0; i < list.length; i++) {
    if (SRC.sending.stop) break;
    var x = list[i], s = x.s, ctry = (s.profile && (s.profile.countries || [])[0]) || s.ctr || '';
    try {
      var res = await gmailSend(mime({ to:x.email, toName:s.supplier, replyTo:replyToFor(r), subject:SRC.compose.subject, html:bodyHtml(r, SRC.compose.body, ctry + ' ' + (s.ctr || '')) }));
      SRC.sending.ok++;
      logs.push({ vendor_key:s.vendor_key, vendor_name:s.supplier, sid:s.sid, email:x.email, channel:'gmail', gmail_id:res.id, thread_id:res.threadId, country:ctry,
                  listing:{ qty:s.qty, dc:s.dc, section:s.section, uploaded:s.uploaded, score:s.score } });
    } catch(e) {
      SRC.sending.bad++;
      if (/403|permission/.test(e.message) && i === 0) { toast(e.message, 'error'); break; }
      if (/expired/.test(e.message)) { _tok = null; i--; try { await composeToken(); } catch(e2) { break; } continue; }
    }
    SRC.sending.i = i + 1; rerender();
    if (logs.length >= 10) { var chunk = logs.splice(0); try { await api('/rfq/' + r.id + '/sends', 'POST', { sends:chunk }); } catch(e) { logs = chunk.concat(logs); } }
    await new Promise(function(res){ setTimeout(res, 1200); });   // gentle pace: Gmail + spam filters
  }
  if (logs.length) { try { SRC.cur = await api('/rfq/' + r.id + '/sends', 'POST', { sends:logs }); } catch(e) { toast('Sent, but logging failed: ' + e.message, 'error'); } }
  else await refreshCur();
  toast('RFQ ' + r.code + ' sent to ' + SRC.sending.ok + ' seller' + (SRC.sending.ok === 1 ? '' : 's') + (SRC.sending.bad ? ' · ' + SRC.sending.bad + ' failed' : ''), SRC.sending.bad ? 'error' : 'success');
  SRC.sending = null; SRC.sellerSel = {}; SRC.ov = null;
  await findSellersQuietMark();
  rerender();
}
async function findSellersQuietMark(){
  // mark sellers we just emailed without another netCOMPONENTS search
  if (!SRC.sellers || !SRC.cur) return;
  var sent = {}; SRC.cur.sends.forEach(function(s){ sent[s.vendor_key] = true; });
  SRC.sellers.sellers.forEach(function(s){ s.already_sent = !!sent[s.vendor_key]; s.pick = false; });
}
async function followUp(){
  var d = SRC.cur, r = d.rfq;
  var replied = {}; d.quotes.forEach(function(q){ replied[q.vendor_key] = true; });
  var silent = d.sends.filter(function(s){ return !s.replied_at && !replied[s.vendor_key] && s.thread_id; });
  if (!silent.length || !confirm('Send a short follow-up to ' + silent.length + ' seller' + (silent.length === 1 ? '' : 's') + ' who have not replied?')) return;
  SRC.busy.follow = true; rerender();
  var ids = [], ok = 0;
  var txt = 'Hello,\n\nFollowing up on our RFQ [IT-' + r.code + '] for ' + (r.qty ? fmtN(r.qty) + ' pcs ' : '') + r.mpn + '. Could you please send your best price, quantity, date code and lead time? A "no stock" reply is helpful too.\n\nThank you,';
  for (var i = 0; i < silent.length; i++) {
    var s = silent[i];
    try {
      await gmailSend(mime({ to:s.email, toName:s.vendor_name, replyTo:replyToFor(r), subject:'Re: [IT-' + r.code + '] RFQ: ' + r.mpn + (r.qty ? ' – ' + fmtN(r.qty) + ' pcs' : ''), html:bodyHtml(r, txt, '') }), s.thread_id);
      ids.push(s.id); ok++;
    } catch(e) { if (/403|permission/.test(e.message)) { toast(e.message, 'error'); break; } }
    await new Promise(function(res){ setTimeout(res, 1000); });
  }
  try { SRC.cur = await api('/rfq/' + r.id + '/followups', 'POST', { send_ids:ids }); } catch(e) {}
  SRC.busy.follow = false; toast('Followed up with ' + ok, 'success'); rerender();
}
function readCompose(){
  var a = document.getElementById('src-subj'), b = document.getElementById('src-body'), t = document.getElementById('src-showtarget'), c = document.getElementById('src-cn');
  if (a) SRC.compose.subject = a.value; if (b) SRC.compose.body = b.value; if (t) SRC.compose.showTarget = t.checked; if (c) SRC.compose.cn = c.checked;
}
function draftModal(dr, r){
  var old = document.getElementById('src-modal'); if (old) old.remove();
  var m = document.createElement('div'); m.id = 'src-modal';
  m.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
  m.innerHTML = '<div style="background:var(--s1);border:1px solid var(--border-hi);border-radius:8px;max-width:620px;width:100%;padding:16px">' +
    '<div style="font-family:var(--mono);font-size:11px;color:var(--text-2);margin-bottom:8px">✨ AI DRAFT · ' + esc(dr.kind.toUpperCase()) + ' · to ' + esc(dr.to || '') + '</div>' +
    '<textarea id="src-dr-text" style="' + INP + ';min-height:220px;font-size:12.5px">' + esc(dr.text) + '</textarea>' +
    '<div style="display:flex;gap:8px;margin-top:10px;justify-content:flex-end">' + btn('Cancel', 'data-src="closeModal"') + btn('Send in thread', 'data-src="sendDraft"', 'primary') + '</div></div>';
  document.body.appendChild(m);
  SRC.draft = { dr:dr, r:r };
}

// ── one delegated click/change handler ────────────────────────────────
var _bound = false;
function ensureClick(){
  if (_bound) return; _bound = true;
  document.addEventListener('change', function(ev){
    var t = ev.target; if (!t) return;
    if (t.dataset && t.dataset.srcSel) { SRC.sellerSel[t.dataset.srcSel] = t.checked; readCompose(); rerender(); }
    else if (t.dataset && t.dataset.srcEm) SRC.sellerEmail[t.dataset.srcEm] = t.value;
    else if (t.id === 'src-showtarget') {
      // add/remove the "Target price:" line in the body (keeps any other edits the rep made)
      readCompose();
      var r = SRC.cur && SRC.cur.rfq, bd = SRC.compose.body.replace(/^Target price:.*\n/m, '');
      if (t.checked && r && r.target) bd = /^Qty:.*$/m.test(bd) ? bd.replace(/^(Qty:.*)$/m, '$1\nTarget price: $' + r.target) : bd.replace(/^(MPN:.*)$/m, '$1\nTarget price: $' + r.target);
      SRC.compose.body = bd; var be = document.getElementById('src-body'); if (be) be.value = bd;
    }
    else if (t.id === 'src-cn') readCompose();
    else if (t.dataset && t.dataset.pl != null && SRC.parsed) SRC.parsed[t.dataset.pl]._off = !t.checked;
  });
  document.addEventListener('input', function(ev){
    var t = ev.target; if (!t) return;
    if (t.id === 'src-subj' || t.id === 'src-body') { SRC.compose.edited = true; readCompose(); }
    if (t.id === 'src-paste') SRC.pasteText = t.value;
  });
  document.addEventListener('keydown', function(ev){
    var t = ev.target; if (!t || ev.key !== 'Enter') return;
    if (t.id === 'src-q') { SRC.q = t.value.trim(); SRC.loadedList = false; loadList(); }
    if (t.id === 'src-vq') { SRC.vq = t.value.trim(); loadVendors(); }
  });
  document.addEventListener('click', async function(ev){
    var b = ev.target.closest && ev.target.closest('[data-src]'); if (!b) return;
    if (state.activeView !== 'sourcing' && !document.getElementById('src-modal')) return;
    var a = b.dataset.src, k = b.dataset.k;
    try {
      if (a === 'tab') { SRC.tab = k; if (k === 'rfqs') { SRC.loadedList = false; } if (k === 'vendors') SRC.vendors = null; if (k === 'inbox') SRC.inbox = null; rerender(); }
      else if (a === 'filter') { SRC.filter = k; SRC.loadedList = false; loadList(); }
      else if (a === 'open') openRfq(+b.dataset.id);
      else if (a === 'sync') { SRC.busy.sync = true; rerender(); var s = await api('/sync', 'POST', {}); SRC.busy.sync = false; SRC.ov = null; toast('Replies: ' + s.new + ' new · ' + s.quotes + ' quotes' + (s.errors ? ' · ' + s.errors + ' errors' : ''), s.errors ? 'error' : 'success'); if (SRC.tab === 'rfq') await refreshCur(); else { SRC.loadedList = false; rerender(); } }
      else if (a === 'parse') {
        var txt = (document.getElementById('src-paste') || {}).value || ''; if (!txt.trim()) return;
        SRC.pasteText = txt; SRC.busy.parse = true; rerender();
        var p = await api('/parse', 'POST', { text:txt }); SRC.parsed = p.lines || []; SRC.parsedMeta = p; SRC.busy.parse = false;
        if (!SRC.parsed.length) toast('No part numbers found', 'error'); rerender();
      }
      else if (a === 'createParsed') {
        var lines = (SRC.parsed || []).filter(function(l){ return !l._off; }); var first = null;
        for (var i = 0; i < lines.length; i++) { var c = await api('/rfqs', 'POST', { mpn:lines[i].mpn, mfr:lines[i].mfr, qty:lines[i].qty, target:lines[i].target, dc_req:lines[i].dc_req, notes:lines[i].notes, customer:(SRC.parsedMeta || {}).customer, need_by:(SRC.parsedMeta || {}).need_by }); if (!first) first = c.rfq.id; }
        SRC.parsed = null; SRC.pasteText = ''; SRC.ov = null; toast(lines.length + ' RFQ' + (lines.length > 1 ? 's' : '') + ' created', 'success');
        if (lines.length === 1 && first) { await openRfq(first); findSellers(); } else { SRC.tab = 'rfqs'; SRC.loadedList = false; rerender(); }
      }
      else if (a === 'create') {
        var g = function(id){ return ((document.getElementById(id) || {}).value || '').trim(); };
        var body = { mpn:g('nf-mpn'), mfr:g('nf-mfr'), qty:g('nf-qty'), target:g('nf-target'), customer:g('nf-cust'), dc_req:g('nf-dc'), need_by:g('nf-need'), notes:g('nf-notes') };
        if (!body.mpn || !body.qty) { toast('Part number and qty are required', 'error'); return; }
        SRC.busy.create = true; rerender();
        var cr = await api('/rfqs', 'POST', body); SRC.busy.create = false; SRC.newForm = null; SRC.ov = null;
        await openRfq(cr.rfq.id); findSellers();
      }
      else if (a === 'sellers') findSellers();
      else if (a === 'moreContacts') { SRC.busy.more = true; rerender(); await findSellers(12); SRC.busy.more = false; rerender(); }
      else if (a === 'selTop') { readCompose(); SRC.sellerSel = {}; var n = 0; SRC.sellers.sellers.forEach(function(s){ if (n < 10 && !s.blacklisted && !s.already_sent && s.email) { SRC.sellerSel[s.sid] = true; n++; } }); rerender(); }
      else if (a === 'selNone') { readCompose(); SRC.sellerSel = {}; rerender(); }
      else if (a === 'send') sendRfqs();
      else if (a === 'stopSend') { if (SRC.sending) SRC.sending.stop = true; }
      else if (a === 'followup') followUp();
      else if (a === 'analyze') { SRC.busy.analyze = true; rerender(); try { SRC.cur = await api('/rfq/' + SRC.cur.rfq.id + '/analyze', 'POST', {}); } finally { SRC.busy.analyze = false; rerender(); } }
      else if (a === 'award') { if (!confirm('Mark this quote as the winner? (logs a PO for the vendor\'s scorecard)')) return; SRC.cur = await api('/rfq/' + SRC.cur.rfq.id, 'PATCH', { award_quote_id:+b.dataset.q }); toast('Awarded', 'success'); rerender(); }
      else if (a === 'hideq') { SRC.cur = await api('/rfq/' + SRC.cur.rfq.id + '/quote', 'PATCH', { quote_id:+b.dataset.q, status:b.dataset.st }); rerender(); }
      else if (a === 'toggleHidden') { SRC.showHidden = !SRC.showHidden; rerender(); }
      else if (a === 'rate') { var note = prompt(+b.dataset.v > 0 ? 'What went well? (optional)' : 'What went wrong? (optional)') ; if (note === null) return; await api('/vendor/event', 'POST', { vendor_key:k, type:'rating', value:+b.dataset.v, note:note, rfq_id:SRC.cur && SRC.cur.rfq.id, quote_id:+b.dataset.q }); toast('Saved to vendor scorecard', 'success'); await refreshCur(); }
      else if (a === 'draft') {
        b.textContent = 'Drafting…';
        var dr = await api('/rfq/' + SRC.cur.rfq.id + '/draft', 'POST', { kind:b.dataset.kind, quote_id:+b.dataset.q, price:b.dataset.price });
        draftModal(dr, SRC.cur.rfq); rerender();
      }
      else if (a === 'closeModal') { var mm = document.getElementById('src-modal'); if (mm) mm.remove(); }
      else if (a === 'sendDraft') {
        var D = SRC.draft; if (!D || !D.dr.to) { toast('No recipient', 'error'); return; }
        var text = (document.getElementById('src-dr-text') || {}).value || D.dr.text;
        await gmailSend(mime({ to:D.dr.to, replyTo:replyToFor(D.r), subject:'Re: [IT-' + D.r.code + '] RFQ: ' + D.r.mpn, html:bodyHtml(D.r, text, '') }), D.dr.thread_id || undefined);
        var m2 = document.getElementById('src-modal'); if (m2) m2.remove(); toast('Sent to ' + D.dr.to, 'success');
        if (D.dr.kind === 'po') await api('/vendor/event', 'POST', { vendor_key:(SRC.cur.quotes.find(function(q){ return q.email === D.dr.to; }) || {}).vendor_key || D.dr.to, type:'note', note:'PO request sent for ' + D.r.code, rfq_id:D.r.id });
      }
      else if (a === 'editRfq') { SRC.editing = !SRC.editing; rerender(); }
      else if (a === 'saveRfq') { var gv = function(id){ return ((document.getElementById(id) || {}).value || '').trim(); }; SRC.cur = await api('/rfq/' + SRC.cur.rfq.id, 'PATCH', { qty:gv('ef-qty'), target:gv('ef-target'), mfr:gv('ef-mfr'), customer:gv('ef-cust'), dc_req:gv('ef-dc'), need_by:gv('ef-need') }); SRC.editing = false; SRC.compose.edited = false; rerender(); }
      else if (a === 'closeRfq') { SRC.cur = await api('/rfq/' + SRC.cur.rfq.id, 'PATCH', { status:'closed' }); SRC.ov = null; rerender(); }
      else if (a === 'reopenRfq') { SRC.cur = await api('/rfq/' + SRC.cur.rfq.id, 'PATCH', { status: SRC.cur.quotes.length ? 'quoted' : (SRC.cur.sends.length ? 'sent' : 'draft') }); rerender(); }
      else if (a === 'vendor') { SRC.prevTab = SRC.tab; SRC.tab = 'vendor'; SRC.vendor = null; rerender(); SRC.vendor = await api('/vendor?key=' + encodeURIComponent(k)); rerender(); }
      else if (a === 'back') { SRC.tab = SRC.prevTab && SRC.prevTab !== 'vendor' ? SRC.prevTab : 'vendors'; if (SRC.tab === 'vendors') SRC.vendors = null; if (SRC.tab === 'rfq') await refreshCur(); rerender(); }
      else if (a === 'vtag') { SRC.vtag = k; loadVendors(); }
      else if (a === 'tagV') {
        var key = SRC.vendor.vendor.vendor_key, t = b.dataset.t;
        var reason = t === 'neutral' ? '' : prompt(t === 'blacklist' ? 'Why blacklist this vendor? (shown to the team)' : 'Why preferred? (optional)');
        if (reason === null) return;
        SRC.vendor = await api('/vendor/tag', 'POST', { vendor_key:key, tag:t, reason:reason, name:SRC.vendor.vendor.name }); toast('Vendor updated', 'success'); rerender();
      }
      else if (a === 'vev') {
        var note2 = prompt(b.dataset.t === 'quality_issue' ? 'Describe the quality issue (part, lot, what failed):' : 'Note:'); if (note2 === null) return;
        SRC.vendor = await api('/vendor/event', 'POST', { vendor_key:SRC.vendor.vendor.vendor_key, type:b.dataset.t, value:b.dataset.v != null ? +b.dataset.v : null, note:note2, name:SRC.vendor.vendor.name }); rerender();
      }
      else if (a === 'vsum') { SRC.busy.vsum = true; rerender(); try { SRC.vendor = await api('/vendor/summary', 'POST', { vendor_key:SRC.vendor.vendor.vendor_key }); } finally { SRC.busy.vsum = false; rerender(); } }
    } catch(e) {
      SRC.busy = {}; toast(e.message, 'error'); rerender();
    }
  });
}

})();
