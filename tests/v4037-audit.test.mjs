// v40.37.0 audit fixes: payment idempotency, draft expiry and cross-tab clear,
// permit clearing, Navigate priority, and customer-creation idempotency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import * as C from '../functions/lib/core.js';
import * as M from '../functions/lib/money.js';
import * as PAY from '../functions/lib/payments/index.js';
import { recovery, purgeExpiredDrafts } from '../public/recovery.js';
import { customerNavigateChoice } from '../public/navigate.js';

const db = new DatabaseSync(':memory:');
for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()) {
  db.exec(readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8'));
}
db.exec(readFileSync(new URL('../seed/demo.sql', import.meta.url), 'utf8'));
db.exec('PRAGMA foreign_keys=ON');

const DB = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    const bind = (args = []) => {
      const numbered = [...sql.matchAll(/\?(\d+)/g)].map(x => +x[1]);
      const z = numbered.length ? [Object.fromEntries([...new Set(numbered)].map(i => ['?' + i, args[i - 1]]))] : args.map(v => v === undefined ? null : typeof v === 'boolean' ? +v : v);
      const run = () => {
        const r = stmt.run(...z);
        return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      };
      const exec = () => {
        if (/\bRETURNING\b/i.test(sql)) {
          const row = stmt.get(...z) ?? null;
          return { results: row ? [row] : [], meta: { changes: row ? 1 : 0, last_row_id: Number(row?.id || 0) } };
        }
        return run();
      };
      return { bind(...a) { return bind(a); }, async first() { return stmt.get(...z) ?? null; }, async all() { return { results: stmt.all(...z) }; }, async run() { return exec(); }, runSync: exec };
    };
    return bind();
  },
  async batch(xs) { db.exec('BEGIN'); try { const out = xs.map(s => s.runSync()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } }
};
const env = { DB };
const office = { type: 'user', role: 'admin', id: 1, email: 'office@example.com', name: 'Demo Office' };
const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
const shift = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

class Store {
  setItem(k, v) { this[k] = String(v); }
  getItem(k) { return this[k] ?? null; }
  removeItem(k) { delete this[k]; }
}
function installStores() {
  globalThis.window = globalThis;
  globalThis.sessionStorage = new Store();
  globalThis.localStorage = new Store();
}

async function billedInvoice({ amount = 100, due_date, issue_date } = {}) {
  const cust = db.prepare("INSERT INTO customers(name) VALUES('Pay Fixture') RETURNING id").get().id;
  const job = db.prepare("INSERT INTO jobs(customer_id,type,summary,status) VALUES(?,'repair','Pay job','complete') RETURNING id").get(cust).id;
  const d = await C.createDocument(env, office, { kind: 'invoice', customer_id: cust, job_id: job, issue_date: issue_date || today, due_date: due_date || today, payment_terms: 'Net 30' }, {});
  await C.addLine(env, office, { document_id: d.id, description: 'Service', qty: 1, unit_price: amount, taxable: 0 }, {});
  await C.finalizeDocument(env, office, { id: d.id }, {});
  db.prepare("UPDATE documents SET status='sent', due_date=?, issue_date=?, finalized_at=? WHERE id=?").run(due_date || today, issue_date || today, (issue_date || today) + 'T18:00:00Z', d.id);
  return C.getDocument(env, office, { id: d.id });
}

test('manual payment retries with the same idempotency key record once', async () => {
  const inv = await billedInvoice({ amount: 200 });
  const first = await C.recordPayment(env, office, { id: inv.id, amount: 50, method: 'cash', idempotency_key: 'pay-retry-1' }, {});
  const second = await C.recordPayment(env, office, { id: inv.id, amount: 50, method: 'cash', idempotency_key: 'pay-retry-1' }, {});
  const n = db.prepare('SELECT count(*) n FROM payments WHERE document_id=?').get(inv.id).n;
  assert.equal(n, 1);
  assert.equal(first.totals.paid, 50);
  assert.equal(second.totals.paid, 50);
  assert.equal(second.totals.balance, 150);
});

test('concurrent partial payments cannot exceed the remaining balance', async () => {
  const inv = await billedInvoice({ amount: 100 });
  const results = await Promise.allSettled([
    C.recordPayment(env, office, { id: inv.id, amount: 80, method: 'cash', idempotency_key: 'pay-a' }, {}),
    C.recordPayment(env, office, { id: inv.id, amount: 80, method: 'check', idempotency_key: 'pay-b' }, {}),
  ]);
  const paid = db.prepare('SELECT coalesce(sum(amount),0) s FROM payments WHERE document_id=?').get(inv.id).s;
  assert.ok(paid <= 100.001, 'recorded payments stay within the invoice total');
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected').length, 1);
});

