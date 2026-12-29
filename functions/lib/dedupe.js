// Duplicate detection for price book items (and customers): same thing written differently.
// Never merges by itself: it only finds and scores candidates; a person chooses merge / keep both / skip.
import { must, err, audit, one, all, canSeeCost } from './core.js';

// ---------- normalisers (pure) ----------
const NUMWORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
/** SKU / model key: case, spaces, dashes, dots, slashes and underscores ignored; leading zeros of digit runs ignored; trailing footnote marks (*, (new)) dropped. */
export function normSku(s) {
  let t = String(s ?? '').toUpperCase().replace(/\(.*?\)/g, '').replace(/[*†‡]+/g, '');
  t = t.replace(/[\s\-._/\\#]+/g, '');
  t = t.replace(/(?<![0-9])0+(?=[0-9])/g, '');
  return t;
}
/** Base model: the normalised model without Goodman-style trailing revision/option letters (e.g. GLXS5BA1810A* -> GLXS5BA1810, GR9S800603BNA -> GR9S800603B). Used for NEAR matches only, never an exact match. */
export function modelBase(s) {
  const k = normSku(s);
  const m = k.match(/^(.*?[0-9])([A-Z]{1,3})$/);
  return m && m[1].length >= 6 ? m[1] : k;
}
const STOP = new Set(['the', 'a', 'an', 'and', 'with', 'w', 'for', 'of', 'to', 'in', 'on', 'new', 'ea', 'each', 'pcs', 'pc']);
const frac = (w, f) => (+w) + (+f.split('/')[0]) / (+f.split('/')[1] || 1);
/** Description tokens: units unified (in/"/inch, ton/tn/tons, ft/'/foot, lb/#/pound, v/volt), fractions as decimals (1/2 = .5 = 0.5), no punctuation, no stop words, sorted. */
const TOKMEMO = new Map();
export function descTokens(s) {
  const memo = TOKMEMO.get(s); if (memo) return memo;
  const r = descTokensRaw(s); if (TOKMEMO.size > 6000) TOKMEMO.clear(); TOKMEMO.set(s, r); return r;
}
function descTokensRaw(s) {
  let t = ' ' + String(s ?? '').toLowerCase().replace(/[“”″]/g, '"').replace(/[’′]/g, "'") + ' ';
  t = t.replace(/(\d+)[\s-]+(\d+\/\d+)/g, (m, w, f) => ` ${+frac(w, f).toFixed(4)} `);        // 1-1/2 -> 1.5
  t = t.replace(/(\d+)\/(\d+)/g, (m, a, b) => +a < +b ? ` ${+(a / b).toFixed(4)} ` : ` ${+a} ${+b} `);   // 1/2 -> 0.5; 50/5 (a dual capacitor, not a fraction) stays two numbers
  t = t.replace(/(\d+(?:\.\d+)?)\s*(?:"|inch(?:es)?|in\b\.?)/g, '$1 in ').replace(/(\d+(?:\.\d+)?)\s*(?:tons?|tn)\b/g, '$1 ton ')
       .replace(/(\d+(?:\.\d+)?)\s*(?:'|ft\b\.?|feet|foot)/g, '$1 ft ').replace(/(\d+(?:\.\d+)?)\s*(?:lbs?\b\.?|#|pounds?)/g, '$1 lb ').replace(/(\d+(?:\.\d+)?)\s*(?:volts?|vac|vdc)\b/g, '$1 v ');
  t = t.replace(/(^|[\s(])\.(\d)/g, '$10.$2');                                                  // .5 -> 0.5
  t = t.replace(/[^a-z0-9.\s]/g, ' ').replace(/(?<![0-9])\.|\.(?![0-9])/g, ' ');
  const out = [];
  for (let w of t.split(/\s+/)) {
    if (!w) continue;
    if (NUMWORD[w] && false) w = String(NUMWORD[w]);
    if (/^\d+(\.\d+)?$/.test(w)) w = String(+w);                                               // 0.50 -> 0.5, 007 -> 7
    if (STOP.has(w)) continue;
    w = w.replace(/^(.{4,})s$/, '$1');                                                          // crude plural
    out.push(w);
  }
  return out.sort();
}
export const descKey = s => descTokens(s).join(' ');
const nums = toks => toks.filter(x => /^\d/.test(x)).sort().join(',');
function jaccard(a, b) { const A = new Set(a), B = new Set(b); if (!A.size || !B.size) return 0; let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i); }

/** Trailing revision/option letters only: GLXS5BA1810 vs GLXS5BA1810A. */
const suffixNoise = (x, y) => { const k = normSku(x), l = normSku(y); const [sh, lo] = k.length <= l.length ? [k, l] : [l, k]; return sh.length >= 6 && sh !== lo && lo.startsWith(sh) && /^[A-Z]{1,3}$/.test(lo.slice(sh.length)); };
/** Score two price book items 0..1 with reasons. Different tonnage/size numbers cap the score (a 2 ton and a 3 ton are not duplicates). */
export function scoreItems(a, b) {
  const reasons = []; let score = 0;
  const sa = normSku(a.sku || a.supplier_sku || ''), sb = normSku(b.sku || b.supplier_sku || '');
  const keysA = [a.sku, a.supplier_sku].map(normSku).filter(Boolean), keysB = [b.sku, b.supplier_sku].map(normSku).filter(Boolean);
  const sameVendor = a.vendor && b.vendor && String(a.vendor).trim().toLowerCase() === String(b.vendor).trim().toLowerCase();
  if (keysA.some(k => keysB.includes(k))) { score = sameVendor ? 1 : 0.97; reasons.push(sameVendor ? 'same SKU/model and same supplier' : 'same SKU/model (formatting ignored)'); }
  else if (keysA.length && keysB.length && keysA.some(x => keysB.some(y => suffixNoise(x, y)))) { score = 0.9; reasons.push('same base model, different suffix'); }
  // both sides carry a model number from the same namespace (SKU vs SKU, or supplier part vs supplier part) and they really differ: a different model, however alike the words
  const differ = (x, y) => { const kx = normSku(x), ky = normSku(y); return kx && ky && kx !== ky && !suffixNoise(kx, ky) && !suffixNoise(ky, kx); };
  const distinctModels = !reasons.length && (differ(a.supplier_sku, b.supplier_sku) || differ(a.sku, b.sku));
  const ta = descTokens(a.name), tb = descTokens(b.name), da = descTokens(a.description), db = descTokens(b.description);
  const nameSim = jaccard(ta, tb);
  const ka = ta.join(' '), kb = tb.join(' ');
  if (ka && ka === kb) { score = Math.max(score, 0.96); reasons.push('same name (units, punctuation and word order ignored)'); }
  else if (nameSim >= 0.75 && Math.min(ta.length, tb.length) >= 2) { score = Math.max(score, +(0.6 + nameSim * 0.35).toFixed(2)); reasons.push(`similar name (${Math.round(nameSim * 100)}% of words)`); }
  else if (da.length >= 3 && db.length >= 3) { const ds = jaccard(da, db); if (ds >= 0.85) { score = Math.max(score, +(0.55 + ds * 0.35).toFixed(2)); reasons.push(`similar description (${Math.round(ds * 100)}%)`); } }
  if (score && distinctModels) { score = Math.min(score, 0.5); reasons.push('different model numbers, probably a different item'); }
  if (score && nums([...ta, ...da]) !== nums([...tb, ...db]) && !reasons.some(r => r.startsWith('same SKU'))) { score = Math.min(score, 0.5); reasons.push('sizes/numbers differ, probably a different item'); }
  return { score: +score.toFixed(2), reasons };
}
export const DUP_THRESHOLD = 0.75;

const pub = (r, cost) => { const o = { id: r.id, name: r.name, sku: r.sku, description: r.description, category: r.category, unit: r.unit, regular_price: r.regular_price, active: r.active, kind: r.kind }; if (cost) Object.assign(o, { supplier_sku: r.supplier_sku, vendor: r.vendor, cost: r.cost }); return o; };

/** Likely duplicates of a candidate among existing items. `rows` may be preloaded (catalog preview). */
export async function findItemDuplicates(env, actor, cand, { excludeId, rows, threshold = DUP_THRESHOLD, limit = 5 } = {}) {
  const all_ = rows || await all(env, 'SELECT * FROM price_book WHERE merged_into IS NULL');
  const cost = canSeeCost(actor), out = [];
  for (const r of all_) {
    if (excludeId && r.id === excludeId) continue;
    const s = scoreItems(cand, r);
    if (s.score >= threshold) out.push({ ...pub(r, cost), score: s.score, reasons: s.reasons });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Existing-data review: groups of likely duplicates across the whole price book (blocked by SKU keys and shared words so 1,000 items stay fast). */
export async function priceBookDuplicateGroups(env, actor, a = {}) {
  must(actor, 'read');
  const threshold = Math.min(Math.max(+a.threshold || DUP_THRESHOLD, 0.5), 1), cost = canSeeCost(actor);
  const rows = await all(env, 'SELECT * FROM price_book WHERE merged_into IS NULL AND active=1');
  const dismissed = new Set((await all(env, "SELECT a_id,b_id FROM duplicate_dismissals WHERE kind='price_book'")).map(d => `${d.a_id}:${d.b_id}`));
  const byKey = new Map(), byTok = new Map(), tok = new Map();
  const add = (m, k, id) => { if (!k) return; (m.get(k) || m.set(k, []).get(k)).push(id); };
  for (const r of rows) {
    for (const k of [r.sku, r.supplier_sku].map(normSku)) add(byKey, k, r.id);
    for (const k of [r.sku, r.supplier_sku].map(modelBase)) if (k.length >= 6) add(byKey, 'B:' + k, r.id);
    const t = [...new Set([...descTokens(r.name)])]; tok.set(r.id, t); for (const w of t) add(byTok, w, r.id);
  }
  const pairs = new Set(), byId = new Map(rows.map(r => [r.id, r]));
  const cand = (ids) => { if (ids.length < 2 || ids.length > 60) return; for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.add(ids[i] < ids[j] ? `${ids[i]}:${ids[j]}` : `${ids[j]}:${ids[i]}`); };
  for (const ids of byKey.values()) cand(ids);
  for (const [w, ids] of byTok) if (ids.length <= 40 && !/^\d/.test(w)) cand(ids);
  const edges = [];
  for (const p of pairs) {
    if (dismissed.has(p)) continue;
    const [x, y] = p.split(':').map(Number); const s = scoreItems(byId.get(x), byId.get(y));
    if (s.score >= threshold) edges.push({ a: x, b: y, ...s });
  }
  // union-find into groups
  const parent = new Map(); const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (const e of edges) { for (const id of [e.a, e.b]) if (!parent.has(id)) parent.set(id, id); parent.set(find(e.a), find(e.b)); }
  const groups = new Map();
  for (const id of parent.keys()) (groups.get(find(id)) || groups.set(find(id), []).get(find(id))).push(id);
  const out = [...groups.values()].map(ids => {
    const es = edges.filter(e => ids.includes(e.a)); const best = Math.max(...es.map(e => e.score));
    return { score: best, reasons: [...new Set(es.flatMap(e => e.reasons))], items: ids.map(id => pub(byId.get(id), cost)).sort((p, q) => p.id - q.id), pairs: es.map(e => ({ a: e.a, b: e.b, score: e.score })) };
  }).sort((p, q) => q.score - p.score || p.items[0].id - q.items[0].id);
  const limit = Math.min(+a.limit || 100, 300), offset = +a.offset || 0;
  return { threshold, total_groups: out.length, items_checked: rows.length, groups: out.slice(offset, offset + limit) };
}

const COPY_BLANK = ['sku', 'description', 'category', 'unit', 'note', 'cost_category', 'vendor', 'supplier_sku', 'internal_note'];
/** Merge items into `keep_id`: invoice lines are re-pointed, blank fields filled, names/SKUs kept as aliases, the merged items stay (inactive, merged_into set). Nothing is deleted. */
export async function mergePriceItems(env, actor, a, ctx) {
  must(actor, 'admin');
  const keepId = +a.keep_id, ids = [...new Set((a.remove_ids || []).map(Number))].filter(x => x && x !== keepId);
  if (!keepId || !ids.length) throw err('keep_id and remove_ids are required');
  let keep = await one(env, 'SELECT * FROM price_book WHERE id=?', keepId);
  if (!keep) throw err('Item to keep not found', 404);
  if (keep.merged_into) throw err('The item to keep was itself merged into another item', 409);
  const report = [];
  for (const id of ids) {
    const rm = await one(env, 'SELECT * FROM price_book WHERE id=?', id);
    if (!rm) throw err(`Item ${id} not found`, 404);
    if (rm.merged_into) continue;
    const lines = (await one(env, 'SELECT count(*) n FROM line_items WHERE price_book_id=?', id)).n;
    await env.DB.prepare('UPDATE line_items SET price_book_id=? WHERE price_book_id=?').bind(keepId, id).run();
    const set = {}, aliases = new Set(String(keep.aliases || '').split(',').map(s => s.trim()).filter(Boolean));
    for (const x of [rm.name, rm.sku, rm.supplier_sku, ...String(rm.aliases || '').split(',')]) { const t = String(x || '').trim(); if (t && t.toLowerCase() !== keep.name.toLowerCase() && t.toLowerCase() !== String(keep.sku || '').toLowerCase()) aliases.add(t); }
    set.aliases = [...aliases].join(', ').slice(0, 300);
    for (const f of COPY_BLANK) if ((keep[f] === null || keep[f] === '') && rm[f]) set[f] = rm[f];
    if (keep.cost == null && rm.cost != null) { set.cost = rm.cost; set.cost_updated_at = rm.cost_updated_at; set.cost_source = rm.cost_source; }
    if (keep.regular_price == null && rm.regular_price != null) { set.regular_price = rm.regular_price; set.lower_price = rm.lower_price; }
    if (rm.wex_id && !keep.wex_id) { await env.DB.prepare('UPDATE price_book SET wex_id=NULL WHERE id=?').bind(id).run(); set.wex_id = rm.wex_id; }
    if (rm.qb_id && !keep.qb_id) { set.qb_id = rm.qb_id; }
    const ks = Object.keys(set);
    if (ks.length) await env.DB.prepare(`UPDATE price_book SET ${ks.map(k => `${k}=?`).join(',')} WHERE id=?`).bind(...ks.map(k => set[k]), keepId).run();
    await env.DB.prepare("UPDATE price_book SET active=0, merged_into=?, note=trim(coalesce(note,'') || ' Merged into #' || ? || ' (' || ? || ').') WHERE id=?").bind(keepId, keepId, keep.name, id).run();
    await audit(env, actor, ctx, 'price_book.save', 'price_book', id, { op: 'merged_away', name: rm.name, merged_into: keepId, merged_into_name: keep.name, invoice_lines_repointed: lines });
    report.push({ id, name: rm.name, invoice_lines_repointed: lines, filled: ks.filter(k => k !== 'aliases') });
    keep = await one(env, 'SELECT * FROM price_book WHERE id=?', keepId);
  }
  await audit(env, actor, ctx, 'price_book.save', 'price_book', keepId, { op: 'merge', name: keep.name, merged: report });
  return { kept: pub(keep, canSeeCost(actor)), merged: report };
}
export async function dismissDuplicate(env, actor, a, ctx) {
  must(actor, 'admin');
  const kind = a.kind === 'customer' ? 'customer' : 'price_book';
  const [x, y] = [+a.a_id, +a.b_id].sort((p, q) => p - q);
  if (!x || !y || x === y) throw err('a_id and b_id are required');
  await env.DB.prepare('INSERT OR IGNORE INTO duplicate_dismissals (kind,a_id,b_id,by) VALUES (?,?,?,?)').bind(kind, x, y, actor.type === 'user' ? actor.name : 'agent').run();
  await audit(env, actor, ctx, `${kind}.not_duplicate`, kind === 'customer' ? 'customer' : 'price_book', x, { a_id: x, b_id: y });
  return { ok: true };
}

// ---------- customers ----------
const STREET = { street: 'st', st: 'st', avenue: 'ave', ave: 'ave', road: 'rd', rd: 'rd', drive: 'dr', dr: 'dr', boulevard: 'blvd', blvd: 'blvd', lane: 'ln', ln: 'ln', court: 'ct', ct: 'ct', place: 'pl', pl: 'pl', way: 'way', circle: 'cir', cir: 'cir', north: 'n', south: 's', east: 'e', west: 'w', n: 'n', s: 's', e: 'e', w: 'w', apartment: 'apt', apt: 'apt', suite: 'ste', ste: 'ste', unit: 'unit' };
export const normName = s => String(s ?? '').toLowerCase().replace(/\b(llc|inc|incorporated|corp|corporation|co|company|ltd|the)\b\.?/g, ' ').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
export const normAddr = s => String(s ?? '').toLowerCase().replace(/[#.,]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').map(w => STREET[w] || w).filter(Boolean).join(' ');
export const normPhone = s => { const d = String(s ?? '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const CUSTOMER_DUP_SQL = `SELECT c.id,c.name,c.phone,c.email,c.wex_id,l.address || CASE WHEN coalesce(l.unit,'') <> '' THEN ', ' || l.unit ELSE '' END AS address, l.zip FROM customers c LEFT JOIN locations l ON l.customer_id=c.id`;
/**
 * Load every customer/location row ONCE and pre-normalise it, with hash maps keyed by normalised phone, email, name and address.
 * Reuse the returned index for many candidates (e.g. every customer in one WEX import call) so each lookup only visits
 * rows that share a key with the candidate instead of re-normalising the whole table per candidate.
 * The rows keep the query's natural order, which is the order the original full scan saw them in.
 */
export async function buildCustomerDuplicateIndex(env) {
  const rows = await all(env, CUSTOMER_DUP_SQL);
  const n = rows.length;
  const ids = new Array(n), phones = new Array(n), emails = new Array(n), names = new Array(n), firsts = new Array(n), addrs = new Array(n), hasAddr = new Array(n);
  const byPhone = new Map(), byEmail = new Map(), byName = new Map(), byAddr = new Map();
  const push = (m, k, i) => { const a = m.get(k); if (a) a.push(i); else m.set(k, [i]); };
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    ids[i] = r.id;
    const ph = normPhone(r.phone); phones[i] = ph; if (ph) push(byPhone, ph, i);
    const em = String(r.email || '').toLowerCase(); emails[i] = em; if (em) push(byEmail, em, i);
    const nm = normName(r.name); names[i] = nm; firsts[i] = nm.split(' ')[0]; if (nm) push(byName, nm, i);
    hasAddr[i] = !!r.address;
    const ad = r.address ? normAddr(r.address) : ''; addrs[i] = ad; if (r.address) push(byAddr, ad, i);
  }
  return { rows, n, ids, phones, emails, names, firsts, addrs, hasAddr, byPhone, byEmail, byName, byAddr };
}
/** Same rules and output as the original scan, evaluated only on rows that share a phone, email, name or address key with the candidate. */
export function findCustomerDuplicatesInIndex(ix, cand, { excludeId, limit = 5 } = {}) {
  const ph = normPhone(cand.phone), em = String(cand.email ?? '').trim().toLowerCase(), nm = normName(cand.name), ad = normAddr(cand.address);
  const hits = new Set();
  const take = list => { if (list) for (const i of list) hits.add(i); };
  if (ph) take(ix.byPhone.get(ph));
  if (em) take(ix.byEmail.get(em));
  if (nm) take(ix.byName.get(nm));
  if (nm && ad) take(ix.byAddr.get(ad));
  const order = [...hits].sort((a, b) => a - b);
  const seen = new Map();
  for (const i of order) {
    if (excludeId && ix.ids[i] === excludeId) continue;
    const why = [];
    if (ph && ix.phones[i] === ph) why.push('same phone');
    if (em && ix.emails[i] === em) why.push('same email');
    const rAddr = ix.hasAddr[i];
    if (nm && ix.names[i] === nm && (!ad || !rAddr || ix.addrs[i] === ad)) why.push(ad && rAddr ? 'same name and address' : 'same name');
    else if (nm && ad && rAddr && ix.addrs[i] === ad && ix.firsts[i] === nm.split(' ')[0]) why.push('same address, similar name');
    if (!why.length) continue;
    const r = ix.rows[i];
    const x = seen.get(r.id) || { id: r.id, name: r.name, phone: r.phone, email: r.email, address: r.address || null, wex_id: r.wex_id || null, reasons: [] };
    for (const w of why) if (!x.reasons.includes(w)) x.reasons.push(w);
    seen.set(r.id, x);
  }
  return [...seen.values()].sort((a, b) => b.reasons.length - a.reasons.length).slice(0, limit);
}
/** Customers that look like the candidate: same phone or email, or same normalised name + address. Pass { index } to reuse an index built once. */
export async function findCustomerDuplicates(env, cand, { excludeId, limit = 5, index } = {}) {
  const ix = index || await buildCustomerDuplicateIndex(env);
  return findCustomerDuplicatesInIndex(ix, cand, { excludeId, limit });
}
/** Review screen for existing customers: same phone/email or same normalised name + address. Listing only, merging customers stays a manual office decision. */
export async function customerDuplicateGroups(env, actor) {
  must(actor, 'admin');
  const rows = await all(env, "SELECT c.id,c.name,c.phone,c.email,c.wex_id,(SELECT l.address || CASE WHEN coalesce(l.unit,'') <> '' THEN ', ' || l.unit ELSE '' END FROM locations l WHERE l.customer_id=c.id ORDER BY l.id LIMIT 1) address FROM customers c");
  const dismissed = new Set((await all(env, "SELECT a_id,b_id FROM duplicate_dismissals WHERE kind='customer'")).map(d => `${d.a_id}:${d.b_id}`));
  const idx = new Map(), add = (k, r) => { if (k) (idx.get(k) || idx.set(k, []).get(k)).push(r); };
  for (const r of rows) { add('p:' + normPhone(r.phone), r); add('e:' + String(r.email || '').toLowerCase().trim(), r); if (normName(r.name) && normAddr(r.address)) add('na:' + normName(r.name) + '|' + normAddr(r.address), r); }
  const out = [], used = new Set();
  for (const [k, list] of idx) {
    if (list.length < 2 || k === 'p:' || k === 'e:') continue;
    const ids = [...new Set(list.map(r => r.id))].sort((a, b) => a - b); if (ids.length < 2) continue;
    if (ids.every((x, i) => ids.slice(i + 1).every(y => dismissed.has(`${x}:${y}`)))) continue;
    const sig = ids.join(','); if (used.has(sig)) continue; used.add(sig);
    out.push({ reason: k.startsWith('p:') ? 'same phone' : k.startsWith('e:') ? 'same email' : 'same name and address', customers: ids.map(id => rows.find(r => r.id === id)) });
  }
  return { total_groups: out.length, groups: out.slice(0, 200) };
}
