import { azToday } from './trucks.js';
import { isIsoDay } from './validate.js';

const fail = message => Object.assign(new Error(message), { status: 400 });
const present = v => v !== undefined && v !== null && v !== '';
const SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const FULL = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const pad = n => String(n).padStart(2, '0');

export const PLAN_DETAIL_COLUMNS = ['windows','annual_price','contract_total','billing_terms','cancelled','cancelled_at'];
// v40.31.0: WEX plan details FSM had no place for (migration 0050).
export const PLAN_WEX_COLUMNS = ['plan_notes','contract_terms','visit_count','visits_remaining','payments_applied','remaining_balance'];

const known = new WeakMap();
export async function hasPlanWindows(env) {
  if (known.get(env.DB)) return true;
  const r = await env.DB.prepare("SELECT 1 AS x FROM pragma_table_info('agreements') WHERE name='windows'").first();
  if (r) known.set(env.DB, true);
  return !!r;
}
export async function requirePlanWindows(env) {
  if (!(await hasPlanWindows(env))) throw fail('plan windows and contract details require database migration 0045_plan_service_windows.sql');
}

function month(v) {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 12) return v;
  if (typeof v === 'string' && /^(0?[1-9]|1[0-2])$/.test(v.trim())) return +v;
  return null;
}

export function normalizeWindows(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 4) throw fail('windows must be an array of 1 to 4 {start_month, end_month} objects');
  const out = input.map(w => {
    if (!w || typeof w !== 'object' || Array.isArray(w)) throw fail('each window must be {start_month, end_month}');
    const start_month = month(w.start_month), end_month = month(w.end_month);
    if (!start_month || !end_month) throw fail('window start_month and end_month must be whole numbers from 1 to 12');
    const x = { start_month, end_month };
    if (present(w.job_name)) {
      if (typeof w.job_name !== 'string' || w.job_name.length > 200) throw fail('window job_name must be text of 200 characters or fewer');
      if (w.job_name.trim()) x.job_name = w.job_name.trim();
    }
    return x;
  });
  if (new Set(out.map(w => w.start_month)).size !== out.length) throw fail('windows must start in different months');
  return out;
}

export function readWindows(p) {
  if (!p || !p.windows) return [];
  if (Array.isArray(p.windows)) return p.windows;
  try {
    const w = JSON.parse(p.windows);
    return Array.isArray(w) ? w : [];
  } catch { return []; }
}

export function legacyWindows(windows) {
  const s = windows.find(w => w.start_month >= 4 && w.start_month <= 9);
  const w = windows.find(w => w.start_month >= 10 || w.start_month <= 3);
  return { summer_window: s ? pad(s.start_month) : null, winter_window: w ? pad(w.start_month) : null };
}

export function windowLabel(w) {
  if (!w) return null;
  return w.start_month === w.end_month ? SHORT[w.start_month - 1] : SHORT[w.start_month - 1] + '–' + SHORT[w.end_month - 1];
}

export function containsMonth(w, m) {
  m = +m;
  return w.start_month <= w.end_month
    ? m >= w.start_month && m <= w.end_month
    : m >= w.start_month || m <= w.end_month;
}

export function occurrences(windows, year) {
  const out = [];
  for (let y = year - 1; y <= year + 2; y++) for (const w of windows) {
    const ey = w.end_month < w.start_month ? y + 1 : y;
    const last = new Date(Date.UTC(ey, w.end_month, 0)).getUTCDate();
    out.push({ start_month: w.start_month, end_month: w.end_month, ...(w.job_name ? { job_name: w.job_name } : {}),
      start: y + '-' + pad(w.start_month) + '-01', end: ey + '-' + pad(w.end_month) + '-' + pad(last), label: windowLabel(w) });
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

export function nextPlanWindow(p, { today = azToday(), lastCompleted = null, after = null, windows = null } = {}) {
  const ws = windows || readWindows(p);
  if (!ws.length) return null;
  let from = [today, p.start_date ? String(p.start_date).slice(0, 10) : '', lastCompleted || ''].sort().pop();
  for (const o of occurrences(ws, +from.slice(0, 4))) {
    if (o.end < from) continue;
    if (p.start_date && o.end < String(p.start_date).slice(0, 10)) continue;
    if (lastCompleted && lastCompleted >= o.start) continue;
    if (after && o.start <= after) continue;
    // A window that began before the plan started can still serve a plan that starts inside it.
    if (p.end_date) {
      const due = p.start_date && p.start_date > o.start ? String(p.start_date).slice(0, 10) : o.start;
      if (due > String(p.end_date).slice(0, 10)) return null;
    }
    return o;
  }
  return null;
}

function localDay(v) {
  if (!v) return null;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) return s.slice(0, 10);
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t - 7 * 3600e3).toISOString().slice(0, 10) : null;
}