test('customer creation retries with the same idempotency key return the first customer', async () => {
  const body = { name: 'Idempotent Customer', phone: '5205550199', email: 'idem@example.test', address: '10 Test Ave', city: 'Tucson', state: 'AZ', zip: '85701', lat: 32.2, lng: -110.9, idempotency_key: 'cust-1' };
  const a = await C.createCustomer(env, office, body, {});
  const b = await C.createCustomer(env, office, body, {});
  assert.equal(a.id, b.id);
  const n = db.prepare("SELECT count(*) n FROM customers WHERE name='Idempotent Customer'").get().n;
  assert.equal(n, 1);
  const audits = db.prepare("SELECT count(*) n FROM audit_log WHERE action='customer.create' AND entity_id=?").get(a.id).n;
  assert.equal(audits, 1);
});

test('permit fields can be cleared and saved empty', async () => {
  const cust = db.prepare("INSERT INTO customers(name) VALUES('Permit Clear') RETURNING id").get().id;
  const job = await C.createJob(env, office, { customer_id: cust, summary: 'Install', type: 'install', label: 'INSTALL', create_anyway: true }, {});
  await C.updateJob(env, office, { id: job.id, permit_number: 'P-1', permit_jurisdiction: 'Tucson', permit_status: 'issued', inspection_date: '2026-12-18' }, {});
  const cleared = await C.updateJob(env, office, { id: job.id, permit_number: '', permit_jurisdiction: '', permit_status: '', inspection_date: '' }, {});
  assert.equal(cleared.permit_number, null);
  assert.equal(cleared.permit_jurisdiction, null);
  assert.equal(cleared.permit_status, null);
  assert.equal(cleared.inspection_date, null);
});

test('Navigate prefers the open job service address, then a service location, then billing', () => {
  const jobFirst = customerNavigateChoice({
    billing_address: '1 Billing Rd', billing_city: 'Tucson', billing_state: 'AZ', billing_zip: '85701',
    locations: [
      { id: 1, role: 'main', is_main: 1, address: '1 Billing Rd', city: 'Tucson', state: 'AZ', zip: '85701' },
      { id: 2, role: 'service', is_main: 0, address: '88 Older Property', city: 'Marana', state: 'AZ', zip: '85743' },
      { id: 3, role: 'service', is_main: 0, address: '12 Open Job St', city: 'Tucson', state: 'AZ', zip: '85705' },
    ],
    open_requests: [{ id: 9, location_id: 3 }],
  });
  assert.match(jobFirst.maps, /12(%20|\+)Open(%20|\+)Job(%20|\+)St/);
  assert.doesNotMatch(jobFirst.maps, /Older/);
  const serviceNext = customerNavigateChoice({
    billing_address: '1 Billing Rd', billing_city: 'Tucson',
    locations: [
      { id: 1, role: 'main', is_main: 1, address: '1 Billing Rd', city: 'Tucson' },
      { id: 2, role: 'service', is_main: 0, address: '88 Service Way', city: 'Marana' },
    ],
    open_requests: [],
  });
  assert.match(serviceNext.maps, /88(%20|\+)Service(%20|\+)Way/);
  const billingLast = customerNavigateChoice({
    billing_address: '1 Billing Rd', billing_city: 'Tucson',
    locations: [{ id: 1, role: 'main', is_main: 1, address: '1 Billing Rd', city: 'Tucson' }],
    open_requests: [],
  });
  assert.match(billingLast.maps, /Billing/);
});

test('expired in-memory drafts are not restored, and other employees expired drafts are purged', () => {
  installStores();
  const a = recovery('/fsm', 4);
  a.draft('customer').write({ name: 'Keep' });
  const live = a.draft('customer').read();
  assert.equal(live.name, 'Keep');
  const realNow = Date.now;
  Date.now = () => realNow() + 86400000 + 1000;
  try {
    assert.equal(a.draft('customer').read(), undefined, 'memory copy must honor expiry');
  } finally { Date.now = realNow; }

  sessionStorage.setItem('fsm-recovery:/fsm:9:customer', JSON.stringify({ value: { name: 'Old' }, expires: 1 }));
  sessionStorage.setItem('fsm-recovery:/fsm:9:note', JSON.stringify({ value: { body: 'gone' }, expires: Date.now() + 60000 }));
  purgeExpiredDrafts('/fsm');
  assert.equal(sessionStorage.getItem('fsm-recovery:/fsm:9:customer'), null);
  assert.ok(sessionStorage.getItem('fsm-recovery:/fsm:9:note'));
});

