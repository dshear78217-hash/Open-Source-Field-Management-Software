// Job types and visit types, default colors, and office-customizable overrides (D1 type_colors).
//
// Model: jobs and visits share one unified type list (Service call, Install, Return with part, …).
// The first visit inherits the job's type. Every later visit defaults to Callback (v31, changeable); Callback
// is offered on visits and, since v40.22, also as a job type.
// v30: On call is NOT a job type or a visit type any more. It is a schedule indicator (the translucent band on the
// board, set on Settings → On-call schedule, see on-call.js). It stays in TYPE_CATALOG only so existing ON CALL jobs/visits
// still get a label and color, and so Type colors can set the indicator color (kind: 'indicator').
// On the schedule and the queue, the visit type color OVERRIDES the job color. Each type has one
// color for jobs and visits — customize it once on Settings → Type colors.
import { err, must, audit, all } from './core.js';

/** Job types (also used as visit types). `jobLabel` is the value stored on jobs.label. */
export const JOB_TYPES = [
  { key: 'service',     label: 'Service call',           jobLabel: 'SERVICE CALL' },
  { key: 'emergency',   label: 'Emergency call',         jobLabel: 'EMERGENCY CALL' },
  { key: 'overtime',    label: 'Overtime call',          jobLabel: 'OVERTIME CALL' },
  { key: 'checkup',     label: 'System checkup',         jobLabel: 'SYSTEM CHECKUP' },
  { key: 'switchover',  label: 'System switchover',      jobLabel: 'SYSTEM SWITCHOVER' },
  { key: 'install',     label: 'Install',                jobLabel: 'INSTALL' },
  { key: 'maintenance', label: 'Maintenance',            jobLabel: 'MAINTENANCE' },
  { key: 'proposal',    label: 'Estimate / proposal',    jobLabel: 'PROPOSAL' },
  { key: 'warranty',    label: 'Warranty',               jobLabel: 'WARRANTY' },
  { key: 'followup',    label: 'Follow-up / recheck',    jobLabel: 'FOLLOW UP' },
  { key: 'callback',    label: 'Callback',               jobLabel: 'CALLBACK' },
  { key: 'swamp',       label: 'Swamp cooler',           jobLabel: 'SWAMP COOLER' },
  { key: 'water',       label: 'Water heater',           jobLabel: 'WATER HEATER' },
  { key: 'measure_duct', label: 'Measure duct',          jobLabel: 'MEASURE DUCT' },
  { key: 'oncall',      label: 'On call',                jobLabel: 'ON CALL', indicator: true, description: 'Schedule indicator · not a job or visit type' },
];
/** Types that started as visit-only; they are now on the unified catalog (selectable for a new job too). */
export const VISIT_ONLY_TYPES = [
  { key: 'return_with_part', label: 'Return with part', jobLabel: 'RETURN WITH PART' },
];
/** Display catalog: every key that can appear on a stored job or visit (Callback and On call included, so old rows render) plus the On-call indicator color. */
export const TYPE_CATALOG = [...JOB_TYPES, ...VISIT_ONLY_TYPES];
/** Not creatable as a job type. On call = schedule indicator. (v40.22: Callback is a job type again.) */
export const NON_JOB_TYPE_KEYS = ['oncall'];
/** Visit pickers + visit validation: everything except On call (Callback IS a visit type). */
export const VISIT_TYPES = TYPE_CATALOG.filter(t => t.key !== 'oncall');
/** Job pickers + job create validation: no On call. */
export const JOB_CREATE_TYPES = TYPE_CATALOG.filter(t => !NON_JOB_TYPE_KEYS.includes(t.key));
export const JOB_TYPE_KEYS = JOB_TYPES.map(t => t.key);
export const VISIT_TYPE_KEYS = VISIT_TYPES.map(t => t.key);
export const TYPE_KEYS = TYPE_CATALOG.map(t => t.key);
export const VISIT_TYPE_LABEL = Object.fromEntries(TYPE_CATALOG.map(t => [t.key, t.label]));  // display: old On call visits still label
export const JOB_TYPE_LABEL = Object.fromEntries(TYPE_CATALOG.map(t => [t.key, t.label]));
/** Every type shares one color for jobs and visits. */
export const SHARED_TYPE_KEYS = TYPE_KEYS;
/** Accepted jobs.label values. */
export const JOB_LABELS = [...TYPE_CATALOG.map(t => t.jobLabel).filter(Boolean), 'EMERGENCY SERVICE CALL', 'CANCELLED', 'NO CHARGE', 'LOW PRIORITY', 'PORTABLE PICKUP'];
export const JOB_CREATE_LABELS = [...JOB_CREATE_TYPES.map(t => t.jobLabel).filter(Boolean), 'EMERGENCY SERVICE CALL'];