export async function lastCompletedVisits(env, ids, all, allIn) {
  const map = new Map();
  ids = ids.filter(id => typeof id === 'number');
  if (!ids.length) return map;
  const rows = await allIn(all, env, ids, (ph, chunk) => [
    'SELECT j.id,j.agreement_id,j.status,j.actual_end,j.scheduled_start,v.status AS visit_status,v.actual_end AS visit_completed_at,v.sched_date ' +
    'FROM jobs j LEFT JOIN job_visits v ON v.job_id=j.id AND v.deleted_at IS NULL ' +
    'WHERE j.agreement_id IN (' + ph + ") AND j.status NOT IN ('canceled','cancelled') " +
    "AND (j.type='maintenance' OR upper(coalesce(j.label,'')) IN ('SYSTEM CHECKUP','SYSTEM SWITCHOVER','MAINTENANCE','INSPECTION','CHECKUP')) " +
    "AND (j.status='complete' OR v.status='complete')", ...chunk]);
  for (const r of rows) {
    const dates = [];
    if (r.visit_status === 'complete') dates.push(localDay(r.visit_completed_at) || localDay(r.sched_date));
    else if (r.status === 'complete') dates.push(localDay(r.actual_end) || localDay(r.sched_date) || localDay(r.scheduled_start));
    for (const d of dates) if (d && (!map.has(+r.agreement_id) || d > map.get(+r.agreement_id))) map.set(+r.agreement_id, d);
  }
  return map;
}

function seasonOf(text) {
  const m = String(text || '').toLowerCase().match(/\b(spring|summer|fall|autumn|winter)\b/);
  return m ? (m[1] === 'autumn' ? 'fall' : m[1]) : null;
}
const natural = m => m >= 3 && m <= 5 ? 'spring' : m >= 6 && m <= 8 ? 'summer' : m >= 9 && m <= 11 ? 'fall' : 'winter';

export function windowForJob(p, job, visits = [], lastCompleted = null) {
  const ws = readWindows(p);
  const scheduled = visits.find(v => v.sched_date)?.sched_date || job.scheduled_start?.slice(0, 10) || null;
  const text = String(job.summary || '') + ' ' + String(job.label || '');
  const today = azToday();
  let candidates = [];
  if (ws.length === 1) candidates = ws;
  else {
    const named = ws.filter(w => w.job_name && String(job.summary || '').toLowerCase().includes(w.job_name.toLowerCase()));
    const season = seasonOf(job.summary) || seasonOf(job.label);
    let seasonal = [];
    if (season) {
      seasonal = ws.filter(w => seasonOf(w.job_name) === season);
      if (!seasonal.length) seasonal = ws.filter(w => natural(w.start_month) === season);
    }
    const monthName = FULL.findIndex(n => new RegExp('\\b' + n + '\\b', 'i').test(job.summary || ''));
    const shortNames = text.toUpperCase().match(/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)\b/g);
    if (scheduled) {
      const inMonth = ws.filter(w => containsMonth(w, +scheduled.slice(5, 7)));
      if (inMonth.length) {
        const preferred = inMonth.filter(w => named.includes(w) || seasonal.includes(w));
        candidates = preferred.length ? preferred : inMonth;
      }
    }
    if (!candidates.length && named.length) {
      // Prefer the longest matching name when one name contains another.
      const max = Math.max(...named.map(w => w.job_name.length));
      candidates = named.filter(w => w.job_name.length === max);
    }
    if (!candidates.length && seasonal.length) candidates = seasonal;
    if (!candidates.length && monthName >= 0) candidates = ws.filter(w => containsMonth(w, monthName + 1));
    if (!candidates.length && shortNames) {
      const n = SHORT.findIndex(s => s.toUpperCase() === shortNames[0].slice(0, 3)) + 1;
      candidates = ws.filter(w => containsMonth(w, n));
    }
    if (!candidates.length) candidates = ws;
  }
  let chosen = null;
  if (scheduled) {
    const y = +scheduled.slice(0, 4);
    const list = occurrences(candidates, y);
    chosen = list.find(o => o.start <= scheduled && o.end >= scheduled) ||
      list.slice().sort((a, b) => Math.abs(Date.parse(a.start) - Date.parse(scheduled)) - Math.abs(Date.parse(b.start) - Date.parse(scheduled)))[0];
    const done = job.status === 'complete';
    return make(chosen, scheduled, done);
  }
  chosen = nextPlanWindow(p, { today, lastCompleted, windows: candidates });
  if (!chosen) {
    // Historical plans still show the actual configured window.
    const anchor = String(p.end_date && p.end_date < today ? p.end_date : (p.start_date || today)).slice(0, 10);
    const list = occurrences(candidates, +anchor.slice(0, 4));
    chosen = list.find(o => o.end >= anchor && (!p.start_date || o.end >= p.start_date)) || list[0];
    return make(chosen, null, false);
  }
  return make(chosen, chosen.start < (p.start_date || '') ? String(p.start_date).slice(0, 10) : chosen.start, false);

  function make(o, date, completed) {
    const w = o ? { start_month: o.start_month, end_month: o.end_month } : null;
    const label = windowLabel(w);
    const s = o ? (seasonOf(o.job_name) || natural(o.start_month)) : null;
    return { date: date || null, season: s, window: label, service_window: o ? { ...w, start_date: o.start, end_date: o.end, label } : null,
      label: p.plan_name + ' · ' + label, ...(completed ? { completed: true } : {}) };
  }
}

