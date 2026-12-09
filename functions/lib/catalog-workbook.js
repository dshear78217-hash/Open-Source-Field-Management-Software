// Multi-sheet supplier workbooks (contract pricing files, system/kit sheets, price worksheets) without a fixed template.
// Pure functions: sheets [{name, rows: string[][]}] in, records + a per-sheet report out. Costs are dealer cost: internal only.
const BRANDS = { RUUD: 'Ruud', RUDP: 'Ruud', RHEEM: 'Rheem', FIRST: 'First Co', FIRSTCO: 'First Co', FUJI: 'Fujitsu', FUJITSU: 'Fujitsu', GOODMAN: 'Goodman', AMANA: 'Amana', DAIKIN: 'Daikin', CARRIER: 'Carrier', TRANE: 'Trane', LENNOX: 'Lennox', YORK: 'York', MITSUBISHI: 'Mitsubishi' };
const SKIP_CODE = /^(AHRI|SUBTOTAL|TOTAL|SYSTEM|C\/U|PRODUCT|MODEL|PRICE|UNITS?|QTY)\b/i;
const num = v => { const s = String(v ?? '').trim().replace(/[$,]/g, ''); if (!/^-?\d+(\.\d+)?$/.test(s)) return null; return +s; };
const txt = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const colName = i => String.fromCharCode(65 + i);

