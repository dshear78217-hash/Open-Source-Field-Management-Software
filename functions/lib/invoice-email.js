import { BRAND, BRAND_PAY_OFFICE, BRAND_CONTACT_OFFICE } from '../../public/brand.js';
// Invoice email drafts (mailto: only — the app never sends mail) and public view/pay links.
// Tokens are unguessable (24 random bytes, 48 hex). Only the SHA-256 hash is stored.
// The public page is built from a cost-free document: never cost, markup, receipt, vendor, or margin.
import { must, err, one, all, getDocument, audit, stripCost, COST_FIELDS } from './core.js';
import { invoicePayInfo } from './payments/index.js';
import { renderInvoicePdf, invoicePdfFilename } from './invoice-pdf.js';
import { customerVisibleFiles } from './files.js';

export const VIEW_DAYS = 60;
export const TOKEN_RE = /^[0-9a-f]{48}$/;
const DRAFT_ONLY = 'Assistants/agents can only create and edit invoice drafts and Save Progress. Present, send, pay, record and finalize belong to the office';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SETTING_KEY = 'invoice_email';

export const DEFAULT_EMAIL_SETTINGS = {
  from_name: BRAND.companyName,
  reply_to: BRAND.email || '',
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
  return { ...DEFAULT_EMAIL_SETTINGS, ...saved, email_status: getEmailConnectionStatus(env) };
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

/** Agents with read or invoice scope may preview (read-only); office rules unchanged. */
function previewAllowed(actor) {
  if (actor.type === 'agent') {
    if (!(actor.scopes || []).some(x => x === 'read' || x === 'invoice')) throw err('This API key needs the "read" or "invoice" scope', 403);
    return;
  }
  officeOnly(actor);
}
async function savedEmailSettings(env) {
  const row = await one(env, 'SELECT value FROM settings WHERE key=?', SETTING_KEY);
  let saved = {};
  try { saved = row?.value ? JSON.parse(row.value) : {}; } catch { saved = {}; }
  return { ...DEFAULT_EMAIL_SETTINGS, ...saved, email_status: getEmailConnectionStatus(env) };
}

/** Agent read-only email preview: never mints a view token, never changes the document. Works on drafts too. */
async function agentEmailPreview(env, actor, a) {
  const d = await getDocument(env, actor, { id: a.id });
  const settings = d.kind === 'estimate' ? { ...(await savedEmailSettings(env)), ...DEFAULT_PROPOSAL_EMAIL } : await savedEmailSettings(env);
  let origin = a.origin;
  if (!/^https?:\/\/[^\s"'<>]+$/.test(String(origin || ''))) origin = '';
  const placeholder = String(origin).replace(/\/$/, '') + '/invoice/<link created by the office when the invoice is presented or sent>';
  const vars = templateVars(d, placeholder);
  const subject = fillTemplate(settings.subject, vars).slice(0, 200);
  const text = fillTemplate(settings.body, vars);
  const html = renderInvoiceEmailHtml(d, { subject, body: text, link: null, attachments: await customerVisibleFiles(env, d.id).catch(() => []) });
  return {
    kind: d.kind, status: d.status, read_only: true,
    to: (d.customer_email || '').trim(),
    subject, body: text, text, html,
    link: null, expires_at: null,
    link_note: 'Read-only preview: no public view link is created. The office creates the real link when it presents or sends the invoice.',
    from_name: settings.from_name, reply_to: settings.reply_to,
    number: d.number, customer: d.customer,
    email_status: getEmailConnectionStatus(env)
  };
}

export async function emailPreview(env, actor, a, ctx) {
  if (actor.type === 'agent') { previewAllowed(actor); return agentEmailPreview(env, actor, a); }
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
    customer: d.customer,
    email_status: getEmailConnectionStatus(env)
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

export function getEmailConnectionStatus(env) {
  const from = (env?.GMAIL_FROM || BRAND.email || '').trim();
  if (env?.GMAIL_CLIENT_ID && env?.GMAIL_CLIENT_SECRET && env?.GMAIL_REFRESH_TOKEN) {
    return { configured: true, provider: 'gmail_api', from };
  }
  if (env?.GMAIL_WEBHOOK_URL) {
    return { configured: true, provider: 'gmail_apps_script', from };
  }
  return { configured: false, provider: 'mailto_fallback', from };
}

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}


/** Email block listing opted-in attachments, linked through the public token-scoped URL (absolute). */
function emailAttachmentsHtml(list, link) {
  if (!list || !list.length || !link) return '';
  const rows = list.map(f => {
    const href = esc(String(link).replace(/\/$/, '') + '/files/' + f.id);
    const img = /^image\//.test(f.content_type || '') && !/heic|heif/i.test(f.content_type || '');
    const name = esc(f.filename || 'file');
    return '<tr><td style="padding:8px 0;border-bottom:1px solid #eeeeee">' + (img ? '<a href="' + href + '" target="_blank" style="text-decoration:none"><img src="' + href + '" alt="' + name + '" width="140" style="display:block;max-width:140px;height:auto;border:1px solid #d4d4d8;border-radius:6px;margin-bottom:4px"></a>' : '') + '<a href="' + href + '" target="_blank" style="color:#111111;font-weight:700;font-size:13px">' + (/pdf/.test(f.content_type || '') ? 'PDF: ' : img ? '' : 'File: ') + name + '</a>' + (f.note ? '<div style="font-size:12px;color:#666666">' + esc(f.note) + '</div>' : '') + '</td></tr>';
  }).join('');
  return '<div style="margin:0 0 22px;padding:12px 16px;border:1px solid #e5e5e5;border-radius:8px;background:#fafafa"><div style="font-size:14px;font-weight:800;color:#111111;border-bottom:3px solid #FFC300;padding-bottom:6px;margin-bottom:4px">Attached photos &amp; receipts</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0">' + rows + '</table><div style="font-size:12px;color:#666666;margin-top:6px">Tap a photo or file to open it. These are also shown on your invoice page.</div></div>';
}

export function renderInvoiceEmailHtml(doc, { subject, body, link, attachments }) {
  const prop = doc.kind === 'estimate';
  const title = prop ? 'Proposal' : 'Invoice';
  const t = doc.totals || {};
  const bodyHtml = esc(body || '').replace(/\r?\n/g, '<br>');
  const ctaLabel = prop ? 'View &amp; Sign Proposal' : 'View Invoice';
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#111111">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #e4e4e7">
        <tr>
          <td style="background:#111111;padding:22px 26px;border-bottom:5px solid #FFC300">
            <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="vertical-align:middle;padding-right:14px"><img src="${esc((/^https?:\/\/[^/]+/i.exec(String(link || '')) || [''])[0] + '/' + (BRAND.icon || BRAND.logo || 'favicon.svg'))}" width="56" height="56" alt="${esc(BRAND.companyName)} logo" style="display:block;width:56px;height:56px;border:0;border-radius:10px"></td><td style="vertical-align:middle"><div style="font-size:22px;font-weight:800;color:#FFC300;letter-spacing:.02em">${esc(BRAND.companyName)}</div>
            <div style="font-size:12px;color:#e5e5e5;margin-top:4px">${esc(BRAND.contactLine || '')}</div></td></tr></table>
          </td>
        </tr>
        <tr>
          <td style="padding:24px 26px">
            <div style="display:inline-block;background:#FFF9E0;color:#111111;border:1px solid #FFC300;border-radius:6px;padding:4px 10px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;margin-bottom:14px">${esc(title)} ${esc(doc.number)}</div></td></tr></table>
            <div style="font-size:15px;line-height:1.55;color:#111111;margin-bottom:20px">${bodyHtml}</div>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fafafa;border:1px solid #e5e5e5;border-radius:8px;margin-bottom:22px">
              <tr>
                <td style="padding:14px 16px;font-size:13px;color:#555555">${esc(title)} #</td>
                <td align="right" style="padding:14px 16px;font-size:14px;font-weight:700;color:#111111">${esc(doc.number)}</td>
              </tr>
              ${doc.invoice_name ? `<tr><td style="padding:6px 16px;font-size:13px;color:#555555">Name</td><td align="right" style="padding:6px 16px;font-size:14px;color:#111111">${esc(doc.invoice_name)}</td></tr>` : ''}
              ${doc.customer_po ? `<tr><td style="padding:6px 16px;font-size:13px;color:#555555">PO #</td><td align="right" style="padding:6px 16px;font-size:14px;color:#111111">${esc(doc.customer_po)}</td></tr>` : ''}
              ${doc.issue_date ? `<tr><td style="padding:6px 16px;font-size:13px;color:#555555">Issued</td><td align="right" style="padding:6px 16px;font-size:14px;color:#111111">${esc(day(doc.issue_date))}</td></tr>` : ''}
              ${!prop && doc.due_date ? `<tr><td style="padding:6px 16px;font-size:13px;color:#555555">Due Date</td><td align="right" style="padding:6px 16px;font-size:14px;font-weight:700;color:#111111">${esc(day(doc.due_date))}</td></tr>` : ''}
              <tr>
                <td style="padding:12px 16px;background:#111111;color:#FFC300;font-size:15px;font-weight:800">${t.paid ? 'Balance Due' : 'Total'}</td>
                <td align="right" style="padding:12px 16px;background:#111111;color:#FFC300;font-size:18px;font-weight:800">${money(t.paid ? t.balance : t.total)}</td>
              </tr>
            </table>
            ${emailAttachmentsHtml(attachments, link)}
            ${link ? `<div style="text-align:center;margin:22px 0"><a href="${esc(link)}" style="display:inline-block;background:#FFC300;color:#111111;text-decoration:none;font-weight:800;font-size:15px;padding:13px 28px;border-radius:8px;border:2px solid #111111">${ctaLabel}</a></div>` : ''}
            <div style="font-size:12px;color:#666666;margin-top:16px">Questions? Reply to this email or call ${esc(BRAND.phone || '')}.</div>
          </td>
        </tr>
        <tr>
          <td style="background:#111111;color:#d4d4d8;padding:14px 26px;font-size:12px;text-align:center">
            ${esc(BRAND.invoiceFooter || BRAND.companyName)}
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

async function sendViaGmailApi(env, { to, fromName, fromEmail, replyTo, subject, text, html, pdfBytes, pdfFilename }) {
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GMAIL_CLIENT_ID,
      client_secret: env.GMAIL_CLIENT_SECRET,
      refresh_token: env.GMAIL_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    throw err('Gmail OAuth refresh failed: ' + (tokenData.error_description || tokenData.error || tokenRes.status), 502);
  }
  const mixB = 'mix_' + newViewToken().slice(0, 16);
  const altB = 'alt_' + newViewToken().slice(0, 16);
  const safeFrom = `"${String(fromName || BRAND.companyName).replace(/"/g, '')}" <${fromEmail}>`;
  const lines = [
    `From: ${safeFrom}`,
    `To: ${to}`,
    replyTo ? `Reply-To: ${replyTo}` : null,
    `Subject: ${subject.replace(/[\r\n]+/g, ' ')}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixB}"`,
    '',
    `--${mixB}`,
    `Content-Type: multipart/alternative; boundary="${altB}"`,
    '',
    `--${altB}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    bytesToBase64(new TextEncoder().encode(text)),
    '',
    `--${altB}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    bytesToBase64(new TextEncoder().encode(html)),
    '',
    `--${altB}--`,
  ].filter(v => v !== null);
  if (pdfBytes && pdfFilename) {
    lines.push(
      '',
      `--${mixB}`,
      `Content-Type: application/pdf; name="${pdfFilename}"`,
      `Content-Disposition: attachment; filename="${pdfFilename}"`,
      'Content-Transfer-Encoding: base64',
      '',
      bytesToBase64(pdfBytes)
    );
  }
  lines.push('', `--${mixB}--`);
  const raw = toBase64Url(lines.join('\r\n'));
  const sendRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + tokenData.access_token, 'content-type': 'application/json' },
    body: JSON.stringify({ raw }),
  });
  const sendData = await sendRes.json().catch(() => ({}));
  if (!sendRes.ok) {
    throw err('Gmail send failed: ' + (sendData.error?.message || sendRes.status), 502);
  }
  return { message_id: sendData.id || null };
}

