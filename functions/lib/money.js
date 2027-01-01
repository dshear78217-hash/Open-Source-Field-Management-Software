import { isOverdue, daysOverdue, daysPastDue, agingBucket } from './overdue.js';
// Money view: read-only reporting computed from FSM invoices and payments. QuickBooks stays the official books; nothing here posts or changes anything.
// Invoices counted: kind=invoice with status final / sent / paid (drafts and void are ignored). Invoice date = finalized date (Arizona), else created date.
import { must, err, all, getWorkflow } from './core.js';
import { totalsFromCents, SQL_SUB_C, SQL_TAXABLE_C } from './invoice-math.js';
import { jobNo } from './numbers.js';

const AZ = ms => new Date(ms - 7 * 3600e3).toISOString().slice(0, 10);   // America/Phoenix has no DST
const r2 = n => Math.round((n + 1e-9) * 100) / 100;
const day = ts => ts ? AZ(Date.parse(ts)) : null;
const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);
export const BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'];
const bucketOfDue = (due, asOf) => agingBucket(daysPastDue(due, asOf));

export function resolveRange(a = {}) {
  const today = AZ(Date.now()), [y, m] = today.split('-').map(Number), pad = n => String(n).padStart(2, '0');
  const last = (yy, mm) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  let from = a.from, to = a.to;
  if (a.range === 'last_month') { const pm = m === 1 ? 12 : m - 1, py = m === 1 ? y - 1 : y; from = `${py}-${pad(pm)}-01`; to = `${py}-${pad(pm)}-${pad(last(py, pm))}`; }
  else if (a.range === 'ytd') { from = `${y}-01-01`; to = today; }
  else if (a.range === 'this_month' || (!from && !to)) { from = `${y}-${pad(m)}-01`; to = today; }
  from = from || '1970-01-01'; to = to || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw err('from and to must be YYYY-MM-DD');
  if (from > to) throw err('from must be on or before to');
  return { from, to, timezone: 'America/Phoenix', as_of: /^\d{4}-\d{2}-\d{2}$/.test(a.as_of || '') ? a.as_of : (to > today ? today : to) };
}

