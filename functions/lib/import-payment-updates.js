import { all, audit } from './core.js';
import { isIsoDay } from './validate.js';

const text = v => (v === undefined || v === null) ? undefined : (String(v).trim() || undefined);
const scalar = v => v === undefined || v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

function day(v) {
  const t = text(v);
  if (!t) return null;
  if (isIsoDay(t)) return t;
  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(t) && isIsoDay(t.slice(0, 10))) return t.slice(0, 10);
  const m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    const d = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
    return isIsoDay(d) ? d : null;
  }
  return null;
}

const PAYMENT_METHODS = ['check', 'cash', 'card', 'plan', 'other'];
function paymentMethod(v) {
  const key = (text(v) || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!key) return null;
  if (PAYMENT_METHODS.includes(key)) return { method: key };
  const brand = key.replace(/\s+(?:x+|\*+)\s*\d{4}$/, '');
  const cards = [
    [/^(amex|american express)( card| credit card)?$/, 'Amex'],
    [/^visa( card| credit card| debit card| debit)?$/, 'Visa'],
    [/^(master card|mastercard|mc)( card| credit card| debit card| debit)?$/, 'MasterCard'],
    [/^discover( card| credit card| debit card| debit)?$/, 'Discover']
  ];
  for (const [re, network] of cards) if (re.test(brand)) return { method: 'card', network };
  if (['credit card', 'debit card', 'credit', 'debit'].includes(key)) return { method: 'card' };
  if (key === 'cheque') return { method: 'check' };
  return { error: true };
}

export async function paymentColumns(env) {
  const rows = await all(env, "SELECT name FROM pragma_table_info('payments')");
  return new Set(rows.map(r => r.name));
}

export function previousReferences(row) {
  try {
    const v = JSON.parse(row?.wex_previous_references || '[]');
    return Array.isArray(v) ? v.map(String) : [];
  } catch { return []; }
}

export function splitUpdateOnly(payload, errors) {
  const items = [];
  let enabled = payload.payments !== undefined;
  if (enabled) {
    if (!Array.isArray(payload.payments)) errors.push({ record: 'payment', error: 'payments must be an array' });
    else payload.payments.forEach((p, index) => items.push({ p, source: 'payments', index, top: true }));
  }
  const invoices = Array.isArray(payload.invoices) ? payload.invoices.map((d, index) => {
    if (!d || typeof d !== 'object' || !Array.isArray(d.payments)) return d;
    const isUpdate = p => p && typeof p === 'object' && p.update_only !== undefined && p.update_only !== false;
    if (!d.payments.some(isUpdate)) return d;
    enabled = true;
    d.payments.forEach((p, pi) => {
      if (!isUpdate(p)) return;
      const parentId = text(d.wex_id ?? d.id);
      const parentNumber = text(d.wex_number ?? d.number ?? d.invoice_number);
      const conflict =
        (text(p.invoice_wex_id) && parentId && text(p.invoice_wex_id) !== parentId) ||
        (text(p.invoice_number) && parentNumber && text(p.invoice_number) !== parentNumber);
      items.push({
        p: { ...p, invoice_wex_id: p.invoice_wex_id ?? d.wex_id ?? d.id, invoice_number: p.invoice_number ?? d.wex_number ?? d.number ?? d.invoice_number },
        source: 'invoices[' + index + '].payments', index: pi, conflict: !!conflict
      });
    });
    return { ...d, payments: d.payments.filter(p => !isUpdate(p)), __updateOnlyPayments: true };
  }) : payload.invoices;

  for (const [index, d] of (Array.isArray(payload.estimates) ? payload.estimates : []).entries()) {
    if (d && Array.isArray(d.payments) && d.payments.some(p => p && p.update_only !== undefined && p.update_only !== false))
      errors.push({ record: 'estimate', index, error: 'update_only payments are supported only on invoices or top-level payments' });
  }
  return { items, enabled, invoices };
}