async function sendViaAppsScript(env, { to, fromName, replyTo, subject, text, html, pdfBytes, pdfFilename }) {
  const payload = {
    secret: env.GMAIL_WEBHOOK_SECRET || '',
    to,
    fromName: fromName || BRAND.companyName,
    replyTo: replyTo || BRAND.email || '',
    subject,
    text,
    html,
    pdfBase64: pdfBytes ? bytesToBase64(pdfBytes) : null,
    pdfFilename: pdfFilename || null,
  };
  const res = await fetch(env.GMAIL_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw err('Gmail webhook send failed: ' + (data.error || res.status), 502);
  }
  return { message_id: data.message_id || null };
}

export async function sendInvoiceEmail(env, actor, a, ctx) {
  officeOnly(actor);
  const status = getEmailConnectionStatus(env);
  if (!status.configured) {
    throw err('Direct email from ' + status.from + ' is not connected yet. Configure GMAIL_WEBHOOK_URL (or GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET / GMAIL_REFRESH_TOKEN) in Cloudflare Pages secrets.', 503);
  }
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
  const text = ensureLinkInBody(a.body != null ? a.body : fillTemplate(settings.body, vars), link, d.kind);
  const html = renderInvoiceEmailHtml(d, { subject, body: text, link, attachments: await customerVisibleFiles(env, d.id).catch(() => []) });

  // Build customer-facing cost-free PDF attachment
  let pdfBytes = null, pdfFilename = null;
  try {
    const pay = d.kind === 'estimate' ? null : { kind: 'office', message: BRAND_PAY_OFFICE };
    const inv = publicShape(d, pay);
    pdfBytes = renderInvoicePdf(inv);
    pdfFilename = invoicePdfFilename(d.number, d.kind);
  } catch { /* send without PDF if rendering fails */ }

  const mailArgs = {
    to,
    fromName: settings.from_name || BRAND.companyName,
    fromEmail: status.from,
    replyTo: settings.reply_to || status.from,
    subject,
    text,
    html,
    pdfBytes,
    pdfFilename,
  };
  const sent = status.provider === 'gmail_api'
    ? await sendViaGmailApi(env, mailArgs)
    : await sendViaAppsScript(env, mailArgs);

  if (mark === 'mark') await env.DB.prepare("UPDATE documents SET status='sent' WHERE id=? AND status='final'").bind(d.id).run();
  await audit(env, actor, ctx, 'document.email_sent', 'document', d.id, {
    summary: `sent email from ${status.from} to ${to}`, to, from: status.from, via: status.provider, subject, from_status: d.status, message_id: sent.message_id,
  });
  const after = await getDocument(env, actor, { id: d.id });
  return { ok: true, sent: true, via: status.provider, from: status.from, to, subject, link, expires_at, message_id: sent.message_id, document: after };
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
/** Document id for a public view token, with the same validity rules as the public invoice page; null if invalid. */
export async function resolvePublicDocumentId(env, token) {
  const raw = String(token || '').trim().toLowerCase();
  if (!TOKEN_RE.test(raw)) return null;
  const hash = await hashToken(raw);
  const row = await one(env, 'SELECT t.document_id, t.expires_at, t.revoked_at, d.status, d.kind FROM invoice_view_tokens t JOIN documents d ON d.id=t.document_id WHERE t.token_hash=?', hash);
  if (!row) return null;
  const now = new Date().toISOString();
  if (row.revoked_at || row.status === 'void' || row.expires_at <= now) return null;
  if (!['invoice', 'estimate'].includes(row.kind)) return null;
  if (row.kind === 'estimate' && !PROPOSAL_VIEWABLE.includes(row.status)) return null;
  return row.document_id;
}

export async function getPublicInvoice(env, token) {
  const raw = String(token || '').trim().toLowerCase();
  if (!TOKEN_RE.test(raw)) throw err('Invoice not found', 404);
  const hash = await hashToken(raw);
  const row = await one(env, 'SELECT t.id, t.document_id, t.expires_at, t.revoked_at, d.status FROM invoice_view_tokens t JOIN documents d ON d.id=t.document_id WHERE t.token_hash=?', hash);
  if (!row) throw err('Invoice not found', 404);
  const now = new Date().toISOString();
  if (row.revoked_at || row.status === 'void' || row.expires_at <= now) throw err('Invoice not found', 404);
  const d = await one(env, `SELECT d.id, d.kind, d.number, d.wex_number, d.status, d.tax_rate,d.tax_exempt,d.card_surcharge_pct_snapshot, d.discount_type, d.discount_value, d.pay_method,
      d.notes, d.issue_date, d.payment_terms, d.due_date, d.job_id, d.invoice_name, d.customer_po,
      c.name customer, l.address, l.unit, l.city, l.state, l.zip, j.job_number job_no
    FROM documents d JOIN customers c ON c.id=d.customer_id
    LEFT JOIN jobs j ON j.id=d.job_id LEFT JOIN locations l ON l.id=j.location_id
    WHERE d.id=?`, row.document_id);
  if (!d || d.status === 'void' || !['invoice', 'estimate'].includes(d.kind)) throw err('Invoice not found', 404);
  if (d.kind === 'estimate' && !PROPOSAL_VIEWABLE.includes(d.status)) throw err('Invoice not found', 404);
  d.lines = await all(env, 'SELECT id, name, description, qty, unit_price, taxable FROM line_items WHERE document_id=? ORDER BY id', d.id);
  d.attachments = (await customerVisibleFiles(env, d.id).catch(() => [])).map(f => ({ ...f, href: raw + '/files/' + f.id }));   // relative to /invoice/ so it works under /fsm/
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


const kb = n => n ? (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB') : '';
/** "Attached photos & receipts": only files opted in (customer_visible = 1) and linked to this document. */
function attachmentsHtml(list) {
  if (!list || !list.length) return '';
  const items = list.map(f => {
    const img = /^image\//.test(f.content_type || '') && !/heic|heif/i.test(f.content_type || '');
    const name = esc(f.filename || 'file');
    return img
      ? '<figure class="att"><a href="' + esc(f.href) + '" target="_blank" rel="noopener"><img loading="lazy" src="' + esc(f.href) + '" alt="' + name + '"></a><figcaption>' + name + (f.note ? ' <span class="s">' + esc(f.note) + '</span>' : '') + '</figcaption></figure>'
      : '<div class="att file"><a class="attbtn" href="' + esc(f.href) + '" target="_blank" rel="noopener">' + (/pdf/.test(f.content_type || '') ? 'PDF' : 'File') + ': ' + name + '</a>' + (f.size ? ' <span class="s">' + kb(f.size) + '</span>' : '') + (f.note ? '<div class="s">' + esc(f.note) + '</div>' : '') + '</div>';
  }).join('');
  return '<section class="atts"><h2>Attached photos &amp; receipts</h2><div class="attgrid">' + items + '</div></section>';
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
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)} ${esc(inv.number)} — ${esc(BRAND.companyName)}</title>
<style>
  body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#111;max-width:780px;margin:0 auto;padding:24px;background:#fff}
  .hdr{background:#111;color:#fff;padding:20px 24px;border-radius:10px;border-bottom:5px solid #FFC300;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:20px}
  .hdr-brand{font-size:22px;font-weight:800;letter-spacing:.02em;color:#FFC300}
  .hdr-sub{font-size:12px;color:#e5e5e5;margin-top:3px}
  .hdr-doc{text-align:right}
  .hdr-doc .k{font-size:11px;text-transform:uppercase;letter-spacing:.12em;color:#FFC300;font-weight:700}
  .hdr-doc .n{font-size:22px;font-weight:800;color:#fff}
  .s{font-size:12px;color:#555}.r{text-align:right}
  .sigbox{margin:22px 0;padding:16px;border:1px solid #d4d4d8;border-left:4px solid #FFC300;border-radius:10px;background:#fafafa}.sigimg{margin:8px 0}
  table{width:100%;border-collapse:collapse;margin:16px 0}
  th,td{padding:9px 8px;border-bottom:1px solid #e5e5e5;text-align:left;vertical-align:top}
  th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#111;background:#FFF9E0;border-bottom:2px solid #FFC300}
  .tot td{border:0;padding:4px 8px}
  .tot .g td{font-weight:800;font-size:17px;background:#111;color:#FFC300;padding:9px 10px}
  .meta{display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px 24px;margin:12px 0 18px;padding:14px 16px;background:#fafafa;border:1px solid #e5e5e5;border-radius:8px}
  .btn{display:inline-block;margin-bottom:14px;padding:8px 16px;border:0;border-radius:7px;background:#111;color:#FFC300;font-weight:700;cursor:pointer;font-size:14px}
  .pay{margin-top:22px;padding:14px 16px;background:#FFF9E0;border:1px solid #FFC300;border-radius:10px}
  .paybtn{display:block;text-align:center;background:#FFC300;color:#111;text-decoration:none;border-radius:8px;padding:14px;font-weight:800;border:2px solid #111}
  .atts{margin-top:22px;padding:14px 16px;border:1px solid #e5e5e5;border-radius:10px;background:#fafafa}.atts h2{font-size:15px;margin:0 0 10px;padding-bottom:6px;border-bottom:3px solid #FFC300}
  .attgrid{display:flex;flex-wrap:wrap;gap:12px}.att{margin:0;width:170px}.att img{width:170px;height:170px;object-fit:cover;border-radius:8px;border:1px solid #d4d4d8;display:block}.att figcaption{font-size:12px;margin-top:4px;word-break:break-all}.att.file{width:auto}
  .attbtn{display:inline-block;padding:8px 12px;border:2px solid #111;border-radius:7px;background:#FFC300;color:#111;text-decoration:none;font-weight:700}
  .ftr{margin-top:28px;padding-top:12px;border-top:2px solid #FFC300;font-size:12px;color:#555;text-align:center}
  @media print{.noprint{display:none}body{padding:0}.hdr,.tot .g td,th{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body>
<button class="btn noprint" onclick="window.print()">Print / Save as PDF</button>
<div class="hdr">
  <div>
    <div style="display:flex;align-items:center;gap:12px"><img src="../${esc(BRAND.icon || BRAND.logo || 'favicon.svg')}" width="52" height="52" alt="${esc(BRAND.companyName)} logo" style="width:52px;height:52px;border-radius:10px;display:block"><div>
    <div class="hdr-brand">${esc(BRAND.companyName)}</div>
    <div class="hdr-sub">${esc(BRAND.contactLine || '')}</div></div></div>
  </div>
  <div class="hdr-doc">
    <div class="k">${esc(title)}</div>
    <div class="n">${esc(inv.number)}</div>
    ${inv.invoice_name ? `<div class="s">${esc(inv.invoice_name)}</div>` : ''}
  </div>
</div>
<div class="meta">
  <div><b>Bill to</b><br>${esc(inv.customer)}${addr ? `<br>${esc(addr)}` : ''}</div>
  <div>${inv.invoice_name ? `Name: <b>${esc(inv.invoice_name)}</b><br>` : ''}${inv.customer_po ? `PO: <b>${esc(inv.customer_po)}</b><br>` : ''}${inv.issue_date ? `Issued: <b>${esc(day(inv.issue_date))}</b><br>` : ''}${!prop && inv.payment_terms ? `Terms: ${esc(inv.payment_terms)}<br>` : ''}${!prop && inv.due_date ? `Due: <b>${esc(day(inv.due_date))}</b><br>` : ''}${inv.job_no ? `Job: ${esc(inv.job_no)}` : ''}</div>
</div>
<table><tr><th>Item</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr>${rows}</table>
<table class="tot" style="width:280px;margin-left:auto"><tr><td>Subtotal</td><td class="r">${money(t.subtotal)}</td></tr>${t.discount ? `<tr><td>Discount</td><td class="r">-${money(t.discount)}</td></tr>` : ''}${t.tax_exempt ? `<tr><td>Tax exempt</td><td class="r">${money(0)}</td></tr>` : t.tax ? `<tr><td>Tax (${esc(t.tax_rate)}%)</td><td class="r">${money(t.tax)}</td></tr>` : ''}${t.card_surcharge ? `<tr><td>Card fee</td><td class="r">${money(t.card_surcharge)}</td></tr>` : ''}
<tr class="g"><td>Total</td><td class="r">${money(t.total)}</td></tr>${t.paid ? `<tr><td>Paid</td><td class="r">-${money(t.paid)}</td></tr><tr><td><b>Balance due</b></td><td class="r"><b>${money(t.balance)}</b></td></tr>` : ''}</table>
${inv.notes ? `<p style="margin-top:16px;padding:12px;background:#fafafa;border-left:4px solid #FFC300">${esc(inv.notes)}</p>` : ''}
${attachmentsHtml(inv.attachments)}
${sigBox}${payBox}
<div class="ftr">${esc(BRAND.invoiceFooter || 'Thank you for choosing ' + BRAND.companyName)}</div>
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
    invoice_name: d.invoice_name || null, customer_po: d.customer_po || null,
    lines: (d.lines || []).map(l => ({ name: l.name, description: l.description, qty: l.qty, unit_price: l.unit_price, line_total: l.line_total })),
    totals: d.totals, pay, attachments: d.attachments || [] };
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
  previewAllowed(actor);
  const d = await getDocument(env, actor, { id: a.id });
  const noun = d.kind === 'estimate' ? 'proposal' : 'invoice';
  if (d.status === 'void') throw err(`This ${noun} is void`, 409);
  // Agents may read a draft's customer PDF (read-only); the office still finalizes before downloading.
  if (actor.type !== 'agent' && (d.status === 'draft' || d.status === 'pending_approval')) throw err(`Finalize the ${noun} before downloading a customer PDF`, 409);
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
