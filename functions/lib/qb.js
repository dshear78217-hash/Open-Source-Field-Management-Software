import { BRAND_TITLE } from '../../public/brand.js';
// QuickBooks: (A) file export for QuickBooks Online (CSV import templates) and QuickBooks Desktop (IIF),
//             (B) optional QuickBooks Online direct sync (OAuth2, idempotent, logged, retryable).
// Only OFFICE-FINALIZED invoices ever leave the app (status final / sent / paid). Drafts and pending documents never do,
// and AI agents cannot export or sync anything.
import { must, err, audit, one, all, num, getDocument, getWorkflow, stripCost, actorLabel } from './core.js';
import { computeTotals } from './invoice-math.js';
import { allIn } from './sql-in.js';

const EXPORTABLE = "('final','sent','partial','paid')";
const azDate = iso => new Date(Date.parse(iso) - 7 * 3600e3).toISOString().slice(0, 10);
const csvCell = v => { v = v == null ? '' : String(v); return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const csv = rows => rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const iifCell = v => String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' ');
const iif = rows => rows.map(r => r.map(iifCell).join('\t')).join('\r\n') + '\r\n';
const usDate = d => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;
const money = n => (Math.round(n * 100 + 1e-6) / 100).toFixed(2);
async function qbSettings(env) {
  const r = await one(env, "SELECT value FROM settings WHERE key='qb'");
  return { ar_account: 'Accounts Receivable', income_account: 'Service Income', parts_account: 'Parts Income', tax_account: 'Sales Tax Payable', deposit_account: 'Undeposited Funds', terms: 'Due on receipt', tax_code: 'TAX', non_tax_code: 'NON', ...(r ? JSON.parse(r.value) : {}) };
}
function officeOnly(actor) {
  if (actor.type !== 'user') throw err('QuickBooks export/sync is office-only: AI agents cannot export or sync', 403);
  must(actor, 'admin');
}

// ------------------------------ what is ready ------------------------------
async function pick(env, kind, a) {
  const from = a.from || '0000-01-01', to = a.to || '9999-12-31', again = a.include_exported === '1' || a.include_exported === true || a.include_exported === 1;
  if (kind === 'invoices') {
    const rows = await all(env, `SELECT id,finalized_at,created_at FROM documents WHERE kind='invoice' AND status IN ${EXPORTABLE} ${again ? '' : 'AND qb_exported_at IS NULL'} ORDER BY id`);
    const ids = rows.filter(r => { const d = azDate(r.finalized_at || r.created_at); return d >= from && d <= to; }).map(r => r.id);
    return loadExportDocs(env, ids);
  }
  if (kind === 'payments') {
    return all(env, `SELECT p.*, c.name customer, d.number invoice_no FROM payments p JOIN customers c ON c.id=p.customer_id JOIN documents d ON d.id=p.document_id
       WHERE p.paid_at>=? AND p.paid_at<=? ${again ? '' : 'AND p.qb_exported_at IS NULL'} ORDER BY p.id`, from, to);
  }
  if (kind === 'customers') {
    // only customers with at least one exportable invoice, plus any not yet exported that have been invoiced
    return all(env, `SELECT c.*, l.address || CASE WHEN coalesce(l.unit,'') <> '' THEN ', ' || l.unit ELSE '' END AS address, l.city, l.state, l.zip FROM customers c LEFT JOIN locations l ON l.id=(SELECT min(id) FROM locations WHERE customer_id=c.id)
       WHERE substr(c.created_at,1,10)<=? ${again ? '' : 'AND c.qb_exported_at IS NULL'} AND EXISTS (SELECT 1 FROM documents d WHERE d.customer_id=c.id AND d.kind='invoice' AND d.status IN ${EXPORTABLE}) ORDER BY c.name`, to);
  }
  throw err('type must be invoices, customers or payments');
}


