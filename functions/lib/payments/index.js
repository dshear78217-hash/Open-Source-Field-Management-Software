import { BRAND } from '../../../public/brand.js';
// Card / wallet payments: one selected processor (Settings > Payments), hosted checkout only. The app never sees card numbers.
// Money goes to the shop's own processor account. Links are copied by the office, never sent by the app.
// Verified webhooks (or a verified server-side retrieve/capture) are the only thing that writes a processor payment.
// Test-mode payments never create `payments` rows: they live on payment_sessions / payment_events with mode='test', so Money,
// QuickBooks export/sync, customer balances and the WEX import never see them. The invoice shows them with a Test chip.
import { err, must, one, all, audit, getDocument } from '../core.js';
import { statusAfterPayment } from '../invoice-math.js';
import { newToken, redact, perr, has, cents } from './util.js';
import * as stripe from './stripe.js';
import * as square from './square.js';
import * as paypal from './paypal.js';
import * as authorizenet from './authorizenet.js';
import * as clover from './clover.js';
import * as helcim from './helcim.js';

export const ADAPTERS = { stripe, square, paypal, authorizenet, clover, helcim };
export const WALLET_IDS = ['apple_pay', 'google_pay', 'paypal', 'venmo', 'cash_app_pay', 'square_pay'];
export const WALLET_LABELS = { apple_pay: 'Apple Pay', google_pay: 'Google Pay', paypal: 'PayPal', venmo: 'Venmo (via PayPal)', cash_app_pay: 'Cash App Pay', square_pay: 'Square Pay' };
export const PROVIDERS = [{ id: 'off', label: 'Off (record payments manually)', secrets: [], public_settings: [], wallets: {} },
  ...Object.values(ADAPTERS).map(a => ({ id: a.id, label: a.label, secrets: a.SECRETS, public_settings: a.PUBLIC_SETTINGS.map(([key, label, required]) => ({ key, label, required })), wallets: a.WALLETS, oauth: a.OAUTH, refunds: a.REFUNDS }))];
const DRAFT_ONLY = 'Assistants/agents cannot create payment links, record payments or refund. That belongs to the office';
const LINK_DAYS = 30;
const azDate = () => new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

async function getS(env, key, dflt) { const r = await one(env, 'SELECT value FROM settings WHERE key=?', key); if (!r) return dflt; try { return JSON.parse(r.value); } catch { return dflt; } }
async function putS(env, key, v) { await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key, JSON.stringify(v)).run(); }

export function selected(env, settingValue) {
  const e = String(env.PAYMENTS_PROVIDER || '').trim().toLowerCase();
  if (e && e !== 'off' && ADAPTERS[e]) return { id: e, chosen_by: 'env' };
  const s = String(settingValue || 'off').toLowerCase();
  return { id: ADAPTERS[s] ? s : 'off', chosen_by: 'settings' };
}
/** Wallets actually sent for this provider: only ones the adapter supports ('yes'); default on; the shop can turn one off. */
export function effectiveWallets(adapter, saved = {}) {
  const out = {};
  for (const w of WALLET_IDS) out[w] = adapter?.WALLETS?.[w]?.support === 'yes' ? saved[w] !== false : false;
  return out;
}
export async function loadCfg(env) {
  const sel = selected(env, await getS(env, 'payments_provider', 'off'));
  const adapter = ADAPTERS[sel.id] || null;
  const mode = (await getS(env, 'payments_mode', 'test')) === 'live' ? 'live' : 'test';
  const allPub = await getS(env, 'payments_settings', {});
  const pub = { ...(allPub[sel.id] || {}) };
  const wallets = effectiveWallets(adapter, (await getS(env, 'payments_wallets', {}))[sel.id] || {});
  return { provider: sel.id, chosen_by: sel.chosen_by, adapter, mode, pub, wallets, surcharge_enabled: !!allPub.surcharge_enabled, allPub };
}
export const isReady = (env, cfg) => !!cfg.adapter && cfg.adapter.configured(env, cfg.pub);

