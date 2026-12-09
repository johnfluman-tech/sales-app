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

var SRC = { qView:(function(){ try { return localStorage.getItem('src_qview') || 'compact'; } catch(e) { return 'compact'; } })(), tab:'rfqs', rfqs:[], ov:null, cur:null, sellers:null, sellerSel:{}, sellerEmail:{}, sending:null, vendors:null, vendor:null,
            flt:{ exact:false, src:'all', sort:'score', dir:null, q:'', withEmail:false },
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
// signature: John's real Gmail signature (loaded from the worker), else the rep's signature saved in the app
function loadGmailSig(){
  if (SRC.gmailSigTried) return; SRC.gmailSigTried = true;
  api('/signature', 'GET').then(function(r){ if (r && r.signature) SRC.gmailSig = r.signature; }).catch(function(){});
}
function sigHtml(){
  if (SRC.gmailSig) return SRC.gmailSig;
  var s = ''; try { s = getSignatureForCurrentRep(true) || ''; } catch(e) {}
  return s && s.indexOf('<') < 0 ? esc(s).replace(/\r?\n/g, '<br>') : s;
}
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
  loadGmailSig();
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
  // the app's .content is overflow:hidden (flex) — every view brings its own scroll container (same as Call Planner / Email Blast)
  var keepScroll = (document.getElementById('src-root') || {}).scrollTop || 0;
  e.innerHTML = '<div id="src-root" style="' + (SRC.full ? 'position:fixed;inset:0;z-index:900;background:var(--bg);' : 'height:100%;width:100%;') + 'overflow-y:auto;-webkit-overflow-scrolling:touch;padding:' + (window.innerWidth < 700 ? '8px 8px 80px' : '16px 18px 80px') + '"><div style="width:100%;min-width:0">' +
    (SRC.full ? '<div style="display:flex;justify-content:flex-end;margin-bottom:6px">' + btn('\u2715 Exit full screen', 'data-src="fullscreen"') + '</div>' : '') + head + body + '</div></div>';
  var rt = document.getElementById('src-root'); if (rt && keepScroll && !SRC._top) rt.scrollTop = keepScroll; SRC._top = false;
  if (!SRC.ov && !SRC.busy.ov) loadOverview();
  if (SRC.tab === 'rfqs' && !SRC.loadedList && !SRC.busy.list) loadList();
};
function rerender(){ if (state.activeView === 'sourcing') window.renderSourcing(); }
async function loadOverview(){ SRC.busy.ov = true; try { SRC.ov = await api('/overview'); } catch(e) { SRC.ov = {}; } SRC.busy.ov = false; rerender(); }
async function loadList(){
  SRC.busy.list = true;
  try { var j = await api('/rfqs?status=' + (SRC.filter === 'open' ? 'all' : SRC.filter) + (SRC.q ? '&q=' + encodeURIComponent(SRC.q) : '')); SRC.rfqs = j.rfqs || []; SRC.team = j.team || []; SRC.seeAll = !!j.see_all; SRC.loadedList = true; }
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
  var team = (SRC.team || []).length ? card(h3('Team quotes \u2014 parts other reps are sourcing', '<span style="font-size:10.5px;color:var(--text-3)">vendor prices only; their customer, target and notes stay private</span>') +
    SRC.team.map(function(t){ return '<div data-src="market" data-k="' + esc(t.mpn) + '" style="cursor:pointer;display:grid;grid-template-columns:minmax(150px,1.3fr) minmax(160px,1.2fr) minmax(120px,1fr);gap:10px;padding:9px 12px;border-top:1px solid var(--border);font-size:12px">' +
      '<div style="font-weight:600;color:var(--text)">' + esc(t.mpn) + '</div><div style="font-family:var(--mono);font-size:11px;color:var(--text-2)">' + t.vendors + ' vendors · ' + (t.quotes || 0) + ' quotes · best <b style="color:var(--text)">' + (t.best_price != null ? money(t.best_price) : '\u2014') + '</b></div><div style="font-size:11px;color:var(--text-3)">last reply ' + ago(t.last_reply) + '</div></div>'; }).join(''), 'padding:10px 0 0 0') : '';
  return card(h3(SRC.seeAll ? 'Sourcing RFQs (all reps)' : 'My Sourcing RFQs', filters + ' ' + search) + list, 'padding:10px 0 0 0;overflow-x:auto') + team + viewMarket();
}
// read-only list of shared vendor quotes on one part number
function teamQuoteRows(qs){
  if (!qs || !qs.length) return '<div style="font-size:12px;color:var(--text-3)">No team quotes on this part yet.</div>';
  return '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:11.5px"><tr style="color:var(--text-3);font-family:var(--mono);font-size:9.5px;text-align:left"><th style="padding:4px 6px">VENDOR</th><th>ERAI</th><th style="text-align:right">PRICE</th><th>QTY</th><th>DC / LEAD</th><th>PART</th><th>WHEN / REP</th></tr>' +
    qs.map(function(q){ var v = { erai:q.erai, country:q.country };
      return '<tr style="border-top:1px solid var(--border)"><td style="padding:6px;color:var(--text);font-weight:600">' + esc(q.vendor_name || q.vendor_key) + '<div style="font-size:10px;color:var(--text-3);font-weight:400">' + esc(regionOfQuote(q, v)) + '</div></td><td style="padding:6px">' + eraiCell(v) + '</td>' +
        '<td style="padding:6px;text-align:right"><b style="color:var(--text)">' + (q.kind === 'quote' && q.price != null ? money(q.price, q.currency) : esc(String(q.kind || '').replace('_',' '))) + '</b></td><td style="padding:6px">' + fmtN(q.qty) + '</td><td style="padding:6px">' + esc(q.dc || '\u2014') + '<div style="font-size:10px;color:var(--text-3)">' + esc(q.lead_time || '') + '</div></td>' +
        '<td style="padding:6px">' + esc(q.mpn || q.rfq_mpn || '') + (q.condition ? '<div style="font-size:10px;color:var(--text-3)">' + esc(q.condition) + '</div>' : '') + '</td><td style="padding:6px;color:var(--text-3)">' + ago(q.received_at) + '<div style="font-size:10px">' + esc(q.by || '') + '</div></td></tr>'; }).join('') + '</table></div>';
}
function viewMarket(){
  var M = SRC.market; if (!M) return '';
  return card(h3('Team quotes: ' + esc(M.mpn), btn('Close', 'data-src="marketClose"')) + (M.loading ? '<div style="font-size:12px;color:var(--text-3)">Loading\u2026</div>' : teamQuoteRows(M.quotes)));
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
  var tq = (d.team_quotes || []).length ? card(h3('Team quotes on this part from other RFQs (' + d.team_quotes.length + ')') + teamQuoteRows(d.team_quotes)) : '';
  return head + viewAnalysis(d) + viewQuotes(d) + tq + viewSends(d) + viewSellers(d);
}

function askBox(d){
  var chat = d.rfq.ai_chat || [];
  var ex = ['Who has it in stock under $34 with DC 2025+?', 'Which vendors have we bought from before?', 'Which offers are exact MPN, not -REEL?', 'Which vendors asked us questions and what?', 'Rank the top 5 by price and risk'];
  return '<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">' +
    '<div style="font-family:var(--mono);font-size:10px;color:var(--text-3);margin-bottom:6px">💬 ASK AI ABOUT THESE REPLIES' + (chat.length ? ' · <span data-src="askClear" style="cursor:pointer;text-decoration:underline">clear chat</span>' : '') + '</div>' +
    (chat.length ? '<div id="src-askchat" style="max-height:340px;overflow:auto;margin-bottom:8px">' + chat.map(function(c){
      return '<div style="margin:6px 0"><div style="font-size:12px;color:var(--text);font-weight:600">❓ ' + esc(c.q) + '</div>' +
        '<div style="font-size:12px;color:var(--text-2);white-space:pre-wrap;margin:3px 0 0 18px;line-height:1.5">' + esc(c.a) + '</div></div>'; }).join('') + '</div>' : '') +
    (SRC.busy.ask ? '<div style="font-size:12px;color:var(--text-3);margin-bottom:6px">✨ Thinking about: ' + esc(SRC.askPending || '') + '…</div>' : '') +
    '<div style="display:flex;gap:6px"><input id="src-ask" placeholder="Ask anything about these replies, e.g. who can ship 2,000 this week under $33?" style="' + INP + ';flex:1" ' + (SRC.busy.ask ? 'disabled' : '') + '>' +
      btn(SRC.busy.ask ? 'Asking…' : 'Ask', 'data-src="ask"', 'primary') + '</div>' +
    (!chat.length ? '<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px">' + ex.map(function(x){ return '<span data-src="askEx" data-k="' + esc(x) + '" style="cursor:pointer;font-size:10.5px;padding:3px 8px;border:1px solid var(--border-hi);border-radius:12px;color:var(--text-2)">' + esc(x) + '</span>'; }).join('') + '</div>' : '') +
  '</div>';
}
async function askAi(question){
  question = String(question || '').trim(); if (!question || SRC.busy.ask) return;
  SRC.busy.ask = true; SRC.askPending = question; rerender();
  try { var r = await api('/rfq/' + SRC.cur.rfq.id + '/ask', 'POST', { question: question }); SRC.cur.rfq.ai_chat = r.chat; }
  catch(e) { toast(e.message, 'error'); }
  finally { SRC.busy.ask = false; SRC.askPending = ''; rerender(); setTimeout(function(){ var c = document.getElementById('src-askchat'); if (c) c.scrollTop = c.scrollHeight; var i = document.getElementById('src-ask'); if (i) i.focus(); }, 30); }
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
  return card(h3('✨ Best options', btn(SRC.busy.analyze ? 'Analyzing…' : (a ? 'Re-analyze' : 'Analyze replies'), 'data-src="analyze"', 'primary')) + inner + askBox(d), 'border-color:var(--border-acc)');
}

// -- Replies: region of a replying vendor (vendor country, else company name, else email domain) --
var REGION_OF = { CN:'China / HK', HK:'China / HK', TW:'Asia', SG:'Asia', JP:'Asia', KR:'Asia', MY:'Asia', TH:'Asia', VN:'Asia', PH:'Asia', IN:'Asia',
  US:'North America', CA:'North America', MX:'North America', IL:'Middle East', TR:'Middle East', AE:'Middle East', AU:'Other' };
['GB','DE','IT','ES','FR','NL','DK','SE','CH','AT','BE','PL','CZ','FI','NO','IE','PT','HU'].forEach(function(c){ REGION_OF[c] = 'Europe'; });
var REGION_ORDER = ['North America','Europe','Asia','China / HK','Middle East','Other','Unknown'];
var TLD_CC = { cn:'CN', hk:'HK', tw:'TW', sg:'SG', jp:'JP', kr:'KR', my:'MY', th:'TH', vn:'VN', ph:'PH', 'in':'IN', il:'IL', tr:'TR', ae:'AE', au:'AU', ca:'CA', mx:'MX', us:'US',
  uk:'GB', de:'DE', it:'IT', es:'ES', fr:'FR', nl:'NL', dk:'DK', se:'SE', ch:'CH', at:'AT', be:'BE', pl:'PL', cz:'CZ', fi:'FI', no:'NO', ie:'IE', pt:'PT', hu:'HU', eu:'DE' };
function quoteCountry(q, v){
  var c = v && v.country ? countryOf({ ctr: v.country }) : '';
  if (c && c.length === 2) return c;
  var n = String(q.vendor_name || '');
  if (/hong\s*kong|\(hk\)|\bhk\b/i.test(n)) return 'HK';
  if (/shenzhen|guangdong|shanghai|beijing|china/i.test(n)) return 'CN';
  if (/korea/i.test(n)) return 'KR'; if (/taiwan/i.test(n)) return 'TW'; if (/singapore/i.test(n)) return 'SG';
  if (/gmbh|germany/i.test(n)) return 'DE';
  var dom = String(q.email || '').split('@')[1] || '';
  var tld = dom.split('.').pop().toLowerCase();
  if (TLD_CC[tld]) return TLD_CC[tld];
  if (/^(163|126|qq|sina|aliyun|foxmail)\.(com|net)$/i.test(dom) || /\.163\.com$/i.test(dom)) return 'CN';
  return c || '';
}
function regionOfQuote(q, v){ var c = quoteCountry(q, v); return REGION_OF[c] || (c ? 'Other' : 'Unknown'); }
function dcNum(dc){ var m = String(dc || '').match(/(\d{2,4})/); if (!m) return 0; var n = +m[1]; return n < 100 ? 2000 + n : n > 2100 ? +String(n).slice(0, 2) + 2000 : n; }
// COO (country of origin = where the part was MADE, not where the seller sits) and an estimated US tariff risk.
// China-origin semiconductors carry Section 301 duties on top of other tariffs, so CN = high. Not stated + China/HK seller = ask.
var COO_MAP = { 'china':'CN', 'prc':'CN', 'cn':'CN', 'malaysia':'MY', 'my':'MY', 'philippines':'PH', 'ph':'PH', 'taiwan':'TW', 'tw':'TW', 'thailand':'TH', 'th':'TH',
  'usa':'US', 'us':'US', 'united states':'US', 'japan':'JP', 'jp':'JP', 'korea':'KR', 'kr':'KR', 'vietnam':'VN', 'vn':'VN', 'singapore':'SG', 'sg':'SG', 'mexico':'MX', 'mx':'MX',
  'germany':'DE', 'de':'DE', 'ireland':'IE', 'ie':'IE', 'india':'IN', 'indonesia':'ID', 'israel':'IL', 'hong kong':'HK', 'hk':'HK', 'costa rica':'CR', 'cr':'CR', 'france':'FR', 'italy':'IT', 'uk':'GB', 'united kingdom':'GB', 'canada':'CA', 'ca':'CA' };