/** Everything in one pass: totals, A/R aging, sales (by tech, job type, month), payments by method, sales tax by month. */
export async function report(env, actor, a = {}) {
  if (actor.type === 'user' ? actor.role !== 'admin' : !actor.scopes?.includes('read')) throw err('The Money view is for the office only', 403);
  if (actor.auth === 'anon') throw err('Sign in to see the Money view. It is not part of the public demo.', 401);
  must(actor, 'read');
  const rg = resolveRange(a), terms = Math.max(0, Math.min(+a.terms_days || 0, 120));
  const wf = await getWorkflow(env);
  const docs = await all(env, `SELECT d.id,d.kind,d.number,d.customer_id,d.job_id,d.status,d.due_date,d.pay_method,d.tax_rate,d.tax_exempt,d.card_surcharge_pct_snapshot,d.finalized_at,d.created_at,c.name customer,
      j.tech_id,j.job_number,u.name tech,coalesce(j.label,j.type) job_type,
      d.discount_type,d.discount_value,
      ${SQL_SUB_C('d.id')} sub_c, ${SQL_TAXABLE_C('d.id')} taxable_c
    FROM documents d JOIN customers c ON c.id=d.customer_id LEFT JOIN jobs j ON j.id=d.job_id LEFT JOIN users u ON u.id=j.tech_id
    WHERE d.kind='invoice' AND d.status IN ('final','sent','partial','paid')`);
  const pays = await all(env, "SELECT p.*, d.number FROM payments p JOIN documents d ON d.id=p.document_id WHERE coalesce(p.mode,'live')='live'");
  let refunds = [];
  try { refunds = await all(env, 'SELECT payment_id, amount, refunded_at FROM payment_refunds'); }
  catch (e) { if (!/no such table/i.test(String(e?.message || e))) throw e; }
  const refundsByPay = {};
  for (const r of refunds) (refundsByPay[r.payment_id] ||= []).push(r);
  const refundedAsOf = (p, asOf) => {
    const rows = refundsByPay[p.id];
    if (rows?.length) return rows.filter(r => String(r.refunded_at).slice(0, 10) <= asOf).reduce((s, r) => s + (+r.amount || 0), 0);
    return asOf >= AZ(Date.now()) ? (+p.refunded_amount || 0) : 0;
  };
  const netAsOf = (p, asOf) => r2((+p.amount || 0) - refundedAsOf(p, asOf));
  const paidBy = {};
  const inv = new Map();
  for (const d of docs) {
    const t = totalsFromCents(d, d, wf.card_surcharge_pct);
    inv.set(d.id, { ...d, sub: r2(t.subtotal - t.discount), discount: t.discount, taxable: t.taxable, date: day(d.finalized_at || d.created_at), tax: r2(t.tax), surcharge: r2(t.card_surcharge), total: r2(t.total) });
  }
  for (const p of pays) (paidBy[p.document_id] ||= []).push(p);
  const inRange = d => d.date >= rg.from && d.date <= rg.to;
  const month = d => d.slice(0, 7);
  const add = (map, key, f) => { const o = (map[key] ||= { key, invoices: 0, sales: 0, tax: 0, total: 0 }); f(o); return o; };

  // Totals
  const rangeInv = [...inv.values()].filter(inRange);
  const collectedPays = pays.filter(p => p.paid_at >= rg.from && p.paid_at <= rg.to);
  const collectedRefunds = refunds.filter(r => String(r.refunded_at).slice(0, 10) >= rg.from && String(r.refunded_at).slice(0, 10) <= rg.to);
  const collected = collectedPays.map(p => ({ ...p, amount: r2(+p.amount || 0) }));
  // A/R as of a date: invoices dated on/before as_of, minus payments on/before as_of
  const ar = { totals: Object.fromEntries(BUCKETS.map(b => [b, 0])), customers: {} };
  for (const d of inv.values()) {
    if (d.date > rg.as_of) continue;
    const paid = (paidBy[d.id] || []).filter(p => p.paid_at <= rg.as_of).reduce((s, p) => s + netAsOf(p, rg.as_of), 0);
    const bal = r2(d.total - paid);
    if (bal <= 0.004) continue;
    const past = daysPastDue(d.due_date, rg.as_of);
    const b = bucketOfDue(d.due_date, rg.as_of);
    ar.totals[b] = r2(ar.totals[b] + bal);
    const c = (ar.customers[d.customer_id] ||= { customer_id: d.customer_id, customer: d.customer, ...Object.fromEntries(BUCKETS.map(x => [x, 0])), total: 0, invoices: [] });
    c[b] = r2(c[b] + bal); c.total = r2(c.total + bal);
    c.invoices.push({ document_id: d.id, number: d.number, date: d.date, due_date: d.due_date || null, job_no: d.job_number || null, total: d.total, balance: bal, age_days: dayDiff(rg.as_of, d.date), days_overdue: past, bucket: b });
  }
  const outstanding = r2(Object.values(ar.totals).reduce((s, x) => s + x, 0));
  // v40.29.0: overdue uses the same rule as the Invoices tab (sent/final/partial, balance > 0, due date before the as-of day).
  const overdue = { count: 0, total: 0, as_of: rg.as_of, invoices: [] };
  for (const c of Object.values(ar.customers)) for (const i of c.invoices) {
    const d = inv.get(i.document_id);
    i.due_date = d?.due_date || null;
    i.days_overdue = daysPastDue(d?.due_date, rg.as_of);
    i.overdue = i.balance > 0.004 && i.days_overdue > 0;
    if (i.overdue) { overdue.count++; overdue.total = r2(overdue.total + i.balance); overdue.invoices.push({ document_id: i.document_id, number: i.number, customer: c.customer, due_date: i.due_date, balance: i.balance, days_overdue: i.days_overdue }); }
  }
  overdue.invoices.sort((a, b) => b.days_overdue - a.days_overdue);

  // Sales (ex tax, ex card fee) in range
  const byTech = {}, byType = {}, byMonth = {}, taxM = {};
  for (const d of rangeInv) {
    const t = d.tech || 'Unassigned', ty = d.job_type ? d.job_type.replace(/_/g, ' ').toLowerCase().replace(/^./, c => c.toUpperCase()) : 'No job';
    for (const [m, k] of [[byTech, t], [byType, ty], [byMonth, month(d.date)]]) add(m, k, o => { o.invoices++; o.sales = r2(o.sales + d.sub); o.tax = r2(o.tax + d.tax); o.total = r2(o.total + d.total); });
    const paidTo = (paidBy[d.id] || []).reduce((s, p) => s + netAsOf(p, rg.as_of), 0), frac = d.total > 0 ? Math.min(1, paidTo / d.total) : 0;
    const tm = (taxM[month(d.date)] ||= { month: month(d.date), invoices: 0, taxable_sales: 0, tax_billed: 0, tax_collected: 0 });
    tm.invoices++; tm.taxable_sales = r2(tm.taxable_sales + d.taxable); tm.tax_billed = r2(tm.tax_billed + d.tax); tm.tax_collected = r2(tm.tax_collected + d.tax * frac);
  }
  // Payments by method + card fees collected
  const byMethod = {}; let cardFees = 0;
  for (const p of collected) {
    const m = p.method || 'other', d = inv.get(p.document_id);
    const fee = m === 'card' && d && d.total > 0 ? p.amount * d.surcharge / d.total : 0;
    cardFees += fee;
    const o = (byMethod[m] ||= { method: m, payments: 0, amount: 0, card_fees: 0 }); o.payments++; o.amount = r2(o.amount + p.amount); o.card_fees = r2(o.card_fees + fee);
  }
  for (const r of collectedRefunds) {
    const p = pays.find(x => x.id === r.payment_id);
    const m = p?.method || 'other';
    const o = (byMethod[m] ||= { method: m, payments: 0, amount: 0, card_fees: 0 });
    o.amount = r2(o.amount - (+r.amount || 0));
  }
  const sortKey = (o, k) => Object.values(o).sort((a, b) => String(a[k]).localeCompare(String(b[k])));
  return {
    range: rg, terms_days: terms, note: 'Reporting only, computed from FSM invoices and payments. QuickBooks is the official books. Sales are before tax and card fees. Drafts and voided invoices are ignored.',
    totals: { invoiced: r2(rangeInv.reduce((s, d) => s + d.total, 0)), invoices: rangeInv.length, collected: r2(collected.reduce((s, p) => s + p.amount, 0) - collectedRefunds.reduce((s, r) => s + (+r.amount || 0), 0)), payments: collected.length, outstanding, overdue_count: overdue.count, overdue_total: overdue.total, card_fees_collected: r2(cardFees),
      sales_before_tax: r2(rangeInv.reduce((s, d) => s + d.sub, 0)), tax_billed: r2(rangeInv.reduce((s, d) => s + d.tax, 0)) },
    aging: { as_of: rg.as_of, buckets: ar.totals, overdue, customers: Object.values(ar.customers).sort((a, b) => b.total - a.total) },
    sales: { by_tech: Object.values(byTech).sort((a, b) => b.sales - a.sales), by_job_type: Object.values(byType).sort((a, b) => b.sales - a.sales), by_month: sortKey(byMonth, 'key') },
    payments: { by_method: Object.values(byMethod).sort((a, b) => b.amount - a.amount), card_fees_collected: r2(cardFees), card_fee_pct: wf.card_surcharge_pct },
    sales_tax: { by_month: sortKey(taxM, 'month'), note: 'Filing reference only: confirm rates and amounts with your tax return / QuickBooks.' },
  };
}

