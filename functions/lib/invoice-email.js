import { BRAND, BRAND_PAY_OFFICE, BRAND_CONTACT_OFFICE } from '../../public/brand.js';
// Invoice email drafts (mailto: only — the app never sends mail) and public view/pay links.
// Tokens are unguessable (24 random bytes, 48 hex). Only the SHA-256 hash is stored.
// The public page is built from a cost-free document: never cost, markup, receipt, vendor, or margin.
import { must, err, one, all, getDocument, audit, stripCost, COST_FIELDS } from './core.js';
import { invoicePayInfo } from './payments/index.js';
import { renderInvoicePdf, invoicePdfFilename } from './invoice-pdf.js';

export const VIEW_DAYS = 60;
export const TOKEN_RE = /^[0-9a-f]{48}$/;
const DRAFT_ONLY = 'Assistants/agents can only create and edit invoice drafts and Save Progress. Present, send, pay, record and finalize belong to the office';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SETTING_KEY = 'invoice_email';

export const DEFAULT_EMAIL_SETTINGS = {
  from_name: BRAND.companyName,
  reply_to: '',
  subject: 'Invoice {invoice_number} from ' + BRAND.companyName,
  body: 'Hi {customer_name},\n\nThanks for choosing ' + BRAND.companyName + '. Here is your invoice {invoice_number}{job}.\n\nView or pay your invoice here:\n{link}\n\nTotal: {total}\n\nThank you,\n' + BRAND.companyName
};

export const DEFAULT_PROPOSAL_EMAIL = {
  subject: 'Proposal {invoice_number} from ' + BRAND.companyName,
  body: 'Hi {customer_name},\n\nThanks for choosing ' + BRAND.companyName + '. Here is your proposal {invoice_number}{job}.\n\nView and sign your proposal here:\n{link}\n\nTotal: {total}\n\nThank you,\n' + BRAND.companyName
};

export function isValidEmail(s) {
  const t = String(s || '').trim();
  return t.length <= 200 && EMAIL_RE.test(t);
}

export function fillTemplate(tpl, vars) {
  return String(tpl ?? '').replace(/\{(customer_name|invoice_number|job|total|link)\}/g, (_, k) => (vars[k] == null ? '' : String(vars[k])));
}

/** Build a mailto: URL. Subject and body are URL-encoded; the address is left as a plain email. */
export function buildMailto({ to, subject, body }) {
  const addr = String(to || '').trim();
  if (!isValidEmail(addr)) throw err('Enter a valid email address in To', 400);
  const q = [];
  if (subject != null && String(subject) !== '') q.push('subject=' + encodeURIComponent(String(subject)));
  if (body != null && String(body) !== '') q.push('body=' + encodeURIComponent(String(body)));
  return `mailto:${addr}${q.length ? '?' + q.join('&') : ''}`;
}

const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export function newViewToken() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return toHex(b);
}
export async function hashToken(token) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(token || '')));
  return toHex(d);
}

function officeOnly(actor) {
  if (actor.type === 'agent') throw err(DRAFT_ONLY, 403);
  must(actor, 'admin');
}

