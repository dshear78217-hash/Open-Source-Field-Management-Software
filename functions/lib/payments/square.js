// Square: Checkout API payment links (hosted page). Docs: https://developer.squareup.com/docs/checkout-api ,
// CreatePaymentLink POST /v2/online-checkout/payment-links, AcceptedPaymentMethods (apple_pay, google_pay, cash_app_pay, afterpay_clearpay, bank_account)
// https://developer.squareup.com/reference/square/objects/AcceptedPaymentMethods . Webhook signature: x-square-hmacsha256-signature =
// base64(HMAC-SHA256(signature key, notification URL + raw body)) https://developer.squareup.com/docs/webhooks/step3validate .
// Sandbox note from Square: Apple Pay, Google Pay and Cash App Pay are not available in the Sandbox; only cards can be tested there.
import { cents, dollars, hmac, safeEqual, call, has, perr, redact } from './util.js';
export const id = 'square';
export const label = 'Square';
export const SECRETS = ['SQUARE_ACCESS_TOKEN', 'SQUARE_WEBHOOK_SIGNATURE_KEY'];
export const PUBLIC_SETTINGS = [['square_location_id', 'Location ID', true], ['square_application_id', 'Application ID', false], ['square_notification_url', 'Webhook notification URL exactly as entered in Square (blank = this site\'s webhook URL)', false]];
export const OAUTH = false;
export const REFUNDS = 'api';
export const WALLETS = {
  apple_pay: { support: 'yes', note: 'accepted_payment_methods.apple_pay. Shows in Safari / Apple devices.' },
  google_pay: { support: 'yes', note: 'accepted_payment_methods.google_pay.' },
  paypal: { support: 'no', note: 'Not a Square payment link method.' },
  venmo: { support: 'no', note: 'Not a Square payment link method.' },
  cash_app_pay: { support: 'yes', note: 'accepted_payment_methods.cash_app_pay (US sellers). Also turn it on in Square Dashboard > Payment links > Settings.' },
  square_pay: { support: 'confirm', note: 'Square\'s AcceptedPaymentMethods has no Square Pay flag, so the app cannot ask for it. Left off until Square documents it.' },
};
export const VERSION = '2026-08-19';
const base = mode => mode === 'live' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com';
export function configured(env, settings) { return SECRETS.every(n => has(env, n)) && !!settings?.square_location_id; }
const hdr = (env, idem) => ({ Authorization: 'Bearer ' + env.SQUARE_ACCESS_TOKEN, 'Square-Version': VERSION, 'content-type': 'application/json', ...(idem ? {} : {}) });
export async function test(env, cfg) {
  const r = await call('Square', base(cfg.mode) + '/v2/locations', { headers: hdr(env) });
  const loc = (r.locations || []).find(l => l.id === cfg.pub.square_location_id);
  return { ok: !!loc, detail: loc ? `Connected (${cfg.mode === 'live' ? 'production' : 'sandbox'}); location found. No charge made.` : 'Connected, but the Location ID was not found on this account.' };
}
export function acceptedPaymentMethods(w) {
  return { apple_pay: !!w.apple_pay, google_pay: !!w.google_pay, cash_app_pay: !!w.cash_app_pay, afterpay_clearpay: false, bank_account: false };
}
export async function createCheckout(env, cfg, ctx) {
  const body = {
    idempotency_key: ctx.idem,
    description: `Invoice ${ctx.number}`,
    quick_pay: { name: `Invoice ${ctx.number}`, price_money: { amount: cents(ctx.amount), currency: 'USD' }, location_id: cfg.pub.square_location_id },
    checkout_options: { redirect_url: ctx.return_url, accepted_payment_methods: acceptedPaymentMethods(cfg.wallets) },
    payment_note: ctx.ref,
  };
  if (ctx.email) body.pre_populated_data = { buyer_email: ctx.email };
  const r = await call('Square', base(cfg.mode) + '/v2/online-checkout/payment-links', { method: 'POST', headers: hdr(env), body: JSON.stringify(body) });
  const l = r.payment_link || {};
  return { url: l.url, session_id: l.order_id, link_id: l.id, expires_at: null, reusable: true };   // Square links do not expire; payments carry order_id
}
export async function refund(env, cfg, ctx) {
  const r = await call('Square', base(cfg.mode) + '/v2/refunds', { method: 'POST', headers: hdr(env), body: JSON.stringify({ idempotency_key: ctx.idem, payment_id: ctx.provider_payment_id, amount_money: { amount: cents(ctx.amount), currency: 'USD' }, reason: 'Refund from FSM' }) });
  const f = r.refund || {};
  return { refund_id: f.id, status: f.status === 'COMPLETED' ? 'succeeded' : ['REJECTED', 'FAILED'].includes(f.status) ? 'failed' : 'pending', amount: dollars(f.amount_money?.amount) };
}
export async function verifyWebhook(env, request, raw, cfg) {
  const sig = request.headers.get('x-square-hmacsha256-signature');
  if (!sig || !env.SQUARE_WEBHOOK_SIGNATURE_KEY) throw perr('bad signature', 400);
  const url = cfg?.pub?.square_notification_url || request.url;
  const want = await hmac('SHA-256', env.SQUARE_WEBHOOK_SIGNATURE_KEY, url + raw, 'base64');
  if (!safeEqual(sig, want)) throw perr('bad signature', 401);
}
function walletOf(p) {
  if (p.source_type === 'WALLET') { const b = (p.wallet_details?.brand || '').toUpperCase(); return b === 'CASH_APP' ? 'cash_app_pay' : 'other'; }
  if (p.source_type === 'CARD') return 'card';
  return 'other';
}
export function parseEvent(raw) {
  const e = JSON.parse(raw), obj = e.data?.object || {};
  const base = { provider: id, event_id: e.event_id, currency: 'usd' };
  if (e.type === 'payment.created' || e.type === 'payment.updated') {
    const p = obj.payment || {};
    const t = p.status === 'COMPLETED' ? 'payment_succeeded' : p.status === 'FAILED' ? 'payment_failed' : p.status === 'CANCELED' ? 'payment_canceled' : 'ignored';
    return { ...base, type: t, session_id: p.order_id, provider_payment_id: p.id, amount: dollars(p.amount_money?.amount), wallet: walletOf(p), status_detail: redact(`${e.type} ${p.status} ${p.source_type || ''}${p.wallet_details?.brand ? ' ' + p.wallet_details.brand : ''}`) };
  }
  if (e.type === 'refund.created' || e.type === 'refund.updated') {
    const f = obj.refund || {};
    if (f.status === 'COMPLETED') return { ...base, type: 'refund_succeeded', event_id: 'refund:' + f.id, refund_id: f.id, provider_payment_id: f.payment_id, amount: dollars(f.amount_money?.amount), status_detail: `${e.type} COMPLETED` };
    if (['FAILED', 'REJECTED'].includes(f.status)) return { ...base, type: 'refund_failed', event_id: 'refund-fail:' + f.id, provider_payment_id: f.payment_id, amount: dollars(f.amount_money?.amount), status_detail: `${e.type} ${f.status}` };
    return { ...base, type: 'ignored', status_detail: `${e.type} ${f.status}` };
  }
  return null;
}
