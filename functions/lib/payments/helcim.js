// Helcim: HelcimPay.js checkout session (Helcim-hosted iframe modal; card fields never touch this site). Docs:
// https://devdocs.helcim.com/docs/initialize-helcimpayjs (POST https://api.helcim.com/v2/helcim-pay/initialize, header api-token, tokens last 60 min),
// https://devdocs.helcim.com/docs/render-helcimpayjs (https://secure.helcim.app/helcim-pay/services/start.js, appendHelcimPayIframe, message
// eventName helcim-pay-js-{checkoutToken}), https://devdocs.helcim.com/docs/available-payment-types-and-methods-through-helcimpayjs (digitalWallet
// {"google-pay":1}; Google Pay is the only wallet listed), webhooks https://devdocs.helcim.com/docs/webhooks (webhook-id / webhook-timestamp /
// webhook-signature "v1,<base64 HMAC-SHA256(base64-decoded verifierToken, id.timestamp.body)>"; body {id, type:"cardTransaction"}),
// card transactions GET /v2/card-transactions/{id}, refunds https://devdocs.helcim.com/reference/refund (POST /v2/payment/refund, idempotency-key).
// Helcim has no separate sandbox URL: Test mode means a Helcim developer test account's API token.
import { hmac, safeEqual, call, has, perr, redact, b64ToBytes } from './util.js';
export const id = 'helcim';
export const label = 'Helcim';
export const SECRETS = ['HELCIM_API_TOKEN', 'HELCIM_WEBHOOK_VERIFIER_TOKEN'];
export const PUBLIC_SETTINGS = [];
export const OAUTH = false;
export const REFUNDS = 'api';
export const WALLETS = {
  apple_pay: { support: 'confirm', note: 'HelcimPay.js docs list Google Pay only. Left off.' },
  google_pay: { support: 'yes', note: 'HelcimPay.js digitalWallet {"google-pay": 1}.' },
  paypal: { support: 'no', note: 'Not offered.' }, venmo: { support: 'no', note: 'Not offered.' }, cash_app_pay: { support: 'no', note: 'Not offered.' }, square_pay: { support: 'no', note: 'Square-only wallet.' },
};
export const LAZY = true;
export const SCRIPT = 'https://secure.helcim.app/helcim-pay/services/start.js';
const BASE = 'https://api.helcim.com/v2';
export function configured(env) { return SECRETS.every(n => has(env, n)); }
const hdr = (env, idem) => ({ 'api-token': env.HELCIM_API_TOKEN, accept: 'application/json', 'content-type': 'application/json', ...(idem ? { 'idempotency-key': idem } : {}) });
export async function test(env) {
  return { ok: configured(env), detail: 'Helcim has no documented no-charge test call for HelcimPay.js here. Secrets are set; open a Test-mode payment link (developer test account) to check it end to end.' };
}
export async function createCheckout(env, cfg, ctx) {
  const r = await call('Helcim', BASE + '/helcim-pay/initialize', { method: 'POST', headers: hdr(env), body: JSON.stringify({ paymentType: 'purchase', amount: +(+ctx.amount).toFixed(2), currency: 'USD', paymentMethod: 'cc', digitalWallet: { 'google-pay': cfg.wallets.google_pay ? 1 : 0 } }) });
  return { iframe: { script: SCRIPT, checkoutToken: r.checkoutToken }, session_id: r.checkoutToken, expires_at: new Date(Date.now() + 60 * 60e3).toISOString() };
}
export async function getTransaction(env, txId) {
  return call('Helcim', BASE + '/card-transactions/' + encodeURIComponent(txId), { headers: hdr(env) });
}
export function txEvent(t, event_id) {
  const ok = String(t.status || '').toUpperCase() === 'APPROVED', type = String(t.type || '').toLowerCase();
  if (type === 'refund') return { provider: id, event_id: 'refund:' + t.transactionId, type: ok ? 'refund_succeeded' : 'refund_failed', refund_id: String(t.transactionId), provider_payment_id: t.originalTransactionId ? String(t.originalTransactionId) : null, amount: +t.amount || 0, currency: (t.currency || 'usd').toLowerCase(), status_detail: `refund ${t.status}` };
  return { provider: id, event_id: event_id || 'tx:' + t.transactionId, type: ok ? 'payment_succeeded' : 'payment_failed', provider_payment_id: String(t.transactionId), amount: +t.amount || 0, currency: (t.currency || 'usd').toLowerCase(), wallet: 'card', status_detail: redact(`${type} ${t.status} ${t.cardType || ''}`) };
}
export async function refund(env, cfg, ctx) {
  const r = await call('Helcim', BASE + '/payment/refund', { method: 'POST', headers: hdr(env, ctx.idem.slice(0, 36).padEnd(25, '0')), body: JSON.stringify({ originalTransactionId: +ctx.provider_payment_id || ctx.provider_payment_id, amount: +(+ctx.amount).toFixed(2), ipAddress: ctx.ip || '0.0.0.0' }) });
  return { refund_id: String(r.transactionId || ''), status: String(r.status || '').toUpperCase() === 'APPROVED' ? 'succeeded' : 'failed', amount: +r.amount || ctx.amount };
}
export async function verifyWebhook(env, request, raw) {
  const wid = request.headers.get('webhook-id'), ts = request.headers.get('webhook-timestamp'), sig = request.headers.get('webhook-signature') || '';
  if (!wid || !ts || !sig || !env.HELCIM_WEBHOOK_VERIFIER_TOKEN) throw perr('bad signature', 400);
  if (Math.abs(Date.now() / 1000 - +ts) > 300) throw perr('stale signature', 400);
  const want = await hmac('SHA-256', b64ToBytes(env.HELCIM_WEBHOOK_VERIFIER_TOKEN), `${wid}.${ts}.${raw}`, 'base64');
  const given = sig.split(' ').filter(x => x.startsWith('v1,')).map(x => x.slice(3));
  if (!given.some(g => safeEqual(g, want))) throw perr('bad signature', 401);
}
export function parseEvent(raw, headers) {
  const e = JSON.parse(raw);
  if (e.type !== 'cardTransaction' || !e.id) return null;
  return { provider: id, event_id: headers?.get?.('webhook-id') || 'wh:' + e.id, type: 'lookup', transaction_id: String(e.id), needs_lookup: true, status_detail: 'cardTransaction' };
}
export async function lookup(env, cfg, ev) {
  const t = await getTransaction(env, ev.transaction_id);
  const out = txEvent(t);
  return { ...out, event_id: out.type.startsWith('refund') ? out.event_id : ev.event_id };
}