function money(n) {
  return '$' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export async function getEmailSettings(env, actor) {
  officeOnly(actor);
  const row = await one(env, 'SELECT value FROM settings WHERE key=?', SETTING_KEY);
  let saved = {};
  try { saved = row?.value ? JSON.parse(row.value) : {}; } catch { saved = {}; }
  return { ...DEFAULT_EMAIL_SETTINGS, ...saved };
}

export async function saveEmailSettings(env, actor, a, ctx) {
  officeOnly(actor);
  const cur = await getEmailSettings(env, actor);
  const next = { ...cur };
  if (a.from_name != null) next.from_name = String(a.from_name).trim().slice(0, 80);
  if (a.reply_to != null) {
    const r = String(a.reply_to).trim();
    if (r && !isValidEmail(r)) throw err('Reply-To must be a valid email, or left blank', 400);
    next.reply_to = r;
  }
  if (a.subject != null) next.subject = String(a.subject).slice(0, 200);
  if (a.body != null) next.body = String(a.body).slice(0, 8000);
  if (!next.subject.trim()) throw err('Subject template cannot be blank', 400);
  if (!next.body.trim()) throw err('Message template cannot be blank', 400);
  if (!next.body.includes('{link}')) throw err('The message template must include {link} so the customer gets their invoice link', 400);
  await env.DB.prepare("INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .bind(SETTING_KEY, JSON.stringify(next)).run();
  await audit(env, actor, ctx, 'settings.invoice_email', 'settings', null, { summary: 'Updated invoice email template' });
  return next;
}

function templateVars(d, link) {
  const job = d.job_no ? ` for job ${d.job_no}` : '';
  return {
    customer_name: d.customer || 'customer',
    invoice_number: d.number || '',
    job,
    total: money(d.totals?.total ?? d.total ?? 0),
    link: link || ''
  };
}

export function viewUrl(origin, token) {
  const base = String(origin || '').replace(/\/$/, '');
  if (!/^https?:\/\/[^\s"'<>]+$/.test(base)) throw err('origin is required (the address the office uses for this app)', 400);
  return `${base}/invoice/${token}`;
}

const VIEWABLE = ['final', 'sent', 'partial', 'paid'];
const PROPOSAL_VIEWABLE = ['final', 'sent', 'accepted'];
function needViewableInvoice(d, forPresent) {
  const prop = d.kind === 'estimate';
  const noun = prop ? 'proposal' : 'invoice';
  if (d.status === 'void') throw err(`This ${noun} is void`, 409);
  if (d.status === 'draft' || d.status === 'pending_approval') throw err(`Finalize the ${noun} before presenting it`, 409);
  if (!(prop ? PROPOSAL_VIEWABLE : VIEWABLE).includes(d.status)) throw err(`Cannot present a ${noun} that is ${d.display_status || d.status}`, 409);
  if (forPresent && d.status === 'final') return 'mark';
  return 'ok';
}

async function activeToken(env, documentId) {
  const now = new Date().toISOString();
  return one(env, "SELECT id, token_hash, expires_at FROM invoice_view_tokens WHERE document_id=? AND revoked_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1", documentId, now);
}

/** Mint a token (or reuse a still-valid one). Returns the raw token only to the caller. */
export async function ensureViewToken(env, documentId, createdBy) {
  const existing = await activeToken(env, documentId);
  // Reuse would require the raw token, which we do not store. Always mint a new one;
  // previous unexpired tokens stay valid so already-sent links keep working.
  const token = newViewToken();
  const hash = await hashToken(token);
  const expires = new Date(Date.now() + VIEW_DAYS * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
  await env.DB.prepare('INSERT INTO invoice_view_tokens (document_id, token_hash, expires_at, created_by) VALUES (?,?,?,?)')
    .bind(documentId, hash, expires, createdBy || null).run();
  return { token, expires_at: expires };
}

export async function revokeDocumentViewTokens(env, documentId) {
  const at = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  await env.DB.prepare('UPDATE invoice_view_tokens SET revoked_at=? WHERE document_id=? AND revoked_at IS NULL').bind(at, documentId).run();
}

function ensureLinkInBody(body, link, kind) {
  let b = String(body || '');
  if (b.includes('{link}')) b = b.replace(/\{link\}/g, link);
  if (link && !b.includes(link)) b = b.replace(/\s*$/, '') + (kind === 'estimate' ? '\n\nView and sign your proposal here:\n' : '\n\nView or pay your invoice here:\n') + link + '\n';
  return b;
}

export async function emailPreview(env, actor, a, ctx) {
  officeOnly(actor);
  const d = await getDocument(env, actor, { id: a.id });
  needViewableInvoice(d);
  const settings = d.kind === 'estimate' ? { ...(await getEmailSettings(env, actor)), ...DEFAULT_PROPOSAL_EMAIL } : await getEmailSettings(env, actor);
  const origin = a.origin;
  const { token, expires_at } = await ensureViewToken(env, d.id, actor.email || actor.name);
  const link = viewUrl(origin, token);
  const vars = templateVars(d, link);
  return {
    kind: d.kind,
    to: (d.customer_email || '').trim(),
    subject: fillTemplate(settings.subject, vars),
    body: fillTemplate(settings.body, vars),
    link,
    expires_at,
    from_name: settings.from_name,
    reply_to: settings.reply_to,
    number: d.number,
    customer: d.customer
  };
}

export async function openEmailDraft(env, actor, a, ctx) {
  officeOnly(actor);
  const d = await getDocument(env, actor, { id: a.id });
  const mark = needViewableInvoice(d, true);
  const to = String(a.to ?? d.customer_email ?? '').trim();
  if (!isValidEmail(to)) throw err('Enter a valid email address in To', 400);
  const origin = a.origin;
  const { token, expires_at } = await ensureViewToken(env, d.id, actor.email || actor.name);
  const link = viewUrl(origin, token);
  const settings = d.kind === 'estimate' ? { ...(await getEmailSettings(env, actor)), ...DEFAULT_PROPOSAL_EMAIL } : await getEmailSettings(env, actor);
  const vars = templateVars(d, link);
  const subject = String(a.subject != null ? a.subject : fillTemplate(settings.subject, vars)).slice(0, 200);
  const body = ensureLinkInBody(a.body != null ? a.body : fillTemplate(settings.body, vars), link, d.kind);
  const mailto = buildMailto({ to, subject, body });
  if (mark === 'mark') await env.DB.prepare("UPDATE documents SET status='sent' WHERE id=? AND status='final'").bind(d.id).run();
  await audit(env, actor, ctx, 'document.email_draft', 'document', d.id, { summary: `opened email draft to ${to}`, to, subject, from_status: d.status });
  const after = await getDocument(env, actor, { id: d.id });
  return { mailto, to, subject, body, link, expires_at, document: after };
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const day = d => { if (!d) return ''; const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${+m}/${+dd}/${y}`; };

function assertNoCost(obj, path = '') {
  if (!obj || typeof obj !== 'object') return;
  for (const k of Object.keys(obj)) {
    if (COST_FIELDS.includes(k)) throw err('Internal cost fields cannot appear on a customer invoice', 500);
    const v = obj[k];
    if (v && typeof v === 'object') assertNoCost(v, path + k + '.');
  }
}

/** Load a customer-facing invoice by public token. Wrong, expired, voided, or revoked tokens throw 404. */
export async function getPublicInvoice(env, token) {
  const raw = String(token || '').trim().toLowerCase();
  if (!TOKEN_RE.test(raw)) throw err('Invoice not found', 404);
  const hash = await hashToken(raw);
  const row = await one(env, 'SELECT t.id, t.document_id, t.expires_at, t.revoked_at, d.status FROM invoice_view_tokens t JOIN documents d ON d.id=t.document_id WHERE t.token_hash=?', hash);
  if (!row) throw err('Invoice not found', 404);
  const now = new Date().toISOString();
  if (row.revoked_at || row.status === 'void' || row.expires_at <= now) throw err('Invoice not found', 404);
  const d = await one(env, `SELECT d.id, d.kind, d.number, d.wex_number, d.status, d.tax_rate, d.tax_exempt, d.discount_type, d.discount_value, d.pay_method,
      d.notes, d.issue_date, d.payment_terms, d.due_date, d.job_id,
      c.name customer, l.address, l.unit, l.city, l.state, l.zip, j.job_number job_no
    FROM documents d JOIN customers c ON c.id=d.customer_id
    LEFT JOIN jobs j ON j.id=d.job_id LEFT JOIN locations l ON l.id=j.location_id
    WHERE d.id=?`, row.document_id);
  if (!d || d.status === 'void' || !['invoice', 'estimate'].includes(d.kind)) throw err('Invoice not found', 404);
  if (d.kind === 'estimate' && !PROPOSAL_VIEWABLE.includes(d.status)) throw err('Invoice not found', 404);
  d.lines = await all(env, 'SELECT id, name, description, qty, unit_price, taxable FROM line_items WHERE document_id=? ORDER BY id', d.id);
  const { computeTotals } = await import('./invoice-math.js');
  const { getWorkflow } = await import('./core.js');
  const wf = await getWorkflow(env);
  const payRows = await all(env, 'SELECT amount, refunded_amount FROM payments WHERE document_id=?', d.id);
  const paid = payRows.reduce((s, p) => s + p.amount - (+p.refunded_amount || 0), 0);
  d.totals = computeTotals(d.lines, d, wf.card_surcharge_pct, paid);
  for (const l of d.lines) {
    stripCost(l);
    l.line_total = Math.round((+l.qty || 0) * (+l.unit_price || 0) * 100 + 1e-7) / 100;
  }
  stripCost(d);
  d.display_status = d.status;
  if (d.kind === 'estimate') {
    const sg = await one(env, 'SELECT signer_name name, signed_at, strokes FROM proposal_signatures WHERE document_id=?', d.id).catch(() => null);
    let strokes = []; try { strokes = sg ? JSON.parse(sg.strokes || '[]') : []; } catch { strokes = []; }
    d.signature = sg ? { name: sg.name, signed_at: sg.signed_at, strokes } : null;
    return publicShape(d, null);
  }
  let pay;
  try { pay = payHintFromInfo(await invoicePayInfo(env, { ...d, kind: 'invoice', totals: d.totals }), d); }
  catch { pay = { kind: 'office', message: BRAND_PAY_OFFICE }; }
  return publicShape(d, pay);
}


function strokesSvg(strokes, w = 300, h = 110) {
  const paths = (strokes || []).map(s => 'M' + s.map(p => `${(p[0] * w).toFixed(1)} ${(p[1] * h).toFixed(1)}`).join(' L')).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Customer signature"><path d="${paths}" fill="none" stroke="#111" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
const signedStamp = iso => { try { return new Date(iso).toLocaleString('en-US', { timeZone: 'America/Phoenix', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' (Arizona time)'; } catch { return String(iso || ''); } };

/** Signature block for the public proposal page: the signed record, or a sign form (canvas pad + typed name). */
function proposalSignBlock(inv) {
  if (inv.signature) {
    const s = inv.signature;
    return `<div class="sigbox"><b>Signed by customer</b><div class="sigimg">${s.strokes?.length ? strokesSvg(s.strokes) : ''}</div><div>${esc(s.name)}</div><div class="s">${esc(signedStamp(s.signed_at))}</div></div>`;
  }
  if (!inv.can_sign) return '';
  return `<div class="sigbox noprint" id="signbox"><b>Sign this proposal</b>
<p class="s">Draw your signature, type your full name, and agree to accept this proposal for ${money(inv.totals?.total)}.</p>
<canvas id="pad" width="600" height="220" style="width:100%;max-width:420px;height:150px;border:1px solid #999;border-radius:8px;background:#fff;touch-action:none"></canvas>
<div><button type="button" class="btn" id="padclear">Clear</button></div>
<p><label>Full name<br><input id="signer" autocomplete="name" maxlength="80" style="width:100%;max-width:420px;padding:8px;font-size:16px"></label></p>
<p><label><input type="checkbox" id="agree"> I agree to accept this proposal.</label></p>
<p><button type="button" class="btn paybtn" id="signgo" style="border:0">Sign proposal</button> <span id="signmsg" class="s"></span></p></div>
<script>(function(){var c=document.getElementById('pad');if(!c)return;var x=c.getContext('2d'),strokes=[],cur=null,w=c.width,h=c.height;
x.lineWidth=3;x.lineCap='round';x.lineJoin='round';x.strokeStyle='#111';
function pt(e){var r=c.getBoundingClientRect();return [Math.min(1,Math.max(0,(e.clientX-r.left)/r.width)),Math.min(1,Math.max(0,(e.clientY-r.top)/r.height))];}
function fill(){x.fillStyle='#fff';x.fillRect(0,0,w,h);}fill();
c.addEventListener('pointerdown',function(e){e.preventDefault();c.setPointerCapture(e.pointerId);cur=[pt(e)];strokes.push(cur);var p=cur[0];x.beginPath();x.moveTo(p[0]*w,p[1]*h);x.lineTo(p[0]*w+0.1,p[1]*h);x.stroke();});
c.addEventListener('pointermove',function(e){if(!cur)return;e.preventDefault();var p=pt(e),q=cur[cur.length-1];if(Math.abs(p[0]-q[0])+Math.abs(p[1]-q[1])<0.002)return;cur.push(p);x.beginPath();x.moveTo(q[0]*w,q[1]*h);x.lineTo(p[0]*w,p[1]*h);x.stroke();});
function up(){cur=null;}c.addEventListener('pointerup',up);c.addEventListener('pointercancel',up);
document.getElementById('padclear').onclick=function(){strokes=[];fill();};
document.getElementById('signgo').onclick=function(){var m=document.getElementById('signmsg');
if(!strokes.length){m.textContent='Draw your signature first.';return;}
var name=document.getElementById('signer').value.trim();if(name.length<2){m.textContent='Type your full name.';return;}
if(!document.getElementById('agree').checked){m.textContent='Check the box to agree.';return;}
var b=document.getElementById('signgo');b.disabled=true;m.textContent='Saving...';
fetch(location.pathname.replace(/\/+$/,'')+'/sign',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:name,agree:true,signature_png:c.toDataURL('image/png'),strokes:strokes})})
.then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});}).then(function(o){if(o.ok){location.reload();}else{b.disabled=false;m.textContent=(o.d&&o.d.error&&o.d.error.message)||'Could not sign. Try again.';}}).catch(function(){b.disabled=false;m.textContent='Network problem. Try again.';});};})();</script>`;
}

export function renderPublicInvoiceHtml(inv) {
  const t = inv.totals || {};
  const prop = inv.kind === 'estimate';
  const title = prop ? 'Proposal' : 'Invoice';
  const rows = (inv.lines || []).map(l => `<tr><td><b>${esc(l.name || l.description)}</b>${l.name && l.description && l.description !== l.name ? `<div class="s">${esc(l.description)}</div>` : ''}</td><td class="r">${esc(l.qty)}</td><td class="r">${money(l.unit_price)}</td><td class="r">${money(l.line_total)}</td></tr>`).join('');
  const addr = [inv.address, [inv.city, inv.state].filter(Boolean).join(', '), inv.zip].filter(Boolean).join(' ');
  const sigBox = prop ? proposalSignBlock(inv) : '';
  const payBox = prop ? '' : inv.pay?.kind === 'processor' && inv.pay.url
    ? `<div class="pay noprint"><a class="paybtn" href="${esc(inv.pay.url)}" rel="noopener">Pay ${money(inv.pay.amount)} by card${inv.pay.label ? ' with ' + esc(inv.pay.label) : ''}</a></div>`
    : `<div class="pay"><b>How to pay</b><p>${esc(inv.pay?.message || BRAND_PAY_OFFICE)}</p></div>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)} ${esc(inv.number)}</title>