export async function status(env, actor, a = {}) {
  must(actor, 'admin');
  const cfg = await loadCfg(env);
  const st = await getS(env, 'payments_status', {});
  const ad = cfg.adapter;
  return {
    providers: PROVIDERS, wallet_labels: WALLET_LABELS, provider: cfg.provider, chosen_by: cfg.chosen_by, env_override: cfg.chosen_by === 'env',
    mode: cfg.mode, configured: isReady(env, cfg),
    secrets: ad ? ad.SECRETS.map(n => ({ name: n, set: has(env, n) })) : [],   // presence only, never values
    public_settings: ad ? ad.PUBLIC_SETTINGS.map(([key, label, required]) => ({ key, label, required, value: cfg.pub[key] || '' })) : [],
    wallets: ad ? WALLET_IDS.map(w => ({ id: w, label: WALLET_LABELS[w], support: ad.WALLETS[w].support, note: ad.WALLETS[w].note, enabled: cfg.wallets[w] })) : [],
    refunds: ad?.REFUNDS || null, oauth: !!ad?.OAUTH,
    webhook_path: ad ? `/api/payments/webhook/${ad.id}` : null,
    surcharge_enabled: cfg.surcharge_enabled,
    last_test: st.last_test || null, last_webhook: st.last_webhook || null,
    log: await log(env),
  };
}
export async function log(env) {
  const sessions = await all(env, `SELECT s.id, s.document_id, d.number, s.provider, s.amount, s.status, s.wallet, s.mode, s.created_by, s.created_at FROM payment_sessions s JOIN documents d ON d.id=s.document_id ORDER BY s.id DESC LIMIT 25`);
  const events = await all(env, 'SELECT id, provider, type, mode, detail, payment_id, session_id, at FROM payment_events ORDER BY id DESC LIMIT 25');
  return { sessions, events };
}

export async function saveSettings(env, actor, b = {}, ctx) {
  if (actor.type === 'agent') throw err(DRAFT_ONLY, 403);
  must(actor, 'admin');
  const before = await loadCfg(env);
  const changes = {};
  if (b.provider !== undefined) {
    const p = String(b.provider).toLowerCase();
    if (p !== 'off' && !ADAPTERS[p]) throw err('Unknown provider');
    if (before.chosen_by === 'env' && p !== before.provider) throw err('Set by the PAYMENTS_PROVIDER variable in wrangler.toml', 409);
    if (p !== before.provider) { await putS(env, 'payments_provider', p); changes.provider = p; if (p !== 'off') { await putS(env, 'payments_mode', 'test'); changes.mode = 'test'; } }
  }
  const cur = await loadCfg(env);
  if (b.mode !== undefined && !changes.mode) {
    if (!['test', 'live'].includes(b.mode)) throw err('mode must be test or live');
    if (b.mode === 'live' && b.confirm_live !== true) throw err('Switching to Live needs confirm_live: true', 409);
    await putS(env, 'payments_mode', b.mode); changes.mode = b.mode;
  }
  const allPub = await getS(env, 'payments_settings', {});
  if (b.public && cur.adapter) {
    const allowed = new Set(cur.adapter.PUBLIC_SETTINGS.map(x => x[0]));
    const mine = { ...(allPub[cur.provider] || {}) };
    for (const [k, v] of Object.entries(b.public)) {
      if (!allowed.has(k)) throw err(`${k} is not a public setting for ${cur.adapter.label}. Secrets go in Cloudflare Pages secrets, never here.`);
      const val = String(v ?? '').trim().slice(0, 300);
      if (/^(sk|rk)_(live|test)_|^EAAA|secret/i.test(val)) throw err(`${k} looks like a secret. Put secrets in Cloudflare Pages secrets (npx wrangler pages secret put NAME).`);
      mine[k] = val;
    }
    allPub[cur.provider] = mine; changes.public = Object.keys(b.public);
  }
  if (b.surcharge_enabled !== undefined) { allPub.surcharge_enabled = !!b.surcharge_enabled; changes.surcharge_enabled = !!b.surcharge_enabled; }
  if (changes.public || 'surcharge_enabled' in changes) await putS(env, 'payments_settings', allPub);
  if (b.wallets && cur.adapter) {
    const w = await getS(env, 'payments_wallets', {});
    const mine = { ...(w[cur.provider] || {}) };
    for (const k of WALLET_IDS) if (k in b.wallets) mine[k] = !!b.wallets[k];   // unknown keys ignored
    w[cur.provider] = mine; await putS(env, 'payments_wallets', w); changes.wallets = mine;
  }
  await audit(env, actor, ctx, 'payments.settings', 'settings', null, changes);
  return status(env, actor);
}
export async function testProvider(env, actor, a, ctx) {
  if (actor.type === 'agent') throw err(DRAFT_ONLY, 403);
  must(actor, 'admin');
  const cfg = await loadCfg(env);
  if (!cfg.adapter) throw err('Pick a provider first', 409);
  if (!isReady(env, cfg)) throw err('Not configured yet: set the secrets and public ids shown on this page', 409);
  let r;
  try { r = await cfg.adapter.test(env, cfg); } catch (e) { r = { ok: false, detail: redact(e.message, 200) }; }
  const st = await getS(env, 'payments_status', {}); st.last_test = { at: nowIso(), provider: cfg.provider, mode: cfg.mode, ...r }; await putS(env, 'payments_status', st);
  await audit(env, actor, ctx, 'payments.test', 'settings', null, { provider: cfg.provider, mode: cfg.mode, ok: r.ok });
  return r;
}
export async function disconnect(env, actor, a, ctx) {
  if (actor.type === 'agent') throw err(DRAFT_ONLY, 403);
  must(actor, 'admin');
  const cfg = await loadCfg(env);
  const allPub = await getS(env, 'payments_settings', {}); delete allPub[cfg.provider]; await putS(env, 'payments_settings', allPub);
  await audit(env, actor, ctx, 'payments.disconnect', 'settings', null, { provider: cfg.provider });
  return status(env, actor);
}