/** 'RUUD RA14AY18AJ1NA' -> {brand:'Ruud', code:'RA14AY18AJ1NA', prefix:'RUUD'}; plain 'GR9S800603BNA' -> {code}; null when it is not a model code. */
export function splitCode(v) {
  const s = txt(v); if (!s || s.length > 48 || SKIP_CODE.test(s)) return null;
  const m = s.match(/^([A-Z]{3,8})\s+([A-Z0-9][A-Z0-9\-\/\.#]{3,40})$/);
  if (m && /\d/.test(m[2]) && (BRANDS[m[1]] || /[A-Z]/.test(m[2]))) return { prefix: m[1], brand: BRANDS[m[1]] || m[1][0] + m[1].slice(1).toLowerCase(), code: m[2] };
  if (/^[A-Z0-9][A-Z0-9\-\/\.#]{4,40}$/i.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s) && !/^\d+(\.\d+)?[A-Za-z]?$/.test(s)) return { prefix: null, brand: null, code: s };
  return null;
}
const HDR_CODE = /^(product|model|part|item|sku|code|catalog|mfr)/i, HDR_PRICE = /^(price|cost|net|dealer|contract)/i;
/** First 30 rows: a row with a model-ish header and a price-ish header = tabular sheet. Returns {row (0-based), cols:{code, price, unit, description}} or null. */
export function findHeader(rows) {
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const cells = rows[r].map(txt); const code = cells.findIndex(c => HDR_CODE.test(c)), price = cells.findIndex(c => HDR_PRICE.test(c));
    if (code >= 0 && price >= 0 && code !== price && cells.filter(Boolean).length >= 3) return { row: r, cols: { code, price, unit: cells.findIndex(c => /^(units?|uom)/i.test(c)), description: cells.findIndex(c => /desc/i.test(c)) } };
  }
  return null;
}
const round2 = n => Math.round(n * 100 + 1e-7) / 100;

export function extractSheet(sheet) {
  const { name, rows } = sheet, out = { name, mode: null, header_row: null, records: [], kits: 0, skipped_no_price: 0, skipped_other: 0, rows: rows.length, discount_hint: null, warranty: null, categories: [], subtotal_mismatches: 0 };
  // warranty block + discount hint from the first rows
  const top = rows.slice(0, 8).map(r => r.map(txt).filter(Boolean));
  const war = top.flat().filter(t => /warrant|\byr\b|\byear/i.test(t)).slice(0, 6);
  if (war.length) out.warranty = war.join('; ');
  for (const r of top) if (r.length === 1 && /(\d+(?:\.\d+)?)\s*%/.test(r[0]) && r[0].length < 40) out.discount_hint = { label: r[0], pct: +r[0].match(/(\d+(?:\.\d+)?)\s*%/)[1] };
  const hdr = findHeader(rows);
  if (hdr) {   // tabular: Product / Units / Qty / Price ...
    out.mode = 'table'; out.header_row = hdr.row + 1;
    for (let r = hdr.row + 1; r < rows.length; r++) {
      const row = rows[r], raw = txt(row[hdr.cols.code]); if (!raw || /^(product|total|subtotal)\b/i.test(raw)) continue;
      let sc = splitCode(raw);
      if (!sc) { const w = raw.split(' '); const known = BRANDS[w[0].toUpperCase()]; sc = { brand: known || null, code: (known ? w.slice(1).join(' ') : raw).slice(0, 60) }; if (!sc.code) continue; }   // the Product column is the identifier even when it is not a model code (e.g. "CURB EMP 301208FA")
      const cost = num(row[hdr.cols.price]); if (cost === null || cost <= 0) { out.skipped_no_price++; continue; }
      out.records.push({ sheet: name, row: r + 1, code: sc.code, brand: sc.brand, cost, unit: hdr.cols.unit >= 0 ? txt(row[hdr.cols.unit]) || undefined : undefined, description: hdr.cols.description >= 0 ? txt(row[hdr.cols.description]) || undefined : undefined, kind: 'part' });
    }
    return out;
  }
  out.mode = 'positional';   // contract / system sheets: columns found from the cell contents
  let category = null, ton = null, ahri = null, rating = null, group = [], seenData = false;
  const cats = new Set(), setCat = t => { t = t.slice(0, 80); category = t; cats.add(t); };
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r].map(txt); if (!row.some(Boolean)) continue;
    const aText = row[0];
    const hasSub = row.some(c => /^subtotal$/i.test(c)), hasAhri = row.some(c => /^ahri/i.test(c));
    if (hasAhri) { const i = row.findIndex(c => /^ahri/i.test(c)); ahri = row.slice(i + 1).map(c => num(c)).find(x => x) || null; rating = row.find(c => /system rating/i.test(c)) || null; }
    if (hasSub) {
      const total = [...row].reverse().map(num).find(x => x !== null);
      if (group.length >= 2) {
        const sum = round2(group.reduce((s, g) => s + g.cost, 0));
        if (total != null && Math.abs(sum - total) > 0.01) out.subtotal_mismatches++;
        const codes = group.map(g => g.code);
        out.records.push({ sheet: name, row: group[0].row, code: `KIT-${codes.slice(0, 2).join('-')}${codes.length > 2 ? `+${codes.length - 2}` : ''}`, brand: group[0].brand, cost: sum, kind: 'kit', components: codes, tonnage: ton, category, ahri, note: [rating, total != null && Math.abs(sum - total) > 0.01 ? `sheet subtotal ${total} differs from the sum ${sum}` : ''].filter(Boolean).join('; ') || undefined,
          description: `System kit${ton ? ` ${ton}` : ''}: ${group.map(g => g.code).join(' + ')}` });
        out.kits++;
      }
      group = []; ahri = null; rating = null; continue;
    }
    if (hasAhri) continue;
    const tm = aText.match(/^(\d+(?:\.\d+)?)\s*TON/i);
    if (tm) { ton = `${tm[1]} TON`; group = []; }
    // code + price in the same row
    let ci = -1, sc = null;
    for (let i = 0; i < Math.min(row.length, 14); i++) { if (i === 0 && tm) continue; const x = splitCode(row[i]); if (x && (x.prefix || /^[A-Z0-9\-\/\.]+$/i.test(row[i]))) { ci = i; sc = x; break; } }
    if (sc) {
      let pi = -1, cost = null;
      for (let i = row.length - 1; i > ci; i--) { const n = num(row[i]); if (n !== null && n > 0 && !(row[i - 1] && /^ahri/i.test(row[i - 1]))) { pi = i; cost = n; break; } }
      if (cost === null) { out.skipped_no_price++; continue; }
      let desc = ''; for (let i = ci + 1; i < pi; i++) if (row[i] && num(row[i]) === null && row[i].length > desc.length) desc = row[i];
      if (aText && ci > 0 && !tm && aText.length > 3 && !splitCode(aText)) setCat(aText);
      const rec = { sheet: name, row: r + 1, code: sc.code, brand: sc.brand, cost, description: desc || undefined, category, tonnage: ton || undefined, kind: 'part' };
      out.records.push(rec); group.push(rec); seenData = true; continue;
    }
    if (!seenData || (aText && !tm && aText.length > 3 && !row.slice(1).some(c => num(c) !== null))) { if (aText && !/warrant/i.test(aText) && aText.length > 3 && !/^(\d+ yr|with registration)/i.test(aText)) { if (!seenData || !/^[A-Z\s\/&\-0-9\.]+$/.test(aText) || aText.length > 8) setCat(aText); } }
  }
  out.categories = [...cats].slice(0, 12);
  return out;
}

/** Whole workbook: per-sheet report, records de-duplicated across sheets by normalised code. policy 'lowest' | 'latest' (later sheet/row wins). */
export function extractWorkbook(sheets, { policy = 'latest', normKey = s => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '') } = {}) {
  const reports = sheets.map(extractSheet), byKey = new Map(), dups = { in_file: 0, price_conflicts: 0, examples: [] };
  for (const rep of reports) for (const rec of rep.records) {
    if (rec.kind === 'part' && rec.warrantyNote === undefined && rep.warranty) rec.warranty = rep.warranty;
    const k = rec.kind + ':' + normKey(rec.code), prev = byKey.get(k);
    if (!prev) { byKey.set(k, { ...rec, seen_on: [`${rec.sheet}:${rec.row}`], costs: [rec.cost] }); continue; }
    dups.in_file++;
    prev.seen_on.push(`${rec.sheet}:${rec.row}`); prev.costs.push(rec.cost);
    const conflict = Math.round(prev.cost * 100) !== Math.round(rec.cost * 100);
    if (conflict) { dups.price_conflicts++; if (dups.examples.length < 8) dups.examples.push({ code: rec.code, costs: [...prev.costs], sheets: prev.seen_on.map(s => s.split(':')[0]) }); }
    const take = policy === 'lowest' ? rec.cost < prev.cost : true;
    if (take) { const keep = { seen_on: prev.seen_on, costs: prev.costs }; Object.assign(prev, rec, keep, { description: rec.description || prev.description, category: rec.category || prev.category, tonnage: rec.tonnage || prev.tonnage, brand: rec.brand || prev.brand, warranty: rec.warranty || prev.warranty }); }
    else { prev.description ||= rec.description; prev.category ||= rec.category; prev.warranty ||= rec.warranty; }
  }
  return { records: [...byKey.values()], sheets: reports.map(r => ({ sheet: r.name, mode: r.mode, header_row: r.header_row, rows: r.rows, parsed: r.records.filter(x => x.kind === 'part').length, kits: r.kits, skipped_no_price: r.skipped_no_price, skipped_other: r.skipped_other, subtotal_mismatches: r.subtotal_mismatches, discount_hint: r.discount_hint, warranty: r.warranty, categories: r.categories })), duplicates: dups, policy };
}