<style>body{font:14px/1.45 system-ui,sans-serif;color:#111;max-width:780px;margin:0 auto;padding:20px}h1{margin:0 0 4px;font-size:24px}.s{font-size:12px;color:#555}.r{text-align:right}.sigbox{margin:22px 0;padding:14px;border:1px solid #bbb;border-radius:10px}.sigimg{margin:8px 0}table{width:100%;border-collapse:collapse;margin:14px 0}th,td{padding:7px 6px;border-bottom:1px solid #ddd;text-align:left;vertical-align:top}th{font-size:12px;text-transform:uppercase;color:#555}.tot td{border:0;padding:3px 6px}.tot .g td{font-weight:700;font-size:16px;border-top:2px solid #111}.meta{display:flex;flex-wrap:wrap;gap:6px 24px;margin:8px 0}.btn{display:inline-block;margin-bottom:12px;padding:8px 14px;border:1px solid #999;border-radius:6px;background:#fff;cursor:pointer;font:inherit}.pay{margin-top:22px;padding:14px 16px;background:#f6f7f8;border-radius:10px}.paybtn{display:block;text-align:center;background:#2563EB;color:#fff;text-decoration:none;border-radius:8px;padding:14px;font-weight:700}@media print{.noprint{display:none}body{padding:0}}</style></head><body>
<button class="btn noprint" onclick="window.print()">Print / Save as PDF</button>
<h1>${esc(title)} ${esc(inv.number)}</h1>${inv.wex_number ? `<div class="s">WEX ${esc(inv.wex_number)}</div>` : ''}
<div class="meta"><div><b>${esc(BRAND.companyName)}</b>${BRAND.contactLine ? `<br>${esc(BRAND.contactLine)}` : ''}</div><div><b>Bill to</b><br>${esc(inv.customer)}${addr ? `<br>${esc(addr)}` : ''}</div>
<div>${inv.issue_date ? `Issued ${esc(day(inv.issue_date))}<br>` : ''}${!prop && inv.payment_terms ? `Terms ${esc(inv.payment_terms)}<br>` : ''}${!prop && inv.due_date ? `<b>Due ${esc(day(inv.due_date))}</b><br>` : ''}${inv.job_no ? `Job ${esc(inv.job_no)}` : ''}</div></div>
<table><tr><th>Item</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr>${rows}</table>
<table class="tot" style="width:260px;margin-left:auto"><tr><td>Subtotal</td><td class="r">${money(t.subtotal)}</td></tr>${t.discount ? `<tr><td>Discount</td><td class="r">-${money(t.discount)}</td></tr>` : ''}${t.tax_exempt ? `<tr><td>Tax exempt</td><td class="r">${money(0)}</td></tr>` : t.tax ? `<tr><td>Tax (${esc(t.tax_rate)}%)</td><td class="r">${money(t.tax)}</td></tr>` : ''}${t.card_surcharge ? `<tr><td>Card fee</td><td class="r">${money(t.card_surcharge)}</td></tr>` : ''}
<tr class="g"><td>Total</td><td class="r">${money(t.total)}</td></tr>${t.paid ? `<tr><td>Paid</td><td class="r">-${money(t.paid)}</td></tr><tr><td><b>Balance due</b></td><td class="r"><b>${money(t.balance)}</b></td></tr>` : ''}</table>
${inv.notes ? `<p>${esc(inv.notes)}</p>` : ''}
${sigBox}${payBox}
</body></html>`;
  for (const k of COST_FIELDS) {
    if (new RegExp(`(?:^|[^a-z])${k}(?:[^a-z]|$)`, 'i').test(html) && k !== 'cost') {
      // 'cost' is a substring of nothing we want; receipt_cost etc. must never appear as field names.
    }
  }
  // Hard fail if a cost field name appears as a word in the HTML (e.g. data attributes).
  const leak = COST_FIELDS.filter(k => k !== 'cost' && html.includes(k));
  if (leak.length) throw err('Internal cost fields cannot appear on a customer invoice', 500);
  return html;
}

export function notFoundPage() {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Invoice not found</title>
<style>body{font:16px/1.45 system-ui,sans-serif;max-width:480px;margin:48px auto;padding:0 16px;color:#111}a{color:#2563EB}</style></head><body>
<h1>Invoice not found</h1><p>This link is invalid, expired, or no longer active. Please contact ${esc(BRAND_CONTACT_OFFICE)} if you need a copy of your invoice.</p>
</body></html>`, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' } });
}

