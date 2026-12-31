// v40.35.0 office fixes: due-date aging, overdue list filters, PO carry-through,
// installation permits, customer invoice money fields, and Navigate address choice.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import * as C from '../functions/lib/core.js';
import * as M from '../functions/lib/money.js';
import * as LS from '../functions/lib/list-sort.js';
import { invoicePdfText } from '../functions/lib/invoice-pdf.js';
import { renderInvoiceEmailHtml, renderPublicInvoiceHtml } from '../functions/lib/invoice-email.js';
import { customerNavigateTarget } from '../functions/lib/service-address.js';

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
      return { bind(...a) { return bind(a); }, async first() { return stmt.get(...z) ?? null; }, async all() { return { results: stmt.all(...z) }; }, async run() { return run(); }, runSync: run };
    };
    return bind();
  },
  async batch(xs) { db.exec('BEGIN'); try { const out = xs.map(s => s.runSync()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } }
};
const env = { DB };
const office = { type: 'user', role: 'admin', id: 1, email: 'office@example.com', name: 'Demo Office' };
const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
const shift = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

async function billedInvoice({ customer_id, job_id, due_date, issue_date, amount = 100, name }) {
  const d = await C.createDocument(env, office, { kind: 'invoice', customer_id, job_id, issue_date, due_date, payment_terms: 'Net 30' }, {});
  await C.addLine(env, office, { document_id: d.id, description: name || 'Service', qty: 1, unit_price: amount, taxable: 0 }, {});
  if (name) await C.updateDocument(env, office, { id: d.id, invoice_name: name }, {});
  await C.finalizeDocument(env, office, { id: d.id }, {});
  db.prepare("UPDATE documents SET status='sent', due_date=?, issue_date=? WHERE id=?").run(due_date, issue_date, d.id);
  return C.getDocument(env, office, { id: d.id });
}

// --- aging buckets use the invoice due date, not the invoice date ---
{
  const cust = db.prepare("INSERT INTO customers(name) VALUES('Aging Fixture') RETURNING id").get().id;
  const job = db.prepare("INSERT INTO jobs(customer_id,type,summary,status) VALUES(?,'repair','Aging job','complete') RETURNING id").get(cust).id;
  // Issued 40 days ago, due in 10 days: still current. Old invoice-date aging would put this in 31-60.
  const current = await billedInvoice({ customer_id: cust, job_id: job, issue_date: shift(today, -40), due_date: shift(today, 10), amount: 40, name: 'Not yet due' });
  const d15 = await billedInvoice({ customer_id: cust, job_id: job, issue_date: shift(today, -20), due_date: shift(today, -15), amount: 15, name: 'Fifteen late' });
  const d45 = await billedInvoice({ customer_id: cust, job_id: job, issue_date: shift(today, -50), due_date: shift(today, -45), amount: 45, name: 'Forty-five late' });
  const d75 = await billedInvoice({ customer_id: cust, job_id: job, issue_date: shift(today, -80), due_date: shift(today, -75), amount: 75, name: 'Seventy-five late' });
  const d120 = await billedInvoice({ customer_id: cust, job_id: job, issue_date: shift(today, -130), due_date: shift(today, -120), amount: 120, name: 'One-twenty late' });

  const report = await M.report(env, office, { range: 'ytd', as_of: today });
  const row = report.aging.customers.find(c => c.customer_id === cust);
  assert.ok(row, 'aging includes the fixture customer');
  assert.equal(row.current, 40);
  assert.equal(row.d1_30, 15);
  assert.equal(row.d31_60, 45);
  assert.equal(row.d61_90, 75);
  assert.equal(row.d90_plus, 120);
  const byId = Object.fromEntries(row.invoices.map(i => [i.document_id, i]));
  assert.equal(byId[current.id].bucket, 'current');
  assert.equal(byId[current.id].days_overdue, 0);
  assert.equal(byId[d15.id].days_overdue, 15);
  assert.equal(byId[d45.id].bucket, 'd31_60');
  assert.equal(byId[d75.id].bucket, 'd61_90');
  assert.equal(byId[d120.id].bucket, 'd90_plus');
  assert.equal(byId[d120.id].days_overdue, 120);
  console.log('PASS aging buckets follow each invoice due date');
}

// --- invoice list overdue filters and most-overdue sort ---
{
  const listed = await C.listDocuments(env, office, { list_view: 'invoices', list_filter: 'overdue_31_60', paged: '1', sort: 'overdue_desc', limit: 50 });
  assert.ok(listed.items.length >= 1);
  assert.ok(listed.items.every(d => d.days_overdue >= 31 && d.days_overdue <= 60));
  const sorted = await C.listDocuments(env, office, { list_view: 'invoices', list_filter: 'overdue', paged: '1', sort: 'overdue_desc', limit: 50 });
  const days = sorted.items.map(d => d.days_overdue);
  assert.deepEqual(days, [...days].sort((a, b) => b - a));
  assert.ok(LS.DOC_SORTS.overdue_desc);
  assert.ok(LS.DOC_FILTERS.invoices.overdue_1_30);
  console.log('PASS overdue aging filters and most-overdue sort');
}