export function isPaymentOnlyInvoice(d) {
  if (!d?.__updateOnlyPayments || d.payments.length) return false;
  return Object.keys(d).every(k => ['kind', 'wex_id', 'id', 'wex_number', 'number', 'invoice_number', 'payments', '__updateOnlyPayments'].includes(k));
}

export async function updateExistingPayments(env, items, { dry, errors, warnings, records, recordCap, fieldAgg, onTruncate, actor, ctx }) {
  const counts = { updated: 0, unchanged: 0, unmatched: 0, ambiguous: 0 };
  const results = [];
  if (!items.length) return { counts, results };
  const cols = await paymentColumns(env);
  const hasWex = cols.has('wex_id'), hasNetwork = cols.has('network'), hasHistory = cols.has('wex_previous_references');
  const payments = (await all(env, 'SELECT * FROM payments ORDER BY id')).map(p => ({ ...p }));
  const invoices = await all(env, "SELECT id, wex_id, number, wex_number FROM documents WHERE kind='invoice' ORDER BY id");

  let missingNotified = false;
  const meta = it => ({ record: 'payment', source: it.source, index: it.index, wex_id: it.p && typeof it.p === 'object' && scalar(it.p.wex_id) ? (text(it.p.wex_id) ?? null) : null });
  const finish = (it, status, extra = {}) => {
    counts[status]++;
    const result = { source: it.source, index: it.index, wex_id: meta(it).wex_id, status, ...extra };
    results.push(result);
  };
  const skip = (it, status, code, warning, rows = []) => {
    const ids = rows.map(r => r.id);
    warnings.push({ ...meta(it), code, warning: warning + ' Payment skipped.', ...(ids.length ? { candidate_payment_ids: ids } : {}) });
    finish(it, status, ids.length ? { candidate_payment_ids: ids } : {});
  };

  const matched = [];
  for (const it of items) {
    const p = it.p;
    const fail = error => errors.push({ ...meta(it), error });
    if (!p || typeof p !== 'object' || Array.isArray(p)) { fail('each payment must be an object'); continue; }
    if (it.top) {
      if (p.update_only !== undefined && p.update_only !== true) { fail('top-level payments only update existing payments; send update_only: true or omit it'); continue; }
    } else if (p.update_only !== true) { fail('update_only must be a boolean'); continue; }
    if (p.overwrite !== undefined && typeof p.overwrite !== 'boolean') { fail('overwrite must be a boolean'); continue; }
    const bad = ['wex_id', 'invoice_wex_id', 'invoice_number', 'paid_at', 'date', 'reference', 'network', 'method'].find(k => !scalar(p[k]));
    if (bad) { fail(bad + ' must be text'); continue; }

    const wid = text(p.wex_id), iw = text(p.invoice_wex_id), num = text(p.invoice_number);
    const correcting = p.overwrite === true;
    const mappedMethod = paymentMethod(p.method);
    if (mappedMethod?.error) {
      fail('method must be one of ' + PAYMENT_METHODS.join(', ') + ', or a card network such as Amex, Visa, Mastercard or Discover');
      continue;
    }
    if (mappedMethod?.network && text(p.network) && paymentMethod(p.network)?.network !== mappedMethod.network) {
      fail('method and network identify different payment networks');
      continue;
    }
    const rawDate = text(p.paid_at) ?? text(p.date);
    const date = rawDate ? day(rawDate) : null;
    const hasAmount = text(p.amount) !== undefined;
    const amount = scalar(p.amount) && hasAmount ? Number(p.amount) : NaN;
    if (rawDate && !date) { fail('paid_at must be a valid date (YYYY-MM-DD)'); continue; }
    if (hasAmount && !Number.isFinite(amount)) { fail('amount must be a number'); continue; }
    if (!wid && !(iw || num)) { fail('send payment wex_id, or invoice_wex_id / invoice_number with paid_at and amount'); continue; }
    if (!wid && ((!date && !correcting) || !hasAmount)) { fail('fallback matching needs invoice_wex_id or invoice_number, paid_at and amount; with overwrite: true, date may be omitted'); continue; }
    if (!text(p.reference) && !text(p.network) && !wid && !(correcting && (date || mappedMethod))) { fail('send reference or network, or with overwrite: true send paid_at or method'); continue; }

    if ((wid && !hasWex) || ((text(p.network) || (correcting && mappedMethod?.network)) && !hasNetwork)) {
      if (!missingNotified) {
        errors.push({ ...meta(it), error: 'payment wex_id and network require database migration 0043_payment_wex_reference.sql' });
        missingNotified = true;
      } else errors.push({ ...meta(it), error: 'payment wex_id and network require database migration 0043_payment_wex_reference.sql' });
      continue;
    }
    if (it.conflict) { skip(it, 'ambiguous', 'conflicting_invoice', 'The payment and its parent invoice identify different invoices.'); continue; }

    const hasInvoice = !!(iw || num);
    let invoiceIds = new Set();
    if (hasInvoice) {
      const byId = iw ? invoices.filter(d => text(d.wex_id) === iw) : [];
      const byNum = num ? invoices.filter(d => text(d.wex_number) === num || text(d.number) === num) : [];
      let found;
      if (byId.length && byNum.length) {
        const ids = new Set(byNum.map(d => +d.id));
        found = byId.filter(d => ids.has(+d.id));
        if (!found.length) { skip(it, 'ambiguous', 'conflicting_invoice', 'invoice_wex_id and invoice_number identify different invoices.', payments.filter(x => [...byId, ...byNum].some(d => +d.id === +x.document_id))); continue; }
      } else if (byId.length) {
        if (num) { skip(it, 'ambiguous', 'conflicting_invoice', 'invoice_number does not identify the invoice found by invoice_wex_id.'); continue; }
        found = byId;
      } else found = byNum;
      invoiceIds = new Set(found.map(d => +d.id));
    }

    let row = null, matchedBy = null;
    const direct = wid && hasWex ? payments.filter(x => text(x.wex_id) === wid) : [];
    if (direct.length) {
      // One WEX payment can be split across several invoices.
      const candidates = hasInvoice ? direct.filter(x => invoiceIds.has(+x.document_id)) : direct;
      if (candidates.length > 1) { skip(it, 'ambiguous', 'ambiguous_payment', 'Several payments match this payment wex_id.', candidates); continue; }
      if (candidates.length === 1) { row = candidates[0]; matchedBy = 'wex_id'; }
      else if (!invoiceIds.size) { skip(it, 'unmatched', 'unmatched_payment', 'The payment wex_id belongs to another invoice, and the supplied invoice was not found.', direct); continue; }
    }

    if (!row) {
      if (!hasInvoice || (!date && !correcting) || !hasAmount) {
        if (direct.length) skip(it, 'unmatched', 'unmatched_payment', 'The payment wex_id was found only on another invoice.', direct);
        else skip(it, 'unmatched', 'unmatched_payment', 'No payment matches this wex_id, and fallback needs an invoice, paid_at and amount.');
        continue;
      }
      const candidates = payments.filter(x => invoiceIds.has(+x.document_id) && String(x.document_id) !== '' &&
        (correcting || String(x.paid_at || '').slice(0, 10) === date) && Math.round(Number(x.amount) * 100) === Math.round(amount * 100));
      if (!candidates.length) { skip(it, 'unmatched', 'unmatched_payment', correcting ? 'No existing payment matches the invoice and amount.' : 'No existing payment matches the invoice, payment date and amount.'); continue; }
      if (candidates.length > 1) { skip(it, 'ambiguous', 'ambiguous_payment', correcting ? 'Several payments match the invoice and amount.' : 'Several payments match the invoice, payment date and amount.', candidates); continue; }
      row = candidates[0];
      matchedBy = !correcting || (date && String(row.paid_at || '').slice(0, 10) === date) ? 'invoice_date_amount' : 'invoice_amount';
      if (wid && text(row.wex_id) && text(row.wex_id) !== wid) {
        skip(it, 'ambiguous', 'conflicting_payment', 'The matching payment is already linked to a different WEX payment.', [row]);
        continue;
      }
    }
    if (correcting && hasAmount && Math.round(Number(row.amount) * 100) !== Math.round(amount * 100)) {
      skip(it, 'ambiguous', 'conflicting_payment', 'The supplied amount differs from the matched payment. Amount is never changed.', [row]);
      continue;
    }
    matched.push({ it, row, matchedBy });
  }

  // If several entries in one request disagree about the same payment, skip all of them.
  const groups = new Map();
  for (const m of matched) {
    const key = String(m.row.id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  const conflicting = new Set();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const conflict = ['wex_id', 'reference', 'network', 'paid_at', 'method'].some(k => new Set(g.map(m => {
      const p = m.it.p;
      if (k === 'paid_at') return p.overwrite === true ? day(text(p.paid_at) ?? text(p.date)) : undefined;
      if (k === 'method') return p.overwrite === true ? paymentMethod(p.method)?.method : undefined;
      if (k === 'network') return text(p.network) || (p.overwrite === true ? paymentMethod(p.method)?.network : undefined);
      return text(p[k]);
    }).filter(Boolean)).size > 1);
    if (conflict) for (const m of g) conflicting.add(m);
  }

  for (const m of matched) {
    const { it, row, matchedBy } = m, p = it.p;
    if (conflicting.has(m)) {
      skip(it, 'ambiguous', 'ambiguous_payment', 'Several entries in this request give conflicting values for the same payment.', [row]);
      continue;
    }
    const changes = [];
    const preserved = [];
    const mapped = paymentMethod(p.method);
    if (p.overwrite === true) {
      const correction = { paid_at: day(text(p.paid_at) ?? text(p.date)), method: mapped?.method };
      for (const [field, incoming] of Object.entries(correction)) {
        if (incoming && text(row[field]) !== incoming) changes.push({ field, from: row[field] ?? null, to: incoming });
      }
    } else if (mapped && mapped.method !== text(row.method)) {
      preserved.push('method');
    }
    for (const field of ['wex_id', 'reference', 'network']) {
      const incoming = text(p[field]) || (field === 'network' && p.overwrite === true ? mapped?.network : undefined);
      if (!incoming) continue;
      const current = text(row[field]);
      if (current === incoming) continue;
      if (field === 'wex_id' && current) continue;
      if (current && p.overwrite !== true) { preserved.push(field); continue; }
      changes.push({ field, from: row[field] ?? null, to: incoming });
    }
    if (preserved.length) warnings.push({ ...meta(it), code: 'existing_value_preserved', payment_id: row.id, fields: preserved,
      warning: 'Kept existing ' + preserved.join(' and ') + ' on payment #' + row.id + '. Send overwrite: true to replace it.' });

    const set = {};
    for (const c of changes) set[c.field] = c.to;
    if (hasHistory && Object.prototype.hasOwnProperty.call(set, 'reference')) {
      const prev = previousReferences(row);
      const old = text(row.reference) || '';
      if (!prev.includes(old)) prev.push(old);
      set.wex_previous_references = JSON.stringify(prev);
    }
    if (changes.length) {
      if (!dry) {
        const keys = Object.keys(set);
        await env.DB.prepare('UPDATE payments SET ' + keys.map(k => k + '=?').join(', ') + ' WHERE id=?')
          .bind(...keys.map(k => set[k]), row.id).run();
        await audit(env, actor, ctx, 'payment.update', 'document', row.document_id, { payment_id: row.id, changes, overwrite: p.overwrite === true });
      }
      Object.assign(row, set);
      const agg = (fieldAgg.payments ||= {});
      for (const c of changes) { const a = (agg[c.field] ||= { created: 0, updated: 0 }); a.updated++; }
      if (records.length < recordCap) records.push({ record: 'payment', wex_id: text(p.wex_id) ?? text(row.wex_id) ?? null, action: 'update', payment_id: row.id, fields: changes });
      else onTruncate();
    }
    finish(it, changes.length ? 'updated' : 'unchanged', {
      payment_id: row.id, matched_by: matchedBy, fields: changes,
      ...(preserved.length ? { preserved } : {})
    });
  }
  return { counts, results };
}
