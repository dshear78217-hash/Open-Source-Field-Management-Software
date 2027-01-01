import { BRAND } from '../../public/brand.js';
// Internal job costing: STAFF ONLY (office admins and import-scope keys). Nothing here is ever part of an invoice, estimate, print view or customer-facing output.
import { must, err, one, all, getDocument, getWorkflow, canSeeCost, stripCost } from './core.js';
import { computeTotals } from './invoice-math.js';

const r2 = n => Math.round((+n || 0) * 100 + 1e-7) / 100;
function needCost(actor) { must(actor, 'read'); if (!canSeeCost(actor)) throw err('Cost and margin are visible to office admins only', 403); }

function costLines(lines) {
  let cost = 0, rev = 0, missing = 0;
  const out = lines.map(l => {
    const qty = +l.qty || 0, lineTotal = r2(qty * (+l.unit_price || 0)), hasCost = l.unit_cost !== null && l.unit_cost !== undefined;
    const lineCost = hasCost ? r2(qty * l.unit_cost) : null;
    rev += lineTotal; if (hasCost) cost += lineCost; else missing++;
    return { id: l.id, name: l.name || l.description, qty, unit_price: l.unit_price, line_total: lineTotal, unit_cost: hasCost ? l.unit_cost : null, cost_category: l.cost_category || null, line_cost: lineCost,
      margin: hasCost ? r2(lineTotal - lineCost) : null, margin_pct: hasCost && lineTotal > 0 ? Math.round((lineTotal - lineCost) / lineTotal * 1000) / 10 : null };
  });
  return { lines: out, cost: r2(cost), lines_total: r2(rev), lines_missing_cost: missing };
}

/** Cost, margin and per-line snapshot for one invoice/estimate. */
export async function getDocumentCosts(env, actor, { id }) {
  needCost(actor);
  const d = await getDocument(env, actor, { id, internal: true });
  const c = costLines(d.lines);
  const rev = d.totals.subtotal - d.totals.discount;   // what the customer pays before tax and card fee
  return { document_id: d.id, number: d.number, kind: d.kind, status: d.status, revenue: r2(rev), cost: c.cost, margin: r2(rev - c.cost), margin_pct: rev > 0 ? Math.round((rev - c.cost) / rev * 1000) / 10 : null,
    lines_missing_cost: c.lines_missing_cost, note: c.lines_missing_cost ? `${c.lines_missing_cost} line(s) have no cost recorded; margin counts them as zero cost` : null, lines: c.lines };
}

/** Job cost and margin across the job's non-void invoices. */
export async function getJobCosts(env, actor, { id }) {
  needCost(actor);
  const j = await one(env, 'SELECT id, job_number FROM jobs WHERE id=?', id);
  if (!j) throw err('Job not found', 404);
  const docs = await all(env, "SELECT id FROM documents WHERE job_id=? AND kind='invoice' AND status!='void' ORDER BY id", id);
  let revenue = 0, cost = 0, missing = 0; const out = [];
  for (const d of docs) { const x = await getDocumentCosts(env, actor, { id: d.id }); revenue += x.revenue; cost += x.cost; missing += x.lines_missing_cost; out.push({ document_id: x.document_id, number: x.number, status: x.status, revenue: x.revenue, cost: x.cost, margin: x.margin, margin_pct: x.margin_pct }); }
  return { job_id: j.id, job_no: j.job_number, revenue: r2(revenue), cost: r2(cost), margin: r2(revenue - cost), margin_pct: revenue > 0 ? Math.round((revenue - cost) / revenue * 1000) / 10 : null, lines_missing_cost: missing, invoices: out };
}

