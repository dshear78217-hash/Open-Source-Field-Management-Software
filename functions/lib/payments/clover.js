// Clover: Hosted Checkout. Docs: https://docs.clover.com/dev/docs/hosted-checkout-api , create a session
// https://docs.clover.com/dev/docs/creating-a-hosted-checkout-session (POST /invoicingcheckoutservice/v1/checkouts, X-Clover-Merchant-Id,
// Bearer private ecommerce key; response href + checkoutSessionId; sessions last 15 minutes), webhooks
// https://docs.clover.com/dev/docs/ecomm-hosted-checkout-webhook (Clover-Signature: t=..,v1=HMAC-SHA256(signing secret, `${t}.${raw}`);
// body Status APPROVED|DECLINED, Type PAYMENT, Id = payment id, Data = checkout session id; no amount, so the session amount is used).
// Wallets on the hosted page are set in the Clover dashboard, not per session, and Clover's docs do not list them for Hosted Checkout,
// so they stay off. The webhook only reports payments, and a refund API for hosted-checkout payments was not confirmed: refund in the
// Clover dashboard, then record the refund here.
import { cents, hmac, safeEqual, call, has, perr, redact } from './util.js';
export const id = 'clover';
export const label = 'Clover';
export const SECRETS = ['CLOVER_PRIVATE_KEY', 'CLOVER_WEBHOOK_SECRET'];
export const PUBLIC_SETTINGS = [['clover_merchant_id', 'Merchant ID', true]];
export const OAUTH = false;
export const REFUNDS = 'dashboard-record';
const NOTE = 'Clover\'s Hosted Checkout docs do not document this wallet or a per-session switch for it. Left off.';
export const WALLETS = {
  apple_pay: { support: 'confirm', note: NOTE }, google_pay: { support: 'confirm', note: NOTE }, paypal: { support: 'confirm', note: NOTE },
  venmo: { support: 'no', note: 'Not offered.' }, cash_app_pay: { support: 'no', note: 'Not offered.' }, square_pay: { support: 'no', note: 'Square-only wallet.' },
};
export const LAZY = true;   // 15-minute sessions: mint when the customer opens the link
const base = mode => mode === 'live' ? 'https://api.clover.com' : 'https://apisandbox.dev.clover.com';
export function configured(env, settings) { return SECRETS.every(n => has(env, n)) && !!settings?.clover_merchant_id; }
export async function test(env, cfg) {
  return { ok: configured(env, cfg.pub), detail: 'Clover has no documented no-charge test call for Hosted Checkout. Settings look complete; open a Test-mode payment link to check it end to end.' };
}
export async function createCheckout(env, cfg, ctx) {
  const customer = Object.fromEntries(Object.entries({ email: ctx.email, firstName: ctx.first_name, lastName: ctx.last_name }).filter(([, v]) => v));
  const body = { customer, shoppingCart: { lineItems: [{ name: `Invoice ${ctx.number}`, price: cents(ctx.amount), unitQty: 1 }] } };
  const r = await call('Clover', base(cfg.mode) + '/invoicingcheckoutservice/v1/checkouts', { method: 'POST', headers: { Authorization: 'Bearer ' + env.CLOVER_PRIVATE_KEY, 'X-Clover-Merchant-Id': cfg.pub.clover_merchant_id, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { url: r.href, session_id: r.checkoutSessionId, expires_at: r.expirationTime ? new Date(r.expirationTime).toISOString() : new Date(Date.now() + 15 * 60e3).toISOString() };
}
export async function verifyWebhook(env, request, raw) {
  const h = request.headers.get('Clover-Signature') || '';
  const t = (/(?:^|,)\s*t=([^,]+)/.exec(h) || [])[1], v1s = h.split(',').filter(x => x.trim().startsWith('v1=')).map(x => x.trim().slice(3));
  if (!t || !v1s.length || !env.CLOVER_WEBHOOK_SECRET) throw perr('bad signature', 400);
  if (Math.abs(Date.now() / 1000 - +t) > 300) throw perr('stale signature', 400);
  const want = await hmac('SHA-256', env.CLOVER_WEBHOOK_SECRET, `${t}.${raw}`);
  if (!v1s.some(v => safeEqual(v, want))) throw perr('bad signature', 401);
}
export function parseEvent(raw) {
  const e = JSON.parse(raw), g = k => e[k] ?? e[k[0].toUpperCase() + k.slice(1)];
  if (String(g('type') || '').toUpperCase() !== 'PAYMENT') return null;
  const st = String(g('status') || '').toUpperCase();
  return { provider: id, event_id: `${g('id')}:${st}`, type: st === 'APPROVED' ? 'payment_succeeded' : st === 'DECLINED' ? 'payment_failed' : 'ignored', session_id: g('data'), provider_payment_id: g('id'), amount: null, currency: 'usd', wallet: 'card', status_detail: redact(g('message') || st) };
}
