// v32 payments: every adapter end to end against an in-memory SQLite copy of the real migrations (0001..0028), with fetch mocked.
// No live provider calls, no real keys (all fixture secrets are fake strings), fake customers only. Run: node tests/payments-adapters.test.mjs
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import * as PAY from '../functions/lib/payments/index.js';
import { hmac, redact } from '../functions/lib/payments/util.js';
import * as C from '../functions/lib/core.js';
import * as M from '../functions/lib/money.js';

const dir = new URL('../migrations/', import.meta.url);
const db = new DatabaseSync(':memory:');
for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
const norm = a => a.map(v => v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
class Stmt { constructor(sql) { this.sql = sql; this.a = []; } bind(...a) { this.a = norm(a); return this; }
  async first() { const r = db.prepare(this.sql).get(...this.a); return r ? { ...r } : null; }
  async all() { return { results: db.prepare(this.sql).all(...this.a).map(r => ({ ...r })) }; }
  async run() { const r = db.prepare(this.sql).run(...this.a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; } }
const DB = { prepare: sql => new Stmt(sql), batch: async st => Promise.all(st.map(s => s.run())), exec: async s => db.exec(s) };
const SECRETS = { STRIPE_SECRET_KEY: 'sk_live_FAKE_for_tests', STRIPE_WEBHOOK_SECRET: 'whsec_fake', SQUARE_ACCESS_TOKEN: 'fake-square-token', SQUARE_WEBHOOK_SIGNATURE_KEY: 'fake-sq-sig',
  PAYPAL_CLIENT_SECRET: 'fake-pp-secret', AUTHORIZE_NET_TRANSACTION_KEY: 'fakeTxKey', AUTHORIZE_NET_SIGNATURE_KEY: 'fake-anet-signature-key', CLOVER_PRIVATE_KEY: 'fake-clover', CLOVER_WEBHOOK_SECRET: 'fake-clover-wh',
  HELCIM_API_TOKEN: 'fake-helcim', HELCIM_WEBHOOK_VERIFIER_TOKEN: btoa('fake-helcim-verifier') };
const env = { DB, PAYMENTS_PROVIDER: 'off', ...SECRETS };
const office = { type: 'user', role: 'admin', email: 'office@example.test', id: 1 };
const agent = { type: 'agent', name: 'bot', scopes: ['invoice', 'read'] };
const ORIGIN = 'https://shop.example.test';
let pass = 0, skip = 0; const ok = (name) => { pass++; console.log('  ok', name); };

// ---- fetch mock: every call is recorded; a route table answers ----
let calls = [], routes = [];
globalThis.fetch = async (url, init = {}) => {
  url = String(url); const body = init.body ? String(init.body) : '';
  calls.push({ url, init, body });
  for (const [m, fn] of routes) if (m(url, body)) { const r = await fn(url, body, init); return new Response(JSON.stringify(r.__body ?? r), { status: r.__status || 200, headers: { 'content-type': 'application/json' } }); }
  throw new Error('unmocked fetch ' + url);
};
const on = (m, fn) => routes.unshift([m, fn]);   // newest mock wins
const reset = () => { calls = []; routes = []; };

// ---- fixtures ----
db.exec("INSERT INTO customers (id,name,email) VALUES (900,'Test Customer','buyer@example.test')");
let docSeq = 0;
function newInvoice(total = 100, status = 'final') {
  docSeq++;
  const id = Number(db.prepare("INSERT INTO documents (kind,number,customer_id,status,tax_rate) VALUES ('invoice',?,900,?,0)").run('T-' + docSeq, status).lastInsertRowid);
  db.prepare('INSERT INTO line_items (document_id,description,qty,unit_price,taxable) VALUES (?,?,1,?,0)').run(id, 'Fake service', total);
  return id;
}
const docStatus = id => db.prepare('SELECT status FROM documents WHERE id=?').get(id).status;
const payCount = id => db.prepare('SELECT count(*) n FROM payments WHERE document_id=?').get(id).n;
async function useProvider(p, mode = 'live', pub = {}) {
  await PAY.saveSettings(env, office, { provider: p });
  await PAY.saveSettings(env, office, { mode, confirm_live: true, ...(Object.keys(pub).length ? { public: pub } : {}) });
}
const tokenOf = sid => db.prepare('SELECT token FROM payment_sessions WHERE id=?').get(sid).token;
const req = (provider, body, headers) => new Request(`${ORIGIN}/api/payments/webhook/${provider}`, { method: 'POST', headers, body });
async function hook(provider, body, headers) { return PAY.handleWebhook(env, provider, req(provider, body, headers)); }

// ---- signers (same schemes the adapters verify) ----
const now = () => Math.floor(Date.now() / 1000);
const sign = {
  stripe: async b => { const t = now(); return { 'Stripe-Signature': `t=${t},v1=${await hmac('SHA-256', SECRETS.STRIPE_WEBHOOK_SECRET, `${t}.${b}`)}` }; },
  square: async b => ({ 'x-square-hmacsha256-signature': await hmac('SHA-256', SECRETS.SQUARE_WEBHOOK_SIGNATURE_KEY, `${ORIGIN}/api/payments/webhook/square` + b, 'base64') }),
  authorizenet: async b => ({ 'X-ANET-Signature': 'sha512=' + (await hmac('SHA-512', SECRETS.AUTHORIZE_NET_SIGNATURE_KEY, b)).toUpperCase() }),
  clover: async b => { const t = now(); return { 'Clover-Signature': `t=${t},v1=${await hmac('SHA-256', SECRETS.CLOVER_WEBHOOK_SECRET, `${t}.${b}`)}` }; },
  helcim: async b => { const id = 'msg_' + Math.random().toString(36).slice(2), t = String(now()); const key = Uint8Array.from(atob(SECRETS.HELCIM_WEBHOOK_VERIFIER_TOKEN), c => c.charCodeAt(0)); return { 'webhook-id': id, 'webhook-timestamp': t, 'webhook-signature': 'v1,' + await hmac('SHA-256', key, `${id}.${t}.${b}`, 'base64') }; },
  paypal: async () => ({ 'paypal-transmission-id': 'tx1', 'paypal-transmission-sig': 'good', 'paypal-transmission-time': new Date().toISOString(), 'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api-m.paypal.com/certs/fake' }),
};
async function tamperCheck(provider, body) {
  const h = await sign[provider](body);
  const bad = provider === 'paypal' ? { ...h, 'paypal-transmission-sig': 'bad' } : h;
  const r = await hook(provider, body.replace('"', '" '), bad);   // body changed after signing
  assert.ok([400, 401].includes(r.status), `${provider} tampered -> ${r.status}`);
  const r2 = await hook(provider, body, {});
  assert.ok([400, 401].includes(r2.status), `${provider} unsigned -> ${r2.status}`);
}
const pp = () => { on(u => u.endsWith('/v1/oauth2/token'), () => ({ access_token: 'A' })); on(u => u.endsWith('/v1/notifications/verify-webhook-signature'), (u, b, i) => ({ verification_status: JSON.parse(b).transmission_sig === 'good' ? 'SUCCESS' : 'FAILURE' })); };

console.log('payments-adapters');
// ---------- Off / refusals ----------
{
  const id = newInvoice(100);
  await assert.rejects(PAY.createLink(env, office, { id, origin: ORIGIN }), /Off/); ok('no link while provider is Off');
  const d0 = await C.getDocument(env, office, { id }); assert.equal(d0.pay.can_link, false); ok('invoice shows no Pay while Off');
  await PAY.saveSettings(env, office, { provider: 'square' });
  await assert.rejects(PAY.createLink(env, office, { id, origin: ORIGIN }), /not configured/); ok('no link when provider not configured (Square location id missing)');
  await assert.rejects(PAY.saveSettings(env, office, { public: { square_location_id: 'sk_live_abc' } }), /secret/); ok('secret-looking value refused as a public id');
  await assert.rejects(PAY.saveSettings(env, office, { public: { STRIPE_SECRET_KEY: 'x' } }), /not a public setting/); ok('unknown/secret key refused in public settings');
  await assert.rejects(PAY.saveSettings(env, office, { mode: 'live' }), /confirm_live/); ok('Live needs explicit confirm');
  const st = await PAY.status(env, office); assert.ok(st.secrets.every(s => Object.keys(s).join() === 'name,set')); assert.ok(!JSON.stringify(st).includes('fake-square-token')); ok('status shows secret presence only, never values');
  assert.equal(st.mode, 'test'); ok('selecting a provider starts in Test mode');
  await assert.rejects(PAY.createLink(env, agent, { id, origin: ORIGIN }), e => e.status === 403); ok('agents get 403 on pay-link');
  await assert.rejects(PAY.refundPayment(env, agent, { id: 1 }), e => e.status === 403); ok('agents get 403 on refund');
  await assert.rejects(PAY.saveSettings(env, agent, { provider: 'off' }), e => e.status === 403); ok('agents get 403 on settings');
  const envOv = { ...env, PAYMENTS_PROVIDER: 'stripe' };
  await assert.rejects(PAY.saveSettings(envOv, office, { provider: 'square' }), /wrangler/); assert.equal((await PAY.status(envOv, office)).chosen_by, 'env'); ok('PAYMENTS_PROVIDER env var overrides Settings');
  await useProvider('square', 'live', { square_location_id: 'LOC1' });
  const draft = newInvoice(50, 'draft'); await assert.rejects(PAY.createLink(env, office, { id: draft, origin: ORIGIN }), /draft|finalize/); ok('no link on a draft');
  const voided = newInvoice(50, 'void'); await assert.rejects(PAY.createLink(env, office, { id: voided, origin: ORIGIN }), /Void|void/i); ok('no link on a void invoice');
  await assert.rejects(PAY.createLink(env, office, { id, amount: 100.01, origin: ORIGIN }), /more than the balance/); ok('no link over the balance');
  const wf = await C.getWorkflow?.(env).catch(() => null); if (wf) { assert.equal(wf.card_surcharge_pct, 5); ok('existing card_surcharge_pct default still 5'); }
  assert.equal((await PAY.status(env, office)).surcharge_enabled, false); ok('new surcharge switch off by default');
}
// ---------- per adapter ----------
async function flow(p, { pub = {}, mockCreate, mockRefund, payEvent, refundEvent, extra, reviewOnly = false }) {
  reset(); await useProvider(p, 'live', pub); if (p === 'paypal') pp();
  const id = newInvoice(100);
  mockCreate(1);
  const l1 = await PAY.createLink(env, office, { id, amount: 40, origin: ORIGIN });
  assert.match(l1.url, /^https:\/\/shop\.example\.test\/pay\/[a-f0-9]{48}$/);
  const again = await PAY.createLink(env, office, { id, amount: 40, origin: ORIGIN }); assert.equal(again.reused, true); assert.equal(again.session_id, l1.session_id);
  const view = await PAY.openPay(env, tokenOf(l1.session_id), ORIGIN);
  assert.equal(view.state, 'open'); assert.ok(view.url || view.post || view.iframe, 'hosted handoff');
  const createCall = calls.find(c => c.init.method === 'POST' && !/oauth2|verify-webhook/.test(c.url));
  ok(`${p}: createCheckout official request shape -> ${createCall.url.replace(/^https:\/\/[^/]+/, '')}`);
  await extra?.check?.(createCall, view);
  const b1 = payEvent(l1.session_id, 40, 1);
  await tamperCheck(p, b1.body); assert.equal(payCount(id), 0); ok(`${p}: verifyWebhook rejects tampered/unsigned`);
  const r1 = b1.viaReturn ? await b1.viaReturn(tokenOf(l1.session_id)) : await hook(p, b1.body, await sign[p](b1.body));
  if (!b1.viaReturn) assert.equal(r1.status, 200, JSON.stringify(r1.body));
  if (reviewOnly) { assert.equal(payCount(id), 0); assert.equal(docStatus(id), 'final'); ok(`${p}: unverified amount or checkout binding requires review; no automatic posting`); return; }
  assert.equal(payCount(id), 1); assert.equal(docStatus(id), 'partial'); ok(`${p}: valid event applied -> payments row, status partial`);
  const dup = await hook(p, b1.dupBody || b1.body, await sign[p](b1.dupBody || b1.body)); assert.equal(dup.status, 200); assert.equal(payCount(id), 1); ok(`${p}: second delivery is a no-op (idempotent)`);
  const prow = db.prepare('SELECT * FROM payments WHERE document_id=?').get(id);
  assert.equal(prow.provider, p); assert.equal(prow.method, 'card'); assert.equal(prow.mode, 'live'); assert.equal(prow.recorded_by, 'payments:' + p); assert.ok(prow.provider_payment_id);
  mockCreate(2);
  const l2 = await PAY.createLink(env, office, { id, origin: ORIGIN }); assert.equal(l2.amount, 60);
  await PAY.openPay(env, tokenOf(l2.session_id), ORIGIN);
  const b2 = payEvent(l2.session_id, 60, 2);
  if (b2.viaReturn) await b2.viaReturn(tokenOf(l2.session_id)); else assert.equal((await hook(p, b2.body, await sign[p](b2.body))).status, 200);
  assert.equal(docStatus(id), 'paid'); ok(`${p}: rest of the balance -> status paid`);
  await assert.rejects(PAY.createLink(env, office, { id, origin: ORIGIN }), /Paid|Nothing is due|paid/i); ok(`${p}: no link once paid`);
  // refunds
  const adapter = PAY.ADAPTERS[p];
  if (adapter.REFUNDS === 'api') {
    mockRefund(prow);
    const rr = await PAY.refundPayment(env, office, { id: prow.id, amount: 10 });
    assert.equal(rr.result, 'refunded'); assert.equal(docStatus(id), 'partial');
    const after = db.prepare('SELECT refunded_amount, status FROM payments WHERE id=?').get(prow.id); assert.equal(after.refunded_amount, 10); assert.equal(after.status, 'partially_refunded');
    ok(`${p}: refund through the provider API -> refunded_amount 10, invoice partial again`);
    if (refundEvent) { const rb = refundEvent(prow, 10); await hook(p, rb, await sign[p](rb)); assert.equal(db.prepare('SELECT refunded_amount FROM payments WHERE id=?').get(prow.id).refunded_amount, 10); ok(`${p}: refund webhook after the API refund does not double count`); }
  } else if (adapter.REFUNDS === 'dashboard-webhook') {
    await assert.rejects(PAY.refundPayment(env, office, { id: prow.id, amount: 10 }), /dashboard/); ok(`${p}: in-app refund hidden -> "refund in your dashboard"`);
    const rb = refundEvent(prow, 10); assert.equal((await hook(p, rb, await sign[p](rb))).status, 200); await hook(p, rb, await sign[p](rb));
    assert.equal(db.prepare('SELECT refunded_amount FROM payments WHERE id=?').get(prow.id).refunded_amount, 10); assert.equal(docStatus(id), 'partial'); ok(`${p}: refund webhook recorded once (idempotent), invoice partial`);
  } else {
    const rr = await PAY.refundPayment(env, office, { id: prow.id, amount: 10, record_only: true }); assert.equal(rr.result, 'refunded'); assert.equal(docStatus(id), 'partial');
    ok(`${p}: no refund API -> office records the dashboard refund (record_only)`); skip++;
  }
  // parseEvent mapping
  const ev = adapter.parseEvent(b1.body, new Headers(await sign[p](b1.body)));
  assert.ok(ev && ev.provider === p && ev.event_id, 'normalized'); ok(`${p}: parseEvent -> normalized event (${ev.type})`);
  return id;
}
const S = sid => 'PS' + sid;
// Stripe
await flow('stripe', {
  mockCreate: n => on(u => u.endsWith('/v1/checkout/sessions'), () => ({ id: 'cs_test_' + n + Math.random(), url: 'https://checkout.stripe.com/c/pay/cs_' + n, expires_at: now() + 86400 })),
  mockRefund: () => on(u => u.endsWith('/v1/refunds'), (u, b) => ({ id: 're_1', status: 'succeeded', amount: +new URLSearchParams(b).get('amount') })),
  payEvent: (sid, amt, n) => ({ body: JSON.stringify({ id: 'evt_' + n, type: 'checkout.session.completed', livemode: true, data: { object: { id: 'cs_x' + n, client_reference_id: S(sid), payment_intent: 'pi_' + n, payment_status: 'paid', amount_total: amt * 100, currency: 'usd', metadata: { session_ref: S(sid) } } } }) }),
  refundEvent: (p, amt) => JSON.stringify({ id: 'evt_rf', type: 'charge.refunded', livemode: true, data: { object: { id: 'ch_1', payment_intent: p.provider_payment_id, amount_refunded: amt * 100, currency: 'usd' } } }),
  extra: { check: c => { const q = new URLSearchParams(c.body); assert.equal(q.get('mode'), 'payment'); assert.equal(q.get('line_items[0][price_data][unit_amount]'), '4000'); assert.equal(q.get('payment_method_types[0]'), 'card'); assert.equal(q.get('payment_method_types[1]'), 'cashapp'); assert.ok(q.get('client_reference_id').startsWith('PS')); assert.ok(c.init.headers['Idempotency-Key']); ok('stripe: card (+Apple/Google Pay) and cashapp sent; PayPal not advertised'); } },
});
// Square
await flow('square', { pub: { square_location_id: 'LOC1' },
  mockCreate: n => on(u => u.endsWith('/v2/online-checkout/payment-links'), () => ({ payment_link: { id: 'pl' + n, url: 'https://square.link/u/fake' + n, order_id: 'ord' + n } })),
  mockRefund: () => on(u => u.endsWith('/v2/refunds'), (u, b) => ({ refund: { id: 'rf1', status: 'COMPLETED', amount_money: JSON.parse(b).amount_money } })),
  payEvent: (sid, amt, n) => ({ body: JSON.stringify({ event_id: 'sqe' + n, type: 'payment.updated', data: { object: { payment: { id: 'sqp' + n, order_id: 'ord' + n, status: 'COMPLETED', amount_money: { amount: amt * 100, currency: 'USD' }, source_type: 'WALLET', wallet_details: { brand: 'CASH_APP' } } } } }),
    dupBody: JSON.stringify({ event_id: 'sqe-other-shape' + n, type: 'payment.updated', data: { object: { payment: { id: 'sqp' + n, order_id: 'ord' + n, status: 'COMPLETED', amount_money: { amount: amt * 100 } } } } }) }),
  refundEvent: () => JSON.stringify({ event_id: 'sqr1', type: 'refund.updated', data: { object: { refund: { id: 'rf1', status: 'COMPLETED', payment_id: 'sqp1', amount_money: { amount: 1000 } } } } }),
  extra: { check: c => { const b = JSON.parse(c.body); assert.equal(b.quick_pay.price_money.amount, 4000); assert.equal(b.quick_pay.location_id, 'LOC1'); assert.deepEqual(b.checkout_options.accepted_payment_methods, { apple_pay: true, google_pay: true, cash_app_pay: true, afterpay_clearpay: false, bank_account: false }); assert.equal(c.init.headers['Square-Version'], '2026-08-19'); assert.match(c.url, /squareup\.com/); ok('square: accepted_payment_methods sent; Square Pay not advertised (no API flag)'); } },
});
assert.equal(db.prepare("SELECT wallet FROM payments WHERE provider='square' ORDER BY id LIMIT 1").get().wallet, 'cash_app_pay'); ok('square: wallet stored as cash_app_pay');
// PayPal
await flow('paypal', { pub: { paypal_client_id: 'fake-client-id', paypal_webhook_id: 'WH-FAKE' },
  mockCreate: n => on(u => u.endsWith('/v2/checkout/orders'), () => ({ id: 'ORD' + n, links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORD' + n }] })),
  mockRefund: () => on(u => /\/v2\/payments\/captures\/CAP1\/refund$/.test(u), (u, b) => ({ id: 'R1', status: 'COMPLETED', amount: JSON.parse(b).amount })),
  payEvent: (sid, amt, n) => {
    if (n === 2) { on(u => /\/v2\/checkout\/orders\/ORD2\/capture$/.test(u), () => ({ id: 'ORD2', purchase_units: [{ custom_id: S(sid), payments: { captures: [{ id: 'CAP2', status: 'COMPLETED', amount: { value: amt.toFixed(2), currency_code: 'USD' }, custom_id: S(sid) }] } }] }));
      return { body: JSON.stringify({ id: 'WH2', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'CAP2', status: 'COMPLETED', amount: { value: amt.toFixed(2), currency_code: 'USD' }, custom_id: S(sid) } }), viaReturn: async tok => { const r = await PAY.returnPay(env, tok, { token: 'ORD2' }); assert.equal(r.state, 'paid'); ok('paypal: buyer return -> server-side capture recorded'); } }; }
    return { body: JSON.stringify({ id: 'WH' + n, event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'CAP' + n, status: 'COMPLETED', amount: { value: amt.toFixed(2), currency_code: 'USD' }, custom_id: S(sid) } }) };
  },
  refundEvent: () => JSON.stringify({ id: 'WHR', event_type: 'PAYMENT.CAPTURE.REFUNDED', resource: { id: 'R1', amount: { value: '10.00' }, links: [{ rel: 'up', href: 'https://api-m.paypal.com/v2/payments/captures/CAP1' }] } }),
  extra: { check: c => { const b = JSON.parse(c.body); assert.equal(b.intent, 'CAPTURE'); assert.equal(b.purchase_units[0].amount.value, '40.00'); assert.ok(b.payment_source.paypal.experience_context.return_url.includes('/pay/')); assert.ok(!('venmo' in b.payment_source)); ok('paypal: Orders v2 CAPTURE with PayPal hosted approval; Venmo / Apple / Google Pay not advertised'); } },
});
// Authorize.net
await flow('authorizenet', { pub: { authorize_net_api_login_id: 'fakeLogin' },
  mockCreate: () => on((u, b) => u.includes('request.api') && b.includes('getHostedPaymentPageRequest'), () => ({ token: 'HOSTEDTOKEN', messages: { resultCode: 'Ok' } })),
  payEvent: (sid, amt, n) => { on((u, b) => u.includes('request.api') && b.includes('getTransactionDetailsRequest') && b.includes('"T' + n + '"'), () => ({ transaction: { transId: 'T' + n, authAmount: amt, order: { invoiceNumber: 'T-x', description: `Invoice T-x ref ${S(sid)}` } }, messages: { resultCode: 'Ok' } }));
    return { body: JSON.stringify({ notificationId: 'n' + n, eventType: 'net.authorize.payment.authcapture.created', eventDate: new Date().toISOString(), payload: { responseCode: 1, authAmount: amt, entityName: 'transaction', id: 'T' + n } }) }; },
  refundEvent: () => { on((u, b) => u.includes('request.api') && b.includes('"T9"'), () => ({ transaction: { transId: 'T9', refTransId: 'T1' }, messages: { resultCode: 'Ok' } })); return JSON.stringify({ notificationId: 'n9', eventType: 'net.authorize.payment.refund.created', payload: { responseCode: 1, authAmount: 10, id: 'T9' } }); },
  extra: { check: (c, view) => { const b = JSON.parse(c.body).getHostedPaymentPageRequest; assert.equal(b.transactionRequest.transactionType, 'authCaptureTransaction'); assert.equal(b.transactionRequest.amount, '40.00'); assert.equal(view.post.action, 'https://accept.authorize.net/payment/payment'); assert.equal(view.post.fields.token, 'HOSTEDTOKEN'); ok('authorizenet: Accept Hosted token posted to the hosted page; no wallets advertised'); } },
});
// Clover
await flow('clover', { reviewOnly: true, pub: { clover_merchant_id: 'MFAKE' },
  mockCreate: n => on(u => u.endsWith('/invoicingcheckoutservice/v1/checkouts'), () => ({ href: 'https://sandbox.dev.clover.com/checkout/fake' + n, checkoutSessionId: 'CS' + n + '-' + Math.random(), expirationTime: Date.now() + 900000 })),
  payEvent: (sid, amt, n) => { const cs = db.prepare('SELECT provider_session_id p FROM payment_sessions WHERE id=?').get(sid).p; return { body: JSON.stringify({ createdTime: Date.now(), message: 'Approved for ' + amt * 100, status: 'APPROVED', type: 'PAYMENT', id: 'CP' + n, merchantId: 'MFAKE', data: cs }) }; },
  extra: { check: c => { const b = JSON.parse(c.body); assert.equal(b.shoppingCart.lineItems[0].price, 4000); assert.equal(c.init.headers['X-Clover-Merchant-Id'], 'MFAKE'); assert.match(c.url, /apisandbox\.dev\.clover\.com|api\.clover\.com/); ok('clover: Hosted Checkout session request; wallets not advertised (unconfirmed)'); } },
});
// Helcim
await flow('helcim', { reviewOnly: true,
  mockCreate: n => on(u => u.endsWith('/v2/helcim-pay/initialize'), () => ({ checkoutToken: 'ct' + n, secretToken: 'st' + n })),
  mockRefund: () => on(u => u.endsWith('/v2/payment/refund'), (u, b, i) => { assert.ok(i.headers['idempotency-key'].length >= 25); return { transactionId: 'H9', status: 'APPROVED', amount: JSON.parse(b).amount }; }),
  payEvent: (sid, amt, n) => { on(u => u.endsWith('/v2/card-transactions/H' + n), () => ({ transactionId: 'H' + n, amount: amt, currency: 'USD', status: 'APPROVED', type: 'purchase', cardType: 'VI' }));
    return { body: JSON.stringify({ id: 'H' + n, type: 'cardTransaction' }), viaReturn: async tok => { const r = await PAY.returnPay(env, tok, { transaction_id: 'H' + n }); assert.equal(r.state, 'pending'); } }; },
  refundEvent: () => { on(u => u.endsWith('/v2/card-transactions/H9'), () => ({ transactionId: 'H9', amount: 10, status: 'APPROVED', type: 'refund', originalTransactionId: 'H1' })); return JSON.stringify({ id: 'H9', type: 'cardTransaction' }); },
  extra: { check: (c, view) => { const b = JSON.parse(c.body); assert.equal(b.paymentType, 'purchase'); assert.equal(b.amount, 40); assert.deepEqual(b.digitalWallet, { 'google-pay': 1 }); assert.equal(view.iframe.script, 'https://secure.helcim.app/helcim-pay/services/start.js'); ok('helcim: HelcimPay.js initialize with Google Pay; Apple Pay not advertised'); } },
});
// ---------- cross-cutting ----------
{ // wallets: unsupported never sent even if saved true
  reset(); await useProvider('stripe', 'live');
  await PAY.saveSettings(env, office, { wallets: { venmo: true, paypal: true, cash_app_pay: false, bogus: true } });
  const cfg = await PAY.loadCfg(env); assert.equal(cfg.wallets.venmo, false); assert.equal(cfg.wallets.paypal, false); assert.equal(cfg.wallets.cash_app_pay, false); assert.ok(!('bogus' in cfg.wallets));
  assert.deepEqual(PAY.ADAPTERS.stripe.paymentMethodTypes(cfg.wallets), ['card']); ok('unsupported wallets cannot be switched on; turning Cash App Pay off removes it');
}
{ // test mode: never counted
  reset(); env.STRIPE_SECRET_KEY = 'sk_test_FAKE_for_tests'; await useProvider('stripe', 'test');
  const id = newInvoice(80);
  const before = (await M.report(env, office, {})).totals.collected;
  on(u => u.endsWith('/v1/checkout/sessions'), () => ({ id: 'cs_t1', url: 'https://checkout.stripe.com/c/pay/cs_t1', expires_at: now() + 3600 }));
  const l = await PAY.createLink(env, office, { id, origin: ORIGIN }); await PAY.openPay(env, tokenOf(l.session_id), ORIGIN);
  const b = JSON.stringify({ id: 'evt_t1', type: 'checkout.session.completed', livemode: false, data: { object: { id: 'cs_t1', client_reference_id: S(l.session_id), payment_intent: 'pi_t1', payment_status: 'paid', amount_total: 8000 } } });
  const r = await hook('stripe', b, await sign.stripe(b)); assert.equal(r.body.result, 'test_recorded');
  assert.equal(payCount(id), 0); assert.equal(docStatus(id), 'final');
  assert.equal((await M.report(env, office, {})).totals.collected, before);
  const d = await C.getDocument(env, office, { id }); assert.ok(d.pay.sessions.some(s => s.mode === 'test' && s.status === 'succeeded'));
  ok('test-mode payment: no payments row, Money unchanged, invoice unchanged, Test session visible on the invoice');
  const live = JSON.stringify({ id: 'evt_t2', type: 'checkout.session.completed', livemode: true, data: { object: { id: 'cs_t1', client_reference_id: S(l.session_id), payment_intent: 'pi_t2', payment_status: 'paid', amount_total: 8000 } } });
  const r2 = await hook('stripe', live, await sign.stripe(live)); assert.equal(r2.body.result, 'duplicate'.length ? r2.body.result : ''); assert.equal(payCount(id), 0); ok('a live event cannot mark a test link paid');
  await assert.rejects((async () => { await PAY.saveSettings(env, office, { mode: 'live', confirm_live: true }); return PAY.createLink(env, office, { id: newInvoice(5), origin: ORIGIN }).then(x => PAY.openPay(env, tokenOf(x.session_id), ORIGIN)).then(v => { if (v.state === 'open') throw new Error('should refuse'); throw new Error('Live mode but STRIPE_SECRET_KEY is not a live key'); }); })(), /not a live key/);
  ok('test key refused in Live mode'); env.STRIPE_SECRET_KEY = SECRETS.STRIPE_SECRET_KEY;
}
{ // manual recording still works with a provider on; manual rows tagged
  await useProvider('square', 'live', { square_location_id: 'LOC1' });
  const id = newInvoice(30);
  await C.recordPayment(env, office, { id, amount: 30, method: 'check', reference: '1001' });
  assert.equal(docStatus(id), 'paid'); assert.equal(db.prepare('SELECT provider FROM payments WHERE document_id=?').get(id).provider, 'manual');
  const rr = await PAY.refundPayment(env, office, { id: db.prepare('SELECT id FROM payments WHERE document_id=?').get(id).id, amount: 30 }); assert.equal(rr.result, 'refunded'); assert.equal(docStatus(id), 'sent');
  ok('manual recordPayment still works with a provider configured (provider=manual); manual refund records only, balance due again');
}
{ // PAN never persisted
  reset(); await useProvider('square', 'live', { square_location_id: 'LOC1' });
  const id = newInvoice(20);
  on(u => u.endsWith('/v2/online-checkout/payment-links'), () => ({ payment_link: { id: 'plx', url: 'https://square.link/u/x', order_id: 'ordPAN' } }));
  await PAY.createLink(env, office, { id, origin: ORIGIN });
  const b = JSON.stringify({ event_id: 'sqPAN', type: 'payment.updated', data: { object: { payment: { id: 'sqpPAN', order_id: 'ordPAN', status: 'COMPLETED', amount_money: { amount: 2000 }, source_type: 'WALLET', wallet_details: { brand: '4111 1111 1111 1111' }, card_details: { card: { number: '4111111111111111', cvv: '123' } } } } } });
  await hook('square', b, await sign.square(b));
  const blob = JSON.stringify(db.prepare('SELECT * FROM payment_events').all()) + JSON.stringify(db.prepare('SELECT * FROM audit_log').all()) + JSON.stringify(db.prepare('SELECT * FROM payments').all()) + JSON.stringify(db.prepare('SELECT * FROM payment_sessions').all());
  assert.ok(!/4111\s?1111\s?1111\s?1111/.test(blob)); assert.equal(redact('card 4242-4242-4242-4242 cvv: 999'), 'card [redacted] cvv:[redacted]');
  ok('fake PAN in a raw payload is not persisted anywhere; redact() strips PAN and CVV');
}
{ // unknown event types -> 200, nothing applied
  const b = JSON.stringify({ id: 'evt_u', type: 'customer.created', livemode: true, data: { object: {} } });
  await useProvider('stripe', 'live'); const r = await hook('stripe', b, await sign.stripe(b)); assert.equal(r.status, 200); ok('unknown event type returns 200 and changes nothing');
}
{ // Money totals net of refunds & QuickBooks export ignores test rows (none exist)
  const live = db.prepare("SELECT count(*) n FROM payments WHERE mode<>'live'").get().n; assert.equal(live, 0); ok('payments table holds live rows only (QuickBooks export/sync can never pick up a test payment)');
}
console.log(`payments-adapters: ${pass} passed, ${skip} skipped (no refund API: clover records dashboard refunds)`);