export function mapBilling(v) {
  if (typeof v !== 'string') throw fail('billing_terms must be text');
  const t = v.trim();
  if (!t) return undefined;
  if (t.length > 500) throw fail('billing_terms must be 500 characters or fewer');
  const k = t.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  const map = {
    'annual': 'annual', 'annually': 'annual', 'yearly': 'annual', 'year': 'annual', 'annual payment': 'annual',
    'one time': 'one_time', 'onetime': 'one_time', 'upfront': 'one_time', 'paid in full': 'one_time',
    'monthly': 'monthly', 'month': 'monthly', 'quarterly': 'quarterly',
    'semiannual': 'semiannual', 'semi annual': 'semiannual', 'semiannually': 'semiannual', 'twice a year': 'semiannual',
    'per visit': 'per_visit', 'pervisit': 'per_visit'
  };
  if (map[k]) return map[k];
  const paid = k.match(/\bpaid (annually|yearly|monthly|quarterly|semi annually|twice a year|upfront|in full|per visit)\b/);
  if (paid) return { annually:'annual', yearly:'annual', monthly:'monthly', quarterly:'quarterly', 'semi annually':'semiannual', 'twice a year':'semiannual', upfront:'one_time', 'in full':'one_time', 'per visit':'per_visit' }[paid[1]];
  return t;
}

export function cancellationDay(v) {
  if (typeof v !== 'string') throw fail('cancelled_at must be a valid date (YYYY-MM-DD)');
  const t = v.trim();
  if (isIsoDay(t)) return t;
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(t) && isIsoDay(t.slice(0, 10))) {
    const d = localDay(t);
    if (d) return d;
  }
  throw fail('cancelled_at must be a valid date (YYYY-MM-DD)');
}

/** Validate and normalize the optional v40.26.0 plan fields. Existing price is not changed. */
export function planDetails(p, existing = null) {
  const d = {};
  const hasWindows = present(p.windows), hasAlias = present(p.service_windows);
  if (hasWindows || hasAlias) {
    const ws = normalizeWindows(hasWindows ? p.windows : p.service_windows);
    if (hasWindows && hasAlias && JSON.stringify(ws) !== JSON.stringify(normalizeWindows(p.service_windows)))
      throw fail('send either windows or service_windows, or make them identical');
    d.windows = JSON.stringify(ws);
    Object.assign(d, legacyWindows(ws));
  }
  for (const k of ['annual_price','contract_total']) if (present(p[k])) {
    if (!['number','string'].includes(typeof p[k]) || (typeof p[k] === 'string' && !p[k].trim()) || !Number.isFinite(+p[k]) || +p[k] < 0)
      throw fail(k + ' must be a non-negative number');
    d[k] = +p[k];
  }
  if (present(p.billing_terms)) d.billing_terms = mapBilling(p.billing_terms);
  else if (present(p.billing_frequency)) d.billing_terms = mapBilling(p.billing_frequency);
  else if (Array.isArray(p.plan_template_payment_schedule_options) && p.plan_template_payment_schedule_options.length) {
    if (p.plan_template_payment_schedule_options.some(x => typeof x !== 'string')) throw fail('plan_template_payment_schedule_options must contain text');
    d.billing_terms = p.plan_template_payment_schedule_options.map(mapBilling).filter(Boolean).join(', ') || undefined;
  }

  let status;
  if (present(p.status)) {
    if (typeof p.status !== 'string') throw fail('status must be text');
    const s = p.status.trim().toLowerCase();
    const statuses = { cancelled:'cancelled', canceled:'cancelled', active:'active', current:'active', expired:'expired', upcoming:'upcoming', future:'upcoming' };
    status = statuses[s];
    if (!status) throw fail('status must be active, upcoming, expired or cancelled');
  }
  const cancelInput = present(p.cancelled_at) ? p.cancelled_at : p.date_canceled;
  const cancelDay = present(cancelInput) ? cancellationDay(cancelInput) : undefined;
  const activeSent = present(p.active);
  const activeTrue = activeSent && [true, 1].includes(p.active);
  if (cancelDay && status && status !== 'cancelled') throw fail('cancelled_at requires cancelled status');
  if (status === 'cancelled' || cancelDay) {
    if (activeTrue) throw fail('a cancelled plan cannot also have active: true');
    d.cancelled = 1;
    d.active = 0;
    d.cancelled_at = cancelDay || existing?.cancelled_at || azToday();
  } else if (status === 'expired') {
    if (activeTrue) throw fail('an expired status cannot also have active: true');
    d.cancelled = 0;
    d.active = 0;
    if (existing?.cancelled_at) d.cancelled_at = null;
  } else if (status === 'active' || status === 'upcoming') {
    if (activeSent && !activeTrue) throw fail('status conflicts with active: false');
    d.cancelled = 0;
    d.active = 1;
    if (existing?.cancelled_at) d.cancelled_at = null;
  } else if (existing && Number(existing.cancelled) === 1 && activeTrue) {
    throw fail('this plan is cancelled; send status: active to reactivate it');
  }
  if (d.cancelled === 0 && existing && !Number(existing.cancelled)) {
    // Avoid writing cancellation columns unnecessarily for ordinary status updates.
    delete d.cancelled;
  }
  return d;
}