/** v31: every visit after the first (seq > 1) with no type picked is a Callback (changeable). The first visit inherits the job's type. A job can also be created as a Callback (v40.22). */
export const DEFAULT_LATER_VISIT_TYPE = 'callback';
export const DEFAULT_VISIT_TYPE = 'service';   // fallback only when the job type is unknown

/** Shared default backgrounds. Service call = bright green; Callback = black; Emergency call = red; Overtime call = orange. fg is computed for contrast. */
export const DEFAULT_COLORS = {
  service: '#22C55E',
  emergency: '#B42318',
  overtime: '#EA580C',
  checkup: '#1E3A8A',
  switchover: '#4338CA',
  install: '#5B21B6',
  maintenance: '#0B6B46',
  proposal: '#9A3412',
  warranty: '#0E7490',
  followup: '#0F766E',
  callback: '#111111',
  swamp: '#115E59',
  water: '#0C4A6E',
  measure_duct: '#A16207',
  oncall: '#9F1239',
  return_with_part: '#6D28D9',
};
export const DEFAULT_JOB_COLORS = Object.fromEntries(JOB_TYPE_KEYS.map(k => [k, DEFAULT_COLORS[k]]));
export const DEFAULT_VISIT_COLORS = Object.fromEntries(TYPE_KEYS.map(k => [k, DEFAULT_COLORS[k]]));

