// Stripe: Checkout Sessions (hosted page). Docs: https://docs.stripe.com/payments/checkout , https://docs.stripe.com/api/checkout/sessions/create ,
// webhooks https://docs.stripe.com/webhooks#verify-manually (Stripe-Signature: t=..,v1=HMAC-SHA256(secret, `${t}.${raw}`)).
// Apple Pay and Google Pay ride on the `card` payment method type on Checkout (turned on in Dashboard > Payment methods).
// Cash App Pay is payment method type `cashapp` (US accounts, USD). PayPal through Stripe is not offered to US-based accounts
// (https://docs.stripe.com/payments/payment-methods/payment-method-support), so it stays off. Venmo / Square Pay are not Stripe methods.
import { cents, dollars, hmac, safeEqual, call, has, perr, redact } from './util.js';
export const id = 'stripe';
export const label = 'Stripe';
export const SECRETS = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'];
export const PUBLIC_SETTINGS = [];
export const OAUTH = false;
export const REFUNDS = 'api';
export const LAZY = true;   // hosted session/order is short-lived: minted when the customer opens /pay/{token}
export const WALLETS = {
  apple_pay: { support: 'yes', note: 'Shown with cards on Stripe Checkout when Apple Pay is on in your Stripe Dashboard (Payment methods); Stripe handles the domain on its own checkout page.' },
  google_pay: { support: 'yes', note: 'Shown with cards on Stripe Checkout when Google Pay is on in your Stripe Dashboard.' },
  paypal: { support: 'no', note: 'Stripe only offers PayPal to accounts based in Europe/UK, not US accounts.' },
  venmo: { support: 'no', note: 'Not a Stripe payment method.' },
  cash_app_pay: { support: 'yes', note: 'Sent as payment method type "cashapp" (US account, USD).' },
  square_pay: { support: 'no', note: 'Square-only wallet.' },
};
const BASE = 'https://api.stripe.com';
export function configured(env) { return SECRETS.every(n => has(env, n)); }
function key(env, mode) {
  const k = env.STRIPE_SECRET_KEY || '';
  const isTest = /^(sk|rk)_test_/.test(k), isLive = /^(sk|rk)_live_/.test(k);
  if (mode === 'test' && !isTest) throw perr('Payments are in Test mode but STRIPE_SECRET_KEY is not a test key (sk_test_...). Use a test key or switch to Live.', 409);
  if (mode === 'live' && !isLive) throw perr('Payments are in Live mode but STRIPE_SECRET_KEY is not a live key (sk_live_...).', 409);
  return k;
}
const form = o => new URLSearchParams(o).toString();
export async function test(env, cfg) {
  const r = await call('Stripe', BASE + '/v1/balance', { headers: { Authorization: 'Bearer ' + key(env, cfg.mode) } });
  return { ok: true, detail: `Connected (${r.livemode ? 'live' : 'test'} account). No charge made.` };
}
export function paymentMethodTypes(wallets) {
  const t = ['card'];   // card carries Apple Pay / Google Pay on Checkout
  if (wallets.cash_app_pay) t.push('cashapp');
  return t;
}
export async function createCheckout(env, cfg, ctx) {
  const p = {
    mode: 'payment', 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': String(cents(ctx.amount)), 'line_items[0][price_data][product_data][name]': `Invoice ${ctx.number}`,
    success_url: ctx.return_url, cancel_url: ctx.cancel_url, client_reference_id: ctx.ref,
    'metadata[session_ref]': ctx.ref, 'payment_intent_data[metadata][session_ref]': ctx.ref,
  };
  paymentMethodTypes(cfg.wallets).forEach((t, i) => { p[`payment_method_types[${i}]`] = t; });
  if (ctx.email) p.customer_email = ctx.email;
  const s = await call('Stripe', BASE + '/v1/checkout/sessions', { method: 'POST', headers: { Authorization: 'Bearer ' + key(env, cfg.mode), 'content-type': 'application/x-www-form-urlencoded', 'Idempotency-Key': ctx.idem }, body: form(p) });
  return { url: s.url, session_id: s.id, expires_at: s.expires_at ? new Date(s.expires_at * 1000).toISOString() : null };
}
export async function refund(env, cfg, ctx) {
  const r = await call('Stripe', BASE + '/v1/refunds', { method: 'POST', headers: { Authorization: 'Bearer ' + key(env, cfg.mode), 'content-type': 'application/x-www-form-urlencoded', 'Idempotency-Key': ctx.idem }, body: form({ payment_intent: ctx.provider_payment_id, amount: String(cents(ctx.amount)) }) });
  return { refund_id: r.id, status: r.status === 'succeeded' ? 'succeeded' : r.status === 'failed' ? 'failed' : 'pending', amount: dollars(r.amount) };
}
export async function verifyWebhook(env, request, raw) {
  const h = request.headers.get('Stripe-Signature') || '';
  const parts = Object.fromEntries(h.split(',').map(x => x.split('=')).filter(x => x.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
  const v1s = h.split(',').filter(x => x.trim().startsWith('v1=')).map(x => x.trim().slice(3));
  if (!parts.t || !v1s.length || !env.STRIPE_WEBHOOK_SECRET) throw perr('bad signature', 400);
  if (Math.abs(Date.now() / 1000 - +parts.t) > 300) throw perr('stale signature', 400);
  const want = await hmac('SHA-256', env.STRIPE_WEBHOOK_SECRET, `${parts.t}.${raw}`);
  if (!v1s.some(v => safeEqual(v, want))) throw perr('bad signature', 401);
}
export function parseEvent(raw) {
  const e = JSON.parse(raw), o = e.data?.object || {}, mode = e.livemode ? 'live' : 'test';
  const base = { provider: id, event_id: e.id, mode, currency: (o.currency || 'usd').toLowerCase() };
  const ref = o.client_reference_id || o.metadata?.session_ref || null;
  switch (e.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      if (o.payment_status !== 'paid') return { ...base, type: 'ignored', status_detail: `${e.type} payment_status=${o.payment_status}` };
      return { ...base, type: 'payment_succeeded', session_ref: ref, session_id: o.id, provider_payment_id: o.payment_intent, amount: dollars(o.amount_total), wallet: 'card', status_detail: `${e.type}; wallet not reported by Checkout` };
    case 'checkout.session.async_payment_failed':
      return { ...base, type: 'payment_failed', session_ref: ref, session_id: o.id, amount: dollars(o.amount_total), status_detail: e.type };
    case 'checkout.session.expired':
      return { ...base, type: 'payment_canceled', session_ref: ref, session_id: o.id, status_detail: e.type };
    case 'charge.refunded':   // charge object; amount_refunded is the running total, so applying it twice changes nothing
      return { ...base, type: 'refund_succeeded', provider_payment_id: o.payment_intent, refunded_total: dollars(o.amount_refunded), amount: null, status_detail: redact(`charge.refunded ${o.id}`) };
    default: return null;
  }
}
