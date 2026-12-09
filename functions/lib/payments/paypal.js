// PayPal: Orders v2 with the PayPal-hosted approval page, then server-side capture. Docs: https://developer.paypal.com/docs/api/orders/v2/ ,
// OAuth https://developer.paypal.com/api/rest/authentication/ , webhooks verify https://developer.paypal.com/docs/api/webhooks/v1/#verify-webhook-signature ,
// events https://developer.paypal.com/api/rest/webhooks/event-names/ . Venmo, Apple Pay and Google Pay through PayPal are rendered by the
// PayPal JS SDK buttons / components on the merchant's own page, not on the redirect approval page, so they stay off here (hosted-only rule).
// Braintree (hosted fields / drop-in) is not built in v32: it needs Braintree's client SDK on our page and a GraphQL/SDK server flow.
import { dollars, fixed2, call, has, perr, redact } from './util.js';
export const id = 'paypal';
export const label = 'PayPal (incl. Braintree)';
export const SECRETS = ['PAYPAL_CLIENT_SECRET'];
export const PUBLIC_SETTINGS = [['paypal_client_id', 'Client ID', true], ['paypal_webhook_id', 'Webhook ID (from the PayPal app\'s webhook list)', true]];
export const OAUTH = false;
export const REFUNDS = 'api';
export const LAZY = true;   // hosted session/order is short-lived: minted when the customer opens /pay/{token}
export const WALLETS = {
  apple_pay: { support: 'no', note: 'PayPal\'s Apple Pay needs the PayPal JS SDK on this site, not the hosted PayPal page. Not built.' },
  google_pay: { support: 'no', note: 'PayPal\'s Google Pay needs the PayPal JS SDK on this site, not the hosted PayPal page. Not built.' },
  paypal: { support: 'yes', note: 'PayPal-hosted approval page (PayPal balance, bank, or card in PayPal).' },
  venmo: { support: 'confirm', note: 'Venmo is offered through PayPal JS SDK buttons or a separate Venmo order, not on the PayPal approval page this app uses. Left off.' },
  cash_app_pay: { support: 'no', note: 'Not a PayPal method.' },
  square_pay: { support: 'no', note: 'Square-only wallet.' },
};
const base = mode => mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
export function configured(env, settings) { return SECRETS.every(n => has(env, n)) && !!settings?.paypal_client_id && !!settings?.paypal_webhook_id; }
async function token(env, cfg) {
  const r = await call('PayPal', base(cfg.mode) + '/v1/oauth2/token', { method: 'POST', headers: { Authorization: 'Basic ' + btoa(`${cfg.pub.paypal_client_id}:${env.PAYPAL_CLIENT_SECRET}`), 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
  return r.access_token;
}
export async function test(env, cfg) { await token(env, cfg); return { ok: true, detail: `Connected (${cfg.mode === 'live' ? 'live' : 'sandbox'}). No charge made.` }; }
export async function createCheckout(env, cfg, ctx) {
  if (!cfg.wallets.paypal) throw perr('PayPal is turned off in the wallet list, and it is the only method this PayPal checkout offers.', 409);
  const body = {
    intent: 'CAPTURE',
    purchase_units: [{ reference_id: ctx.ref, custom_id: ctx.ref, description: `Invoice ${ctx.number}`, amount: { currency_code: 'USD', value: fixed2(ctx.amount) } }],
    payment_source: { paypal: { experience_context: { return_url: ctx.return_url, cancel_url: ctx.cancel_url, user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING' } } },
  };
  const t = await token(env, cfg);
  const o = await call('PayPal', base(cfg.mode) + '/v2/checkout/orders', { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'content-type': 'application/json', 'PayPal-Request-Id': ctx.idem }, body: JSON.stringify(body) });
  const link = (o.links || []).find(l => l.rel === 'payer-action' || l.rel === 'approve');
  return { url: link?.href, session_id: o.id, expires_at: null };
}
/** Buyer came back from PayPal (?token=ORDER_ID): capture the order. The capture result is PayPal's own server answer, so it is a verified event. */
export async function capture(env, cfg, orderId, idem) {
  const t = await token(env, cfg);
  const o = await call('PayPal', base(cfg.mode) + `/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'content-type': 'application/json', 'PayPal-Request-Id': idem }, body: '{}' });
  const pu = (o.purchase_units || [])[0] || {}, c = (pu.payments?.captures || [])[0];
  if (!c) return null;
  return captureEvent(c, 'capture:' + c.id, pu.custom_id || pu.reference_id, orderId);
}
function captureEvent(c, event_id, ref, orderId) {
  const t = c.status === 'COMPLETED' ? 'payment_succeeded' : c.status === 'DECLINED' || c.status === 'FAILED' ? 'payment_failed' : 'ignored';
  return { provider: id, event_id, type: t, session_ref: c.custom_id || ref || null, session_id: orderId || c.supplementary_data?.related_ids?.order_id || null, provider_payment_id: c.id, amount: +c.amount?.value || 0, currency: (c.amount?.currency_code || 'USD').toLowerCase(), wallet: 'paypal', status_detail: `capture ${c.status}` };
}
export async function refund(env, cfg, ctx) {
  const t = await token(env, cfg);
  const r = await call('PayPal', base(cfg.mode) + `/v2/payments/captures/${encodeURIComponent(ctx.provider_payment_id)}/refund`, { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'content-type': 'application/json', 'PayPal-Request-Id': ctx.idem }, body: JSON.stringify({ amount: { value: fixed2(ctx.amount), currency_code: 'USD' } }) });
  return { refund_id: r.id, status: r.status === 'COMPLETED' ? 'succeeded' : r.status === 'CANCELLED' || r.status === 'FAILED' ? 'failed' : 'pending', amount: +r.amount?.value || ctx.amount };
}
export async function verifyWebhook(env, request, raw, cfg) {
  const h = n => request.headers.get(n);
  if (!h('paypal-transmission-id') || !h('paypal-transmission-sig') || !cfg?.pub?.paypal_webhook_id) throw perr('bad signature', 400);
  const t = await token(env, cfg);
  const r = await call('PayPal', base(cfg.mode) + '/v1/notifications/verify-webhook-signature', { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: JSON.stringify({
    auth_algo: h('paypal-auth-algo'), cert_url: h('paypal-cert-url'), transmission_id: h('paypal-transmission-id'), transmission_sig: h('paypal-transmission-sig'), transmission_time: h('paypal-transmission-time'), webhook_id: cfg.pub.paypal_webhook_id, webhook_event: JSON.parse(raw) }) });
  if (r.verification_status !== 'SUCCESS') throw perr('bad signature', 401);
}
export function parseEvent(raw) {
  const e = JSON.parse(raw), r = e.resource || {};
  switch (e.event_type) {
    case 'PAYMENT.CAPTURE.COMPLETED': return { ...captureEvent(r, 'capture:' + r.id), status_detail: e.event_type };
    case 'PAYMENT.CAPTURE.DENIED': return { ...captureEvent({ ...r, status: 'DECLINED' }, e.id), status_detail: e.event_type };
    case 'CHECKOUT.ORDER.APPROVED': return { provider: id, event_id: e.id, type: 'order_approved', session_id: r.id, session_ref: (r.purchase_units || [])[0]?.custom_id || null, status_detail: e.event_type };
    case 'PAYMENT.CAPTURE.REFUNDED': {
      const up = (r.links || []).find(l => l.rel === 'up')?.href || '';
      return { provider: id, event_id: 'refund:' + r.id, type: 'refund_succeeded', refund_id: r.id, provider_payment_id: up.split('/').pop() || null, amount: +r.amount?.value || 0, currency: 'usd', status_detail: redact(e.event_type) };
    }
    default: return null;
  }
}