test('clearing drafts notifies other tabs and drops every stored recovery key for that employee', async () => {
  installStores();
  const seen = [];
  globalThis.BroadcastChannel = class {
    constructor(name) { this.name = name; BroadcastChannel.instances.push(this); }
    postMessage(msg) { for (const ch of BroadcastChannel.instances) if (ch !== this && ch.name === this.name) ch.onmessage?.({ data: msg }); }
    close() {}
  };
  BroadcastChannel.instances = [];
  const tabA = recovery('/fsm', 7);
  const tabB = recovery('/fsm', 7);
  tabB.onClear = () => seen.push('cleared');
  tabA.draft('customer').write({ name: 'Shared' });
  tabA.clear();
  assert.equal(tabB.draft('customer').read(), undefined);
  assert.equal(Object.keys(sessionStorage).filter(k => k.startsWith('fsm-recovery:/fsm:7:')).length, 0);
});

test('historical money reports keep as-of overdue days and ignore later refunds', async () => {
  const due = shift(today, -20);
  const issued = shift(today, -40);
  const inv = await billedInvoice({ amount: 100, due_date: due, issue_date: issued });
  await C.recordPayment(env, office, { id: inv.id, amount: 100, method: 'cash', paid_at: shift(today, -5), idempotency_key: 'hist-pay' }, {});
  const payId = db.prepare('SELECT id FROM payments WHERE document_id=?').get(inv.id).id;
  await PAY.refundPayment(env, office, { id: payId, amount: 40, record_only: true }, {});
  db.prepare('UPDATE payment_refunds SET refunded_at=? WHERE payment_id=?').run(today, payId);

  const asOfPaid = await M.report(env, office, { range: 'ytd', as_of: shift(today, -5) });
  const rowPaid = asOfPaid.aging.customers.flatMap(c => c.invoices).find(i => i.document_id === inv.id);
  assert.equal(rowPaid, undefined, 'invoice paid as of that day is not outstanding');

  const asOfOpen = await M.report(env, office, { range: 'ytd', as_of: shift(today, -10) });
  const rowOpen = asOfOpen.aging.customers.flatMap(c => c.invoices).find(i => i.document_id === inv.id);
  assert.ok(rowOpen, 'invoice was outstanding before the payment');
  assert.equal(rowOpen.days_overdue, 10);
  assert.ok(rowOpen.days_overdue > 0);

  const payDay = shift(today, -5);
  const onPayDay = await M.report(env, office, { from: payDay, to: payDay, as_of: payDay });
  const yesterday = await M.report(env, office, { from: shift(today, -40), to: shift(today, -1), as_of: shift(today, -1) });
  const todayReport = await M.report(env, office, { from: shift(today, -40), to: today, as_of: today });
  assert.equal(yesterday.aging.customers.flatMap(c => c.invoices).find(i => i.document_id === inv.id), undefined, 'yesterday the invoice was paid and the refund had not happened');
  const refundRow = db.prepare('SELECT amount, refunded_at FROM payment_refunds WHERE payment_id=?').get(payId);
  assert.equal(refundRow.amount, 40);
  assert.equal(refundRow.refunded_at, today);
  const outstandingToday = todayReport.aging.customers.flatMap(c => c.invoices).find(i => i.document_id === inv.id);
  assert.ok(outstandingToday, 'refund reopens the balance as of today');
  assert.equal(outstandingToday.balance, 40);
  assert.ok(onPayDay.totals.collected >= 100, 'the payment still counts on its own day');
});

test('new documents copy the job PO in the create write', async () => {
  const cust = db.prepare("INSERT INTO customers(name) VALUES('PO Batch') RETURNING id").get().id;
  const job = await C.createJob(env, office, { customer_id: cust, summary: 'PO job', type: 'repair', create_anyway: true, customer_po: 'PO-9001' }, {});
  const inv = await C.createDocument(env, office, { kind: 'invoice', job_id: job.id }, {});
  assert.equal(inv.customer_po, 'PO-9001');
  const raw = db.prepare('SELECT customer_po FROM documents WHERE id=?').get(inv.id);
  assert.equal(raw.customer_po, 'PO-9001');
});
