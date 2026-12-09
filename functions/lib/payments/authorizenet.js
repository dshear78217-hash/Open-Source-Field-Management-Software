// Authorize.net: Accept Hosted. getHostedPaymentPageRequest returns a token (valid about 15 minutes) that the buyer's browser POSTs to the
// Authorize.net payment page, so the token is minted when the customer opens /pay/{token}. Docs:
// https://developer.authorize.net/api/reference/features/accept-hosted.html , API https://developer.authorize.net/api/reference/index.html ,
// webhooks https://developer.authorize.net/api/reference/features/webhooks.html (X-ANET-Signature: sha512=HMAC-SHA512(signature key, body)).
// Accept Hosted documents card, eCheck and customer profiles only, so Apple Pay / Google Pay / PayPal stay off.
// Refunds through the API need the card's last four digits and a settled transaction, so they are done in the Authorize.net Merchant
// Interface; the net.authorize.payment.refund.created webhook then records them here.
import { fixed2, dollars, hmac, safeEqual, call, has, perr, redact } from './util.js';
export const id = 'authorizenet';
export const label = 'Authorize.net';
export const SECRETS = ['AUTHORIZE_NET_TRANSACTION_KEY', 'AUTHORIZE_NET_SIGNATURE_KEY'];
export const PUBLIC_SETTINGS = [['authorize_net_api_login_id', 'API Login ID', true]];
export const OAUTH = false;
export const REFUNDS = 'dashboard-webhook';
const NOTE = 'Accept Hosted documents card, eCheck and customer profile payments only.';
export const WALLETS = {
  apple_pay: { support: 'confirm', note: NOTE + ' Left off.' }, google_pay: { support: 'confirm', note: NOTE + ' Left off.' },
  paypal: { support: 'confirm', note: 'PayPal on Authorize.net is a separate feature, not on Accept Hosted. Left off.' },
  venmo: { support: 'no', note: 'Not offered.' }, cash_app_pay: { support: 'no', note: 'Not offered.' }, square_pay: { support: 'no', note: 'Square-only wallet.' },
};
export const LAZY = true;   // hosted token is short-lived: mint when the customer opens the link
const api = mode => mode === 'live' ? 'https://api.authorize.net/xml/v1/request.api' : 'https://apitest.authorize.net/xml/v1/request.api';
export const payPage = mode => mode === 'live' ? 'https://accept.authorize.net/payment/payment' : 'https://test.authorize.net/payment/payment';
export function configured(env, settings) { return SECRETS.every(n => has(env, n)) && !!settings?.authorize_net_api_login_id; }
const auth = (env, cfg) => ({ name: cfg.pub.authorize_net_api_login_id, transactionKey: env.AUTHORIZE_NET_TRANSACTION_KEY });
async function req(env, cfg, body) {
  const r = await call('Authorize.net', api(cfg.mode), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (r.messages?.resultCode !== 'Ok') throw perr('Authorize.net: ' + redact(r.messages?.message?.[0]?.text || 'request failed', 160), 502);
  return r;
}
export async function test(env, cfg) {
  await req(env, cfg, { authenticateTestRequest: { merchantAuthentication: auth(env, cfg) } });
  return { ok: true, detail: `Credentials accepted (${cfg.mode === 'live' ? 'production' : 'sandbox'}). No charge made.` };
}
export async function createCheckout(env, cfg, ctx) {
  const r = await req(env, cfg, { getHostedPaymentPageRequest: {
    merchantAuthentication: auth(env, cfg),
    transactionRequest: { transactionType: 'authCaptureTransaction', amount: fixed2(ctx.amount), order: { invoiceNumber: String(ctx.number).slice(0, 20), description: `Invoice ${ctx.number} ref ${ctx.ref}`.slice(0, 255) } },
    hostedPaymentSettings: { setting: [
      { settingName: 'hostedPaymentReturnOptions', settingValue: JSON.stringify({ showReceipt: true, url: ctx.return_url, urlText: 'Done', cancelUrl: ctx.cancel_url, cancelUrlText: 'Cancel' }) },
      { settingName: 'hostedPaymentButtonOptions', settingValue: JSON.stringify({ text: 'Pay' }) },
      { settingName: 'hostedPaymentPaymentOptions', settingValue: JSON.stringify({ cardCodeRequired: true, showCreditCard: true, showBankAccount: false }) },
    ] } } });
  return { post: { action: payPage(cfg.mode), fields: { token: r.token } }, session_id: null, expires_at: new Date(Date.now() + 15 * 60e3).toISOString() };
}
export async function verifyWebhook(env, request, raw) {
  const h = request.headers.get('X-ANET-Signature') || '';
  if (!/^sha512=/i.test(h) || !env.AUTHORIZE_NET_SIGNATURE_KEY) throw perr('bad signature', 400);
  const want = (await hmac('SHA-512', env.AUTHORIZE_NET_SIGNATURE_KEY, raw)).toUpperCase();
  if (!safeEqual(h.slice(7).toUpperCase(), want)) throw perr('bad signature', 401);
}
export function parseEvent(raw) {
  const e = JSON.parse(raw), p = e.payload || {};
  const base = { provider: id, event_id: e.notificationId, currency: 'usd', needs_lookup: true, transaction_id: p.id };
  if (e.eventType === 'net.authorize.payment.authcapture.created') return { ...base, type: +p.responseCode === 1 ? 'payment_succeeded' : 'payment_failed', provider_payment_id: p.id, amount: +p.authAmount || 0, wallet: 'card', status_detail: `authcapture responseCode ${p.responseCode}` };
  if (e.eventType === 'net.authorize.payment.refund.created') return { ...base, event_id: 'refund:' + p.id, type: 'refund_succeeded', refund_id: p.id, amount: +p.authAmount || 0, status_detail: 'refund.created' };
  return null;
}
/** Webhook payloads carry only the transaction id; fetch the transaction (verified server call) to find our ref and the original payment. */
export async function lookup(env, cfg, ev) {
  const r = await req(env, cfg, { getTransactionDetailsRequest: { merchantAuthentication: auth(env, cfg), transId: ev.transaction_id } });
  const t = r.transaction || {};
  const m = /ref (PS\d+)/.exec(t.order?.description || '');
  if (ev.type === 'refund_succeeded') return { ...ev, provider_payment_id: t.refTransId || null };
  return { ...ev, session_ref: m ? m[1] : null, amount: +(t.authAmount ?? ev.amount) };
}
export { dollars };