// Load the invoices for an export in a handful of batched queries instead of calling getDocument once per
// invoice (about 8 queries each). With a few hundred finalized invoices the old way passed D1's limit of 1,000
// queries per request, so the Accounting page and every invoice download failed with a server error.
// Produces the same fields, in the same order, as getDocument(env, { type: 'agent', scopes: ['read'] }, { id }).
async function loadExportDocs(env, ids) {
  if (!ids.length) return [];
  const docs = await allIn(all, env, ids, (ph, chunk) => [`SELECT d.*, c.name customer, c.phone customer_phone, c.email customer_email, l.address, l.unit, l.city, l.state, l.zip, j.summary job_summary, j.job_number
    FROM documents d JOIN customers c ON c.id=d.customer_id LEFT JOIN jobs j ON j.id=d.job_id LEFT JOIN locations l ON l.id=j.location_id WHERE d.id IN (${ph})`, ...chunk]);
  const found = new Set(docs.map(d => d.id));
  const lines = await allIn(all, env, ids, (ph, chunk) => [`SELECT l.*, p.name book_item FROM line_items l LEFT JOIN price_book p ON p.id=l.price_book_id WHERE document_id IN (${ph}) ORDER BY l.id`, ...chunk]);
  const pays = await allIn(all, env, ids, (ph, chunk) => [`SELECT document_id, id,amount,method,reference,paid_at,recorded_by,provider,provider_payment_id,wallet,mode,status pay_status,refunded_amount FROM payments WHERE document_id IN (${ph}) ORDER BY paid_at, id`, ...chunk]);
  const wf = await getWorkflow(env);
  const linesBy = new Map(), paysBy = new Map();
  for (const l of lines) { stripCost(l); l.line_total = Math.round((+l.qty || 0) * (+l.unit_price || 0) * 100 + 1e-7) / 100; (linesBy.get(l.document_id) || linesBy.set(l.document_id, []).get(l.document_id)).push(l); }
  for (const p of pays) { const { document_id, ...rest } = p; (paysBy.get(document_id) || paysBy.set(document_id, []).get(document_id)).push(rest); }
  const byId = new Map();
  for (const d of docs) {
    d.lines = linesBy.get(d.id) || [];
    d.payments = paysBy.get(d.id) || [];
    const paid = d.payments.reduce((sum, p) => sum + p.amount - (+p.refunded_amount || 0), 0);
    d.totals = computeTotals(d.lines, d, wf.card_surcharge_pct, paid);
    d.job_no = d.job_number || null;
    byId.set(d.id, d);
  }
  return ids.filter(id => found.has(id)).map(id => byId.get(id));
}

// ------------------------------ file builders ------------------------------
function invoiceLines(d, st) {
  const out = d.lines.map(l => ({ item: l.book_item || l.description, desc: l.description, qty: l.qty, rate: l.unit_price, amount: l.qty * l.unit_price, taxable: !!l.taxable, parts: /part/i.test(l.price_tier || '') || l.receipt_cost != null }));
  if (d.totals.card_surcharge) out.push({ item: 'Card processing surcharge', desc: `Card surcharge ${d.totals.card_surcharge_pct}%`, qty: 1, rate: d.totals.card_surcharge, amount: d.totals.card_surcharge, taxable: false });
  return out;
}
function buildInvoicesCsv(docs, st) {
  const rows = [['*InvoiceNo', '*Customer', '*InvoiceDate', '*DueDate', 'Terms', 'Location', 'Memo', 'Item(Product/Service)', 'ItemDescription', 'ItemQuantity', 'ItemRate', '*ItemAmount', '*ItemTaxCode', 'ItemTaxAmount', 'Service Date']];
  for (const d of docs) {
    const date = azDate(d.finalized_at || d.created_at);
    for (const l of invoiceLines(d, st))
      rows.push([d.number, d.customer, usDate(date), usDate(date), st.terms, '', (d.notes || '').slice(0, 4000), l.item, l.desc, l.qty, money(l.rate), money(l.amount), l.taxable ? st.tax_code : st.non_tax_code, l.taxable ? money(l.amount * d.tax_rate / 100) : '0.00', usDate(date)]);
  }
  return csv(rows);
}
function buildCustomersCsv(cs) {
  return csv([['Name', 'Company', 'Email', 'Phone', 'Billing Street', 'Billing City', 'Billing State', 'Billing ZIP', 'Notes'],
    ...cs.map(c => [c.name, '', c.email, c.phone, c.address, c.city, c.state || 'AZ', c.zip, c.notes])]);
}
function buildPaymentsCsv(ps, st) {
  return csv([['*Payment Date', '*Customer', 'Invoice No', 'Payment Method', 'Reference No', 'Deposit To', '*Amount Paid'],
    ...ps.map(p => [usDate(p.paid_at), p.customer, p.invoice_no, p.method === 'card' ? 'Credit Card' : p.method === 'check' ? 'Check' : p.method === 'cash' ? 'Cash' : 'Other', p.reference, st.deposit_account, money(p.amount)])]);
}
function buildInvoicesIif(docs, st) {
  const rows = [['!TRNS', 'TRNSID', 'TRNSTYPE', 'DATE', 'ACCNT', 'NAME', 'AMOUNT', 'DOCNUM', 'MEMO', 'TERMS'], ['!SPL', 'SPLID', 'TRNSTYPE', 'DATE', 'ACCNT', 'NAME', 'AMOUNT', 'DOCNUM', 'MEMO', 'QNTY', 'PRICE', 'INVITEM', 'TAXABLE'], ['!ENDTRNS']];
  for (const d of docs) {
    const date = usDate(azDate(d.finalized_at || d.created_at));
    rows.push(['TRNS', '', 'INVOICE', date, st.ar_account, d.customer, money(d.totals.total), d.number, (d.notes || '').slice(0, 250), st.terms]);
    for (const l of invoiceLines(d, st)) rows.push(['SPL', '', 'INVOICE', date, l.parts ? st.parts_account : st.income_account, d.customer, money(-l.amount), d.number, l.desc, -l.qty, money(l.rate), l.item, l.taxable ? 'Y' : 'N']);
    if (d.totals.tax) rows.push(['SPL', '', 'INVOICE', date, st.tax_account, d.customer, money(-d.totals.tax), d.number, 'Sales tax', '', '', '', 'N']);
    rows.push(['ENDTRNS']);
  }
  return iif(rows);
}
function buildPaymentsIif(ps, st) {
  const rows = [['!TRNS', 'TRNSID', 'TRNSTYPE', 'DATE', 'ACCNT', 'NAME', 'AMOUNT', 'DOCNUM', 'MEMO'], ['!SPL', 'SPLID', 'TRNSTYPE', 'DATE', 'ACCNT', 'NAME', 'AMOUNT', 'DOCNUM', 'MEMO'], ['!ENDTRNS']];
  for (const p of ps) {
    rows.push(['TRNS', '', 'PAYMENT', usDate(p.paid_at), st.deposit_account, p.customer, money(p.amount), p.reference || '', `Payment for ${p.invoice_no} (${p.method || 'other'})`]);
    rows.push(['SPL', '', 'PAYMENT', usDate(p.paid_at), st.ar_account, p.customer, money(-p.amount), p.invoice_no, `Applies to invoice ${p.invoice_no}`]);
    rows.push(['ENDTRNS']);
  }
  return iif(rows);
}
function buildCustomersIif(cs) {
  return iif([['!CUST', 'NAME', 'BADDR1', 'BADDR2', 'BADDR3', 'PHONE1', 'EMAIL'],
    ...cs.map(c => ['CUST', c.name, c.name, c.address, [c.city, c.state || 'AZ', c.zip].filter(Boolean).join(' '), c.phone, c.email])]);
}