// ---- customer-facing print view (server-rendered; built ONLY from the cost-free document) ----
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '$' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = d => { if (!d) return ''; const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${+m}/${+dd}/${y}`; };

export async function renderPrintHtml(env, actor, { id }) {
  const d0 = await getDocument(env, actor, { id });   // not internal: lines carry no cost fields
  const d = stripCost(JSON.parse(JSON.stringify(d0)));
  for (const l of d.lines) stripCost(l);
  const wf = await getWorkflow(env).catch(() => ({}));
  const t = d.totals, title = d.kind === 'estimate' ? 'Estimate' : 'Invoice';
  const rows = d.lines.map(l => `<tr><td><b>${esc(l.name || l.description)}</b>${l.name && l.description && l.description !== l.name ? `<div class="s">${esc(l.description)}</div>` : ''}</td><td class="r">${esc(l.qty)}</td><td class="r">${money(l.unit_price)}</td><td class="r">${money(l.line_total)}</td></tr>`).join('');
  const addr = [d.address, [d.city, d.state].filter(Boolean).join(', '), d.zip].filter(Boolean).join(' ');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)} ${esc(d.number)} — ${esc(BRAND.companyName)}</title>
<style>
  body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#111;max-width:780px;margin:0 auto;padding:24px;background:#fff}
  .hdr{background:#111;color:#fff;padding:20px 24px;border-radius:10px;border-bottom:5px solid #FFC300;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:20px}
  .hdr-brand{font-size:22px;font-weight:800;letter-spacing:.02em;color:#FFC300}
  .hdr-sub{font-size:12px;color:#e5e5e5;margin-top:3px}
  .hdr-doc{text-align:right}
  .hdr-doc .k{font-size:11px;text-transform:uppercase;letter-spacing:.12em;color:#FFC300;font-weight:700}
  .hdr-doc .n{font-size:22px;font-weight:800;color:#fff}
  .s{font-size:12px;color:#555}.r{text-align:right}
  table{width:100%;border-collapse:collapse;margin:16px 0}
  th,td{padding:9px 8px;border-bottom:1px solid #e5e5e5;text-align:left;vertical-align:top}
  th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#111;background:#FFF9E0;border-bottom:2px solid #FFC300}
  .tot td{border:0;padding:4px 8px}
  .tot .g td{font-weight:800;font-size:17px;background:#111;color:#FFC300;padding:9px 10px}
  .meta{display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px 24px;margin:12px 0 18px;padding:14px 16px;background:#fafafa;border:1px solid #e5e5e5;border-radius:8px}
  .btn{display:inline-block;margin-bottom:14px;padding:8px 16px;border:0;border-radius:7px;background:#111;color:#FFC300;font-weight:700;cursor:pointer;font-size:14px}
  .ftr{margin-top:28px;padding-top:12px;border-top:2px solid #FFC300;font-size:12px;color:#555;text-align:center}
  @media print{.noprint{display:none}body{padding:0}.hdr,.tot .g td,th{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body>
<button class="btn noprint" onclick="window.print()">Print / Save as PDF</button>
<div class="hdr">
  <div>
    <div class="hdr-brand">${esc(BRAND.companyName)}</div>
    <div class="hdr-sub">${esc(BRAND.contactLine || '')}</div>
  </div>
  <div class="hdr-doc">
    <div class="k">${esc(title)}</div>
    <div class="n">${esc(d.number)}</div>
    ${d.invoice_name ? `<div class="s">${esc(d.invoice_name)}</div>` : ''}
  </div>
</div>
<div class="meta">
  <div><b>Bill to</b><br>${esc(d.customer)}${addr ? `<br>${esc(addr)}` : ''}</div>
  <div>${d.invoice_name ? `Name: <b>${esc(d.invoice_name)}</b><br>` : ''}${d.customer_po ? `PO: <b>${esc(d.customer_po)}</b><br>` : ''}${d.issue_date ? `Issued: <b>${esc(day(d.issue_date))}</b><br>` : ''}${d.payment_terms ? `Terms: ${esc(d.payment_terms)}<br>` : ''}${d.due_date ? `Due: <b>${esc(day(d.due_date))}</b><br>` : ''}${d.job_no ? `Job: ${esc(d.job_no)}` : ''}</div>
</div>
<table><tr><th>Item</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr>${rows}</table>
<table class="tot" style="width:280px;margin-left:auto"><tr><td>Subtotal</td><td class="r">${money(t.subtotal)}</td></tr>${t.discount ? `<tr><td>Discount</td><td class="r">-${money(t.discount)}</td></tr>` : ''}${t.tax_exempt ? `<tr><td>Tax exempt</td><td class="r">${money(0)}</td></tr>` : t.tax ? `<tr><td>Tax (${esc(t.tax_rate)}%)</td><td class="r">${money(t.tax)}</td></tr>` : ''}${t.card_surcharge ? `<tr><td>Card fee</td><td class="r">${money(t.card_surcharge)}</td></tr>` : ''}
<tr class="g"><td>Total</td><td class="r">${money(t.total)}</td></tr>${t.paid ? `<tr><td>Paid</td><td class="r">-${money(t.paid)}</td></tr><tr><td><b>Balance due</b></td><td class="r"><b>${money(t.balance)}</b></td></tr>` : ''}</table>
${d.notes ? `<p style="margin-top:16px;padding:12px;background:#fafafa;border-left:4px solid #FFC300">${esc(d.notes)}</p>` : ''}
<div class="ftr">${esc(BRAND.invoiceFooter || 'Thank you for choosing ' + BRAND.companyName)}</div>
</body></html>`;
}
