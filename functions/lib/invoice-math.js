// Invoice/estimate math. Pure functions, integer cents inside, so totals never drift.
//   line total   = round(qty x unit_price) to the cent
//   subtotal     = sum of line totals (negative lines are allowed and act as credits)
//   discount     = percent of subtotal, or a fixed amount, never more than the subtotal
//   tax          = tax_rate % of the TAXABLE lines after the discount is spread across lines pro rata
//   card fee     = surcharge % of (subtotal - discount + tax) when pay_method is card
//   total        = subtotal - discount + tax + card fee
//   balance      = total - payments
const cents = n => Math.round((+n || 0) * 100 + (n < 0 ? -1e-7 : 1e-7));
const usd = c => Math.round(c) / 100;
export const lineCents = l => cents((+l.qty || 0) * (+l.unit_price || 0));

/** sums: { sub_c, taxable_c } in cents (already summed from rounded line totals). */
export function totalsFromCents({ sub_c, taxable_c }, doc = {}, surchargePct = 0, paid = 0) {
  sub_c = Math.round(sub_c || 0); taxable_c = Math.round(taxable_c || 0);
  let disc_c = 0;
  const dv = +doc.discount_value || 0;
  if (doc.discount_type === 'percent') disc_c = Math.round(sub_c * Math.min(Math.max(dv, 0), 100) / 100);
  else if (doc.discount_type === 'amount') disc_c = cents(Math.max(dv, 0));
  disc_c = sub_c > 0 ? Math.min(disc_c, sub_c) : 0;
  const taxableAfter_c = sub_c > 0 ? taxable_c - Math.round(disc_c * taxable_c / sub_c) : taxable_c;
  const rate = (doc.tax_exempt ? 0 : (+doc.tax_rate || 0));
  const tax_c = Math.max(0, Math.round(taxableAfter_c * rate / 100 + 1e-7));
  const base_c = sub_c - disc_c + tax_c;
  const effectiveSurcharge = doc.card_surcharge_pct_snapshot == null ? (+surchargePct || 0) : Number(doc.card_surcharge_pct_snapshot);
  const sur_c = doc.pay_method === 'card' ? Math.round(base_c * effectiveSurcharge / 100 + 1e-7) : 0;
  const total_c = base_c + sur_c;
  const paid_c = cents(paid);
  return { subtotal: usd(sub_c), discount: usd(disc_c), discount_type: doc.discount_type || null, discount_value: dv,
    taxable: usd(taxableAfter_c), tax_rate: rate, tax: usd(tax_c), tax_exempt: doc.tax_exempt ? 1 : 0,
    card_surcharge_pct: doc.pay_method === 'card' ? effectiveSurcharge : 0, card_surcharge: usd(sur_c),
    total: usd(total_c), paid: usd(paid_c), balance: usd(total_c - paid_c) };
}

export function computeTotals(lines, doc = {}, surchargePct = 0, paid = 0) {
  let sub_c = 0, taxable_c = 0;
  for (const l of lines || []) { const c = lineCents(l); sub_c += c; if (l.taxable === undefined || l.taxable === null || +l.taxable) taxable_c += c; }
  return totalsFromCents({ sub_c, taxable_c }, doc, surchargePct, paid);
}

/** SQL fragment for per-line cents so SQL-summed reports match computeTotals exactly. */
export const SQL_SUB_C = id => `coalesce((SELECT sum(CAST(round(qty*unit_price*100) AS INTEGER)) FROM line_items WHERE document_id=${id}),0)`;
export const SQL_TAXABLE_C = id => `coalesce((SELECT sum(CAST(round(qty*unit_price*100) AS INTEGER)) FROM line_items WHERE document_id=${id} AND taxable=1),0)`;

/** Status after a payment: paid when the balance is zero or less, partial when something is paid. */
export function statusAfterPayment(total, paid) {
  const t = cents(total), p = cents(paid);
  if (t > 0 && p >= t) return 'paid';
  if (p > 0) return 'partial';
  return null;
}

/** SQLite expression: document `alias` total in dollars (subtotal, discount, tax, optional card surcharge). Matches totalsFromCents closely enough for list/report sums. */
export function sqlDocTotal(alias = 'd', surchargePct = 5) {
  const pct = Number(surchargePct) || 0;
  const sub = `coalesce((SELECT sum(CAST(round(li.qty*li.unit_price*100) AS INTEGER)) FROM line_items li WHERE li.document_id=${alias}.id),0)`;
  const taxable = `coalesce((SELECT sum(CAST(round(li.qty*li.unit_price*100) AS INTEGER)) FROM line_items li WHERE li.document_id=${alias}.id AND li.taxable=1),0)`;
  const rawDisc = `CASE WHEN ${alias}.discount_type='percent' THEN CAST(round(${sub} * min(max(coalesce(${alias}.discount_value,0),0),100) / 100.0) AS INTEGER) WHEN ${alias}.discount_type='amount' THEN CAST(round(max(coalesce(${alias}.discount_value,0),0)*100) AS INTEGER) ELSE 0 END`;
  return `(SELECT (base_c + CASE WHEN ${alias}.pay_method='card' THEN CAST(round(base_c * coalesce(${alias}.card_surcharge_pct_snapshot,${pct}) / 100.0) AS INTEGER) ELSE 0 END) / 100.0 FROM (
    SELECT sub_c - disc_c + CASE WHEN coalesce(${alias}.tax_exempt,0) THEN 0 ELSE max(0, CAST(round((CASE WHEN sub_c > 0 THEN taxable_c - CAST(round(disc_c * 1.0 * taxable_c / sub_c) AS INTEGER) ELSE taxable_c END) * coalesce(${alias}.tax_rate,0) / 100.0) AS INTEGER)) END AS base_c
    FROM (SELECT ${sub} AS sub_c, ${taxable} AS taxable_c, CASE WHEN ${sub} > 0 THEN min(${rawDisc}, ${sub}) ELSE 0 END AS disc_c)
  ))`;
}

/** SQLite expression: net live payments on document `alias` (refunds subtracted; test-mode ignored). */
export const sqlDocPaid = (alias = 'd') =>
  `coalesce((SELECT sum(amount - coalesce(refunded_amount,0)) FROM payments WHERE document_id=${alias}.id AND coalesce(mode,'live')='live'),0)`;