const QB_FORMATS = ['qbo_csv', 'iif'];
const OTHER_FORMATS = ['xero', 'wave', 'freshbooks', 'sage', 'generic'];
const ALL_FORMATS = [...QB_FORMATS, ...OTHER_FORMATS];
const isoDate = d => d; // already YYYY-MM-DD
const mdYDash = d => `${d.slice(5, 7)}-${d.slice(8, 10)}-${d.slice(0, 4)}`;
const invoiceDate = d => d.issue_date || azDate(d.finalized_at || d.created_at);
const dueOf = d => d.due_date || invoiceDate(d);
const streetOf = d => [d.address, d.unit].filter(Boolean).join(', ');
const lineTax = (d, l) => l.taxable ? +(money(l.amount * d.tax_rate / 100)) : 0;

/** Xero Sales › Invoices › Import template (27 columns, required names start with *). */
function buildXeroCsv(docs, st) {
  const head = ['*ContactName', 'EmailAddress', 'POAddressLine1', 'POAddressLine2', 'POAddressLine3', 'POAddressLine4', 'POCity', 'PORegion', 'POPostalCode', 'POCountry', '*InvoiceNumber', 'Reference', '*InvoiceDate', '*DueDate', 'InventoryItemCode', '*Description', '*Quantity', '*UnitAmount', 'Discount', '*AccountCode', '*TaxType', 'TrackingName1', 'TrackingOption1', 'TrackingName2', 'TrackingOption2', 'Currency', 'BrandingTheme'];
  const rows = [head];
  for (const d of docs) {
    const date = invoiceDate(d), due = dueOf(d);
    for (const l of invoiceLines(d, st))
      rows.push([d.customer, d.customer_email || '', streetOf(d), '', '', '', d.city || '', d.state || 'AZ', d.zip || '', 'United States', d.number, d.job_number || d.job_no || '', usDate(date), usDate(due), '', l.desc || l.item, l.qty, money(l.rate), '', st.income_account_code || '200', l.taxable ? (st.xero_tax_type || 'Tax on Sales') : (st.xero_tax_exempt || 'Tax Exempt'), '', '', '', '', 'USD', '']);
  }
  return csv(rows);
}