const payable = d => d.kind === 'invoice' && ['final', 'sent', 'partial'].includes(d.status);
const payUrl = (origin, token) => `${String(origin || '').replace(/\/$/, '')}/pay/${token}`;
function cleanOrigin(env, o) {
  const v = env.PUBLIC_ORIGIN || o || '';
  if (!/^https?:\/\/[^\s"'<>]+$/.test(v)) throw err('origin is required (the address the office uses for this app)');
  return v.replace(/\/$/, '');
}
function openSession(s) { return s && s.status === 'open' && (!s.expires_at || s.expires_at > nowIso()); }

/** Office creates (or reuses) a payment link for the balance, or a smaller amount. */
export async function createLink(env, actor, a = {}, ctx) {
  if (actor.type === 'agent') throw err(DRAFT_ONLY, 403);
  must(actor, 'admin');
  const cfg = await loadCfg(env);
  if (!cfg.adapter) throw err('Card payments are Off. Pick a provider in Settings > Payments.', 409);
  if (!isReady(env, cfg)) throw err(`${cfg.adapter.label} is not configured yet (secrets or public ids missing)`, 409);
  const d = await getDocument(env, actor, { id: a.id });
  if (d.kind !== 'invoice') throw err('Payment links are for invoices, not estimates', 409);
  if (!payable(d)) throw err(`No payment link on an invoice that is ${d.display_status}${d.status === 'draft' ? ' (finalize it first)' : ''}`, 409);
  const bal = d.totals.balance;
  if (!(bal > 0)) throw err('Nothing is due on this invoice', 409);
  const amt = a.amount == null || a.amount === '' ? bal : Math.round(+a.amount * 100) / 100;
  if (!(amt > 0)) throw err('amount must be greater than 0');
  if (cents(amt) > cents(bal)) throw err(`Amount ${amt.toFixed(2)} is more than the balance due ${bal.toFixed(2)}`, 409);
  const origin = cleanOrigin(env, a.origin);
  const prev = await one(env, "SELECT * FROM payment_sessions WHERE document_id=? AND provider=? AND mode=? AND status='open' ORDER BY id DESC LIMIT 1", a.id, cfg.provider, cfg.mode);
  if (openSession(prev) && cents(prev.amount) === cents(amt)) return { url: payUrl(origin, prev.token), session_id: prev.id, expires_at: prev.expires_at, amount: prev.amount, reused: true, mode: prev.mode };
  if (prev) await env.DB.prepare("UPDATE payment_sessions SET status='canceled' WHERE id=? AND status='open'").bind(prev.id).run();
  const token = newToken();
  const expires = new Date(Date.now() + LINK_DAYS * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
  const s = await env.DB.prepare('INSERT INTO payment_sessions (document_id,customer_id,provider,token,amount,currency,status,mode,expires_at,created_by) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id')
    .bind(a.id, d.customer_id, cfg.provider, token, amt, 'usd', 'open', cfg.mode, expires, actor.email || actor.name || 'office').first();
  if (!cfg.adapter.LAZY) {   // long-lived links are made now; short-lived hosted pages are minted when the customer opens /pay/{token}
    try { await mint(env, cfg, { ...(await one(env, 'SELECT * FROM payment_sessions WHERE id=?', s.id)) }, d, origin); }
    catch (e) { await env.DB.prepare("UPDATE payment_sessions SET status='failed' WHERE id=?").bind(s.id).run(); throw e; }
  }
  await audit(env, actor, ctx, 'payments.link_create', 'document', a.id, { number: d.number, session_id: s.id, provider: cfg.provider, mode: cfg.mode, amount: amt });
  return { url: payUrl(origin, token), session_id: s.id, expires_at: expires, amount: amt, reused: false, mode: cfg.mode };
}
export async function getLink(env, actor, a = {}) {
  must(actor, 'admin');
  const s = await one(env, "SELECT * FROM payment_sessions WHERE document_id=? AND status='open' ORDER BY id DESC LIMIT 1", a.id);
  if (!openSession(s)) throw err('No open payment link', 404);
  const origin = cleanOrigin(env, a.origin);
  return { url: payUrl(origin, s.token), session_id: s.id, expires_at: s.expires_at, amount: s.amount, mode: s.mode, provider: s.provider };
}

async function mint(env, cfg, s, d, origin) {
  const ref = 'PS' + s.id;
  const n = JSON.parse(s.provider_refs || '[]');
  const r = await cfg.adapter.createCheckout(env, cfg, {
    amount: s.amount, number: d.number, ref, email: d.customer_email || null, first_name: null, last_name: null,
    return_url: `${origin}/pay/${s.token}/return`, cancel_url: `${origin}/pay/${s.token}`, idem: `${ref}-${n.length + 1}-${cents(s.amount)}`,
  });
  if (r.session_id) n.push(r.session_id);
  await env.DB.prepare('UPDATE payment_sessions SET provider_session_id=coalesce(?,provider_session_id), provider_refs=?, url=coalesce(?,url) WHERE id=?').bind(r.session_id || null, JSON.stringify(n.slice(-20)), r.url || null, s.id).run();
  return r;
}

/** Public /pay/{token}: what to show the customer. No cost, markup or staff notes ever leave here. */
export async function openPay(env, token, origin) {
  if (!/^[a-f0-9]{48}$/.test(token || '')) return { state: 'missing' };
  const s = await one(env, 'SELECT * FROM payment_sessions WHERE token=?', token);
  if (!s) return { state: 'missing' };
  const d = await one(env, `SELECT d.id, d.number, d.kind, d.status, d.customer_id, c.email customer_email FROM documents d JOIN customers c ON c.id=d.customer_id WHERE d.id=?`, s.document_id);
  const biz = await businessName(env);
  const info = { business: biz, number: d?.number, amount: s.amount, mode: s.mode };
  if (s.status === 'succeeded' || s.status === 'partial') return { ...info, state: 'paid' };
  if (!openSession(s) || !d || !payable(d)) return { ...info, state: 'closed' };
  const cfg = await loadCfg(env);
  if (cfg.provider !== s.provider || cfg.mode !== s.mode || !isReady(env, cfg)) return { ...info, state: 'closed' };
  const full = await getDocument(env, { type: 'user', role: 'admin', email: 'payments' }, { id: d.id });
  if (cents(s.amount) > cents(full.totals.balance)) return { ...info, state: 'changed' };
  if (cfg.adapter.LAZY || !s.url) { const r = await mint(env, cfg, s, full, cleanOrigin(env, origin)); return { ...info, state: 'open', ...r }; }
  return { ...info, state: 'open', url: s.url };
}
async function businessName(env) {
  const r = await one(env, "SELECT value FROM settings WHERE key='company'").catch(() => null);
  try { return (r && JSON.parse(r.value).name) || BRAND.companyName; } catch { return BRAND.companyName; }
}
/** Customer returned from the hosted page. Only PayPal (capture) and Helcim (verified transaction retrieve) write anything here. */
export async function returnPay(env, token, params = {}) {
  const s = /^[a-f0-9]{48}$/.test(token || '') ? await one(env, 'SELECT * FROM payment_sessions WHERE token=?', token) : null;
  if (!s) return { state: 'missing' };
  const cfg = await loadCfg(env);
  if (cfg.provider !== s.provider || cfg.mode !== s.mode || !cfg.adapter) return { state: 'pending' };
  let ev = null;
  try {
    if (s.provider === 'paypal' && params.token && JSON.parse(s.provider_refs || '[]').includes(params.token)) ev = await paypal.capture(env, cfg, params.token, `PS${s.id}-cap`);
    if (s.provider === 'helcim' && params.transaction_id) {
      // A browser-return transaction ID alone cannot prove checkout ownership.
      // Keep it pending until the office reconciles the provider transaction against the session.
      return { state: 'pending', detail: 'Payment provider confirmation is pending office reconciliation.' };
    }
  } catch (e) { return { state: 'pending', detail: redact(e.message, 120) }; }
  if (ev) { ev.session_ref = 'PS' + s.id; ev.mode = s.mode; await applyEvent(env, ev); }
  const after = await one(env, 'SELECT status FROM payment_sessions WHERE id=?', s.id);
  return { state: ['succeeded', 'partial'].includes(after.status) ? 'paid' : 'pending' };
}

/** Public webhook: verify signature first, then parse, then apply. Bad signature: 400/401. Unknown types: 200. */
export async function handleWebhook(env, providerId, request) {
  const adapter = ADAPTERS[providerId];
  if (!adapter) return { status: 404, body: { error: 'unknown provider' } };
  const raw = await request.text();
  const cfg = await loadCfg(env);
  const pcfg = { ...cfg, adapter, pub: { ...((cfg.allPub || {})[providerId] || {}) } };
  try { await adapter.verifyWebhook(env, request, raw, pcfg); }
  catch (e) { return { status: e.status === 401 ? 401 : 400, body: { error: 'signature check failed' } }; }
  let ev;
  try { ev = adapter.parseEvent(raw, request.headers); } catch { return { status: 400, body: { error: 'bad payload' } }; }
  if (!ev) return { status: 200, body: { ignored: true } };
  try {
    if (ev.needs_lookup && adapter.lookup) ev = await adapter.lookup(env, pcfg, ev);
    if (ev.type === 'order_approved' && providerId === 'paypal') {
      const s = await findSession(env, ev);
      if (s) { pcfg.mode = s.mode; const c = await paypal.capture(env, pcfg, ev.session_id, `PS${s.id}-cap`); if (c) ev = { ...c, mode: s.mode }; }
    }
  } catch (e) { return { status: 502, body: { error: 'could not retrieve the payment from the provider; it will retry' } }; }
  const r = await applyEvent(env, ev);
  const st = await getS(env, 'payments_status', {}); st.last_webhook = { at: nowIso(), provider: providerId, type: ev.type, result: r.result }; await putS(env, 'payments_status', st);
  return { status: 200, body: { received: true, ...r } };
}

async function findSession(env, ev) {
  if (ev.session_ref && /^PS\d+$/.test(ev.session_ref)) { const s = await one(env, 'SELECT * FROM payment_sessions WHERE id=? AND provider=?', +ev.session_ref.slice(2), ev.provider); if (s) return s; }
  if (ev.session_id) return one(env, 'SELECT * FROM payment_sessions WHERE provider=? AND (provider_session_id=? OR provider_refs LIKE ?) ORDER BY id DESC LIMIT 1', ev.provider, String(ev.session_id), `%"${String(ev.session_id).replace(/[%_"]/g, '')}"%`);
  return null;
}
const ACTOR = p => ({ type: 'user', role: 'admin', email: 'payments:' + p, name: 'payments:' + p });
async function recompute(env, docId, prevStatus) {
  const after = await getDocument(env, ACTOR('system'), { id: docId });
  let st = statusAfterPayment(after.totals.total, after.totals.paid);
  if (!st && ['partial', 'paid'].includes(prevStatus)) st = 'sent';   // fully refunded: balance is due again
  if (st && st !== prevStatus) await env.DB.prepare('UPDATE documents SET status=? WHERE id=?').bind(st, docId).run();
  return { status: st || prevStatus, balance: after.totals.balance };
}

/** Apply one normalized event. Idempotent on (provider, event_id) and on (provider, provider_payment_id). */
export async function applyEvent(env, ev) {
  if (!ev || !ev.event_id) return { result: 'ignored' };
  const s = ['payment_succeeded', 'payment_failed', 'payment_canceled', 'ignored', 'order_approved'].includes(ev.type) ? await findSession(env, ev) : null;
  const mode = s ? s.mode : (ev.mode || null);
  const ins = await env.DB.prepare('INSERT OR IGNORE INTO payment_events (provider,event_id,type,session_id,mode,detail) VALUES (?,?,?,?,?,?)')
    .bind(ev.provider, String(ev.event_id), ev.type, s?.id ?? null, mode, redact(ev.status_detail)).run();
  const evRow = await one(env, 'SELECT id,applied_at FROM payment_events WHERE provider=? AND event_id=?', ev.provider, String(ev.event_id));
  if (!ins.meta?.changes && (ev.type !== 'payment_succeeded' || evRow?.applied_at)) return { result: 'duplicate' };
  const note = async (txt, extra = {}) => { await env.DB.prepare("UPDATE payment_events SET detail=?, payment_id=coalesce(?,payment_id), applied_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?").bind(redact(txt), extra.payment_id ?? null, evRow.id).run(); };
  const actor = ACTOR(ev.provider), ctx = { via: 'payments' };

  if (ev.type === 'payment_succeeded') {
    if (!s) { await note(`unmatched payment ${ev.provider_payment_id || ''}: no payment link found; record it by hand if it belongs to an invoice`); return { result: 'unmatched' }; }
    if (ev.mode && ev.mode !== s.mode) { await note(`mode mismatch: ${ev.mode} event for a ${s.mode} link; not applied`); return { result: 'mode_mismatch' }; }
    if (!ev.provider_payment_id || !Number.isFinite(Number(ev.amount)) || Number(ev.amount)<=0 || String(ev.currency || '').toLowerCase()!==String(s.currency || 'usd').toLowerCase()) {
      await note('Payment requires review: missing identity, invalid amount or currency mismatch'); return {result:'review_required'};
    }
    const amt = Math.round(ev.amount * 100) / 100;
    const sessStatus = cents(amt) < cents(s.amount) ? 'partial' : 'succeeded';
    if (s.mode === 'test') {
      await env.DB.prepare('UPDATE payment_sessions SET status=?, wallet=? WHERE id=?').bind(sessStatus, ev.wallet || 'card', s.id).run();
      await note(`TEST payment ${amt.toFixed(2)} (${ev.wallet || 'card'}); not counted in totals. ${ev.status_detail || ''}`);
      await audit(env, actor, ctx, 'payments.webhook', 'document', s.document_id, { session_id: s.id, mode: 'test', amount: amt, type: ev.type });
      return { result: 'test_recorded' };
    }
    const d = await one(env, 'SELECT id, number, status, customer_id FROM documents WHERE id=?', s.document_id);
    const p = await env.DB.prepare(`INSERT OR IGNORE INTO payments (document_id,customer_id,amount,method,reference,paid_at,recorded_by,provider,provider_payment_id,session_id,wallet,mode,status,currency)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'live','succeeded',?)`).bind(d.id, d.customer_id, amt, 'card', ev.provider_payment_id || null, azDate(), 'payments:' + ev.provider, ev.provider, ev.provider_payment_id || null, s.id, ev.wallet || 'card', ev.currency || 'usd').run();
    if (!p.meta?.changes) {
      const prior=await one(env,'SELECT id,document_id,session_id FROM payments WHERE provider=? AND provider_payment_id=?', ev.provider, ev.provider_payment_id);
      if (prior?.document_id===d.id && prior.session_id===s.id) {
        await env.DB.prepare('UPDATE payment_sessions SET status=?,wallet=? WHERE id=?').bind(sessStatus,ev.wallet||'card',s.id).run();
        await recompute(env,d.id,d.status);
        await note('payment already recorded; session reconciled',{payment_id:prior.id});
      } else await note('payment already recorded on a different session; review required');
      return { result: 'duplicate_payment' };
    }
    const pay = await one(env, 'SELECT id FROM payments WHERE provider=? AND provider_payment_id IS ? ORDER BY id DESC LIMIT 1', ev.provider, ev.provider_payment_id || null);
    await env.DB.prepare('UPDATE payment_sessions SET status=?, wallet=? WHERE id=?').bind(sessStatus, ev.wallet || 'card', s.id).run();
    const r = await recompute(env, d.id, d.status);
    await note(`paid ${amt.toFixed(2)} (${ev.wallet || 'card'})`, { payment_id: pay.id });
    await audit(env, actor, ctx, 'payments.record', 'document', d.id, { number: d.number, payment_id: pay.id, amount: amt, provider: ev.provider, wallet: ev.wallet || 'card', status_from: d.status, status_to: r.status, balance_after: r.balance });
    return { result: 'recorded', payment_id: pay.id, status: r.status };
  }
  if (ev.type === 'payment_failed' || ev.type === 'payment_canceled') {
    // A declined card or an expired hosted page does not close our link: the customer can open it again and retry. Totals never change.
    if (s) await audit(env, actor, ctx, 'payments.webhook', 'document', s.document_id, { session_id: s.id, type: ev.type, detail: redact(ev.status_detail, 120) });
    await note(`${ev.type === 'payment_failed' ? 'FAILED' : 'canceled/expired'}: ${ev.status_detail || ''}`);
    return { result: ev.type };
  }
  if (ev.type === 'refund_succeeded') {
    const p = ev.provider_payment_id ? await one(env, 'SELECT * FROM payments WHERE provider=? AND provider_payment_id=?', ev.provider, String(ev.provider_payment_id)) : null;
    if (!p) { await note(`refund for unknown payment ${ev.provider_payment_id || ''}`); return { result: 'unmatched' }; }
    return applyRefund(env, actor, ctx, p, ev, evRow.id);
  }
  if (ev.type === 'refund_failed') {
    const p = ev.provider_payment_id ? await one(env, 'SELECT * FROM payments WHERE provider=? AND provider_payment_id=?', ev.provider, String(ev.provider_payment_id)) : null;
    if (p) await audit(env, actor, ctx, 'payments.refund_failed', 'document', p.document_id, { payment_id: p.id, amount: ev.amount, detail: redact(ev.status_detail, 120) });
    await note(`REFUND FAILED ${ev.amount ?? ''}: ${ev.status_detail || ''}`, { payment_id: p?.id });
    return { result: 'refund_failed' };
  }
  return { result: 'ignored' };
}
async function applyRefund(env, actor, ctx, p, ev, evId) {
  const prev = +p.refunded_amount || 0;
  let next = ev.refunded_total != null ? Math.max(prev, ev.refunded_total) : prev + (+ev.amount || 0);
  next = Math.min(Math.round(next * 100) / 100, p.amount);
  const st = cents(next) >= cents(p.amount) ? 'refunded' : next > 0 ? 'partially_refunded' : 'succeeded';
  await env.DB.prepare('UPDATE payments SET refunded_amount=?, status=? WHERE id=?').bind(next, st, p.id).run();
  const delta = Math.round((next - prev) * 100) / 100;
  if (delta > 0) {
    const refundedAt = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
    try { await env.DB.prepare('INSERT INTO payment_refunds (payment_id, amount, refunded_at) VALUES (?,?,?)').bind(p.id, delta, refundedAt).run(); }
    catch (e) { if (!/no such table/i.test(String(e?.message || e))) throw e; }
  }
  const d = await one(env, 'SELECT id, number, status FROM documents WHERE id=?', p.document_id);
  const r = await recompute(env, d.id, d.status);
  if (evId) await env.DB.prepare('UPDATE payment_events SET payment_id=?, detail=? WHERE id=?').bind(p.id, redact(`refunded ${(next - prev).toFixed(2)} (total ${next.toFixed(2)})`), evId).run();
  await audit(env, actor, ctx, 'payments.refund', 'document', d.id, { number: d.number, payment_id: p.id, refunded: Math.round((next - prev) * 100) / 100, refunded_total: next, status_from: d.status, status_to: r.status, balance_after: r.balance });
  return { result: 'refunded', payment_id: p.id, refunded_amount: next, status: r.status };
}

/** Office refund. Processor payments: call the provider when the adapter can; otherwise record a refund done in their dashboard. Manual: record only. */
export async function refundPayment(env, actor, a = {}, ctx) {
  if (actor.type === 'agent') throw err(DRAFT_ONLY, 403);
  must(actor, 'admin');
  const p = await one(env, 'SELECT * FROM payments WHERE id=?', a.id);
  if (!p) throw err('Payment not found', 404);
  const left = Math.round((p.amount - (+p.refunded_amount || 0)) * 100) / 100;
  const amt = a.amount == null || a.amount === '' ? left : Math.round(+a.amount * 100) / 100;
  if (!(amt > 0)) throw err('amount must be greater than 0');
  if (cents(amt) > cents(left)) throw err(`Refund ${amt.toFixed(2)} is more than the ${left.toFixed(2)} left on this payment`, 409);
  const adapter = ADAPTERS[p.provider];
  const recordOnly = !adapter || a.record_only === true || adapter.REFUNDS !== 'api';
  if (recordOnly) {
    if (adapter && adapter.REFUNDS === 'dashboard-webhook' && a.record_only !== true) throw err(`Refund this payment in your ${adapter.label} dashboard; it will show here once the webhook arrives.`, 409);
    return applyRefund(env, actor, ctx, p, { amount: amt, provider: p.provider || 'manual' }, null).then(async r => { await env.DB.prepare('INSERT INTO payment_events (provider,event_id,type,payment_id,mode,detail) VALUES (?,?,?,?,?,?)').bind(p.provider || 'manual', `manual-refund:${p.id}:${Date.now()}`, 'refund_recorded', p.id, 'live', redact(`refund recorded by office ${amt.toFixed(2)}${a.note ? ': ' + a.note : ''}`)).run(); return r; });
  }
  const cfg = await loadCfg(env);
  if (cfg.provider !== p.provider) throw err(`${adapter.label} is no longer the selected provider; refund in its dashboard, then use "record a refund done elsewhere"`, 409);
  let r;
  try { r = await adapter.refund(env, cfg, { provider_payment_id: p.provider_payment_id, amount: amt, idem: `RF${p.id}-${cents((+p.refunded_amount || 0) + amt)}`, ip: ctx?.ip }); }
  catch (e) { await audit(env, actor, ctx, 'payments.refund_failed', 'document', p.document_id, { payment_id: p.id, amount: amt, detail: redact(e.message, 160) }); throw err('Refund failed: ' + redact(e.message, 160), e.status || 502); }
  if (r.status === 'failed') { await audit(env, actor, ctx, 'payments.refund_failed', 'document', p.document_id, { payment_id: p.id, amount: amt }); throw err('The provider declined the refund', 409); }
  if (r.status === 'pending') { await audit(env, actor, ctx, 'payments.refund_requested', 'document', p.document_id, { payment_id: p.id, amount: amt, refund_id: r.refund_id }); return { result: 'pending', detail: 'Refund requested; it will show here when the provider confirms it.' }; }
  const evKey = r.refund_id ? 'refund:' + r.refund_id : `refund-api:${p.id}:${Date.now()}`;
  const ins = await env.DB.prepare('INSERT OR IGNORE INTO payment_events (provider,event_id,type,payment_id,mode,detail) VALUES (?,?,?,?,?,?)').bind(p.provider, evKey, 'refund_succeeded', p.id, 'live', 'refund via API').run();
  if (!ins.meta?.changes) return { result: 'duplicate' };
  const evRow = await one(env, 'SELECT id FROM payment_events WHERE provider=? AND event_id=?', p.provider, evKey);
  // Stripe sends charge.refunded with a running total; keep our own total in step so a later webhook is a no-op.
  return applyRefund(env, actor, ctx, p, { amount: amt, provider: p.provider }, evRow.id);
}
/** Invoice view: processor sessions (incl. Test) + whether Pay can be offered. */
export async function invoicePayInfo(env, d) {
  const cfg = await loadCfg(env);
  const sessions = await all(env, 'SELECT id, provider, amount, status, wallet, mode, expires_at, created_by, created_at FROM payment_sessions WHERE document_id=? ORDER BY id DESC LIMIT 20', d.id);
  return { provider: cfg.provider, label: cfg.adapter?.label || null, mode: cfg.mode, configured: isReady(env, cfg), refunds: cfg.adapter?.REFUNDS || null, can_link: isReady(env, cfg) && payable(d) && d.totals.balance > 0, sessions };
}