function payHintFromInfo(info, d) {
  let pay = { kind: 'office', message: BRAND_PAY_OFFICE };
  if (info && info.can_link) {
    const sess = (info.sessions || []).find(s => s.status === 'open' && s.url);
    if (sess?.url) pay = { kind: 'processor', url: sess.url, label: info.label, amount: d.totals.balance };
    else pay = { kind: 'processor_unlinked', message: 'Card payment is available. Contact the office for a payment link, or pay by phone or at the office.' + (BRAND.phone ? ': ' + BRAND.phone : '.'), label: info.label };
  }
  return pay;
}

function publicShape(d, pay) {
  const out = { number: d.number, kind: d.kind, status: d.status, wex_number: d.wex_number, customer: d.customer,
    address: d.address, unit: d.unit, city: d.city, state: d.state, zip: d.zip,
    issue_date: d.issue_date, payment_terms: d.payment_terms, due_date: d.due_date, job_no: d.job_no, notes: d.notes,
    lines: (d.lines || []).map(l => ({ name: l.name, description: l.description, qty: l.qty, unit_price: l.unit_price, line_total: l.line_total })),
    totals: d.totals, pay };
  if (d.kind === 'estimate') {
    out.pay = null;
    out.signature = d.signature ? { name: d.signature.name, signed_at: d.signature.signed_at, strokes: d.signature.strokes || [] } : null;   // never ip / user agent / png
    out.can_sign = !d.signature && ['final', 'sent'].includes(d.status);
  }
  assertNoCost(out);
  return out;
}

/** Office-only customer PDF (same content as the public page). */
export async function officeInvoicePdf(env, actor, a) {
  officeOnly(actor);
  const d = await getDocument(env, actor, { id: a.id });
  const noun = d.kind === 'estimate' ? 'proposal' : 'invoice';
  if (d.status === 'void') throw err(`This ${noun} is void`, 409);
  if (d.status === 'draft' || d.status === 'pending_approval') throw err(`Finalize the ${noun} before downloading a customer PDF`, 409);
  let pay;
  if (d.kind === 'estimate') pay = null;
  else {
    try { pay = payHintFromInfo(await invoicePayInfo(env, d), d); }
    catch { pay = { kind: 'office', message: BRAND_PAY_OFFICE }; }
  }
  const inv = publicShape(d, pay);
  const bytes = renderInvoicePdf(inv);
  return { __raw: { body: bytes, contentType: 'application/pdf', filename: invoicePdfFilename(d.number, d.kind) } };
}

export function publicInvoicePdf(inv) {
  const bytes = renderInvoicePdf(inv);
  return { bytes, filename: invoicePdfFilename(inv.number, inv.kind) };
}