/** Wave Connect invoice upload: one row per line item. Headers follow Wave's invoice fields as commonly used; paste into a prepared Wave Connect sheet and adjust if needed. */
function buildWaveCsv(docs, st) {
  const rows = [['Customer', 'Email', 'Invoice Number', 'Invoice Date', 'Due Date', 'Item', 'Description', 'Quantity', 'Unit Price', 'Tax Amount', 'Currency']];
  for (const d of docs) {
    const date = invoiceDate(d), due = dueOf(d);
    for (const l of invoiceLines(d, st))
      rows.push([d.customer, d.customer_email || '', d.number, isoDate(date), isoDate(due), l.item, l.desc || '', l.qty, money(l.rate), money(lineTax(d, l)), 'USD']);
  }
  return csv(rows);
}

/** FreshBooks-style invoice/client CSV (FreshBooks has a documented client CSV import; invoice files are often imported via their tools — headers match FreshBooks invoice fields). */
function buildFreshBooksCsv(docs, st) {
  const rows = [['Invoice Number', 'Client', 'Email', 'Invoice Date', 'Due Date', 'Terms', 'Item Name', 'Description', 'Quantity', 'Unit Cost', 'Tax 1 Amount', 'Notes', 'Currency']];
  for (const d of docs) {
    const date = invoiceDate(d), due = dueOf(d);
    for (const l of invoiceLines(d, st))
      rows.push([d.number, d.customer, d.customer_email || '', usDate(date), usDate(due), d.payment_terms || st.terms, l.item, l.desc || '', l.qty, money(l.rate), money(lineTax(d, l)), (d.notes || '').slice(0, 4000), 'USD']);
  }
  return csv(rows);
}

/** Sage Business Cloud Accounting Sales Quick Entry import template. Type is Bill (sales invoice). Date is MM-DD-YYYY. Details max 25 characters. */
function buildSageCsv(docs, st) {
  const rows = [['Type', 'Customer Reference', 'Date', 'Customer Name', 'Reference', 'Ledger Account', 'Details', 'Net', 'Tax Rate', 'Tax', 'Total', 'Analysis Type 1', 'Analysis Type 2', 'Analysis Type 3']];
  for (const d of docs) {
    const date = invoiceDate(d);
    for (const l of invoiceLines(d, st)) {
      const tax = lineTax(d, l);
      const net = +money(l.amount);
      rows.push(['Bill', d.customer, mdYDash(date), d.customer, d.number, st.sage_ledger || '4000', (l.desc || l.item || '').slice(0, 25), money(net), l.taxable ? `${d.tax_rate}%` : '0%', money(tax), money(net + tax), '', '', '']);
    }
  }
  return csv(rows);
}

/** Generic CSV: every useful field, one row per line item, for any other accounting program. */
function buildGenericCsv(docs, st) {
  const rows = [['InvoiceNumber', 'Status', 'Customer', 'CustomerEmail', 'CustomerPhone', 'BillingStreet', 'BillingCity', 'BillingState', 'BillingZIP', 'InvoiceDate', 'DueDate', 'Terms', 'Item', 'Description', 'Quantity', 'Rate', 'LineAmount', 'Taxable', 'TaxRate', 'LineTaxAmount', 'InvoiceSubtotal', 'InvoiceTax', 'InvoiceCardSurcharge', 'InvoiceTotal', 'InvoiceBalance', 'Notes', 'JobNumber']];
  for (const d of docs) {
    const date = invoiceDate(d), due = dueOf(d), t = d.totals || {};
    for (const l of invoiceLines(d, st))
      rows.push([d.number, d.status, d.customer, d.customer_email || '', d.customer_phone || '', streetOf(d), d.city || '', d.state || 'AZ', d.zip || '', isoDate(date), isoDate(due), d.payment_terms || st.terms, l.item, l.desc || '', l.qty, money(l.rate), money(l.amount), l.taxable ? 'Y' : 'N', d.tax_rate, money(lineTax(d, l)), money(t.subtotal), money(t.tax), money(t.card_surcharge || 0), money(t.total), money(t.balance), (d.notes || '').slice(0, 4000), d.job_number || d.job_no || '']);
  }
  return csv(rows);
}

const builders = {
  qbo_csv: { invoices: buildInvoicesCsv, payments: buildPaymentsCsv, customers: buildCustomersCsv },
  iif: { invoices: buildInvoicesIif, payments: buildPaymentsIif, customers: buildCustomersIif },
  xero: { invoices: buildXeroCsv },
  wave: { invoices: buildWaveCsv },
  freshbooks: { invoices: buildFreshBooksCsv },
  sage: { invoices: buildSageCsv },
  generic: { invoices: buildGenericCsv },
};