const HEX = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
export function normHex(v, what = 'color') {
  const s = String(v || '').trim();
  const m = HEX.exec(s);
  if (!m) throw err(`${what} must be a hex color like #22C55E`, 400);
  let h = m[1].toLowerCase();
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  return '#' + h;
}
const lin = u => { u = u / 255; return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4; };
export function relativeLuminance(hex) {
  const h = normHex(hex), r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
/** Pick white or near-black text so the contrast against `hex` is the higher of the two (WCAG). */
export function contrastFg(hex) {
  const L = relativeLuminance(hex);
  const white = 1.05 / (L + 0.05), black = (L + 0.05) / 0.05;
  return white >= black ? '#ffffff' : '#111827';
}
export function colorPair(hex) { const color = normHex(hex); return { color, fg: contrastFg(color) }; }

/** Same rules as public/app.js jobTypeKey: map a job's label/type/priority to a type key. */
export function jobTypeKeyFrom(j) {
  const lab = String(j?.label || '').toUpperCase(), typ = String(j?.type || '').toLowerCase();
  if (/\bON CALL\b/.test(lab)) return 'oncall';
  if (lab.includes('OVERTIME')) return 'overtime';
  if (typ === 'emergency' || j?.priority === 'emergency' || lab.includes('EMERGENCY')) return 'emergency';
  if (lab.includes('FOLLOW')) return 'followup';
  if (lab.includes('WARRANTY')) return 'warranty';
  if (lab.includes('PROPOSAL') || lab.includes('ESTIMATE')) return 'proposal';
  if (typ === 'install' || lab.includes('INSTALL')) return 'install';
  if (lab.includes('CHECKUP')) return 'checkup';
  if (lab.includes('SWITCHOVER')) return 'switchover';
  if (lab.includes('CALLBACK')) return 'callback';
  if (typ === 'return_with_part' || lab.includes('RETURN WITH PART') || lab.includes('RETURN W/ PART')) return 'return_with_part';
  if (typ === 'swamp_cooler' || lab.includes('SWAMP')) return 'swamp';
  if (typ === 'water_heater' || lab.includes('WATER HEATER') || (lab.includes('WATER') && lab.includes('HEATER'))) return 'water';
  if (lab.includes('MEASURE') && lab.includes('DUCT')) return 'measure_duct';
  if (typ === 'maintenance' || lab.includes('MAINTENANCE')) return 'maintenance';
  return 'service';
}

const ALIASES = {
  service: 'service', 'service call': 'service', 'service_call': 'service', repair: 'service',
  emergency: 'emergency', 'emergency call': 'emergency', 'emergency service call': 'emergency',
  overtime: 'overtime', 'overtime call': 'overtime', ot: 'overtime',
  checkup: 'checkup', 'system checkup': 'checkup', 'system_checkup': 'checkup',
  switchover: 'switchover', 'system switchover': 'switchover', 'system_switchover': 'switchover',
  install: 'install', installation: 'install',
  maintenance: 'maintenance', pm: 'maintenance',
  proposal: 'proposal', estimate: 'proposal', 'estimate / proposal': 'proposal',
  warranty: 'warranty',
  followup: 'followup', follow_up: 'followup', 'follow-up': 'followup', 'follow up': 'followup',
  'follow-up / recheck': 'followup', recheck: 'followup',
  callback: 'callback', 'call back': 'callback', 'call-back': 'callback',
  swamp: 'swamp', 'swamp cooler': 'swamp', swamp_cooler: 'swamp',
  water: 'water', 'water heater': 'water', water_heater: 'water',
  oncall: 'oncall', 'on call': 'oncall', 'on-call': 'oncall',
  measure_duct: 'measure_duct', 'measure duct': 'measure_duct', 'duct measure': 'measure_duct', 'duct measurement': 'measure_duct',
  return_with_part: 'return_with_part', 'return with part': 'return_with_part', return_with_parts: 'return_with_part',
  'return w/ part': 'return_with_part', 'return part': 'return_with_part',
  // older name; first visits now inherit the job type instead
  initial: 'service', initial_call: 'service', 'initial call': 'service', first: 'service', 'first visit': 'service',
};
/** 'Callback', 'call back', 'Install' → key. undefined when empty; throws when unknown. */
export function normVisitType(v, { required = false, allowOncall = false } = {}) {
  if (v === undefined || v === null || String(v).trim() === '') {
    if (required) throw err('visit_type is required');
    return undefined;
  }
  const s = String(v).trim().toLowerCase().replace(/[–—]/g, '-').replace(/\s+/g, ' ');
  const underscored = s.replace(/[\s-/]+/g, '_');
  const key = TYPE_KEYS.includes(s) ? s : TYPE_KEYS.includes(underscored) ? underscored : ALIASES[s] || ALIASES[underscored];
  if (key === 'oncall') { if (allowOncall) return key; throw err('On call is a schedule indicator, not a visit type. Set who is on call on Settings → On-call schedule.', 400); }
  if (!key || !VISIT_TYPE_KEYS.includes(key)) throw err(`visit type must be one of: ${VISIT_TYPES.map(t => t.label).join(', ')} (got ${String(v).slice(0, 40)})`, 400);
  return key;
}

/** Kept for callers that only know the sequence number; prefer defaultNewVisitType (v34). */
export function defaultTypeForSeq(seq, job) {
  return +seq === 1 ? jobTypeKeyFrom(job || {}) : DEFAULT_LATER_VISIT_TYPE;
}

/** v34 rule: a new visit is only auto-typed Callback when the job had a REAL prior visit with logged on-site time
 *  (tech was At Job or Complete, or the visit has on-site actual time). A visit that was only Idle, or only En Route
 *  (driving, not on site), and was returned to the Service Queue does not count as a first visit, so the next visit
 *  keeps the job's own type (Service call, Install, …). Removed (soft-deleted) visits still count when they logged time:
 *  Return to Service Queue soft-removes visits but keeps their status / actuals. */
export function visitLoggedOnSiteTime(v) {
  if (!v) return false;
  const st = String(v.status || '').toLowerCase();
  if (st === 'at_job' || st === 'complete') return true;
  // Started on site but the status was moved back later: actual time without an En Route stamp.
  return !!v.actual_start && !v.en_route_at && st !== 'en_route';
}
/** job_events statuses (job-level) that mean the tech was on site. */
export const ON_SITE_EVENT_STATUSES = ['at_job', 'complete'];

export function defaultNewVisitType(job, priorVisits, { jobEventsOnSite = false } = {}) {
  const real = (priorVisits || []).some(visitLoggedOnSiteTime) || !!jobEventsOnSite;
  return real ? DEFAULT_LATER_VISIT_TYPE : jobTypeKeyFrom(job || {});
}

function catalog(kind) { if (kind === 'visit') return TYPE_CATALOG; if (kind === 'job') return JOB_TYPES; if (!kind || kind === 'type' || kind === 'all') return TYPE_CATALOG; return null; }
function defaultsOf(kind) { return kind === 'visit' ? DEFAULT_VISIT_COLORS : DEFAULT_JOB_COLORS; }

export async function loadOverrides(env) {
  try { return await all(env, 'SELECT kind, key, color, fg FROM type_colors'); }
  catch { return []; }
}

function overrideFor(overrides, kind, key) {
  const mine = overrides.find(x => x.kind === kind && x.key === key);
  if (mine) return mine;
  if (SHARED_TYPE_KEYS.includes(key)) return overrides.find(x => x.key === key) || null;  // shared types: one color for job + visit
  return null;
}
function merged(kind, overrides) {
  const defs = defaultsOf(kind);
  return catalog(kind).map(t => {
    const o = overrideFor(overrides, kind, t.key);
    const { color, fg } = colorPair(o?.color || defs[t.key]);
    return { key: t.key, label: t.label, color, fg: o?.fg || fg, is_default: !o, shared: SHARED_TYPE_KEYS.includes(t.key) };
  });
}

export async function getTypeColors(env, actor) {
  must(actor, 'read');
  const ov = await loadOverrides(env);
  const job = merged('job', ov), visit = merged('visit', ov);
  const pack = rows => Object.fromEntries(rows.map(r => [r.key, { color: r.color, fg: r.fg }]));
  const types = TYPE_CATALOG.map(t => {
    const o = overrideFor(ov, 'visit', t.key) || overrideFor(ov, 'job', t.key);
    const { color, fg } = colorPair(o?.color || DEFAULT_COLORS[t.key]);
    return { key: t.key, label: t.label, jobLabel: t.jobLabel || null, color, fg: o?.fg || fg, is_default: !o,
      kind: t.indicator ? 'indicator' : 'type', description: t.description || null };
  });
  const oc = types.find(t => t.key === 'oncall');
  return {
    types, job, visit,
    indicators: { oncall: { label: 'On call', color: oc.color, fg: oc.fg, is_default: oc.is_default, description: oc.description } },
    defaults: {
      types: Object.fromEntries(TYPE_KEYS.map(k => [k, colorPair(DEFAULT_COLORS[k])])),
      job: Object.fromEntries(JOB_TYPE_KEYS.map(k => [k, colorPair(DEFAULT_JOB_COLORS[k])])),
      visit: Object.fromEntries(TYPE_KEYS.map(k => [k, colorPair(DEFAULT_VISIT_COLORS[k])])),
    },
    css: { types: pack(types), job: pack(job), visit: pack(visit) },
  };
}

async function writeColor(env, kind, key, color, fg, at) {
  await env.DB.prepare(`INSERT INTO type_colors (kind, key, color, fg, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(kind, key) DO UPDATE SET color=excluded.color, fg=excluded.fg, updated_at=excluded.updated_at`)
    .bind(kind, key, color, fg, at).run();
}

export async function setTypeColors(env, actor, a = {}, ctx) {
  must(actor, 'admin');
  const items = Array.isArray(a.items) ? a.items : (a.key ? [a] : []);
  if (!items.length) throw err('Pass key + color (optional kind), or items: [{key, color, kind?}]');
  const at = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const changed = [];
  for (const it of items) {
    const key = String(it.key || '').trim();
    if (!TYPE_KEYS.includes(key)) throw err('Unknown type ' + key, 400);
    const { color, fg } = colorPair(it.color);
    for (const k of ['job', 'visit']) await writeColor(env, k, key, color, fg, at);
    changed.push({ kind: 'type', key, color, fg, is_default: false });
  }
  await audit(env, actor, ctx, 'type_colors.update', 'settings', null, { items: changed });
  const out = await getTypeColors(env, actor);
  return { ...out, updated: changed };
}

export async function resetTypeColors(env, actor, a = {}, ctx) {
  must(actor, 'admin');
  const kind = a.kind ? String(a.kind).trim() : null;
  const key = a.key ? String(a.key).trim() : null;
  if (kind && !catalog(kind)) throw err('kind must be type, job or visit', 400);
  if (key && !TYPE_KEYS.includes(key)) throw err('Unknown type ' + key, 400);
  if (key) {
    await env.DB.prepare('DELETE FROM type_colors WHERE key=?').bind(key).run();
  } else if (kind === 'job') {
    await env.DB.prepare("DELETE FROM type_colors WHERE kind='job' OR key IN (" + JOB_TYPE_KEYS.map(() => '?').join(',') + ")").bind(...JOB_TYPE_KEYS).run();
  } else if (kind === 'visit') {
    await env.DB.prepare("DELETE FROM type_colors WHERE kind='visit' OR key IN (" + VISIT_TYPE_KEYS.map(() => '?').join(',') + ")").bind(...VISIT_TYPE_KEYS).run();
  } else {
    await env.DB.prepare('DELETE FROM type_colors').run();
  }
  await audit(env, actor, ctx, 'type_colors.reset', 'settings', null, { kind: kind || 'all', key: key || 'all' });
  return getTypeColors(env, actor);
}

/** Callback visits per tech over a date range (Arizona local visit date). Office/read. */
export async function callbackReport(env, actor, a = {}) {
  must(actor, 'read');
  if (actor.type === 'user' && actor.role === 'tech') throw err('This report is for the office', 403);
  const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const today = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
  const from = a.from || a.date_from || today, to = a.to || a.date_to || today;
  if (!isDate(from) || !isDate(to)) throw err('from and to must be YYYY-MM-DD');
  if (from > to) throw err('from must be on or before to');
  let rows = [];
  try {
    rows = await all(env, `SELECT v.id visit_id, v.job_id, v.seq, v.sched_date, v.start_time, j.job_number, u.id tech_id, u.name tech, u.nickname
      FROM job_visits v JOIN jobs j ON j.id=v.job_id
      LEFT JOIN job_visit_techs vt ON vt.visit_id=v.id
      LEFT JOIN users u ON u.id=vt.user_id
      WHERE v.deleted_at IS NULL AND v.visit_type='callback' AND v.sched_date>=? AND v.sched_date<=?
      ORDER BY v.sched_date, v.start_time, v.id`, from, to);
  } catch { rows = []; }
  const by = {};
  let unassigned = 0;
  const seenVisit = new Set();
  for (const r of rows) {
    if (!r.tech_id) {
      if (!seenVisit.has(r.visit_id)) { unassigned++; seenVisit.add(r.visit_id); }
      continue;
    }
    const o = (by[r.tech_id] ||= { tech_id: r.tech_id, name: r.tech, nickname: r.nickname || null, count: 0, job_ids: new Set(), _visits: new Set() });
    if (!o._visits.has(r.visit_id)) { o.count++; o._visits.add(r.visit_id); }
    o.job_ids.add(r.job_id);
  }
  const by_tech = Object.values(by).map(t => ({ tech_id: t.tech_id, name: t.name, nickname: t.nickname, count: t.count, jobs: t.job_ids.size }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const total = new Set(rows.map(r => r.visit_id)).size;
  return { from, to, total, unassigned, by_tech };
}