// ---------------- CSV (formula-neutralised) ----------------
const cell = v => {
  if (v == null) return '';
  if (typeof v === 'number') return String(v);
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;   // stop spreadsheet formulas
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export const toCsv = rows => rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
export const TABLES = ['aging', 'aging_invoices', 'by_tech', 'by_job_type', 'by_month', 'payments', 'sales_tax'];
export async function csv(env, actor, a = {}) {
  const t = a.table;
  if (!TABLES.includes(t)) throw err(`table must be one of ${TABLES.join(', ')}`);
  const r = await report(env, actor, a);
  const sales = k => [[k === 'by_month' ? 'Month' : k === 'by_tech' ? 'Tech' : 'Job type', 'Invoices', 'Sales before tax', 'Tax', 'Total'], ...r.sales[k].map(o => [o.key, o.invoices, o.sales, o.tax, o.total])];
  const rows = {
    aging: [['Customer', 'Current', '1-30', '31-60', '61-90', '90+', 'Total'], ...r.aging.customers.map(c => [c.customer, ...BUCKETS.map(b => c[b]), c.total]), ['TOTAL', ...BUCKETS.map(b => r.aging.buckets[b]), r.totals.outstanding]],
    aging_invoices: [['Customer', 'Invoice', 'Invoice date', 'Due date', 'Days overdue', 'Bucket', 'Total', 'Balance'], ...r.aging.customers.flatMap(c => c.invoices.map(i => [c.customer, i.number, i.date, i.due_date, i.days_overdue, i.bucket, i.total, i.balance]))],
    by_tech: sales('by_tech'), by_job_type: sales('by_job_type'), by_month: sales('by_month'),
    payments: [['Method', 'Payments', 'Amount', 'Card fees included'], ...r.payments.by_method.map(m => [m.method, m.payments, m.amount, m.card_fees])],
    sales_tax: [['Month', 'Invoices', 'Taxable sales', 'Tax billed', 'Tax collected (paid share)'], ...r.sales_tax.by_month.map(m => [m.month, m.invoices, m.taxable_sales, m.tax_billed, m.tax_collected])],
  }[t];
  return { __raw: { body: toCsv(rows), contentType: 'text/csv; charset=utf-8', filename: `money-${t}-${r.range.from}_to_${r.range.to}.csv` } };
}
