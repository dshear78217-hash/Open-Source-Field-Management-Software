// Cost markup matrix: cost bands -> markup %, optional minimum sell price and rounding. STAFF ONLY (cost and markup never appear on invoices).
// Pure maths first (unit-tested), database helpers below.
import { must, err, audit, one, all, num, canSeeCost } from './core.js';

export const ROUNDING = {
  none: 'No rounding (to the cent)', up_99: 'Up to the next .99', up_dollar: 'Up to a whole dollar', nearest_dollar: 'Nearest whole dollar', up_5: 'Up to the next $5', up_10: 'Up to the next $10'
};
const cents = n => Math.round((+n || 0) * 100 + (n < 0 ? -1e-7 : 1e-7));
const usd = c => Math.round(c) / 100;

/** Round a sell price (in cents) by a rule. Never rounds below the input except nearest_dollar. */
export function roundSell(c, rule = 'none') {
  c = Math.round(c);
  switch (rule) {
    case 'up_99': { const d = Math.ceil((c - 99) / 100); return d * 100 + 99; }            // 100.00 -> 100.99, 99.50 -> 99.99, 99.99 stays
    case 'up_dollar': return Math.ceil(c / 100) * 100;
    case 'nearest_dollar': return Math.round(c / 100) * 100;
    case 'up_5': return Math.ceil(c / 500) * 500;
    case 'up_10': return Math.ceil(c / 1000) * 1000;
    default: return c;
  }
}

/** Validate and normalise bands. Bands are matched on `from` (inclusive) up to the next band's `from` (exclusive), so $49.99 is in the first band and $50.00 in the second. */
export function normBands(raw) {
  if (!Array.isArray(raw) || !raw.length) throw err('bands must be a non-empty list');
  const out = raw.map((b, i) => {
    const from = num(b.from), to = b.to === null || b.to === undefined || b.to === '' ? null : num(b.to);
    if (from == null || from < 0) throw err(`band ${i + 1}: "from" must be a number, 0 or more`);
    if (to !== null && (to == null || to < from)) throw err(`band ${i + 1}: "to" must be a number at or above "from" (leave empty for no upper limit)`);
    let pct = b.markup_pct !== undefined && b.markup_pct !== null && b.markup_pct !== '' ? num(b.markup_pct) : null;
    if (pct === null && b.multiplier !== undefined && b.multiplier !== null && b.multiplier !== '') { const m = num(b.multiplier); if (m == null || m <= 0) throw err(`band ${i + 1}: multiplier must be above 0`); pct = Math.round((m - 1) * 1e6) / 1e4; }
    if (pct == null) throw err(`band ${i + 1}: give a markup_pct or a multiplier`);
    if (pct < -90 || pct > 10000) throw err(`band ${i + 1}: markup % must be between -90 and 10000`);
    const min = b.min_sell === undefined || b.min_sell === null || b.min_sell === '' ? null : num(b.min_sell);
    if (min !== null && (min == null || min < 0)) throw err(`band ${i + 1}: min_sell must be 0 or more`);
    return { from, to, markup_pct: pct, min_sell: min };
  }).sort((a, b) => a.from - b.from);
  if (out[0].from !== 0) throw err('the first band must start at $0');
  for (let i = 1; i < out.length; i++) {
    if (out[i].from === out[i - 1].from) throw err(`two bands start at $${out[i].from}`);
    if (out[i - 1].to !== null && out[i - 1].to >= out[i].from) throw err(`band ${i} ("to" $${out[i - 1].to}) overlaps band ${i + 1} (starts $${out[i].from})`);
  }
  if (out.slice(0, -1).some(b => b.to === null)) throw err('only the last band can have no upper limit');
  return out;
}

/** Price one cost with one matrix ({bands, rounding, min_sell}). Returns null when cost is missing. */
export function priceFromCost(costIn, m) {
  if (costIn === null || costIn === undefined || costIn === '' || !m) return null;
  const c = cents(costIn); if (!(c >= 0)) return null;
  const bands = Array.isArray(m.bands) ? m.bands : JSON.parse(m.bands);
  let idx = 0; for (let i = 0; i < bands.length; i++) if (c >= cents(bands[i].from)) idx = i;
  const b = bands[idx], pct = +b.markup_pct;
  const raw = Math.round(c * (1 + pct / 100));
  let sell = roundSell(raw, m.rounding || 'none');
  const floor = Math.max(cents(b.min_sell || 0), cents(m.min_sell || 0));
  let minApplied = false;
  if (sell < floor) { sell = roundSell(floor, m.rounding || 'none'); minApplied = true; }
  return { cost: usd(c), band: idx, band_label: `$${b.from}${b.to === null ? '+' : '–' + b.to}`, markup_pct: pct, multiplier: Math.round((1 + pct / 100) * 10000) / 10000, raw_sell: usd(raw), sell: usd(sell), min_applied: minApplied,
    margin_pct: sell > 0 ? Math.round((sell - c) / sell * 1000) / 10 : null, effective_markup_pct: c > 0 ? Math.round((sell - c) / c * 1000) / 10 : null };
}