/** type = invoices|customers|payments; format = qbo_csv|iif|xero|wave|freshbooks|sage|generic. mark=true stamps rows exported (so they're skipped next time). */
export async function exportFile(env, actor, a, ctx) {
  officeOnly(actor);
  const type = a.type || 'invoices', format = a.format || (a.fmt === 'iif' ? 'iif' : 'qbo_csv');
  if (!ALL_FORMATS.includes(format)) throw err('format must be qbo_csv, iif, xero, wave, freshbooks, sage or generic');
  if (OTHER_FORMATS.includes(format) && type !== 'invoices') throw err('This format exports finalized invoices only');
  const rows = await pick(env, type, a);
  const st = await qbSettings(env);
  const body = builders[format][type](rows, st);
  const mark = a.mark === true || a.mark === '1' || a.mark === 1 || a.mark === 'true';
  let batch = null;
  if (mark && rows.length) {
    batch = `X${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${type}-${Math.random().toString(36).slice(2, 6)}`;
    const table = { invoices: 'documents', payments: 'payments', customers: 'customers' }[type];
    const ids = rows.map(r => r.id);
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      await env.DB.prepare(`UPDATE ${table} SET qb_exported_at=strftime('%Y-%m-%dT%H:%M:%SZ','now'), qb_export_batch=? WHERE id IN (${chunk.map(() => '?').join(',')})`).bind(batch, ...chunk).run();
    }
    await env.DB.prepare('INSERT INTO qb_exports (id,kind,format,date_from,date_to,rows,by) VALUES (?,?,?,?,?,?,?)').bind(batch, type, format, a.from ?? null, a.to ?? null, rows.length, actorLabel(actor)).run();
  }
  await audit(env, actor, ctx, 'qb.export', type, null, { format, rows: rows.length, mark, batch, from: a.from, to: a.to });
  const ext = format === 'iif' ? 'iif' : 'csv';
  return { __raw: { body, contentType: format === 'iif' ? 'text/plain; charset=utf-8' : 'text/csv; charset=utf-8', filename: `fsm-${type}-${format}${batch ? '-' + batch : ''}.${ext}`, headers: { 'x-export-rows': String(rows.length), 'x-export-batch': batch || '' } } };
}
export async function exportPreview(env, actor, a) {
  officeOnly(actor);
  const out = {};
  for (const t of ['invoices', 'customers', 'payments']) out[t] = (await pick(env, t, a)).length;
  const exported = await one(env, "SELECT (SELECT count(*) FROM documents WHERE qb_exported_at IS NOT NULL) invoices, (SELECT count(*) FROM payments WHERE qb_exported_at IS NOT NULL) payments, (SELECT count(*) FROM customers WHERE qb_exported_at IS NOT NULL) customers");
  return { ready_to_export: out, already_exported: exported, drafts_never_exported: (await one(env, "SELECT count(*) n FROM documents WHERE kind='invoice' AND status NOT IN ('final','sent','paid','void')")).n,
    history: await all(env, 'SELECT * FROM qb_exports ORDER BY at DESC LIMIT 10') };
}
export async function unmarkExport(env, actor, a, ctx) {   // re-export a batch (e.g. import failed): clears the marker
  officeOnly(actor);
  if (!a.batch) throw err('batch is required');
  for (const t of ['documents', 'payments', 'customers']) await env.DB.prepare(`UPDATE ${t} SET qb_exported_at=NULL, qb_export_batch=NULL WHERE qb_export_batch=?`).bind(a.batch).run();
  await audit(env, actor, ctx, 'qb.unmark_batch', 'export', null, { batch: a.batch });
  return { ok: true };
}
export async function saveQbSettings(env, actor, a, ctx) {
  officeOnly(actor);
  const cur = await qbSettings(env), keys = Object.keys(cur);
  const s = { ...cur, ...Object.fromEntries(Object.entries(a).filter(([k, v]) => keys.includes(k) && typeof v === 'string' && v.trim()).map(([k, v]) => [k, v.trim().slice(0, 80)])) };
  await env.DB.prepare("INSERT INTO settings (key,value) VALUES ('qb',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(s)).run();
  await audit(env, actor, ctx, 'qb.settings', 'settings', null, s);
  return s;
}

// ------------------------------ QuickBooks Online direct sync ------------------------------
const apiBase = env => env.QBO_API_BASE || (env.QBO_ENV === 'production' ? 'https://quickbooks.api.intuit.com' : 'https://sandbox-quickbooks.api.intuit.com');
const tokenUrl = env => env.QBO_TOKEN_URL || 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
async function conn(env) { const r = await one(env, "SELECT value FROM settings WHERE key='qbo_conn'"); return r ? JSON.parse(r.value) : null; }
const saveConn = (env, c) => env.DB.prepare("INSERT INTO settings (key,value) VALUES ('qbo_conn',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(c)).run();
const log = (env, entity, id, action, status, o = {}) => env.DB.prepare('INSERT INTO qb_sync_log (entity,entity_id,action,status,qb_id,error,requested_by) VALUES (?,?,?,?,?,?,?)').bind(entity, id ?? null, action, status, o.qb_id ?? null, o.error ? String(o.error).slice(0, 500) : null, o.by ?? null).run();

export async function qbStatus(env, actor) {
  officeOnly(actor);
  const c = await conn(env);
  const configured = !!(env.QBO_CLIENT_ID && env.QBO_CLIENT_SECRET);
  return { configured, connected: !!c?.refresh_token, realm_id: c?.realm_id ?? null, environment: env.QBO_ENV === 'production' ? 'production' : 'sandbox', connected_at: c?.connected_at ?? null,
    redirect_uri_to_register: env.QBO_REDIRECT_URI || '(set QBO_REDIRECT_URI, e.g. https://fsm.example.com/api/qb/callback)',
    message: !configured ? 'Not configured: set QBO_CLIENT_ID and QBO_CLIENT_SECRET (Intuit developer app) as Pages secrets. File export works without it.' : c?.refresh_token ? 'Connected' : 'Configured but not connected: click Connect to QuickBooks Online.',
    pending: { invoices: (await one(env, `SELECT count(*) n FROM documents WHERE kind='invoice' AND status IN ${EXPORTABLE} AND qb_id IS NULL`)).n,
      payments: (await one(env, 'SELECT count(*) n FROM payments p JOIN documents d ON d.id=p.document_id WHERE p.qb_id IS NULL AND d.qb_id IS NOT NULL')).n,
      awaiting_invoice_sync: (await one(env, 'SELECT count(*) n FROM payments p JOIN documents d ON d.id=p.document_id WHERE p.qb_id IS NULL AND d.qb_id IS NULL')).n },
    synced: { invoices: (await one(env, 'SELECT count(*) n FROM documents WHERE qb_id IS NOT NULL')).n, payments: (await one(env, 'SELECT count(*) n FROM payments WHERE qb_id IS NOT NULL')).n },
    log: await all(env, 'SELECT * FROM qb_sync_log ORDER BY id DESC LIMIT 15') };
}
export async function qbConnect(env, actor, a, ctx) {
  officeOnly(actor);
  if (!env.QBO_CLIENT_ID || !env.QBO_CLIENT_SECRET) throw err('QuickBooks Online is not configured: QBO_CLIENT_ID / QBO_CLIENT_SECRET are not set. (CSV/IIF export works without them.)', 409);
  const state = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO settings (key,value) VALUES ('qbo_state',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify({ state, at: Date.now() })).run();
  const redirect = env.QBO_REDIRECT_URI || `${a.origin}/api/qb/callback`;
  await audit(env, actor, ctx, 'qb.connect_start', 'qbo', null, {});
  return { url: `https://appcenter.intuit.com/connect/oauth2?client_id=${encodeURIComponent(env.QBO_CLIENT_ID)}&response_type=code&scope=${encodeURIComponent('com.intuit.quickbooks.accounting')}&redirect_uri=${encodeURIComponent(redirect)}&state=${state}` };
}
/** OAuth2 redirect target (called by functions/api/qb/callback.js). */
export async function qbCallback(env, actor, q) {
  officeOnly(actor);
  const st = await one(env, "SELECT value FROM settings WHERE key='qbo_state'");
  const s = st ? JSON.parse(st.value) : null;
  if (!s || s.state !== q.state || Date.now() - s.at > 15 * 60e3) throw err('OAuth state mismatch or expired; start the connection again', 400);
  const r = await fetch(tokenUrl(env), { method: 'POST', headers: { authorization: 'Basic ' + btoa(`${env.QBO_CLIENT_ID}:${env.QBO_CLIENT_SECRET}`), 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: env.QBO_REDIRECT_URI || q.redirect_uri }) });
  const t = await r.json();
  if (!r.ok) throw err(`Intuit token exchange failed: ${t.error || r.status}`, 502);
  await saveConn(env, { realm_id: q.realmId, access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + (t.expires_in - 60) * 1000, connected_at: new Date().toISOString() });
  await log(env, 'connect', null, 'create', 'ok', { by: actor.email });
  return { ok: true };
}
export async function qbDisconnect(env, actor, a, ctx) { officeOnly(actor); await env.DB.prepare("DELETE FROM settings WHERE key='qbo_conn'").run(); await audit(env, actor, ctx, 'qb.disconnect', 'qbo', null, {}); return { ok: true }; }

async function token(env) {
  let c = await conn(env);
  if (!c?.refresh_token) throw err('QuickBooks Online is not connected', 409);
  if (Date.now() > c.expires_at) {
    const r = await fetch(tokenUrl(env), { method: 'POST', headers: { authorization: 'Basic ' + btoa(`${env.QBO_CLIENT_ID}:${env.QBO_CLIENT_SECRET}`), 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refresh_token }) });
    const t = await r.json();
    if (!r.ok) throw err(`QuickBooks token refresh failed (${t.error || r.status}); reconnect QuickBooks`, 502);
    c = { ...c, access_token: t.access_token, refresh_token: t.refresh_token || c.refresh_token, expires_at: Date.now() + (t.expires_in - 60) * 1000 };
    await saveConn(env, c);
  }
  return c;
}
async function qbo(env, method, path, body, requestId) {
  const c = await token(env);
  const sep = path.includes('?') ? '&' : '?';
  const r = await fetch(`${apiBase(env)}/v3/company/${c.realm_id}${path}${sep}minorversion=70${requestId ? `&requestid=${encodeURIComponent(requestId)}` : ''}`,
    { method, headers: { authorization: `Bearer ${c.access_token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw err(`QuickBooks: ${j.Fault?.Error?.[0]?.Detail || j.Fault?.Error?.[0]?.Message || r.status}`, 502);
  return j;
}
const q1 = s => s.replace(/'/g, "\\'");
const query = async (env, sql) => (await qbo(env, 'GET', `/query?query=${encodeURIComponent(sql)}`)).QueryResponse || {};

async function ensureCustomer(env, cust, by) {
  const row = await one(env, 'SELECT * FROM customers WHERE id=?', cust);
  if (row.qb_id) return row.qb_id;
  const found = (await query(env, `select Id from Customer where DisplayName = '${q1(row.name)}'`)).Customer?.[0];
  let id = found?.Id, action = 'find';
  if (!id) {
    const c = (await qbo(env, 'POST', '/customer', { DisplayName: row.name, PrimaryPhone: row.phone ? { FreeFormNumber: row.phone } : undefined, PrimaryEmailAddr: row.email ? { Address: row.email } : undefined }, `cust-${row.id}`)).Customer;
    id = c.Id; action = 'create';
  }
  await env.DB.prepare('UPDATE customers SET qb_id=? WHERE id=?').bind(id, row.id).run();
  await log(env, 'customer', row.id, action, 'ok', { qb_id: id, by });
  return id;
}
let genericItem = null;
async function ensureItem(env, name, bookId, kind, by) {
  const st = await qbSettings(env);
  const book = bookId ? await one(env, 'SELECT * FROM price_book WHERE id=?', bookId) : null;
  if (book?.qb_id) return book.qb_id;
  const nm = (book?.name || name || 'Services').slice(0, 100);
  const found = (await query(env, `select Id from Item where Name = '${q1(nm)}'`)).Item?.[0];
  let id = found?.Id, action = 'find';
  if (!id) {
    const acct = (await query(env, `select Id from Account where Name = '${q1(kind === 'part' ? st.parts_account : st.income_account)}'`)).Account?.[0];
    if (!acct) throw err(`QuickBooks has no income account named "${kind === 'part' ? st.parts_account : st.income_account}". Create it or change the account name in QuickBooks settings.`, 409);
    id = (await qbo(env, 'POST', '/item', { Name: nm, Type: 'Service', IncomeAccountRef: { value: acct.Id } }, `item-${nm}`)).Item.Id; action = 'create';
  }
  if (book) await env.DB.prepare('UPDATE price_book SET qb_id=? WHERE id=?').bind(id, book.id).run();
  await log(env, 'item', book?.id, action, 'ok', { qb_id: id, by });
  return id;
}

/** Push ONE office-finalized invoice. Safe to repeat: skips if already synced, and uses a QBO request id. */
export async function syncInvoice(env, actor, a, ctx) {
  officeOnly(actor);
  const d = await getDocument(env, actor, { id: a.document_id });
  const by = actor.email;
  if (d.kind !== 'invoice') throw err('Only invoices are synced', 409);
  if (!['final', 'sent', 'partial', 'paid'].includes(d.status)) throw err(`Invoice ${d.number} is "${d.display_status}". Only office-finalized invoices are pushed to QuickBooks; drafts never are.`, 409);
  if (d.qb_id) { await log(env, 'invoice', d.id, 'skip', 'skipped', { qb_id: d.qb_id, by }); return { document_id: d.id, number: d.number, qb_id: d.qb_id, skipped: 'already synced' }; }
  try {
    const st = await qbSettings(env);
    const cust = await ensureCustomer(env, d.customer_id, by);
    const lines = [];
    for (const l of invoiceLines(d, st)) {
      const raw = d.lines.find(x => (x.book_item || x.description) === l.item);
      const item = await ensureItem(env, l.item, raw?.price_book_id, l.parts ? 'part' : 'service', by);
      lines.push({ DetailType: 'SalesItemLineDetail', Amount: +money(l.amount), Description: l.desc, SalesItemLineDetail: { ItemRef: { value: item }, Qty: l.qty, UnitPrice: +money(l.rate), TaxCodeRef: { value: l.taxable ? st.tax_code : st.non_tax_code } } });
    }
    const inv = (await qbo(env, 'POST', '/invoice', { DocNumber: d.number, TxnDate: azDate(d.finalized_at || d.created_at), CustomerRef: { value: cust }, Line: lines, PrivateNote: `${BRAND_TITLE} job #${d.job_no ?? ''}`, CustomerMemo: d.notes ? { value: d.notes.slice(0, 1000) } : undefined, EmailStatus: 'NotSet' }, `inv-${d.id}`)).Invoice;
    await env.DB.prepare("UPDATE documents SET qb_id=?, qb_synced_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?").bind(inv.Id, d.id).run();
    await log(env, 'invoice', d.id, 'create', 'ok', { qb_id: inv.Id, by });
    await audit(env, actor, ctx, 'qb.sync_invoice', 'document', d.id, { qb_id: inv.Id });
    return { document_id: d.id, number: d.number, qb_id: inv.Id };
  } catch (e) { await log(env, 'invoice', d.id, 'create', 'error', { error: e.message, by }); throw e; }
}
export async function syncPayment(env, actor, a, ctx) {
  officeOnly(actor);
  const p = await one(env, 'SELECT p.*, d.qb_id inv_qb, d.number FROM payments p JOIN documents d ON d.id=p.document_id WHERE p.id=?', a.payment_id);
  if (!p) throw err('Payment not found', 404);
  if (p.qb_id) return { payment_id: p.id, qb_id: p.qb_id, skipped: 'already synced' };
  if (!p.inv_qb) throw err(`Sync invoice ${p.number} first`, 409);
  try {
    const cust = await ensureCustomer(env, p.customer_id, actor.email);
    const pay = (await qbo(env, 'POST', '/payment', { CustomerRef: { value: cust }, TotalAmt: p.amount, TxnDate: p.paid_at, PaymentRefNum: p.reference || undefined, Line: [{ Amount: p.amount, LinkedTxn: [{ TxnId: p.inv_qb, TxnType: 'Invoice' }] }] }, `pay-${p.id}`)).Payment;
    await env.DB.prepare("UPDATE payments SET qb_id=?, qb_synced_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?").bind(pay.Id, p.id).run();
    await log(env, 'payment', p.id, 'create', 'ok', { qb_id: pay.Id, by: actor.email });
    return { payment_id: p.id, qb_id: pay.Id };
  } catch (e) { await log(env, 'payment', p.id, 'create', 'error', { error: e.message, by: actor.email }); throw e; }
}
/** Sync everything pending (also the "retry" button: failed items are simply tried again). */
export async function syncAll(env, actor, a, ctx) {
  officeOnly(actor);
  const out = { invoices: [], payments: [], errors: [] };
  for (const d of await all(env, `SELECT id FROM documents WHERE kind='invoice' AND status IN ${EXPORTABLE} AND qb_id IS NULL ORDER BY id LIMIT 25`)) {
    try { out.invoices.push(await syncInvoice(env, actor, { document_id: d.id }, ctx)); } catch (e) { out.errors.push({ entity: 'invoice', id: d.id, error: e.message }); if (e.status === 409 && /not connected|not configured/.test(e.message)) return { ...out, stopped: e.message }; }
  }
  for (const p of await all(env, 'SELECT p.id FROM payments p JOIN documents d ON d.id=p.document_id WHERE p.qb_id IS NULL AND d.qb_id IS NOT NULL ORDER BY p.id LIMIT 25')) {
    try { out.payments.push(await syncPayment(env, actor, { payment_id: p.id }, ctx)); } catch (e) { out.errors.push({ entity: 'payment', id: p.id, error: e.message }); }
  }
  return out;
}
export async function listPayments(env, actor, a = {}) {
  must(actor, 'read');
  if (actor.type === 'user' && actor.role === 'tech') throw err('Not allowed for your role', 403);
  return all(env, 'SELECT p.*, c.name customer, d.number invoice_no FROM payments p JOIN customers c ON c.id=p.customer_id JOIN documents d ON d.id=p.document_id ORDER BY p.id DESC LIMIT 200');
}