// --- customer PO copies from the job onto a new invoice ---
{
  const cust = db.prepare("INSERT INTO customers(name) VALUES('PO Fixture') RETURNING id").get().id;
  const job = await C.createJob(env, office, { customer_id: cust, summary: 'PO job', type: 'repair', create_anyway: true, customer_po: 'PO-7781' }, {});
  assert.equal(job.customer_po, 'PO-7781');
  const inv = await C.createDocument(env, office, { kind: 'invoice', job_id: job.id }, {});
  assert.equal(inv.customer_po, 'PO-7781');
  await C.updateJob(env, office, { id: job.id, customer_po: 'PO-7781-REV' }, {});
  const again = await C.getJob(env, office, { id: job.id });
  assert.equal(again.customer_po, 'PO-7781-REV');
  const kept = await C.getDocument(env, office, { id: inv.id });
  assert.equal(kept.customer_po, 'PO-7781', 'invoice keeps the PO copied at create time');
  console.log('PASS customer PO saves on the job and copies onto the invoice');
}

// --- installation permit fields ---
{
  const cust = db.prepare("INSERT INTO customers(name) VALUES('Permit Fixture') RETURNING id").get().id;
  const job = await C.createJob(env, office, { customer_id: cust, summary: 'New condenser', type: 'install', label: 'INSTALL', create_anyway: true }, {});
  const saved = await C.updateJob(env, office, {
    id: job.id, permit_number: 'P-2026-19', permit_jurisdiction: 'City of Tucson',
    permit_status: 'issued', inspection_date: '2026-12-18'
  }, {});
  assert.equal(saved.permit_number, 'P-2026-19');
  assert.equal(saved.permit_jurisdiction, 'City of Tucson');
  assert.equal(saved.permit_status, 'issued');
  assert.equal(saved.inspection_date, '2026-12-18');
  console.log('PASS installation permit fields save on the job');
}

// --- customer invoice list includes date, amount, balance, due date ---
{
  const cust = db.prepare('SELECT customer_id FROM documents WHERE id=3').get().customer_id;
  const c = await C.getCustomer(env, office, { id: cust });
  const inv = (c.documents || []).find(d => d.kind === 'invoice');
  assert.ok(inv, 'customer has an invoice');
  assert.ok(inv.issue_date || inv.created_at);
  assert.equal(typeof inv.total, 'number');
  assert.equal(typeof inv.balance, 'number');
  assert.ok('due_date' in inv);
  console.log('PASS customer documents include date, amount, balance and due date');
}

// --- Navigate prefers a service location over the billing address ---
{
  const target = customerNavigateTarget({
    billing_address: '1 Billing Rd', billing_city: 'Tucson', billing_state: 'AZ', billing_zip: '85701',
    locations: [
      { id: 1, role: 'main', is_main: 1, address: '1 Billing Rd', city: 'Tucson', state: 'AZ', zip: '85701' },
      { id: 2, role: 'service', is_main: 0, address: '88 Service Way', city: 'Marana', state: 'AZ', zip: '85743', lat: 32.4, lng: -111.1 }
    ],
    open_requests: [{ id: 9, location_id: 2 }]
  });
  assert.match(target.maps, /88(%20|\+)Service(%20|\+)Way/);
  assert.doesNotMatch(target.maps, /Billing/);
  const fallback = customerNavigateTarget({
    billing_address: '1 Billing Rd', billing_city: 'Tucson',
    locations: [{ id: 1, role: 'main', is_main: 1, address: '1 Billing Rd', city: 'Tucson' }],
    open_requests: []
  });
  assert.match(fallback.maps, /Billing/);
  console.log('PASS Navigate prefers the service or job address');
}

// --- invoice name and PO appear on PDF, print, public page and email ---
{
  const inv = {
    kind: 'invoice', number: 'INV-100', invoice_name: 'Rooftop belt', customer_po: 'PO-7781',
    customer: 'Pat', issue_date: '2026-12-01', due_date: '2026-12-31', payment_terms: 'Net 30',
    lines: [{ name: 'Belt', qty: 1, unit_price: 50, line_total: 50 }],
    totals: { subtotal: 50, total: 50, tax: 0, tax_rate: 0 }
  };
  const pdf = invoicePdfText(inv);
  assert.match(pdf, /Rooftop belt/);
  assert.match(pdf, /PO-7781/);
  const email = renderInvoiceEmailHtml(inv, { subject: 'Invoice', body: 'Hello', link: 'https://example.test/invoice/abc' });
  assert.match(email, /Rooftop belt/);
  assert.match(email, /PO-7781/);
  const page = renderPublicInvoiceHtml(inv);
  assert.match(page, /Rooftop belt/);
  assert.match(page, /PO-7781/);
  console.log('PASS invoice name and PO appear on customer copies');
}

{
  const jobCols = db.prepare('PRAGMA table_info(jobs)').all().map(c => c.name);
  const docCols = db.prepare('PRAGMA table_info(documents)').all().map(c => c.name);
  for (const col of ['customer_po', 'permit_number', 'permit_jurisdiction', 'permit_status', 'inspection_date']) {
    assert.ok(jobCols.includes(col), 'jobs.' + col);
  }
  assert.ok(docCols.includes('customer_po'), 'documents.customer_po');
  console.log('PASS migration adds PO and permit columns');
}

assert.equal(existsSync(new URL('../public/vendor/ocr/tesseract-core-lstm.wasm', import.meta.url)), false, 'duplicate OCR wasm is removed');
assert.equal(existsSync(new URL('../public/vendor/ocr/tesseract-core-lstm.wasm.js', import.meta.url)), true, 'embedded OCR core stays');
console.log('PASS duplicate OCR binary is gone and the referenced core remains');

console.log('v40.35.0 office tests finished');