// ---------- database ----------
const parse = r => r && ({ ...r, bands: JSON.parse(r.bands) });
export async function loadMatrices(env) { return (await all(env, 'SELECT * FROM markup_matrix ORDER BY scope, scope_key')).map(parse); }
const low = v => String(v ?? '').trim().toLowerCase();
/** Most specific active matrix for an item: supplier+category, then supplier, then category, then global. */
export function pickMatrix(matrices, { vendor, category } = {}) {
  const act = matrices.filter(m => m.active);
  const v = low(vendor), c = low(category);
  return (v && c && act.find(m => m.scope === 'supplier_category' && low(m.scope_key) === `${v}||${c}`))
    || (v && act.find(m => m.scope === 'supplier' && low(m.scope_key) === v))
    || (c && act.find(m => m.scope === 'category' && low(m.scope_key) === c))
    || act.find(m => m.scope === 'global') || null;
}
export const priceItem = (matrices, item, cost = item.cost) => { const m = pickMatrix(matrices, item); const r = m ? priceFromCost(cost, m) : null; return r ? { ...r, matrix_id: m.id, matrix_scope: m.scope, matrix_key: m.scope_key, example: !!m.is_example } : null; };

function needAdmin(actor) { must(actor, 'admin'); if (!canSeeCost(actor)) throw err('Not allowed', 403); }
export async function getMarkup(env, actor) {
  needAdmin(actor);
  const ms = await loadMatrices(env);
  return { matrices: ms, rounding_options: ROUNDING, uses_example: ms.some(m => m.active && m.is_example), note: 'Cost and markup are internal. They never appear on invoices, estimates or print views.' };
}
export async function saveMarkup(env, actor, a, ctx) {
  needAdmin(actor);
  const scope = a.scope || 'global';
  if (!['global', 'category', 'supplier', 'supplier_category'].includes(scope)) throw err('scope must be global, category, supplier or supplier_category');
  let key = '';
  if (scope === 'category') key = String(a.category ?? a.scope_key ?? '').trim();
  else if (scope === 'supplier') key = String(a.supplier ?? a.scope_key ?? '').trim();
  else if (scope === 'supplier_category') key = a.scope_key && String(a.scope_key).includes('||') ? String(a.scope_key) : `${String(a.supplier ?? '').trim()}||${String(a.category ?? '').trim()}`;
  if (scope !== 'global' && (!key || key === '||' || key.startsWith('||') || key.endsWith('||'))) throw err(`${scope.replace('_', ' + ')} needs ${scope === 'category' ? 'a category' : scope === 'supplier' ? 'a supplier' : 'a supplier and a category'}`);
  const before = parse(await one(env, 'SELECT * FROM markup_matrix WHERE scope=? AND scope_key=? COLLATE NOCASE', scope, key));
  const bands = a.bands !== undefined ? normBands(a.bands) : before?.bands;
  if (!bands) throw err('bands are required');
  const rounding = a.rounding !== undefined ? String(a.rounding) : (before?.rounding || 'none');
  if (!ROUNDING[rounding]) throw err(`rounding must be one of ${Object.keys(ROUNDING).join(', ')}`);
  const min = a.min_sell !== undefined ? (a.min_sell === null || a.min_sell === '' ? null : num(a.min_sell)) : (before?.min_sell ?? null);
  if (min !== null && (min == null || min < 0)) throw err('min_sell must be 0 or more');
  const active = a.active === undefined ? (before ? before.active : 1) : (a.active === false || a.active === 0 || a.active === '0' ? 0 : 1);
  const auto = scope === 'global' && a.auto_on_cost !== undefined ? (a.auto_on_cost ? 1 : 0) : (before?.auto_on_cost ?? 0);
  const label = a.label !== undefined ? String(a.label).slice(0, 80) : (before?.label ?? null);
  const by = actor.type === 'user' ? (actor.name || actor.email) : (actor.name || 'agent');
  await env.DB.prepare(`INSERT INTO markup_matrix (scope,scope_key,label,bands,rounding,min_sell,active,is_example,auto_on_cost,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,0,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'),?)
    ON CONFLICT(scope,scope_key) DO UPDATE SET label=excluded.label, bands=excluded.bands, rounding=excluded.rounding, min_sell=excluded.min_sell, active=excluded.active, is_example=0, auto_on_cost=excluded.auto_on_cost, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
    .bind(scope, key, label, JSON.stringify(bands), rounding, min, active, auto, by).run();
  const after = parse(await one(env, 'SELECT * FROM markup_matrix WHERE scope=? AND scope_key=?', scope, key));
  await audit(env, actor, ctx, 'price_book.markup_matrix', 'price_book', null, { op: before ? 'update' : 'create', scope, scope_key: key,
    before: before && { bands: before.bands, rounding: before.rounding, min_sell: before.min_sell, active: before.active, auto_on_cost: before.auto_on_cost }, after: { bands: after.bands, rounding: after.rounding, min_sell: after.min_sell, active: after.active, auto_on_cost: after.auto_on_cost } });
  return after;
}
/** What would this cost sell for? Used by the settings screen and the API. */
export async function previewMarkup(env, actor, a) {
  needAdmin(actor);
  const cost = num(a.cost); if (cost == null || cost < 0) throw err('cost must be a number, 0 or more');
  const ms = await loadMatrices(env);
  const r = priceItem(ms, { vendor: a.supplier ?? a.vendor, category: a.category }, cost);
  if (!r) throw err('No active markup matrix applies', 404);
  return r;
}