function cooOf(q){
  var c = String(q.coo || '').trim().toLowerCase().replace(/^made in\s+/, '').replace(/[.\s]+$/, '');
  if (!c || /^(n\/?a|unknown|-|tbd|none)$/.test(c)) return '';
  if (COO_MAP[c]) return COO_MAP[c];
  for (var k in COO_MAP) if (k.length > 3 && c.indexOf(k) >= 0) return COO_MAP[k];
  return c.toUpperCase().slice(0, 12);
}
function tariffOf(q, v){
  var c = cooOf(q);
  if (c === 'CN') return 'high';
  if (c) return 'low';
  var sc = quoteCountry(q, v);
  return (sc === 'CN' || sc === 'HK') ? 'check' : 'unknown';
}
var TARIFF_LABEL = { high:'High — China origin', check:'Check — COO not stated (China/HK seller)', low:'Low — non-China origin', unknown:'Unknown' };
var TARIFF_COLOR = { high:'var(--red)', check:'var(--gold)', low:'var(--green)', unknown:'var(--text-3)' };
var TARIFF_RANK = { high:3, check:2, unknown:1, low:0 };
function qDefDir(k){ return (k === 'region' || k === 'vendor' || k === 'price' || k === 'kind' || k === 'coo' || k === 'mpn' || k === 'lt' || k === 'moq' || k === 'cond' || k === 'pkg' || k === 'terms') ? 1 : -1; }
function mpnKeyUi(x){ return String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
// ERAI: 2 = member, 1 = listed (not a member), 0 = not found / not checked
function eraiOf(v){ return (v && v.erai) || null; }
function eraiRank(v){ var e = eraiOf(v); return !e || !e.found ? 0 : e.member ? 2 : 1; }
// ERAI codes: A alerts, D disputes, RP reported bad parts (active negatives) · AI archived incidents · IT identity theft (someone posing as them)
function eraiReports(v){ var e = eraiOf(v); return e && e.found ? (e.a || 0) + (e.d || 0) + (e.rp || 0) : 0; }
function eraiStatus(v){ var e = eraiOf(v); if (!e || !e.found) return ''; return eraiReports(v) ? 'active' : e.ai ? 'archived' : e.it ? 'idtheft' : 'clean'; }
function sortQuotes(qs, d){
  var k = SRC.qsort || 'price', dir = SRC.qdir || qDefDir(k);
  var key = function(q){ var v = d.vendors[q.vendor_key] || {}, u = usd(q);
    if (k === 'region') return REGION_ORDER.indexOf(regionOfQuote(q, v)) * 1e7 + (u == null ? 9e6 : u);
    if (k === 'vendor') return String(q.vendor_name || '').toLowerCase();
    if (k === 'qty') return +q.qty || 0;
    if (k === 'dc') return dcNum(q.dc);
    if (k === 'newest') return Date.parse(q.received_at) || 0;
    if (k === 'member') return eraiRank(v) * 1e7 + (u == null ? 9e6 : 9e6 - u);
    if (k === 'reports') { var e0 = eraiOf(v) || {}; return eraiReports(v) * 1e6 + (e0.ai || 0) * 1e3 + (e0.it || 0) * 10 + (e0.found ? 1 : 0); }
    if (k === 'kind') return String(q.kind || '');
    if (k === 'coo') return cooOf(q) || '~';
    if (k === 'mpn') return String(q.mpn || '').toUpperCase();
    if (k === 'age') { var ay = vAgeYears(v); return ay == null ? -1 : ay; }
    if (k === 'pos') return v.po_hist ? v.po_hist.pos * 1e9 + (v.po_hist.total || 0) : -1;
    if (k === 'moq') return q.moq != null ? +q.moq : 9e12;
    if (k === 'cond') return String(q.condition || '~').toLowerCase();
    if (k === 'terms') return String(q.terms || '~').toLowerCase();
    if (k === 'pkg') return String(q.packaging || '~').toLowerCase();
    if (k === 'questions') return (q.questions || []).length;
    if (k === 'lt') return q.lead_days != null ? +q.lead_days : 9999;
    if (k === 'tariff') return TARIFF_RANK[tariffOf(q, v)] * 1e7 + (u == null ? 9e6 : u);
    return u == null ? (dir > 0 ? 9e9 : -9e9) : u; };
  return qs.slice().sort(function(a, b){ var x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
}
function quoteSortBar(d){
  var pill = function(on, label, attrs){ return '<button ' + attrs + ' style="font-family:var(--mono);font-size:10px;padding:4px 9px;border-radius:var(--r2);cursor:pointer;border:1px solid ' + (on ? 'var(--blue-b)' : 'var(--border-hi)') + ';background:' + (on ? 'var(--blue-glow)' : 'transparent') + ';color:' + (on ? 'var(--text)' : 'var(--text-2)') + '">' + label + '</button>'; };
  var vis = d.quotes.filter(function(q){ return q.status === 'active' || SRC.showHidden; });
  var cnt = function(fn){ var c = {}; vis.forEach(function(q){ var x = fn(q, d.vendors[q.vendor_key] || {}); c[x] = (c[x] || 0) + 1; }); return c; };
  var row = function(label, key, opts, counts){ return '<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin-bottom:5px"><span style="font-family:var(--mono);font-size:10px;color:var(--text-3);min-width:62px">' + label + '</span>' +
    pill(!SRC.qf[key], 'All', 'data-src="qf" data-f="' + key + '" data-k=""') +
    opts.filter(function(o){ return counts[o[0]]; }).map(function(o){ return pill(SRC.qf[key] === o[0], esc(o[1]) + ' (' + counts[o[0]] + ')', 'data-src="qf" data-f="' + key + '" data-k="' + esc(o[0]) + '"'); }).join('') + '</div>'; };
  var cur = SRC.qsort || 'price', dir = SRC.qdir || qDefDir(cur);
  var sortPill = function(k, label){ var on = cur === k; return pill(on, label + (on ? (dir > 0 ? ' \u25B2' : ' \u25BC') : ''), 'data-src="qsort" data-k="' + k + '"'); };
  return '<div style="margin-bottom:8px">' +
    '<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin-bottom:7px"><span style="font-family:var(--mono);font-size:10px;color:var(--text);min-width:62px;font-weight:700">SORT BY</span>' +
      sortPill('pos', '\uD83E\uDDFE Bought before (most POs)') + sortPill('price', 'Price') + sortPill('newest', 'Newest') + sortPill('member', 'ERAI member') + sortPill('reports', 'ERAI reports') +
      sortPill('age', 'Supplier age') + sortPill('qty', 'Qty') + sortPill('lt', 'Lead time') + sortPill('tariff', 'Tariff risk') + sortPill('region', 'Region') + '</div>' +
    row('REGION', 'region', REGION_ORDER.map(function(r){ return [r, r]; }), cnt(function(q, v){ return regionOfQuote(q, v); })) +
    row('ERAI', 'member', [['member','Member'],['listed','Listed, not member'],['none','Not in ERAI'],['unchecked','Not checked']], cnt(function(q, v){ return qMemberKey(v); })) +
    row('REPORTS', 'reports', [['active','\u26A0 Alerts / disputes / bad parts'],['archived','Archived only'],['idtheft','Identity theft only'],['clean','Clean']], cnt(function(q, v){ return eraiStatus(v); })) +
    row('COO', 'coo', Object.keys(cnt(function(q){ return cooOf(q) || 'not stated'; })).sort().map(function(c){ return [c, c]; }), cnt(function(q){ return cooOf(q) || 'not stated'; })) +
    row('TARIFF', 'tariff', [['high', TARIFF_LABEL.high], ['check', TARIFF_LABEL.check], ['low', TARIFF_LABEL.low], ['unknown', TARIFF_LABEL.unknown]], cnt(function(q, v){ return tariffOf(q, v); })) +
    row('AVAILABLE', 'avail', [['stock', AVAIL_LABEL.stock], ['lt', AVAIL_LABEL.lt], ['unk', AVAIL_LABEL.unk], ['none', AVAIL_LABEL.none]], cnt(function(q){ return availOf(q); })) +
    row('BOUGHT', 'bought', [['yes','Bought from before'],['no','Never bought']], cnt(function(q, v){ return v.po_hist ? 'yes' : 'no'; })) +
    row('AGE', 'age', [['new','Under 3 yrs'],['mid','3\u201310 yrs'],['old','10+ yrs'],['unk','Unknown']], cnt(function(q, v){ return ageBand(v); })) +
    row('TYPE', 'kind', [['quote','Quote'],['no_stock','No stock'],['question','Question'],['declined','Declined'],['auto_reply','Auto reply'],['other','Other']], cnt(function(q){ return q.kind; })) +
    '<div style="display:flex;gap:6px;align-items:center"><span style="font-family:var(--mono);font-size:10px;color:var(--text-3);min-width:62px">SEARCH</span><input id="src-qtext" value="' + esc(SRC.qf.text || '') + '" placeholder="vendor, email, DC, condition…" style="' + INP + ';max-width:240px;padding:4px 8px;font-size:11.5px"></div></div>';
}
// availability: stock = ships within ~5 days, lt = longer lead time, none = no stock, unk = not stated
function availOf(q){
  if (q.kind === 'no_stock' || q.kind === 'declined') return 'none';
  var t = String(q.lead_time || '').toLowerCase();
  if (q.lead_days != null && q.lead_days !== '') return +q.lead_days <= 5 ? 'stock' : 'lt';
  if (/stock|on ?hand|in ?hand|ready|ship(s|ping)? (today|now|immediately|same)|immediate/.test(t)) return 'stock';
  var m = t.match(/(\d+)\s*(?:-\s*(\d+))?\s*(day|d\b|week|wk|w\b|month)/);
  if (m) { var n = +(m[2] || m[1]); var days = /week|wk|w\b/.test(m[3]) ? n * 7 : /month/.test(m[3]) ? n * 30 : n; return days <= 5 ? 'stock' : 'lt'; }
  if (t) return 'lt';
  return q.kind === 'quote' ? 'unk' : 'none';
}
var AVAIL_LABEL = { stock:'In stock (ships \u2264 5 days)', lt:'Lead time (longer)', none:'No stock', unk:'Not stated' };
function qMemberKey(v){ var e = eraiOf(v); return !e ? 'unchecked' : !e.found ? 'none' : e.member ? 'member' : 'listed'; }
function qPass(q, v){
  var f = SRC.qf;
  if (f.region && regionOfQuote(q, v) !== f.region) return false;
  if (f.member && qMemberKey(v) !== f.member) return false;
  if (f.reports && eraiStatus(v) !== f.reports) return false;
  if (f.kind && q.kind !== f.kind) return false;
  if (f.age && ageBand(v) !== f.age) return false;
  if (f.bought && (v.po_hist ? 'yes' : 'no') !== f.bought) return false;
  if (f.avail && availOf(q) !== f.avail) return false;
  if (f.coo && (cooOf(q) || 'not stated') !== f.coo) return false;
  if (f.tariff && tariffOf(q, v) !== f.tariff) return false;
  if (f.text) { var t = (q.vendor_name + ' ' + q.email + ' ' + (q.dc || '') + ' ' + (q.condition || '') + ' ' + (q.summary || '') + ' ' + (q.coo || '')).toLowerCase(); if (t.indexOf(f.text.toLowerCase()) < 0) return false; }
  return true;
}
function qSortLink(label, key){
  var k = SRC.qsort || 'price', on = k === key, dir = SRC.qdir || qDefDir(k);
  return '<span data-src="qsort" data-k="' + key + '" title="Sort by ' + label + '" style="cursor:pointer;user-select:none;white-space:nowrap;' + (on ? 'color:var(--text)' : '') + '">' + label + (on ? (dir > 0 ? ' \u25B2' : ' \u25BC') : ' \u21C5') + '</span>';
}
function qTh(label, key, align, key2, label2){
  return '<th style="padding:4px 6px;' + (align ? 'text-align:' + align + ';' : '') + '">' + qSortLink(label, key) + (key2 ? '<div style="margin-top:2px">' + qSortLink(label2, key2) + '</div>' : '') + '</th>';
}
function eraiMemberCell(v){
  var e = eraiOf(v);
  if (!e) return '<span style="color:var(--text-3);font-size:10px">not checked</span>';
  if (!e.found) return /^unsure/.test(e.how || '') ? '<span style="color:var(--gold);font-size:10px">similar names — check</span>' : '<span style="color:var(--text-3);font-size:10px">not in ERAI</span>';
  return (e.member ? chip('member', 'var(--green)') : chip('listed, not member')) +
    '<div style="font-size:9.5px;color:var(--text-3)">' + esc(e.company || '') + (e.city ? ', ' + esc(e.city) : '') + (/^name/.test(e.how || '') ? ' <span style="color:var(--gold)">(name match — verify)</span>' : '') + '</div>';
}
function eraiReportsCell(v){
  var e = eraiOf(v);
  if (!e || !e.found) return '<span style="color:var(--text-3);font-size:10px">—</span>';
  var act = [['alerts', e.a], ['disputes', e.d], ['bad parts', e.rp]].filter(function(x){ return x[1] > 0; });
  if (!act.length && !e.ai && !e.it) return '<span style="font-size:10px;color:var(--green)">none</span>';
  return (act.length ? '<div>' + chip('⚠ ' + act.map(function(x){ return x[1] + ' ' + x[0]; }).join(' · '), 'var(--red)') + '</div>' : '') +
    (e.ai ? '<div>' + chip(e.ai + ' archived', 'var(--orange)') + '</div>' : '') +
    (e.it ? '<div title="Someone has posed as this company — confirm you are dealing with the real one">' + chip(e.it + ' identity theft', 'var(--gold)') + '</div>' : '');
}
// supplier age: founded year (NC profile) else year joined netCOMPONENTS
function ageBand(v){ var a = vAgeYears(v); return a == null ? 'unk' : a < 3 ? 'new' : a < 10 ? 'mid' : 'old'; }
function vAgeYears(v){ var y = v.est_year || v.nc_year; return y ? Math.max(0, new Date().getFullYear() - y) : null; }
function ageCell(v){
  var a = vAgeYears(v); if (a == null) return '<span style="color:var(--text-3);font-size:10px">unknown</span>';
  return '<b style="color:' + (a < 3 ? 'var(--orange)' : 'var(--text)') + '">' + a + ' yr' + (a === 1 ? '' : 's') + '</b>' +
    '<div style="font-size:9.5px;color:var(--text-3)">' + (v.est_year ? 'est. ' + v.est_year : '') + (v.est_year && v.nc_year ? ' · ' : '') + (v.nc_year ? 'NC ' + v.nc_year : '') + '</div>';
}
function eraiCell(v){
  var e = eraiOf(v);
  if (!e) return '<span style="color:var(--text-3);font-size:10px">not checked</span>';
  if (!e.found) return /^unsure/.test(e.how || '') ? '<span style="color:var(--gold);font-size:10px">ERAI: similar names \u2014 check</span>' : '<span style="color:var(--text-3);font-size:10px">not in ERAI</span>';
  var act = [['alerts', e.a], ['disputes', e.d], ['bad parts', e.rp]].filter(function(x){ return x[1] > 0; });
  var any = act.length || e.ai || e.it;
  return (e.member ? chip('ERAI member', 'var(--green)') : chip('listed, not member')) +
    (act.length ? '<div>' + chip('\u26A0 ' + act.map(function(x){ return x[1] + ' ' + x[0]; }).join(' \u00B7 '), 'var(--red)') + '</div>' : '') +
    (e.ai ? '<div>' + chip(e.ai + ' archived', 'var(--orange)') + '</div>' : '') +
    (e.it ? '<div title="Someone has posed as this company \u2014 confirm you are dealing with the real one">' + chip(e.it + ' identity theft', 'var(--gold)') + '</div>' : '') +
    (!any ? '<div style="font-size:10px;color:var(--green)">no reports</div>' : '') +
    '<div style="font-size:9.5px;color:var(--text-3)">' + esc(e.company || '') + (e.city ? ', ' + esc(e.city) : '') + (/^name/.test(e.how || '') ? ' <span style="color:var(--gold)">(matched by name \u2014 verify)</span>' : '') + '</div>';
}

function qQuestions(q){
  var qs = q.questions || [];
  if (!qs.length) return q.kind === 'question' ? '<div style="margin-bottom:5px;padding:6px 8px;border:1px solid var(--gold);border-radius:6px;color:var(--text)"><b>\u2753 Their question:</b> see their email below</div>' : '';
  return '<div style="margin-bottom:5px;padding:6px 8px;border:1px solid var(--gold);border-radius:6px;background:rgba(212,170,60,.08)"><div style="font-family:var(--mono);font-size:10.5px;font-weight:700;color:var(--gold);margin-bottom:3px">\u2753 THEIR QUESTIONS \u2014 answer with \u2709 Reply</div>' +
    qs.map(function(x){ return '<div style="color:var(--text);font-size:11.5px;margin:2px 0">\u2022 ' + esc(x) + '</div>'; }).join('') + '</div>';
}
// ── Replies table: column defs (order + visibility per user in localStorage; drag headers to move) ──
var NS_ = '<span style="color:var(--text-3);font-size:10px">not stated</span>';
var QCOLS = [
  { id:'vendor', label:'VENDOR', sort:'vendor', sort2:'newest', label2:'NEWEST', w:230, cell:function(q, v){
      return '<div style="color:var(--text);font-weight:600;cursor:pointer" data-src="vendor" data-k="' + esc(q.vendor_key) + '">' + esc(q.vendor_name) + (v.tag === 'preferred' ? ' ★' : v.tag === 'blacklist' ? ' ⛔' : '') + '</div><div style="font-size:10px;color:var(--text-3);word-break:break-all">' + esc(q.email) + '<br>' + ago(q.received_at) + (v.sent ? ' · ' + v.replied + '/' + v.sent + ' replies' : '') + (v.wins ? ' · ' + v.wins + ' won' : '') + '</div>'; } },
  { id:'region', label:'REGION', sort:'region', w:130, cell:function(q, v){ return '<span style="font-size:11.5px;color:var(--text-2)">' + esc(regionOfQuote(q, v)) + '</span>' + (quoteCountry(q, v) ? '<div style="font-size:10px;color:var(--text-3)">' + esc(quoteCountry(q, v)) + '</div>' : ''); } },
  { id:'age', label:'SUPPLIER AGE', sort:'age', w:120, cell:function(q, v){ return ageCell(v); } },
  { id:'pos', label:'BOUGHT BEFORE', sort:'pos', w:150, cell:function(q, v){ return poCell(v); } },
  { id:'member', label:'ERAI MEMBER', sort:'member', w:190, cell:function(q, v){ return eraiMemberCell(v); } },
  { id:'reports', label:'ERAI REPORTS', sort:'reports', w:190, cell:function(q, v){ return eraiReportsCell(v); } },
  { id:'mpn', label:'MPN QUOTED', sort:'mpn', w:190, cell:function(q, v, d){ var qm = q.mpn || d.rfq.mpn; var same = mpnKeyUi(qm) === mpnKeyUi(d.rfq.mpn);
      return '<span style="color:' + (same ? 'var(--text)' : 'var(--gold)') + ';font-weight:600;font-size:12px">' + esc(qm) + '</span>' + (same ? '' : '<div style="font-size:10px;color:var(--gold)">≠ ' + esc(d.rfq.mpn) + '</div>') + (q.mfr ? '<div style="font-size:10px;color:var(--text-3)">' + esc(q.mfr) + '</div>' : ''); } },
  { id:'price', label:'PRICE', sort:'price', w:120, align:'right', cell:function(q, v, d){ var u = usd(q), tgt = d.rfq.target;
      return q.price != null ? '<b style="color:var(--text);font-size:13px">' + money(q.price, q.currency) + '</b>' + (q.currency && q.currency !== 'USD' && u ? '<div style="font-size:10px;color:var(--text-3)">≈ $' + u.toFixed(2) + '</div>' : '') +
        (q.risk >= 70 || v.tag === 'blacklist' ? '<div style="font-size:10px;color:var(--red)">⚠ suspicious</div>' :
          tgt && u ? '<div style="font-size:10px;color:' + (u <= tgt ? 'var(--green)' : 'var(--orange)') + '">' + (u <= tgt ? '≤ target' : '+' + Math.round((u/tgt-1)*100) + '%') + '</div>' : '')
        : (q.kind === 'question' ? '<span style="color:var(--gold);font-weight:600">❓ asks a question</span>' : '<span style="color:var(--text-3)">' + esc(String(q.kind || '').replace('_',' ')) + '</span>'); } },
  { id:'qty', label:'QTY', sort:'qty', w:100, cell:function(q){ return q.qty ? '<span style="font-size:12px;color:var(--text)">' + fmtN(q.qty) + '</span>' : NS_; } },
  { id:'moq', label:'MOQ', sort:'moq', w:90, cell:function(q){ return q.moq ? '<span style="font-size:12px;color:var(--text)">' + fmtN(q.moq) + '</span>' : '<span style="color:var(--text-3)">—</span>'; } },
  { id:'dc', label:'DC', sort:'dc', w:110, cell:function(q){ return q.dc ? '<span style="font-size:12px;color:var(--text)">' + esc(q.dc) + '</span>' : NS_; } },
  { id:'coo', label:'COO', sort:'coo', w:100, cell:function(q){ return cooOf(q) ? '<span style="font-size:12px;color:var(--text)">' + esc(cooOf(q)) + '</span>' : NS_; } },
  { id:'lt', label:'LT', sort:'lt', w:130, cell:function(q){ return q.lead_time ? '<span style="font-size:12px;color:var(--text)">' + esc(q.lead_time) + '</span>' : NS_; } },
  { id:'cond', label:'CONDITION', sort:'cond', w:140, cell:function(q){ return q.condition ? '<span style="font-size:12px;color:var(--text)">' + esc(q.condition) + '</span>' : NS_; } },
  { id:'pkg', label:'PACKAGING', sort:'pkg', w:130, cell:function(q){ return q.packaging ? '<span style="font-size:12px;color:var(--text)">' + esc(q.packaging) + '</span>' : NS_; } },
  { id:'tariff', label:'TARIFF RISK', sort:'tariff', w:130, cell:function(q, v){ var t = tariffOf(q, v); return '<span title="' + esc(TARIFF_LABEL[t]) + ' — estimate from COO; confirm HTS duty before buying">' + chip(t === 'check' ? 'check COO' : t, TARIFF_COLOR[t]) + '</span>'; } },
  { id:'terms', label:'TERMS', sort:'terms', w:150, cell:function(q){ return q.terms ? '<span style="font-size:11.5px;color:var(--text)">' + esc(q.terms) + '</span>' : NS_; } },
  { id:'type', label:'TYPE', sort:'kind', w:110, cell:function(q){ return chip(String(q.kind || '').replace('_', ' '), q.kind === 'quote' ? 'var(--green)' : q.kind === 'question' ? 'var(--gold)' : null); } }
];
function qColPrefs(){
  if (!SRC.qcolOrder) { try { SRC.qcolOrder = JSON.parse(localStorage.getItem('src_qcols') || 'null'); } catch(e) {} }
  if (!SRC.qcolHide) { try { SRC.qcolHide = JSON.parse(localStorage.getItem('src_qhide') || 'null'); } catch(e) {} }
  var ids = QCOLS.map(function(c){ return c.id; });
  var order = (SRC.qcolOrder || []).filter(function(id){ return ids.indexOf(id) >= 0; });
  ids.forEach(function(id){ if (order.indexOf(id) < 0) order.push(id); });
  SRC.qcolOrder = order; SRC.qcolHide = SRC.qcolHide || {};
  return order.filter(function(id){ return !SRC.qcolHide[id]; }).map(function(id){ return QCOLS.filter(function(c){ return c.id === id; })[0]; });
}
function qColW(c){
  if (!SRC.qcolW) { try { SRC.qcolW = JSON.parse(localStorage.getItem('src_qw') || '{}') || {}; } catch(e) { SRC.qcolW = {}; } }
  return SRC.qcolW[c.id] || c.w;
}
function qColSave(){ try { localStorage.setItem('src_qcols', JSON.stringify(SRC.qcolOrder)); localStorage.setItem('src_qhide', JSON.stringify(SRC.qcolHide || {})); } catch(e) {} }
function qColMove(id, toId){
  var o = SRC.qcolOrder.slice(), i = o.indexOf(id); if (i < 0 || id === toId) return;
  o.splice(i, 1); var j = o.indexOf(toId); o.splice(j < 0 ? o.length : j, 0, id); SRC.qcolOrder = o; qColSave();
}
function qColPanel(){
  if (!SRC.qcolPanel) return '';
  return '<div style="margin:6px 0 10px;padding:10px;border:1px solid var(--border-hi);border-radius:8px;background:var(--s2)">' +
    '<div style="font-family:var(--mono);font-size:10px;color:var(--text-3);margin-bottom:6px">COLUMNS — tick to show, arrows to move (or drag a column header left/right)</div>' +
    '<div style="display:flex;flex-wrap:wrap;gap:6px">' + SRC.qcolOrder.map(function(id, i){ var c = QCOLS.filter(function(x){ return x.id === id; })[0];
      return '<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 6px;border:1px solid var(--border);border-radius:6px;font-size:11px">' +
        '<span data-src="qcolMv" data-k="' + id + '" data-d="-1" style="cursor:pointer;color:var(--text-3)">◀</span>' +
        '<label style="cursor:pointer"><input type="checkbox" data-src="qcolTog" data-k="' + id + '"' + (SRC.qcolHide[id] ? '' : ' checked') + '> ' + esc(c.label) + '</label>' +
        '<span data-src="qcolMv" data-k="' + id + '" data-d="1" style="cursor:pointer;color:var(--text-3)">▶</span></span>'; }).join('') + '</div>' +
    '</div>';
}
function qTopScrollSync(){
  var w = document.getElementById('src-qwrap'), t = document.getElementById('src-qtop'); if (!w || !t) return;
  var tb = w.querySelector('table'); t.firstChild.style.width = (tb ? tb.scrollWidth : w.scrollWidth) + 'px';
  if (SRC.qScrollX) { w.scrollLeft = SRC.qScrollX; t.scrollLeft = SRC.qScrollX; }
  if (!w._synced) { w._synced = 1;
    t.addEventListener('scroll', function(){ if (w.scrollLeft !== t.scrollLeft) w.scrollLeft = t.scrollLeft; });
    w.addEventListener('scroll', function(){ SRC.qScrollX = w.scrollLeft; if (t.scrollLeft !== w.scrollLeft) t.scrollLeft = w.scrollLeft; });
  }
}
function qInitDrag(){
  if (window.__srcQDrag) return; window.__srcQDrag = 1;
  document.addEventListener('keydown', function(ev){ if (ev.key === 'Escape' && SRC.full && !document.getElementById('src-modal')) { SRC.full = false; rerender(); } });
  // big scroll bars on the replies table (3x normal)
  var st = document.createElement('style');
  st.textContent = '#src-qwrap::-webkit-scrollbar,#src-qtop::-webkit-scrollbar{height:36px;width:36px}' +
    '#src-qwrap::-webkit-scrollbar-track,#src-qtop::-webkit-scrollbar-track{background:var(--s2);border-radius:8px}' +
    '#src-qwrap::-webkit-scrollbar-thumb,#src-qtop::-webkit-scrollbar-thumb{background:var(--border-hi);border-radius:8px;border:5px solid var(--s2)}' +
    '#src-qwrap::-webkit-scrollbar-thumb:hover,#src-qtop::-webkit-scrollbar-thumb:hover{background:var(--text-3)}' +
    '#src-qwrap::-webkit-scrollbar-corner{background:var(--s2)}';
  document.head.appendChild(st);
  // column resize: drag the right edge of a header
  document.addEventListener('mousedown', function(ev){
    var h = ev.target.closest && ev.target.closest('[data-qres]'); if (!h) return;
    ev.preventDefault(); ev.stopPropagation();
    var id = h.dataset.qres, th = h.parentNode, x0 = ev.clientX, w0 = th.getBoundingClientRect().width;
    SRC.qResizing = id; th.draggable = false; document.body.style.cursor = 'col-resize';
    var cells = document.querySelectorAll('[data-qc="' + id + '"]');
    function mv(e){ var w = Math.max(60, Math.round(w0 + e.clientX - x0)); for (var i = 0; i < cells.length; i++) { cells[i].style.width = cells[i].style.minWidth = cells[i].style.maxWidth = w + 'px'; } SRC.qcolW[id] = w; }
    function up(){ document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); document.body.style.cursor = ''; th.draggable = true; SRC.qResizing = null;
      try { localStorage.setItem('src_qw', JSON.stringify(SRC.qcolW)); } catch(e) {} qTopScrollSync(); }
    document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
  }, true);
  document.addEventListener('dragstart', function(ev){ var th = ev.target.closest && ev.target.closest('th[data-qcol]'); if (!th) return; if (SRC.qResizing) { ev.preventDefault(); return; } SRC.qDragCol = th.dataset.qcol; ev.dataTransfer.effectAllowed = 'move'; try { ev.dataTransfer.setData('text/plain', th.dataset.qcol); } catch(e) {} });
  document.addEventListener('dragover', function(ev){ var th = ev.target.closest && ev.target.closest('th[data-qcol]'); if (th && SRC.qDragCol) { ev.preventDefault(); th.style.boxShadow = 'inset 3px 0 0 var(--gold)'; } });
  document.addEventListener('dragleave', function(ev){ var th = ev.target.closest && ev.target.closest('th[data-qcol]'); if (th) th.style.boxShadow = ''; });
  document.addEventListener('drop', function(ev){ var th = ev.target.closest && ev.target.closest('th[data-qcol]'); if (!th || !SRC.qDragCol) return; ev.preventDefault(); qColMove(SRC.qDragCol, th.dataset.qcol); SRC.qDragCol = null; rerender(); });
  document.addEventListener('dragend', function(){ SRC.qDragCol = null; });
}
function poCell(v){
  var h = v.po_hist;
  if (!h) return '<div style="font-size:11px;color:var(--text-3)">🧾 never bought (CRM)</div>';
  var amt = h.total >= 1000 ? '$' + (h.total / 1000).toFixed(h.total >= 100000 ? 0 : 1) + 'k' : '$' + Math.round(h.total);
  return '<div style="font-size:11.5px;color:var(--green);font-weight:600" title="From CRM purchase orders' + (h.crm_name ? ' — ' + esc(h.crm_name) : '') + (h.last_num ? ' · last PO #' + esc(h.last_num) : '') + '">🧾 ' + h.pos + ' PO' + (h.pos === 1 ? '' : 's') + ' · ' + amt + '</div>' +
    '<div style="font-size:10px;color:var(--text-3)">last ' + esc(String(h.last || '').slice(0, 10)) + (h.by_name ? ' · <span style="color:var(--gold)">name match — verify</span>' : '') + '</div>';
}
function qKv(label, val){ return '<div style="font-size:11.5px;line-height:1.55;color:var(--text)"><span style="display:inline-block;min-width:38px;font-family:var(--mono);font-size:9.5px;color:var(--text-3)">' + label + '</span>' + val + '</div>'; }
function qHeadC(label, sorts){ return '<th style="padding:8px 8px;text-align:left;position:sticky;top:0;z-index:2;background:var(--s2);border-bottom:1px solid var(--border-hi);vertical-align:bottom"><div style="color:var(--text-2);font-size:10.5px;margin-bottom:3px">' + label + '</div><div style="display:flex;gap:8px;flex-wrap:wrap;font-weight:400">' + sorts.map(function(x){ return qSortLink(x[0], x[1]); }).join('') + '</div></th>'; }
function viewQuotesCompact(d, qs){
  var rows = qs.map(function(q){
    var v = d.vendors[q.vendor_key] || {}, isAward = d.rfq.award_quote_id === q.id;
    var bg = isAward ? 'background:var(--green-bg);' : eraiReports(v) > 0 ? 'background:rgba(220,60,60,.07);' : '';
    var td = function(x, extra){ return '<td style="padding:9px 8px;vertical-align:top;overflow-wrap:anywhere;border-top:2px solid var(--border);' + (extra || '') + '">' + x + '</td>'; };
    var col = function(id){ return QCOLS.filter(function(c){ return c.id === id; })[0].cell(q, v, d); };
    var ns = '<span style="color:var(--text-3);font-size:10px">—</span>';
    var vendor = col('vendor') +
      '<div style="margin-top:4px">' + qKv('REGION', esc(regionOfQuote(q, v)) + (quoteCountry(q, v) ? ' · ' + esc(quoteCountry(q, v)) : '')) + qKv('AGE', (function(){ var a = vAgeYears(v); return a == null ? '<span style="color:var(--text-3);font-size:10px">unknown</span>' : '<b style="color:' + (a < 3 ? 'var(--orange)' : 'var(--text)') + '">' + a + ' yrs</b> <span style="font-size:10px;color:var(--text-3)">' + (v.est_year ? 'est. ' + v.est_year : 'NC ' + v.nc_year) + '</span>'; })()) + '</div>';
    vendor += '<div style="margin-top:4px">' + poCell(v) + '</div>';
    var eraiBad = eraiReports(v) > 0;
    if (eraiBad) vendor = '<div style="margin-bottom:5px;padding:3px 6px;background:var(--red);color:#fff;border-radius:4px;font-size:10.5px;font-weight:700">\u26D4 ERAI REPORTS \u2014 NOT AN OPTION</div>' + vendor;
    if (eraiBad) bg += 'box-shadow:inset 4px 0 0 var(--red);';
    var erai = eraiMemberCell(v) + '<div style="margin-top:4px">' + eraiReportsCell(v) + '</div>';
    var part = col('mpn') + '<div style="margin-top:4px">' + qKv('DC', q.dc ? esc(q.dc) : ns) + qKv('COO', cooOf(q) ? esc(cooOf(q)) : ns) + qKv('PKG', q.packaging ? esc(q.packaging) : ns) + qKv('COND', q.condition ? esc(q.condition) : ns) + '</div>';
    var offer = col('price') + '<div style="margin-top:4px">' + qKv('QTY', q.qty ? fmtN(q.qty) : ns) + qKv('MOQ', q.moq ? fmtN(q.moq) : ns) + qKv('LT', (q.lead_time ? esc(q.lead_time) : ns) + ' ' + (function(a){ return a === 'stock' ? chip('in stock', 'var(--green)') : a === 'lt' ? chip('lead time', 'var(--gold)') : ''; })(availOf(q))) + qKv('TERMS', q.terms ? esc(q.terms) : ns) + '</div>';
    var risk = '<div style="margin-bottom:4px"><span style="font-family:var(--mono);font-size:9.5px;color:var(--text-3)">TARIFF</span><br>' + col('tariff') + '</div>' + riskChip(q.risk) +
      (q.flags || []).map(function(f){ return '<div>' + chip(f, 'var(--orange)') + '</div>'; }).join('') + (q.has_attachment ? '<div>' + chip('📎 attachment') + '</div>' : '');
    var read = qQuestions(q) + '<span style="font-family:var(--mono);font-size:9.5px;color:var(--text-3)">AI READ · ' + esc(String(q.kind || '').replace('_', ' ').toUpperCase()) + '</span><div style="font-size:11.5px;color:var(--text-2)">' + esc(q.summary || '') + '</div>' +
      '<details style="margin-top:4px"><summary style="font-size:10.5px;color:var(--text-3);cursor:pointer">their email</summary><div style="white-space:pre-wrap;font-size:11px;color:var(--text-2);margin-top:4px;max-height:260px;overflow:auto;padding:6px;border:1px solid var(--border);border-radius:6px">' + esc(q.excerpt || '') + '</div></details>';
    var acts = '<div style="display:flex;flex-direction:column;gap:4px;align-items:stretch">' +
      (q.email ? btn('✉ Reply', 'data-src="reply" data-q="' + q.id + '"', 'primary') : '') +
      (q.kind === 'quote' ? (isAward ? chip('AWARDED', 'var(--green)') : btn('Award', 'data-src="award" data-q="' + q.id + '"', 'good')) + btn('Counter', 'data-src="draft" data-kind="counter" data-q="' + q.id + '"') + btn('PO', 'data-src="draft" data-kind="po" data-q="' + q.id + '"') : '') +
      '<div style="display:flex;gap:4px">' + btn('👍', 'data-src="rate" data-v="1" data-k="' + esc(q.vendor_key) + '" data-q="' + q.id + '"') + btn('👎', 'data-src="rate" data-v="-1" data-k="' + esc(q.vendor_key) + '" data-q="' + q.id + '"') + '</div>' +
      btn(q.status === 'hidden' ? 'Unhide' : 'Hide', 'data-src="hideq" data-q="' + q.id + '" data-st="' + (q.status === 'hidden' ? 'active' : 'hidden') + '"') + '</div>';
    return '<tr style="' + bg + (q.status === 'hidden' ? 'opacity:.45;' : '') + '">' + td(vendor) + td(erai) + td(part) + td(offer) + td(risk) + td(read) + td(acts) + '</tr>';
  }).join('');
  return '<div style="overflow-y:auto;max-height:80vh;border:1px solid var(--border);border-radius:6px"><table style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0">' +
    '<colgroup><col style="width:17%"><col style="width:11%"><col style="width:15%"><col style="width:13%"><col style="width:9%"><col style="width:26%"><col style="width:9%"></colgroup>' +
    '<thead><tr style="color:var(--text-3);font-family:var(--mono);font-size:9.5px">' +
    qHeadC('VENDOR', [['name','vendor'],['newest','newest'],['region','region'],['age','age'],['POs','pos']]) +
    qHeadC('ERAI', [['member','member'],['reports','reports']]) +
    qHeadC('PART', [['MPN','mpn'],['DC','dc'],['COO','coo']]) +
    qHeadC('OFFER', [['price','price'],['qty','qty'],['LT','lt']]) +
    qHeadC('RISK', [['tariff','tariff']]) +
    qHeadC('THEIR QUESTIONS · AI READ · EMAIL', [['questions','questions'],['type','kind']]) +
    '<th style="padding:8px;position:sticky;top:0;z-index:2;background:var(--s2);border-bottom:1px solid var(--border-hi)"></th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}
function viewQuotes(d){
  SRC.qf = SRC.qf || {};
  qInitDrag();
  var qs = d.quotes.filter(function(q){ return (q.status === 'active' || SRC.showHidden) && qPass(q, d.vendors[q.vendor_key] || {}); });
  qs = sortQuotes(qs, d);
  if (!d.quotes.length) return d.sends.length ? card(h3('Replies') + '<div style="font-size:12px;color:var(--text-3)">No replies yet. Replies to sourcing@ are pulled in every 10 minutes (or click ↻ Sync replies).</div>') : '';
  var hiddenN = d.quotes.filter(function(q){ return q.status === 'hidden'; }).length;
  var viewBtns = btn(SRC.qView === 'wide' ? '\u25A4 Compact view' : '\u25A5 Wide table', 'data-src="qview"') + ' ' + btn(SRC.full ? '\u2715 Exit full screen' : '\u2922 Full screen', 'data-src="fullscreen"') +
    (hiddenN ? ' ' + btn(SRC.showHidden ? 'Hide hidden' : 'Show ' + hiddenN + ' hidden', 'data-src="toggleHidden"') : '');
  if (SRC.qView !== 'wide') return card(h3('Replies (' + d.quotes.length + ')', viewBtns) + quoteSortBar(d) + viewQuotesCompact(d, qs));
  var cols = qColPrefs(), n = cols.length;
  var BG = 'var(--s1)';
  var rows = qs.map(function(q){
    var v = d.vendors[q.vendor_key] || {};
    var isAward = d.rfq.award_quote_id === q.id;
    var rowBg = isAward ? 'var(--green-bg)' : BG;
    var trs = 'border-top:2px solid var(--border);' + (q.status === 'hidden' ? 'opacity:.45;' : '') + 'background:' + rowBg + ';';
    var cells = cols.map(function(c, i){
      var cw = qColW(c);
      return '<td data-qc="' + c.id + '" style="padding:9px 10px;vertical-align:top;overflow-wrap:anywhere;width:' + cw + 'px;min-width:' + cw + 'px;max-width:' + cw + 'px;' + (c.align ? 'text-align:' + c.align + ';' : '') +
        (i === 0 ? 'position:sticky;left:0;z-index:1;background:' + rowBg + ';box-shadow:1px 0 0 var(--border);' : '') + '">' + c.cell(q, v, d) + '</td>';
    }).join('');
    var actions = (q.kind === 'quote' ? (isAward ? chip('AWARDED', 'var(--green)') : btn('Award', 'data-src="award" data-q="' + q.id + '"', 'good')) : '') +
      (q.email ? btn('✉ Reply', 'data-src="reply" data-q="' + q.id + '"', 'primary') : '') +
      (q.kind === 'quote' ? btn('Counter', 'data-src="draft" data-kind="counter" data-q="' + q.id + '"') + btn('PO', 'data-src="draft" data-kind="po" data-q="' + q.id + '"') : '') +
      btn('👍', 'data-src="rate" data-v="1" data-k="' + esc(q.vendor_key) + '" data-q="' + q.id + '"') + btn('👎', 'data-src="rate" data-v="-1" data-k="' + esc(q.vendor_key) + '" data-q="' + q.id + '"') +
      btn(q.status === 'hidden' ? 'Unhide' : 'Hide', 'data-src="hideq" data-q="' + q.id + '" data-st="' + (q.status === 'hidden' ? 'active' : 'hidden') + '"');
    // second line: pinned to the visible area so it never scrolls off-screen
    var detail = '<div style="position:sticky;left:0;width:min(1250px,calc(100vw - 120px));display:flex;gap:14px;align-items:flex-start">' +
      '<div style="flex:0 0 auto;display:flex;gap:4px;flex-wrap:wrap;max-width:300px">' + actions + '</div>' +
      '<div style="flex:1;min-width:0;font-size:11.5px;color:var(--text-2)">' + qQuestions(q) +
        '<span style="font-family:var(--mono);font-size:9.5px;color:var(--text-3)">AI READ · ' + esc(String(q.kind || '').replace('_', ' ').toUpperCase()) + '</span> ' + esc(q.summary || '') +
        '<div>' + riskChip(q.risk) + (q.flags || []).map(function(f){ return chip(f, 'var(--orange)'); }).join('') + (q.has_attachment ? chip('📎 attachment') : '') + '</div>' +
        '<details style="margin-top:4px"><summary style="font-size:10.5px;color:var(--text-3);cursor:pointer">their email</summary><div style="white-space:pre-wrap;font-size:11px;color:var(--text-2);margin-top:4px;max-height:260px;overflow:auto;padding:6px;border:1px solid var(--border);border-radius:6px">' + esc(q.excerpt || '') + '</div></details>' +
      '</div></div>';
    return '<tr style="' + trs + '">' + cells + '</tr>' +
      '<tr style="' + (q.status === 'hidden' ? 'opacity:.45;' : '') + 'background:' + rowBg + '"><td colspan="' + n + '" style="padding:0 10px 12px 10px">' + detail + '</td></tr>';
  }).join('');
  var hidden = d.quotes.filter(function(q){ return q.status === 'hidden'; }).length;
  var head = cols.map(function(c, i){
    var cw = qColW(c);
    return '<th data-qcol="' + c.id + '" data-qc="' + c.id + '" draggable="true" title="Drag to move this column \u00b7 drag the right edge to widen it" style="padding:8px 14px 8px 10px;width:' + cw + 'px;min-width:' + cw + 'px;max-width:' + cw + 'px;cursor:grab;position:sticky;top:0;z-index:' + (i === 0 ? 3 : 2) + ';background:var(--s2);border-bottom:1px solid var(--border-hi);' + (i === 0 ? 'left:0;' : '') + (c.align ? 'text-align:' + c.align + ';' : '') + '">' +
      '<span style="color:var(--text-3);margin-right:4px">⠇</span>' + qSortLink(c.label, c.sort) + (c.sort2 ? '<div style="margin-top:2px">' + qSortLink(c.label2, c.sort2) + '</div>' : '') +
      '<div data-qres="' + c.id + '" title="Drag to resize" style="position:absolute;top:0;right:0;bottom:0;width:10px;cursor:col-resize;border-right:3px solid var(--border-hi)"></div></th>';
  }).join('');
  setTimeout(qTopScrollSync, 0);
  return card(h3('Replies (' + d.quotes.length + ')', viewBtns + ' ' + btn('\u2699 Columns', 'data-src="qcolPanel"') + ' ' + btn('\u21BA Reset columns', 'data-src="qcolReset"')) +
    quoteSortBar(d) + qColPanel() +
    '<div style="font-size:10.5px;color:var(--text-3);margin:4px 0">Scroll sideways with the bar above or below the table (or Shift + mouse wheel). Drag a header to move a column, drag its right edge to widen it; \u2699 Columns to show/hide; \u21BA Reset columns puts everything back.</div>' +
    '<div id="src-qtop" style="overflow-x:scroll;overflow-y:hidden;height:38px"><div style="height:1px"></div></div>' +
    '<div id="src-qwrap" style="overflow:auto;max-height:78vh;border:1px solid var(--border);border-radius:6px"><table style="width:max-content;min-width:100%;border-collapse:separate;border-spacing:0"><thead><tr style="color:var(--text-3);font-family:var(--mono);font-size:10px;text-align:left">' + head + '</tr></thead><tbody>' + rows + '</tbody></table></div>');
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

function srcBadge(x){ var c = { NC:'var(--blue-b)', ICS:'var(--purple)', FC:'var(--gold)' }[x] || 'var(--text-2)'; return '<span style="font-family:var(--mono);font-size:9px;font-weight:600;padding:1px 4px;border-radius:3px;border:1px solid ' + c + ';color:' + c + ';margin-right:2px">' + (x === 'FC' ? 'FINDCHIPS' : x) + '</span>'; }
function sellerSortVal(s, k){
  if (k === 'score') return s.score;
  if (k === 'seller') return (s.supplier || '').toLowerCase();
  if (k === 'mpn') return (s.listings[0] && s.listings[0].part || '').toUpperCase() + ' ' + String(1e9 - (s.qty || 0)).padStart(10, '0');
  if (k === 'qty') return SRC.flt.exact ? s.qty : s.qty_all;
  if (k === 'dc') { var y = String(s.dc || '').match(/(\d{2,4})/); return y ? (y[1].length === 2 ? 2000 + +y[1] : +y[1].slice(0, 4)) : 0; }
  if (k === 'age') { var a = s.listings.map(function(l){ return l.age; }).filter(function(x){ return x != null; }); return a.length ? -Math.min.apply(null, a) : -9999; }
  if (k === 'src') return s.srcs.length * 10 + (s.srcs.indexOf('NC') >= 0 ? 1 : 0);
  if (k === 'country') return countryOf(s) || 'ZZZ';
  if (k === 'stock') return (s.listings.some(function(l){ return l.section === 'instock'; }) ? 1 : 0) * 1e9 + (SRC.flt.exact ? s.qty : s.qty_all);
  if (k === 'sqrs') return s.sqrs || 0;
  if (k === 'vage') { var y = vendorSince(s); return y ? new Date().getFullYear() - y : -1; }
  return 0;
}
// "CA, United States" / "US" / "Hong Kong" → one short country label, so NC and IC Source rows sort together
var CTRY = { 'united states':'US', 'usa':'US', 'china':'CN', 'hong kong':'HK', 'taiwan':'TW', 'united kingdom':'GB', 'uk':'GB', 'england':'GB', 'germany':'DE', 'singapore':'SG',
  'japan':'JP', 'korea':'KR', 'south korea':'KR', 'israel':'IL', 'italy':'IT', 'spain':'ES', 'france':'FR', 'netherlands':'NL', 'denmark':'DK', 'canada':'CA', 'mexico':'MX',
  'india':'IN', 'sweden':'SE', 'switzerland':'CH', 'austria':'AT', 'belgium':'BE', 'poland':'PL', 'turkey':'TR', 'malaysia':'MY', 'thailand':'TH', 'vietnam':'VN', 'philippines':'PH', 'australia':'AU' };
function countryOf(s){
  var c = String(s.ctr || '').trim();
  // "8 Sales Offices in 8 Countries/Regions" is not a country — fall back to an IC Source listing's location or the NC profile
  if (!c || /\d|offices|regions/i.test(c)) { var ls = (s.listings || []).map(function(l){ return l.ctr; }).filter(function(x){ return x && !/\d|offices|regions/i.test(x); })[0]; c = ls || (s.profile && s.profile.countries && s.profile.countries[0]) || ''; }
  var last = c.split(',').pop().trim(); var lk = last.toLowerCase();
  if (CTRY[lk]) return CTRY[lk];
  if (/^[A-Z]{2}$/.test(last)) return last === 'UK' ? 'GB' : last;
  return last.slice(0, 14);
}
function vendorSince(s){ var a = [s.reg, s.profile && s.profile.established].filter(function(x){ return x && x > 1950; }); return a.length ? Math.min.apply(null, a) : null; }
function visibleSellers(S){
  var f = SRC.flt, q = (f.q || '').toLowerCase();
  var list = S.sellers.filter(function(s){
    if (s.franchise) return false;
    if (f.exact && s.variant_only) return false;
    if (f.src === 'NC' && s.srcs.indexOf('NC') < 0) return false;
    if (f.src === 'ICS' && s.srcs.indexOf('ICS') < 0) return false;
    if (f.src === 'both' && !(s.srcs.indexOf('NC') >= 0 && s.srcs.indexOf('ICS') >= 0)) return false;
    if (f.withEmail && !(s.emails && s.emails.length)) return false;
    if (f.instock && !s.listings.some(function(l){ return l.section === 'instock'; })) return false;
    if (f.sent === 'no' && s.already_sent) return false;
    if (f.sent === 'yes' && !s.already_sent) return false;
    if (q && (s.supplier + ' ' + s.listings.map(function(l){ return l.part; }).join(' ') + ' ' + (s.ctr || '')).toLowerCase().indexOf(q) < 0) return false;
    return true;
  });
  var k = f.sort || 'score', dir = f.dir || (k === 'seller' || k === 'mpn' || k === 'country' ? 1 : -1);
  list.sort(function(a, b){ var x = sellerSortVal(a, k), y = sellerSortVal(b, k); return (x < y ? -1 : x > y ? 1 : 0) * dir || b.score - a.score; });
  return list;
}
function emailsFor(s){ var e = SRC.sellerEmail[s.key]; return e && e.length ? e : (s.email ? [s.email] : []); }

function viewSellers(d){
  var r = d.rfq, S = SRC.sellers;
  var find = btn(SRC.busy.sellers ? 'Searching netCOMPONENTS + IC Source + franchise…' : (S ? 'Refresh sellers' : '🔎 Find sellers (netCOMPONENTS + IC Source + franchise)'), 'data-src="sellers"', S ? '' : 'primary');
  if (!S) return card(h3('Sellers', find) + '<div style="font-size:12px;color:var(--text-2)">Searches netCOMPONENTS, IC Source and franchise distributors (FindChips: Arrow, Mouser, Newark, Verical, RS, TME …) for ' + esc(r.mpn) + ' and its variants (-REEL, -R7 …). Each seller shows every listing with the exact MPN; the same lot listed on both platforms is merged. Then you review and send.</div>');
  var sel = SRC.sellerSel, f = SRC.flt;
  var vis = visibleSellers(S);
  var picked = S.sellers.filter(function(s){ return sel[s.key]; });
  var m = S.market || {}, src = S.sources || {};
  var srcLine = function(n, x){ return n + ' ' + (x ? (x.error ? '<span style="color:var(--red)">error</span>' : fmtN(x.kept) + (x.rows !== x.kept ? '/' + fmtN(x.rows) : '')) : '—'); };
  // franchise / online stock
  var fr = S.sellers.filter(function(s){ return s.franchise; }).sort(function(a, b){ return (b.qty_all || 0) - (a.qty_all || 0); });
  var frHtml = fr.length ? card(h3('Franchise / online stock · ' + fr.length, '') +
    '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse"><tr style="color:var(--text-3);font-family:var(--mono);font-size:9.5px;text-align:left"><th style="padding:4px 6px">DISTRIBUTOR</th><th>MPN</th><th style="text-align:right">STOCK</th><th style="text-align:right">PRICE</th><th>SOURCE</th></tr>' +
    fr.map(function(s){ return s.listings.map(function(l, i){
      return '<tr style="border-top:1px solid var(--border)"><td style="padding:5px 6px;font-size:12px;color:var(--text);font-weight:' + (i ? 400 : 600) + '">' + (i ? '' : esc(s.supplier)) + '</td>' +
        '<td style="font-family:var(--mono);font-size:11px;color:' + (l.exact ? 'var(--text)' : 'var(--gold)') + '">' + esc(l.part) + '</td>' +
        '<td style="text-align:right;font-family:var(--mono);font-size:11px;color:' + (l.qty ? 'var(--green)' : 'var(--text-3)') + '">' + (l.qty ? fmtN(l.qty) : 'none') + '</td>' +
        '<td style="text-align:right;font-family:var(--mono);font-size:11px">' + (l.price ? money(l.price, l.currency && l.currency !== 'USD' ? l.currency : null) : '—') + '</td>' +
        '<td style="padding:4px 10px">' + l.srcs.map(srcBadge).join('') + (l.link ? ' <a href="' + esc(l.link) + '" target="_blank" rel="noopener" style="font-size:10px;color:var(--blue-b)">open ↗</a>' : '') + '</td></tr>';
    }).join(''); }).join('') + '</table></div>') : '';
  var th = function(label, k, right){ var on = (f.sort || 'score') === k; return '<th data-src="sort" data-k="' + k + '" style="cursor:pointer;white-space:nowrap;padding:4px 6px;' + (right ? 'text-align:right;' : '') + (on ? 'color:var(--gold)' : '') + '">' + label + (on ? ((f.dir || (k === 'seller' || k === 'mpn' ? 1 : -1)) > 0 ? ' ▲' : ' ▼') : ' ⇅') + '</th>'; };
  var rows = vis.map(function(s){
    var em = emailsFor(s), all = s.emails || [];
    var st = s.stats || {};
    var dim = s.blacklisted || s.already_sent;
    var emBox = function(x){ return '<label style="display:block;font-size:10.5px;color:var(--text-2);white-space:nowrap"><input type="checkbox" data-src-em="' + esc(s.key) + '" value="' + esc(x) + '"' + (em.indexOf(x) >= 0 ? ' checked' : '') + '> ' + esc(x) + '</label>'; };
    // checked addresses first; more than 3 contacts → the rest fold into "+N more"
    var ordered = all.filter(function(x){ return em.indexOf(x) >= 0; }).concat(all.filter(function(x){ return em.indexOf(x) < 0; }));
    var shown = ordered.slice(0, Math.max(3, all.filter(function(x){ return em.indexOf(x) >= 0; }).length)), rest = ordered.slice(shown.length);
    var reach = all.length ? shown.map(emBox).join('') + (rest.length ? '<details' + (SRC.openEm && SRC.openEm[s.key] ? ' open' : '') + ' data-src-emd="' + esc(s.key) + '"><summary style="font-size:10px;color:var(--blue-b);cursor:pointer">+' + rest.length + ' more contact' + (rest.length > 1 ? 's' : '') + '</summary>' + rest.map(emBox).join('') + '</details>' : '') :
      '<span style="font-size:10px;color:var(--text-3)">' + ((s.sid && !s.profile) || (s.cid && !s.icsTried) ? (SRC.contactRun ? 'looking up contact…' : 'contact not loaded') : 'no email listed on NC or ICS — add one') + '</span>' +
      '<input data-src-addem="' + esc(s.key) + '" placeholder="add email…" style="display:block;margin-top:3px;background:var(--s0);color:var(--text);border:1px solid var(--border-hi);font-size:10.5px;padding:2px 4px;width:170px">';
    var lines = s.listings.filter(function(l){ return !f.exact || l.exact; }).map(function(l){
      return '<div style="display:flex;gap:8px;align-items:baseline;font-size:11px;line-height:1.5;white-space:nowrap">' +
        '<span style="font-family:var(--mono);min-width:150px;color:' + (l.exact ? 'var(--text)' : 'var(--gold)') + '">' + esc(l.part) + '</span>' +
        '<span style="font-family:var(--mono);min-width:64px;text-align:right;color:' + (r.qty && l.qty >= r.qty ? 'var(--green)' : 'var(--text-2)') + '">' + fmtN(l.qty) + (l.qty_alt ? '<span style="color:var(--text-3)"> ≈' + fmtN(l.qty_alt) + '</span>' : '') + '</span>' +
        '<span style="min-width:44px;color:var(--text-2)">' + esc(l.dc || '—') + '</span>' +
        '<span style="min-width:62px;color:var(--text-3)">' + (l.age != null ? (l.age === 0 ? 'today' : l.age + 'd ago') : '') + '</span>' +
        '<span>' + l.srcs.map(srcBadge).join('') + (l.srcs.length > 1 ? '<span style="font-size:9.5px;color:var(--text-3)"> same lot</span>' : '') + '</span>' +
        (l.section === 'instock' ? '<span style="font-size:9.5px;color:var(--green)">in-stock</span>' : '') + (l.price ? '<span style="font-size:9.5px;color:var(--text-3)">listed $' + l.price + '</span>' : '') + '</div>';
    }).join('');
    return '<tr style="border-top:1px solid var(--border);vertical-align:top;' + (dim ? 'opacity:.5' : '') + '">' +
      '<td style="padding:7px 6px"><input type="checkbox" data-src-sel="' + esc(s.key) + '"' + (sel[s.key] ? ' checked' : '') + (s.blacklisted ? ' disabled' : '') + '></td>' +
      '<td style="padding:7px 6px">' + scoreDot(s.score) + '</td>' +
      '<td style="padding:7px 6px;min-width:190px"><div style="color:var(--text);font-weight:600;font-size:12.5px;cursor:pointer" data-src="vendor" data-k="' + esc(s.vendor_key) + '">' + esc(s.supplier) + (st.tag === 'preferred' ? ' ★' : '') + (s.already_sent ? ' <span style="font-size:9.5px;color:var(--blue-b)">SENT</span>' : '') + '</div>' +
        '<div style="font-size:10px;color:var(--text-3);margin-bottom:3px"><b style="color:var(--text-2)">' + esc(countryOf(s) || '—') + '</b>' + (s.sqrs ? ' · SQRS ' + s.sqrs + '★' : '') + (vendorSince(s) ? ' · since ' + vendorSince(s) : '') + (s.listings.some(function(l){ return l.section === 'instock'; }) ? ' · <span style="color:var(--green)">in stock</span>' : ' · available') + (s.profile && s.profile.certs && s.profile.certs.length ? ' · ' + esc(s.profile.certs.map(function(c){ return c.split(':')[0]; }).slice(0, 2).join(', ')) : '') + '</div>' + reach + '</td>' +
      '<td style="padding:7px 6px">' + lines + '</td>' +
      '<td style="padding:7px 6px;text-align:right;font-family:var(--mono);font-size:12px;color:' + (r.qty && s.qty >= r.qty ? 'var(--green)' : 'var(--text)') + '">' + fmtN(f.exact ? s.qty : s.qty_all) + (!f.exact && s.qty !== s.qty_all ? '<div style="font-size:9.5px;color:var(--text-3)">' + fmtN(s.qty) + ' exact</div>' : '') + '</td>' +
      '<td style="padding:7px 6px;font-size:10.5px;color:var(--text-2);min-width:260px">' + (s.why || []).map(function(w){ return chip(w, /⛔|⚠|👎|low|stale|old|new on|variant only/.test(w) ? 'var(--orange)' : /★|won|👍|preferred|replied|same lot|NC \+ ICS/.test(w) ? 'var(--green)' : null); }).join('') + '</td></tr>';
  }).join('');
  var pill = function(label, on, attrs){ return '<button ' + attrs + ' style="font-family:var(--mono);font-size:10px;padding:4px 9px;border-radius:9px;cursor:pointer;border:1px solid ' + (on ? 'var(--gold)' : 'var(--border-hi)') + ';background:transparent;color:' + (on ? 'var(--gold)' : 'var(--text-2)') + '">' + label + '</button>'; };
  var filters = '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px">' +
    pill('Exact + variants', !f.exact, 'data-src="fltExact" data-v="0"') + pill('Exact only', f.exact, 'data-src="fltExact" data-v="1"') + '<span style="width:8px"></span>' +
    ['all','NC','ICS','both'].map(function(x){ return pill(x === 'all' ? 'All sources' : x === 'both' ? 'On NC + ICS' : x + ' only', (f.src || 'all') === x, 'data-src="fltSrc" data-k="' + x + '"'); }).join('') + '<span style="width:8px"></span>' +
    pill('Has email', f.withEmail, 'data-src="fltEmail"') +
    pill('In stock only', f.instock, 'data-src="fltStock"') +
    pill('Not emailed yet', f.sent === 'no', 'data-src="fltSent" data-k="no"') + pill('Emailed', f.sent === 'yes', 'data-src="fltSent" data-k="yes"') +
    '<input id="src-sq" value="' + esc(f.q || '') + '" placeholder="Filter seller / MPN / country…" style="' + INP + ';max-width:220px;padding:4px 8px;font-size:11.5px"></div>';
  var actions = btn('Select top 10', 'data-src="selTop"') + btn('Select all shown with email', 'data-src="selShown"') + btn('Clear', 'data-src="selNone"') + (SRC.contactRun ? '' : S.profiles_pending ? btn('Find ' + S.profiles_pending + ' missing emails', 'data-src="moreContacts"') : '') + find;
  // Sort-by buttons (easier than column headers on a phone); tap the active one again to reverse
  var SORTS = [['score','Best score'],['qty','Qty'],['mpn','MPN'],['country','Country'],['stock','In stock first'],['sqrs','SQRS rating'],['vage','Vendor age'],['dc','Date code'],['age','Newest upload'],['seller','Seller A–Z'],['src','Source']];
  var curSort = f.sort || 'score', curDir = f.dir || (curSort === 'seller' || curSort === 'mpn' || curSort === 'country' ? 1 : -1);
  var sortBar = '<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin-bottom:10px"><span style="font-family:var(--mono);font-size:10px;color:var(--text-3)">SORT BY</span>' +
    SORTS.map(function(x){ var on = curSort === x[0]; return '<button data-src="sort" data-k="' + x[0] + '" style="font-family:var(--mono);font-size:10px;padding:4px 9px;border-radius:var(--r2);cursor:pointer;border:1px solid ' + (on ? 'var(--blue-b)' : 'var(--border-hi)') + ';background:' + (on ? 'var(--blue-glow)' : 'transparent') + ';color:' + (on ? 'var(--text)' : 'var(--text-2)') + '">' + x[1] + (on ? (curDir > 0 ? ' ▲' : ' ▼') : '') + '</button>'; }).join('') + '</div>';
  var cr = SRC.contactRun;
  var contactBar = cr ? '<div style="display:flex;gap:10px;align-items:center;margin:4px 0 10px;font-family:var(--mono);font-size:11px;color:var(--text)">🔎 Finding contacts… ' + cr.done + ' / ' + cr.total + ' checked · ' + cr.found + ' emails found' +
    '<div style="flex:1;max-width:260px;height:6px;background:var(--s3);border-radius:3px"><div style="height:6px;width:' + (cr.total ? Math.round(cr.done * 100 / cr.total) : 0) + '%;background:var(--green);border-radius:3px"></div></div>' + btn('Stop', 'data-src="stopContacts"', 'danger') + '</div>' : '';
  return frHtml + card(h3('Brokers · ' + vis.length + ' shown of ' + (S.sellers.length - fr.length), actions) +
      '<div style="font-family:var(--mono);font-size:10.5px;color:var(--text-3);margin-bottom:8px">' + srcLine('netCOMPONENTS', src.nc) + ' · ' + srcLine('IC Source', src.ics) + ' · ' + srcLine('FindChips', src.fc) + ' listings · ' + fmtN(m.both_platforms) + ' sellers on both platforms · ' + fmtN(m.total_qty) + ' pcs exact (' + fmtN(m.total_qty_all) + ' incl. variants)' + (m.low_price ? ' · listed $' + m.low_price + '–' + m.median_price + ' median' : '') + ' · searched ' + ago(S.fetched_at) + '</div>' + contactBar + filters + sortBar +
      '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse"><tr style="color:var(--text-3);font-family:var(--mono);font-size:9.5px;text-align:left">' +
        '<th></th>' + th('SCORE', 'score') + th('SELLER · SEND TO', 'seller') + '<th style="padding:4px 6px;white-space:nowrap"><span data-src="sort" data-k="mpn" style="cursor:pointer;' + (f.sort === 'mpn' ? 'color:var(--gold)' : '') + '">MPN' + (f.sort === 'mpn' ? (f.dir > 0 ? ' ▲' : ' ▼') : ' ⇅') + '</span> · QTY · <span data-src="sort" data-k="dc" style="cursor:pointer;' + (f.sort === 'dc' ? 'color:var(--gold)' : '') + '">DC' + (f.sort === 'dc' ? (f.dir > 0 ? ' ▲' : ' ▼') : ' ⇅') + '</span> · <span data-src="sort" data-k="age" style="cursor:pointer;' + (f.sort === 'age' ? 'color:var(--gold)' : '') + '">UPLOADED' + (f.sort === 'age' ? (f.dir > 0 ? ' ▲' : ' ▼') : ' ⇅') + '</span> · <span data-src="sort" data-k="src" style="cursor:pointer;' + (f.sort === 'src' ? 'color:var(--gold)' : '') + '">SOURCE' + (f.sort === 'src' ? (f.dir > 0 ? ' ▲' : ' ▼') : ' ⇅') + '</span></th>' +
        th('TOTAL QTY', 'qty', true) + '<th style="padding:4px 6px">WHY</th></tr>' + rows + '</table></div>' +
      (vis.length ? '' : '<div style="font-size:12px;color:var(--text-3);padding:14px;text-align:center">No sellers match these filters.</div>')) +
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
  SRC._top = true; SRC.tab = 'rfq'; SRC.cur = null; SRC.sellers = null; SRC.sellerSel = {}; SRC.sellerEmail = {}; SRC.editing = false; SRC.compose.edited = false; rerender();
  try { SRC.cur = await api('/rfq/' + id); } catch(e) { toast(e.message, 'error'); SRC.tab = 'rfqs'; }
  rerender();
}
async function refreshCur(){ if (!SRC.cur) return; try { SRC.cur = await api('/rfq/' + SRC.cur.rfq.id); } catch(e) {} rerender(); }
async function findSellers(cap){
  var r = SRC.cur.rfq; SRC.busy.sellers = true; rerender();
  try {
    var S = await api('/sellers?mpn=' + encodeURIComponent(r.mpn) + '&qty=' + (r.qty || 0) + '&rfq=' + r.id + '&cap=' + (cap || 12));
    SRC.sellers = S;
    SRC.sellerSel = {}; SRC.sellerEmail = {}; S.sellers.forEach(function(s){ if (s.pick) SRC.sellerSel[s.key] = true; });
    if (!S.sellers.length) toast('No listings found for ' + r.mpn, 'error');
    var se = S.sources || {}; ['nc','ics','fc'].forEach(function(k){ if (se[k] && se[k].error) toast((k === 'nc' ? 'netCOMPONENTS' : k === 'ics' ? 'IC Source' : 'FindChips') + ': ' + se[k].error, 'error'); });
  } catch(e) { toast('Seller search: ' + e.message, 'error'); }
  SRC.busy.sellers = false; rerender();
  // then find every missing email automatically (cached vendors cost nothing; new ones are looked up once, ever)
  if (SRC.sellers && SRC.sellers.profiles_pending) {
    await loadAllContacts();
    // if the default picks were short of emails, top them up from the newly found contacts (never overrides a manual choice once sending)
    if (SRC.sellers && !SRC.sending && Object.keys(SRC.sellerSel).length < 10) {
      var n = Object.keys(SRC.sellerSel).length;
      visibleSellers(SRC.sellers).forEach(function(s){ if (n < 10 && !SRC.sellerSel[s.key] && !s.blacklisted && !s.already_sent && emailsFor(s).length) { SRC.sellerSel[s.key] = true; n++; } });
      rerender();
    }
  }
}
async function sendRfqs(){
  var d = SRC.cur, r = d.rfq, S = SRC.sellers;
  readCompose();
  var list = S.sellers.filter(function(s){ return SRC.sellerSel[s.key]; }).map(function(s){ return { s:s, emails: emailsFor(s) }; }).filter(function(x){ return x.emails.length; });
  var noMail = S.sellers.filter(function(s){ return SRC.sellerSel[s.key] && !emailsFor(s).length; }).length;
  if (noMail) toast(noMail + ' selected seller' + (noMail > 1 ? 's have' : ' has') + ' no email and will be skipped', 'error');
  if (!list.length) return;
  if (!confirm('Send this RFQ to ' + list.length + ' seller' + (list.length === 1 ? '' : 's') + ' from ' + myEmail() + '?')) return;
  try { await composeToken(); } catch(e) { toast(e.message, 'error'); return; }
  SRC.sending = { i:0, n:list.length, ok:0, bad:0, stop:false }; rerender();
  var logs = [];
  for (var i = 0; i < list.length; i++) {
    if (SRC.sending.stop) break;
    var x = list[i], s = x.s, ctry = (s.profile && (s.profile.countries || [])[0]) || s.ctr || '';
    try {
      // remind each seller which of their listings we mean (exact MPN, qty, DC as they listed it)
      var mine = s.listings.slice(0, 4).map(function(l){ return '  ' + l.part + ' – ' + fmtN(l.qty) + ' pcs' + (l.dc ? ', DC ' + l.dc : ''); }).join('\n');
      var bodyTxt = SRC.compose.body.replace(/\n\nPlease include/, '\n\nYour listing' + (s.listings.length > 1 ? 's' : '') + ' we saw:\n' + mine + '\n\nPlease include');
      var res = await gmailSend(mime({ to:x.emails.join(', '), toName:x.emails.length === 1 ? s.supplier : '', replyTo:replyToFor(r), subject:SRC.compose.subject, html:bodyHtml(r, bodyTxt, ctry + ' ' + (s.ctr || '')) }));
      SRC.sending.ok++;
      logs.push({ vendor_key:s.vendor_key, vendor_name:s.supplier, sid:s.sid, email:x.emails.join(', '), channel:'gmail', gmail_id:res.id, thread_id:res.threadId, country:ctry,
                  listing:{ qty:s.qty, qty_all:s.qty_all, parts:s.listings.slice(0, 6).map(function(l){ return l.part + ' ' + l.qty + ' ' + l.srcs.join('+'); }), score:s.score } });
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
// Load every missing contact in batches, shown sellers first (Dec 8, John: "so many have no email — we need to find them").
// netCOMPONENTS profile first (one light request per seller); IC Source "Send Email" form when NC has none or the seller is ICS-only
// (one IC Source search per batch). Every address is cached server-side, so each vendor is a one-time lookup.
async function loadAllContacts(){
  if (SRC.contactRun || !SRC.sellers || !SRC.cur) return;
  var run = SRC.contactRun = { stop:false, done:0, found:0, tried:{} };
  var missing = function(){ return visibleSellers(SRC.sellers).concat(SRC.sellers.sellers).filter(function(s, i, arr){ return arr.indexOf(s) === i && !s.franchise && !(s.emails && s.emails.length) && (s.sid || s.cid) && !run.tried[s.key]; }); };
  run.total = missing().length; rerender();
  var addMail = function(s, list){ s.emails = (list || []).concat((s.emails || []).filter(function(x){ return (list || []).indexOf(x) < 0; })); if (!s.email) s.email = s.emails.find(function(e){ return /^sales\d*@/.test(e); }) || s.emails[0] || null; };
  try {
    for (var round = 0; round < 40 && !run.stop; round++) {
      var pool = missing(); if (!pool.length) break;
      var ncBatch = pool.filter(function(s){ return s.sid && !s.profile; }).slice(0, 20);
      var icBatch = pool.filter(function(s){ return s.cid && (!s.sid || s.profile); }).slice(0, 15);
      if (!ncBatch.length && !icBatch.length) break;
      var cj = await api('/contacts?cap=20&ids=' + ncBatch.map(function(s){ return s.sid; }).join(',') + '&cids=' + icBatch.map(function(s){ return s.cid; }).join(',') + '&mpn=' + encodeURIComponent(SRC.cur.rfq.mpn));
      ncBatch.forEach(function(s){ var c = cj.contacts[s.sid]; if (c) { s.profile = c; if (c.emails.length) { addMail(s, c.emails); run.found++; } } else s.profile = s.profile || { emails:[] }; if (!s.cid) run.tried[s.key] = 1; run.done++; });
      icBatch.forEach(function(s){ var ic = cj.ics && cj.ics[s.cid]; if (ic && ic.length) { addMail(s, ic); run.found++; } s.icsTried = 1; run.tried[s.key] = 1; run.done++; });
      if (cj.ics_error) toast('IC Source contacts: ' + cj.ics_error, 'error');
      SRC.sellers.profiles_pending = missing().length;
      rerender();
    }
  } catch(e) { toast('Contacts: ' + e.message, 'error'); }
  var left = SRC.sellers.sellers.filter(function(s){ return !s.franchise && !(s.emails && s.emails.length); }).length;
  SRC.sellers.profiles_pending = missing().length;
  SRC.contactRun = null;
  toast('Contacts: found ' + run.found + (left ? ' · ' + left + ' sellers list no email anywhere — add by hand if needed' : ''), 'success');
  rerender();
}
function findSellersQuietMark(){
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
    '<div style="font-family:var(--mono);font-size:11px;color:var(--text-2);margin-bottom:8px">' + (dr.kind === 'reply' ? '\u2709 REPLY TO ' + esc(dr.vendor || dr.to || '') : '\u2728 AI DRAFT \u00b7 ' + esc(dr.kind.toUpperCase())) + '</div>' +
    '<div style="display:grid;grid-template-columns:60px 1fr;gap:6px;align-items:center;margin-bottom:8px;font-size:11px;color:var(--text-3)">TO<input id="src-dr-to" style="' + INP + '" value="' + esc(dr.to || '') + '">SUBJECT<input id="src-dr-subj" style="' + INP + '" value="' + esc(dr.subject || ('Re: [IT-' + r.code + '] RFQ: ' + r.mpn)) + '"></div>' +
    ((dr.questions || []).length ? '<div style="margin-bottom:8px;padding:6px 8px;border:1px solid var(--gold);border-radius:6px;font-size:11.5px"><div style="font-family:var(--mono);font-size:9.5px;color:var(--gold)">\u2753 THEY ASKED</div>' + dr.questions.map(function(x){ return '<div>\u2022 ' + esc(x) + '</div>'; }).join('') + '</div>' : '') +
    (dr.excerpt ? '<details style="margin-bottom:8px;font-size:11px;color:var(--text-2)"><summary style="cursor:pointer">Their email</summary><div style="white-space:pre-wrap;max-height:160px;overflow:auto;padding:6px;border:1px solid var(--border);border-radius:6px;margin-top:4px">' + esc(dr.excerpt) + '</div></details>' : '') +
    '<textarea id="src-dr-text" style="' + INP + ';min-height:200px;font-size:12.5px">' + esc(dr.text) + '</textarea>' +
    '<div style="font-size:10.5px;color:var(--text-3);margin-top:4px">Sent from your Gmail \u00b7 your signature is added \u00b7 replies come back to you + sourcing@</div>' +
    '<div style="display:flex;gap:8px;margin-top:10px;justify-content:flex-end">' + btn('Cancel', 'data-src="closeModal"') + btn('Send', 'data-src="sendDraft"', 'primary') + '</div></div>';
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
    else if (t.dataset && t.dataset.srcEm) {
      // several contacts at one seller -> one email to all of them
      var k = t.dataset.srcEm, sl = SRC.sellers.sellers.find(function(x){ return x.key === k; });
      var cur = emailsFor(sl).slice(); var i = cur.indexOf(t.value);
      if (t.checked && i < 0) cur.push(t.value); if (!t.checked && i >= 0) cur.splice(i, 1);
      SRC.sellerEmail[k] = cur; if (cur.length) SRC.sellerSel[k] = true;
      readCompose(); rerender();
    }
    else if (t.dataset && t.dataset.srcAddem) {
      var v = String(t.value || '').trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) { toast('Not an email address', 'error'); return; }
      var s2 = SRC.sellers.sellers.find(function(x){ return x.key === t.dataset.srcAddem; });
      if (s2) { s2.emails = (s2.emails || []).concat([v]); if (!s2.email) s2.email = v; SRC.sellerEmail[s2.key] = emailsFor(s2).concat([v]).filter(function(x, i, a){ return a.indexOf(x) === i; }); SRC.sellerSel[s2.key] = true; readCompose(); rerender(); }
    }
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
  document.addEventListener('toggle', function(ev){ var t = ev.target; if (t && t.dataset && t.dataset.srcEmd) { SRC.openEm = SRC.openEm || {}; SRC.openEm[t.dataset.srcEmd] = t.open; } }, true);
  document.addEventListener('input', function(ev){
    var t = ev.target; if (!t) return;
    if (t.id === 'src-subj' || t.id === 'src-body') { SRC.compose.edited = true; readCompose(); }
    if (t.id === 'src-paste') SRC.pasteText = t.value;
  });
  document.addEventListener('keydown', function(ev){
    var t = ev.target; if (!t || ev.key !== 'Enter') return;
    if (t.id === 'src-q') { SRC.q = t.value.trim(); SRC.loadedList = false; loadList(); }
    if (t.id === 'src-vq') { SRC.vq = t.value.trim(); loadVendors(); }
    if (t.id === 'src-ask') { askAi(t.value); }
    if (t.id === 'src-qtext') { SRC.qf = SRC.qf || {}; SRC.qf.text = t.value.trim(); rerender(); var e3 = document.getElementById('src-qtext'); if (e3) { e3.focus(); e3.setSelectionRange(e3.value.length, e3.value.length); } }
    if (t.id === 'src-sq') { SRC.flt.q = t.value.trim(); readCompose(); rerender(); var e2 = document.getElementById('src-sq'); if (e2) { e2.focus(); e2.setSelectionRange(e2.value.length, e2.value.length); } }
  });
  document.addEventListener('click', async function(ev){
    var b = ev.target.closest && ev.target.closest('[data-src]'); if (!b) return;
    if (state.activeView !== 'sourcing' && !document.getElementById('src-modal')) return;
    var a = b.dataset.src, k = b.dataset.k;
    try {
      if (a === 'tab') { SRC._top = true; SRC.tab = k; if (k === 'rfqs') { SRC.loadedList = false; } if (k === 'vendors') SRC.vendors = null; if (k === 'inbox') SRC.inbox = null; rerender(); }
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
      else if (a === 'moreContacts') { readCompose(); loadAllContacts(); }
      else if (a === 'fltSent') { readCompose(); SRC.flt.sent = SRC.flt.sent === k ? null : k; rerender(); }
      else if (a === 'stopContacts') { if (SRC.contactRun) SRC.contactRun.stop = true; }
      else if (a === 'selTop') { readCompose(); SRC.sellerSel = {}; var n = 0; visibleSellers(SRC.sellers).forEach(function(s){ if (n < 10 && !s.blacklisted && !s.erai_bad && !s.already_sent && emailsFor(s).length) { SRC.sellerSel[s.key] = true; n++; } }); rerender(); }
      else if (a === 'selShown') { readCompose(); visibleSellers(SRC.sellers).forEach(function(s){ if (!s.blacklisted && !s.already_sent && emailsFor(s).length) SRC.sellerSel[s.key] = true; }); rerender(); }
      else if (a === 'sort') { readCompose(); var f = SRC.flt, asc = (k === 'seller' || k === 'mpn' || k === 'country'); if ((f.sort || 'score') === k) f.dir = -(f.dir || (asc ? 1 : -1)); else { f.sort = k; f.dir = asc ? 1 : -1; } rerender(); }
      else if (a === 'fltStock') { readCompose(); SRC.flt.instock = !SRC.flt.instock; rerender(); }
      else if (a === 'fltExact') { readCompose(); SRC.flt.exact = b.dataset.v === '1'; rerender(); }
      else if (a === 'fltSrc') { readCompose(); SRC.flt.src = k; rerender(); }
      else if (a === 'fltEmail') { readCompose(); SRC.flt.withEmail = !SRC.flt.withEmail; rerender(); }
      else if (a === 'selNone') { readCompose(); SRC.sellerSel = {}; rerender(); }
      else if (a === 'send') sendRfqs();
      else if (a === 'stopSend') { if (SRC.sending) SRC.sending.stop = true; }
      else if (a === 'followup') followUp();
      else if (a === 'analyze') { SRC.busy.analyze = true; rerender(); try { SRC.cur = await api('/rfq/' + SRC.cur.rfq.id + '/analyze', 'POST', {}); } finally { SRC.busy.analyze = false; rerender(); } }
      else if (a === 'award') { if (!confirm('Mark this quote as the winner? (logs a PO for the vendor\'s scorecard)')) return; SRC.cur = await api('/rfq/' + SRC.cur.rfq.id, 'PATCH', { award_quote_id:+b.dataset.q }); toast('Awarded', 'success'); rerender(); }
      else if (a === 'hideq') { SRC.cur = await api('/rfq/' + SRC.cur.rfq.id + '/quote', 'PATCH', { quote_id:+b.dataset.q, status:b.dataset.st }); rerender(); }
      else if (a === 'qsort') { if ((SRC.qsort || 'price') === k) SRC.qdir = -(SRC.qdir || qDefDir(k)); else { SRC.qsort = k; SRC.qdir = qDefDir(k); } rerender(); }
      else if (a === 'market') { SRC.market = { mpn:k, loading:true }; rerender(); try { var mj = await api('/market?mpn=' + encodeURIComponent(k)); SRC.market = { mpn:k, quotes:mj.quotes || [] }; } catch(e) { SRC.market = null; toast(e.message, 'error'); } rerender(); }
      else if (a === 'marketClose') { SRC.market = null; rerender(); }
      else if (a === 'qf') { SRC.qf = SRC.qf || {}; SRC.qf[b.dataset.f] = k || null; rerender(); }
      else if (a === 'toggleHidden') { SRC.showHidden = !SRC.showHidden; rerender(); }
      else if (a === 'rate') { var note = prompt(+b.dataset.v > 0 ? 'What went well? (optional)' : 'What went wrong? (optional)') ; if (note === null) return; await api('/vendor/event', 'POST', { vendor_key:k, type:'rating', value:+b.dataset.v, note:note, rfq_id:SRC.cur && SRC.cur.rfq.id, quote_id:+b.dataset.q }); toast('Saved to vendor scorecard', 'success'); await refreshCur(); }
      else if (a === 'draft') {
        b.textContent = 'Drafting…';
        var dr = await api('/rfq/' + SRC.cur.rfq.id + '/draft', 'POST', { kind:b.dataset.kind, quote_id:+b.dataset.q, price:b.dataset.price });
        draftModal(dr, SRC.cur.rfq); rerender();
      }
      else if (a === 'reply') {
        var rq = SRC.cur.quotes.find(function(x){ return x.id === +b.dataset.q; }); if (!rq) return;
        draftModal({ kind:'reply', to:rq.email, vendor:rq.vendor_name, thread_id:rq.thread_id, questions:rq.questions || [], excerpt:rq.excerpt || '', text:'Hi,\n\n' }, SRC.cur.rfq);
        setTimeout(function(){ var t = document.getElementById('src-dr-text'); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); } }, 50);
      }
      else if (a === 'ask') { askAi((document.getElementById('src-ask') || {}).value); }
      else if (a === 'askEx') { askAi(k); }
      else if (a === 'askClear') { await api('/rfq/' + SRC.cur.rfq.id + '/askclear', 'POST', {}); SRC.cur.rfq.ai_chat = []; rerender(); }
      else if (a === 'qview') { SRC.qView = SRC.qView === 'wide' ? 'compact' : 'wide'; try { localStorage.setItem('src_qview', SRC.qView); } catch(e) {} rerender(); }
      else if (a === 'fullscreen') { SRC.full = !SRC.full; rerender(); }
      else if (a === 'qcolPanel') { SRC.qcolPanel = !SRC.qcolPanel; rerender(); }
      else if (a === 'qcolTog') { SRC.qcolHide[k] = !b.checked; if (SRC.qcolOrder.filter(function(id){ return !SRC.qcolHide[id]; }).length === 0) SRC.qcolHide[k] = false; qColSave(); rerender(); }
      else if (a === 'qcolMv') { var oi = SRC.qcolOrder.indexOf(k), ni = oi + (+b.dataset.d); if (ni >= 0 && ni < SRC.qcolOrder.length) { SRC.qcolOrder.splice(oi, 1); SRC.qcolOrder.splice(ni, 0, k); qColSave(); } rerender(); }
      else if (a === 'qcolReset') { SRC.qcolOrder = null; SRC.qcolHide = {}; SRC.qcolW = {}; SRC.qScrollX = 0; try { localStorage.removeItem('src_qcols'); localStorage.removeItem('src_qhide'); localStorage.removeItem('src_qw'); } catch(e) {} qColPrefs(); rerender(); }
      else if (a === 'closeModal') { var mm = document.getElementById('src-modal'); if (mm) mm.remove(); }
      else if (a === 'sendDraft') {
        var D = SRC.draft; if (!D) return;
        var to = ((document.getElementById('src-dr-to') || {}).value || D.dr.to || '').trim(); if (!to) { toast('No recipient', 'error'); return; }
        var subj = ((document.getElementById('src-dr-subj') || {}).value || '').trim() || ('Re: [IT-' + D.r.code + '] RFQ: ' + D.r.mpn);
        var text = (document.getElementById('src-dr-text') || {}).value || D.dr.text;
        if (!text.trim() || text.trim() === 'Hi,') { toast('Write a message first', 'error'); return; }
        b.textContent = 'Sending\u2026'; b.disabled = true;
        var raw = mime({ to:to, replyTo:replyToFor(D.r), subject:subj, html:bodyHtml(D.r, text, '') });
        try { await gmailSend(raw, D.dr.thread_id || undefined); }
        catch (e1) { if (D.dr.thread_id && /Gmail (400|404)/.test(e1.message)) await gmailSend(raw); else { b.textContent = 'Send'; b.disabled = false; throw e1; } }   // thread lives in another rep's mailbox -> send as new mail
        var m2 = document.getElementById('src-modal'); if (m2) m2.remove(); toast('Sent to ' + to, 'success');
        if (D.dr.kind === 'reply') api('/vendor/event', 'POST', { vendor_key:(SRC.cur.quotes.find(function(q){ return q.email === to; }) || {}).vendor_key || to, type:'note', note:'Replied: ' + text.trim().slice(0, 200), rfq_id:D.r.id }).catch(function(){});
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
