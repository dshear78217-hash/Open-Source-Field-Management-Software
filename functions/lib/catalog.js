// Supplier catalog import: CSV / XLSX (PDF catalogs are converted to CSV box-side by tools/catalog-pdf-to-csv.py).
// Flow: preview (diff, nothing written) -> user confirms -> apply (needs the preview's hash). Never deletes; deactivates only when asked.
// Costs are DEALER COST: internal only, they never reach an invoice. Admin users and import-scope keys only.
import { must, err, audit, actorStamp, one, all, num, canSeeCost } from './core.js';
import { decodeBase64, sha256 } from './files.js';
import { normSku, findItemDuplicates, DUP_THRESHOLD } from './dedupe.js';
import { loadMatrices, priceItem } from './markup.js';
import { extractWorkbook } from './catalog-workbook.js';

const MAX_BYTES = 3_000_000, MAX_ROWS = 6000;
const FIELDS = ['sku', 'item_code', 'name', 'description', 'cost', 'unit', 'category', 'vendor'];
const azDay = () => new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
const r2 = n => Math.round((+n || 0) * 100 + 1e-7) / 100;
const str = v => { const t = v === undefined || v === null ? '' : String(v).trim(); return t || undefined; };

// ---------- file parsing ----------
export function parseCsv(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const first = text.split('\n', 1)[0];
  const delim = [',', ';', '\t', '|'].map(d => [d, (first.match(new RegExp(d === '|' ? '\\|' : d, 'g')) || []).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim() !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows;
}
async function inflateRaw(bytes) { const ds = new DecompressionStream('deflate-raw'); const w = ds.writable.getWriter(); w.write(bytes); w.close(); return new Uint8Array(await new Response(ds.readable).arrayBuffer()); }
async function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let e = bytes.length - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw err('This is not a valid .xlsx file (zip directory not found)');
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const files = {};
  for (let i = 0; i < n; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nl));
    const lnl = dv.getUint16(off + 26, true), lxl = dv.getUint16(off + 28, true), start = off + 30 + lnl + lxl;
    files[name] = { method, data: bytes.subarray(start, start + csize) };
    p += 46 + nl + xl + cl;
  }
  return async name => { const f = files[name]; if (!f) return null; const raw = f.method === 0 ? f.data : await inflateRaw(f.data); return new TextDecoder().decode(raw); };
}
const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, d) => String.fromCharCode(+d)).replace(/&amp;/g, '&');
const colIdx = ref => { let n = 0; for (const ch of ref.replace(/[^A-Z]/gi, '').toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
/** Every worksheet in order: [{name, rows}] with rows kept at their real row position (empty rows are []), so row numbers in reports match Excel. */
export async function parseXlsxSheets(bytes) {
  const read = await unzip(bytes);
  const shared = [], ss = await read('xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(unesc([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join('')));
  const wb = await read('xl/workbook.xml'), rel = await read('xl/_rels/workbook.xml.rels');
  const list = [...(wb || '').matchAll(/<sheet\b([^>]*)\/?>/g)].map(m => ({ name: unesc(m[1].match(/\bname="([^"]*)"/)?.[1] || ''), rid: m[1].match(/\br:id="([^"]+)"/)?.[1], state: m[1].match(/\bstate="([^"]+)"/)?.[1] }));
  const target = rid => { const m = [...(rel || '').matchAll(/<Relationship\b([^>]*)\/?>/g)].map(x => x[1]).find(x => new RegExp(`Id="${rid}"`).test(x)); return m?.match(/Target="([^"]+)"/)?.[1]; };
  const sheets = [];
  for (const [i, sh] of (list.length ? list : [{ name: 'Sheet1', rid: null }]).entries()) {
    const t = sh.rid && target(sh.rid); const path = t ? 'xl/' + t.replace(/^\/?(xl\/)?/, '') : `xl/worksheets/sheet${i + 1}.xml`;
    const xml = await read(path); if (!xml) continue;
    const rows = [];
    for (const rm of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const rIdx = +(rm[1].match(/\br="(\d+)"/)?.[1] || rows.length + 1), row = [];
      for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1], body = cm[2] || '', ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1], ty = attrs.match(/\bt="([^"]+)"/)?.[1];
        if (!ref) continue;
        let v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        if (ty === 's') v = shared[+v]; else if (ty === 'inlineStr') v = unesc([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join('')); else if (v !== undefined) v = unesc(v);
        row[colIdx(ref)] = v === undefined ? '' : String(v);
      }
      for (let k = 0; k < row.length; k++) if (row[k] === undefined) row[k] = '';
      while (rows.length < rIdx - 1) rows.push([]);
      rows[rIdx - 1] = row;
    }
    sheets.push({ name: sh.name || `Sheet${i + 1}`, rows, hidden: sh.state === 'hidden' || sh.state === 'veryHidden' });
  }
  if (!sheets.length) throw err('Could not find any worksheet in this .xlsx file');
  return sheets;
}
export async function parseXlsx(bytes) { return (await parseXlsxSheets(bytes))[0].rows.filter(r => r.some(x => String(x).trim() !== '')); }

// ---------- mapping ----------
const HINTS = { sku: /^(supplier\s*)?(part|model|sku|item)\s*(#|no\.?|num(ber)?|code)?$|^model$|^part$|^catalog\s*(#|no)|^mfr/i, item_code: /^(our|internal|item)\s*(code|sku|#)|^item code$/i, name: /^(item\s*)?name$|^title$/i, description: /desc/i, cost: /(dealer|net|unit|your)?\s*(cost|price|net)\b|^cost$|^price$/i, unit: /^(uom|unit|u\/m)/i, category: /categor|^(product\s*)?(type|family|class)$/i, vendor: /vendor|supplier|brand|manufact/i };
export function suggestMapping(headers) {
  const m = {};
  for (const f of ['item_code', 'sku', 'cost', 'description', 'name', 'unit', 'category', 'vendor']) {
    const i = headers.findIndex((h, ix) => HINTS[f].test(String(h).trim()) && !Object.values(m).includes(ix));
    if (i >= 0) m[f] = i;
  }
  return m;
}
const money = v => { const s = String(v ?? '').trim(); if (!s || /^(call|n\/a|na|tbd|-+|poa|quote)$/i.test(s)) return null; const n = +s.replace(/[$,\s]/g, ''); return Number.isFinite(n) ? n : NaN; };

async function readTable(env, a) {
  let rows, bytes, sheets = null;
  if (Array.isArray(a.rows)) { rows = a.rows.map(r => Array.isArray(r) ? r.map(x => x == null ? '' : String(x)) : null).filter(Boolean); bytes = new TextEncoder().encode(JSON.stringify(rows)); }
  else if (typeof a.csv_text === 'string') { bytes = new TextEncoder().encode(a.csv_text); rows = parseCsv(a.csv_text); }
  else if (typeof a.data_base64 === 'string') {
    bytes = decodeBase64(a.data_base64);
    const name = String(a.filename || '').toLowerCase(), fmt = String(a.format || '').toLowerCase();
    if (bytes.length > MAX_BYTES) throw err(`The catalog file is ${Math.round(bytes.length / 1024)} KB; the limit is ${MAX_BYTES / 1000000} MB (split it by product family).`, 413);
    if (bytes[0] === 0x25 && bytes[1] === 0x50 || fmt === 'pdf' || name.endsWith('.pdf')) throw err('PDF catalogs cannot be read directly. Convert the PDF to CSV first (tools/catalog-pdf-to-csv.py does this for Goodman/Pricebook Plus catalogs), then upload the CSV.', 415);
    if ((bytes[0] === 0x50 && bytes[1] === 0x4b) || fmt === 'xlsx' || name.endsWith('.xlsx')) { sheets = (await parseXlsxSheets(bytes)).filter(x => !x.hidden); rows = sheets[0].rows.filter(r => r.some(c => String(c).trim() !== '')); }
    else if (name.endsWith('.xls') || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) throw err('Old .xls files are not supported: save the sheet as .xlsx or CSV', 415);
    else rows = parseCsv(new TextDecoder().decode(bytes));
  } else throw err('Send the file as data_base64 (CSV or XLSX), csv_text, or rows');
  if (rows.length < 2 && !(sheets && sheets.length > 1)) throw err('The file has no data rows');
  if (rows.length - 1 > MAX_ROWS) throw err(`The file has ${rows.length - 1} rows; the limit is ${MAX_ROWS} per import (split it)`, 413);
  const hr = Math.max(0, Math.min(+a.header_row || 0, Math.max(rows.length - 2, 0)));
  return { headers: (rows[hr] || []).map(h => String(h ?? '').trim()), data: rows.slice(hr + 1), hash: await sha256(bytes), header_row: hr, sheets };
}

function sellFor(rules, matrices, item, cost, supplier) {
  if (!rules || rules.mode === 'none' || cost == null) return null;
  if (rules.mode === 'matrix') { const r = priceItem(matrices, { vendor: item.vendor || supplier, category: item.category }, cost); return r && { sell: r.sell, markup_pct: r.markup_pct, margin_pct: r.margin_pct, band: r.band_label, example: r.example }; }
  if (rules.mode === 'global_pct') {
    const cat = String(item.category || '').toLowerCase(), cp = rules.category_pcts && Object.entries(rules.category_pcts).find(([k]) => k.toLowerCase() === cat)?.[1];
    const pct = num(cp ?? rules.global_pct); if (pct == null) return null;
    const sell = r2(cost * (1 + pct / 100)); return { sell, markup_pct: pct, margin_pct: sell > 0 ? Math.round((sell - cost) / sell * 1000) / 10 : null };
  }
  return null;
}

/** Compute the whole diff. Pure with respect to the database: nothing is written. */
async function plan(env, actor, a) {
  if (!canSeeCost(actor)) throw err('Supplier catalog import is for office admins', 403);
  const supplier = str(a.supplier); if (!supplier) throw err('supplier (name) is required');
  const saved = await one(env, 'SELECT * FROM supplier_mappings WHERE supplier=? COLLATE NOCASE', supplier);
  const t = await readTable(env, a);
  const savedMapping = saved ? JSON.parse(saved.mapping) : null;
  const options = { add_new: false, deactivate_missing: false, cost_policy: 'latest', ...(a.options || {}) };
  if (!['latest', 'lowest'].includes(options.cost_policy)) throw err('options.cost_policy must be latest or lowest');
  const workbook = !!t.sheets && a.workbook !== false && (t.sheets.length > 1 || a.workbook === true);
  const mapping = workbook ? {} : (a.mapping && Object.keys(a.mapping).length ? a.mapping : (savedMapping || suggestMapping(t.headers)));
  const rules = a.rules || (saved?.rules ? JSON.parse(saved.rules) : { mode: 'none' });
  const decisions = a.decisions || {};
  const base = { supplier, workbook, headers: t.headers, header_row: t.header_row, mapping, mapping_saved: !!saved, suggested_mapping: suggestMapping(t.headers), rules, options, sample: t.data.slice(0, 5), row_count: t.data.length, template_url: '/api/print/catalog-template.csv' };
  let recs = [], wbInfo = null;
  if (workbook) {
    wbInfo = extractWorkbook(t.sheets, { policy: options.cost_policy, normKey: normSku });
    base.sheets = wbInfo.sheets; base.duplicates_in_file = wbInfo.duplicates; base.row_count = wbInfo.sheets.reduce((n, x) => n + x.rows, 0);
    base.workbook_note = 'Read as a multi-sheet workbook: headers are found per sheet; system sheets are imported as kits (cost = sum of parts) plus the individual parts.';
    recs = wbInfo.records.map(r => ({ row: `${r.sheet}:${r.row}`, sheet: r.sheet, sku: r.code, name: [r.brand, r.code, r.description ? '- ' + r.description : ''].filter(Boolean).join(' ').slice(0, 200), description: r.description, cost: r.cost, unit: r.unit, category: r.category, vendor: supplier, brand: r.brand, kind: r.kind, components: r.components,
      note: [r.warranty && 'Warranty: ' + r.warranty, r.kind === 'kit' && r.components && 'Kit of ' + r.components.join(', '), r.ahri && 'AHRI ' + r.ahri, r.note, r.tonnage && 'Tonnage ' + r.tonnage].filter(Boolean).join(' | ') || undefined, seen_on: r.seen_on, costs_seen: r.costs.length > 1 ? r.costs : undefined }));
  } else {
    if (a.mapping_only || mapping.cost === undefined || (mapping.sku === undefined && mapping.item_code === undefined)) return { ...base, needs_mapping: true, hash: null, fallback: 'If this sheet cannot be mapped, download the standard CSV template (template_url), paste the supplier rows into it and upload that.' };
    const col = (r, f) => mapping[f] === undefined || mapping[f] === null || mapping[f] === '' ? undefined : str(r[+mapping[f]]);
    for (const [i, r] of t.data.entries()) recs.push({ row: t.header_row + 2 + i, sku: col(r, 'sku'), item_code: col(r, 'item_code'), name: col(r, 'name') || col(r, 'description'), description: col(r, 'description'), rawCost: r[+mapping.cost], unit: col(r, 'unit'), category: col(r, 'category'), vendor: col(r, 'vendor') || supplier });
  }
  const items = await all(env, 'SELECT * FROM price_book WHERE merged_into IS NULL');
  const sl = supplier.toLowerCase();
  const bySup = new Map(), byCode = new Map(), push = (m, k, it) => { if (k) (m.get(k) || m.set(k, []).get(k)).push(it); };
  for (const it of items) { if (!it.vendor || it.vendor.toLowerCase() === sl) push(bySup, normSku(it.supplier_sku), it); push(byCode, normSku(it.sku), it); }
  const anySup = new Map(); for (const it of items) if (it.supplier_sku) push(anySup, normSku(it.supplier_sku), it);
  const matrices = rules.mode === 'matrix' ? await loadMatrices(env) : [];
  const out = { new: [], held: [], cost_changes: [], unchanged: [], missing: [], invalid: [], skipped: [] };
  const seen = new Set(), matched = new Set(), today = azDay();
  for (const r0 of recs) {
    const rowNo = r0.row, sku = r0.sku, code = r0.item_code, desc = r0.description, name = r0.name;
    const key = normSku(sku || code);
    if (!key) { out.invalid.push({ row: rowNo, reason: 'no SKU / part number' }); continue; }
    const cost = r0.rawCost !== undefined ? money(r0.rawCost) : (r0.cost ?? null);
    if (Number.isNaN(cost)) { out.invalid.push({ row: rowNo, sku: sku || code, reason: `cost "${String(r0.rawCost).slice(0, 20)}" is not a number` }); continue; }
    if (cost !== null && cost < 0) { out.invalid.push({ row: rowNo, sku: sku || code, reason: 'cost is negative' }); continue; }
    if (seen.has(key)) { out.skipped.push({ row: rowNo, sku: sku || code, reason: 'appears twice in the file; the first row was used' }); continue; }
    seen.add(key);
    const rec = { row: rowNo, sku, item_code: code, name, description: desc, cost, unit: r0.unit, category: r0.category, vendor: r0.vendor || supplier, brand: r0.brand, kind: r0.kind, note: r0.note, seen_on: r0.seen_on, costs_seen: r0.costs_seen };
    let hits = (sku && bySup.get(normSku(sku))) || [];
    let via = 'supplier SKU';
    if (!hits.length) { hits = (code && byCode.get(normSku(code))) || (sku && byCode.get(normSku(sku))) || []; via = 'item code'; }
    if (!hits.length && sku && anySup.get(normSku(sku))) { hits = anySup.get(normSku(sku)); via = 'same part number from another supplier'; }
    hits = [...new Map(hits.map(h => [h.id, h])).values()];
    if (hits.length > 1) { out.skipped.push({ row: rowNo, sku: sku || code, reason: `matches ${hits.length} existing items (${hits.slice(0, 3).map(h => h.name).join('; ')}); resolve the duplicates first` }); continue; }
    if (hits.length === 1) {
      const m = hits[0]; matched.add(m.id);
      const same = (cost === null && m.cost == null) || (cost !== null && m.cost != null && Math.round(cost * 100) === Math.round(m.cost * 100));
      if (cost === null) { out.unchanged.push({ id: m.id, name: m.name, sku: m.sku, supplier_sku: sku, note: 'no price listed' }); continue; }
      if (!same && options.cost_policy === 'lowest' && m.cost != null && cost > m.cost) { out.unchanged.push({ id: m.id, name: m.name, sku: m.sku, supplier_sku: sku, cost: m.cost, note: `kept the lower existing cost (catalog says ${cost}); policy = lowest` }); continue; }
      if (same) { out.unchanged.push({ id: m.id, name: m.name, sku: m.sku, supplier_sku: sku || m.supplier_sku, cost }); continue; }
      const locked = !!m.price_locked, pr = locked ? null : sellFor(rules, matrices, m, cost, supplier);
      out.cost_changes.push({ id: m.id, name: m.name, sku: m.sku, supplier_sku: sku || m.supplier_sku, matched_by: via, old_cost: m.cost, new_cost: cost, change_pct: m.cost ? Math.round((cost - m.cost) / m.cost * 1000) / 10 : null,
        sell_old: m.regular_price, sell_new: pr ? pr.sell : null, markup_pct: pr ? pr.markup_pct : null, margin_pct: pr ? pr.margin_pct : null, price_locked: locked, band: pr?.band, example_tiers: pr?.example || undefined, fill: { supplier_sku: !m.supplier_sku && sku ? sku : undefined, vendor: !m.vendor ? rec.vendor : undefined, description: !m.description && desc ? desc : undefined, unit: !m.unit && rec.unit ? rec.unit : undefined, category: !m.category && rec.category ? rec.category : undefined, brand: !m.brand && rec.brand ? rec.brand : undefined } });
      continue;
    }
    // new item: look for the same thing written differently
    const dups = await findItemDuplicates(env, actor, { name: name || sku, sku: code || sku, supplier_sku: sku, description: desc, vendor: rec.vendor }, { rows: items, threshold: DUP_THRESHOLD });
    const pr = sellFor(rules, matrices, rec, cost, supplier);
    const entry = { ...rec, key, sell_new: pr ? pr.sell : null, markup_pct: pr ? pr.markup_pct : null, margin_pct: pr ? pr.margin_pct : null, band: pr?.band, example_tiers: pr?.example || undefined };
    if (dups.length) {
      const d = decisions[String(rowNo)] ?? decisions[key];
      entry.possible_duplicates = dups; entry.decision = d || 'hold';
      if (d === 'new') out.new.push(entry); else if (typeof d === 'string' && d.startsWith('merge:')) { entry.merge_into = +d.slice(6); out.new.push(entry); } else if (d === 'skip') out.skipped.push({ row: rowNo, sku: sku || code, reason: 'skipped (possible duplicate)' }); else out.held.push(entry);
    } else out.new.push(entry);
  }
  out.missing = items.filter(it => it.active && it.vendor && it.vendor.toLowerCase() === sl && !matched.has(it.id)).map(it => ({ id: it.id, name: it.name, sku: it.sku, supplier_sku: it.supplier_sku, cost: it.cost }));
  const hash = await sha256(new TextEncoder().encode(JSON.stringify([t.hash, supplier, mapping, rules, options])));
  return { ...base, hash, counts: { rows: recs.length, new: out.new.length, held_for_review: out.held.length, cost_changes: out.cost_changes.length, unchanged: out.unchanged.length, missing_from_file: out.missing.length, invalid: out.invalid.length, skipped: out.skipped.length }, ...out };
}
const trim = (p, n = 200) => { const o = { ...p }; for (const k of ['new', 'held', 'cost_changes', 'unchanged', 'missing', 'invalid', 'skipped']) if (Array.isArray(o[k])) { o[`${k}_total`] = o[k].length; o[k] = o[k].slice(0, n); } return o; };

export async function previewCatalog(env, actor, a) { must(actor, 'read'); const p = await plan(env, actor, a); return trim(p, +a.limit || 200); }

export async function applyCatalog(env, actor, a, ctx) {
  if (a.confirm !== true) throw err('Preview first, then send confirm=true with the preview hash', 400);
  const p = await plan(env, actor, a);
  if (p.needs_mapping) throw err('Map the SKU and cost columns first', 400);
  if (!a.expected_hash || a.expected_hash !== p.hash) throw err('The file, mapping or rules changed since the preview. Preview again and confirm.', 409);
  const today = azDay(), by = actorStamp(actor, ctx), stmts = [];
  const au = (action, entity_id, detail) => env.DB.prepare('INSERT INTO audit_log (actor_type,actor_name,agent_id,via,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?,?,?)')
    .bind(by.actor_type, by.actor_name, by.agent_id ?? actor?.agent_id ?? null, by.via, action, 'price_book', entity_id ?? null, JSON.stringify(detail).slice(0, 8000));
  const src = `${p.supplier} catalog`;
  for (const c of p.cost_changes) {
    const sets = ['cost=?', 'cost_updated_at=?', 'cost_source=?'], b = [c.new_cost, today, p.supplier];
    if (c.sell_new != null && !c.price_locked) { sets.push('regular_price=?', 'lower_price=?', 'markup_pct=?'); b.push(c.sell_new, r2(c.sell_new * 0.95), c.markup_pct); }
    for (const f of ['supplier_sku', 'vendor', 'description', 'unit', 'category', 'brand']) if (c.fill[f]) { sets.push(`${f}=?`); b.push(c.fill[f]); }
    stmts.push(env.DB.prepare(`UPDATE price_book SET ${sets.join(',')} WHERE id=?`).bind(...b, c.id));
    stmts.push(au('price_book.save', c.id, { op: 'catalog_cost_update', name: c.name, supplier: p.supplier, source: src, cost_date: today, changes: [{ field: 'cost', from: c.old_cost, to: c.new_cost }, ...(c.sell_new != null && !c.price_locked ? [{ field: 'regular_price', from: c.sell_old, to: c.sell_new }] : [])], price_locked_skipped: c.price_locked || undefined, markup_pct: c.markup_pct }));
  }
  const created = [];
  if (p.options.add_new) for (const n of p.new) {
    if (n.merge_into) {   // the person chose to merge this catalog row into an existing item: set supplier SKU + cost, keep the item
      const tgt = await one(env, 'SELECT * FROM price_book WHERE id=?', n.merge_into);
      if (!tgt) continue;
      stmts.push(env.DB.prepare('UPDATE price_book SET supplier_sku=coalesce(supplier_sku,?), vendor=coalesce(vendor,?), cost=?, cost_updated_at=?, cost_source=? WHERE id=?').bind(n.sku || n.item_code, n.vendor, n.cost, today, p.supplier, tgt.id));
      stmts.push(au('price_book.save', tgt.id, { op: 'catalog_merge', name: tgt.name, supplier: p.supplier, source: src, cost_date: today, catalog_name: n.name, changes: [{ field: 'cost', from: tgt.cost, to: n.cost }] }));
      continue;
    }
    let nm = (n.name || n.sku).slice(0, 200);
    if (await one(env, 'SELECT 1 x FROM price_book WHERE name=? COLLATE NOCASE', nm) || created.includes(nm.toLowerCase())) nm = `${nm} (${n.sku || n.item_code})`.slice(0, 200);
    created.push(nm.toLowerCase());
    stmts.push(env.DB.prepare(`INSERT INTO price_book (name,kind,regular_price,lower_price,description,category,cost,unit,vendor,supplier_sku,sku,cost_category,cost_updated_at,cost_source,markup_pct,taxable,active,note,brand,internal_note)
      VALUES (?,'part',?,?,?,?,?,?,?,?,?,?,?,?,?,1,1,?,?,?)`).bind(nm, n.sell_new, n.sell_new != null ? r2(n.sell_new * 0.95) : null, n.description || null, n.category || null, n.cost, n.unit || null, n.vendor, n.sku || null, n.item_code || null, n.category || null, n.cost != null ? today : null, p.supplier, n.markup_pct, `Added from ${src} on ${today}.`, n.brand || null, n.note || null));
    stmts.push(au('price_book.save', null, { op: 'catalog_create', name: nm, supplier: p.supplier, source: src, cost_date: today, supplier_sku: n.sku, changes: [{ field: 'cost', from: null, to: n.cost }, ...(n.sell_new != null ? [{ field: 'regular_price', from: null, to: n.sell_new }] : [])] }));
  }
  let deactivated = 0;
  if (p.options.deactivate_missing) for (const m of p.missing) {
    stmts.push(env.DB.prepare("UPDATE price_book SET active=0, note=trim(coalesce(note,'') || ' Deactivated: not in the ' || ? || ' catalog of ' || ? || '.') WHERE id=?").bind(p.supplier, today, m.id));
    stmts.push(au('price_book.save', m.id, { op: 'deactivate', name: m.name, supplier: p.supplier, source: src, cost_date: today, reason: 'missing from supplier catalog', changes: [{ field: 'active', from: 1, to: 0 }] }));
    deactivated++;
  }
  for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
  if (a.save_mapping !== false) await env.DB.prepare(`INSERT INTO supplier_mappings (supplier,mapping,rules,last_applied_at,updated_by) VALUES (?,?,?,?,?) ON CONFLICT(supplier) DO UPDATE SET mapping=excluded.mapping, rules=excluded.rules, last_applied_at=excluded.last_applied_at, updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now'), updated_by=excluded.updated_by`)
    .bind(p.supplier, JSON.stringify(p.mapping), JSON.stringify(p.rules), today, by.actor_name).run();
  await audit(env, actor, ctx, 'price_book.catalog_import', 'price_book', null, { supplier: p.supplier, cost_date: today, cost_updated: p.cost_changes.length, created: p.options.add_new ? created.length : 0, deactivated, unchanged: p.unchanged.length, held_for_review: p.held.length, invalid: p.invalid.length, rules: p.rules.mode });
  return { applied: true, supplier: p.supplier, cost_date: today, cost_updated: p.cost_changes.length, created: p.options.add_new ? p.new.filter(n => !n.merge_into).length : 0, merged_into_existing: p.options.add_new ? p.new.filter(n => n.merge_into).length : 0, deactivated, unchanged: p.unchanged.length, held_for_review: p.held.length, invalid: p.invalid.length, skipped: p.skipped.length };
}
export async function listSuppliers(env, actor) {
  if (!canSeeCost(actor)) throw err('Office admins only', 403);
  return (await all(env, 'SELECT supplier, mapping, rules, last_applied_at FROM supplier_mappings ORDER BY supplier')).map(r => ({ supplier: r.supplier, mapping: JSON.parse(r.mapping), rules: r.rules ? JSON.parse(r.rules) : null, last_applied_at: r.last_applied_at }));
}