export function hasDetailInput(p) {
  return ['windows','service_windows','annual_price','contract_total','billing_terms','billing_frequency','plan_template_payment_schedule_options','status','cancelled_at','date_canceled',
    'plan_notes','notes','description','contract_terms','visit_count','visits_included','visits_remaining','remaining_visits','payments_applied','remaining_balance','contract_balance']
    .some(k => present(p[k]) && !(Array.isArray(p[k]) && k === 'plan_template_payment_schedule_options' && !p[k].length));
}

// ---------- v40.31.0: WEX plan details ----------
let wexColsReady = null;
export async function hasPlanWexColumns(env) {
  if (wexColsReady) return true;
  try { await env.DB.prepare('SELECT plan_notes, contract_terms, visit_count, visits_remaining, payments_applied, remaining_balance FROM agreements LIMIT 0').first(); wexColsReady = true; return true; }
  catch (e) { if (/no such column/i.test(String(e?.message || e))) return false; throw e; }
}
function plainText(v, field, max) {
  if (typeof v !== 'string' && typeof v !== 'number') throw fail(field + ' must be text');
  const t = String(v).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length > max) throw fail(field + ' must be ' + max + ' characters or fewer');
  return t || undefined;
}
function wholeNumber(v, field) {
  if (!['number', 'string'].includes(typeof v) || !/^[0-9]+$/.test(String(v).trim()) || +v > 1000) throw fail(field + ' must be a whole number from 0 to 1000');
  return +v;
}
function moneyAmount(v, field) {
  const x = typeof v === 'string' ? v.replace(/[$,\s]/g, '') : v;
  if (!['number', 'string'].includes(typeof v) || x === '' || !Number.isFinite(+x) || +x < 0) throw fail(field + ' must be a non-negative amount');
  return Math.round(+x * 100) / 100;
}
const firstPresent = (p, keys) => { for (const k of keys) if (present(p[k])) return [k, p[k]]; return null; };
/** v40.31.0 WEX plan details: plan_notes, contract_terms, visit_count, visits_remaining, payments_applied, remaining_balance. */
export function planWexDetails(p) {
  const d = {};
  let hit = firstPresent(p, ['plan_notes', 'notes', 'description']);
  if (hit) { const t = plainText(hit[1], hit[0], 8000); if (t) d.plan_notes = t; }
  hit = firstPresent(p, ['contract_terms']);
  if (hit) { const t = plainText(hit[1], hit[0], 20000); if (t) d.contract_terms = t; }
  hit = firstPresent(p, ['visit_count', 'visits_included']);
  if (hit) d.visit_count = wholeNumber(hit[1], hit[0]);
  hit = firstPresent(p, ['visits_remaining', 'remaining_visits']);
  if (hit) d.visits_remaining = wholeNumber(hit[1], hit[0]);
  hit = firstPresent(p, ['payments_applied']);
  if (hit) d.payments_applied = moneyAmount(hit[1], hit[0]);
  hit = firstPresent(p, ['remaining_balance', 'contract_balance']);
  if (hit) d.remaining_balance = moneyAmount(hit[1], hit[0]);
  return d;
}
export function hasPlanWexInput(p) {
  return ['plan_notes','notes','description','contract_terms','visit_count','visits_included','visits_remaining','remaining_visits','payments_applied','remaining_balance','contract_balance'].some(k => present(p?.[k]));
}
