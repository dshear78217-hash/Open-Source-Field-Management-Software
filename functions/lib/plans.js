import { planStatus, isCurrentPlan, currentPlanSql, resolvePlanSql, hasPlanEndDate, isInactivePlan } from './plan-status.js';
import { normalizeWindows, readWindows, legacyWindows, nextPlanWindow, lastCompletedVisits, windowForJob, planDetails, hasDetailInput, requirePlanWindows, planWexDetails, hasPlanWexInput, hasPlanWexColumns } from './plan-windows.js';
// v40.3 Maintenance plans (PPP): two visits a year in customer-picked summer and winter windows.
// Office (admin) enrolls from the plan page or the customer profile. Office-only upcoming list + alert.
import { must, err, audit, one, all, actorLabel } from './core.js';
import { azToday } from './trucks.js';
import { allIn } from './sql-in.js';

export const SUMMER_MONTHS = ['04', '05', '06', '07', '08', '09'];
export const WINTER_MONTHS = ['10', '11', '12', '01', '02', '03'];
export const UPCOMING_DAYS = 30;
const mm = v => (v == null || v === '') ? null : String(v).padStart(2, '0');
const isAdmin = actor => actor && actor.type === 'user' && actor.role === 'admin';
function mustOffice(actor) { if (!isAdmin(actor)) throw err('Office only', 403); }

export function checkWindows(summer, winter) {
  const s = mm(summer), w = mm(winter);
  if (!SUMMER_MONTHS.includes(s)) throw err('Pick a summer window (April to September)');
  if (!WINTER_MONTHS.includes(w)) throw err('Pick a winter window (October to March)');
  return { s, w };
}

/** First day of the next window month on or after `from` (strict: after from's month). */
export function nextWindowDue(from, summer, winter, strict = false) {
  const y = +from.slice(0, 4), cur = from.slice(0, 7);
  const c = [];
  for (const yy of [y, y + 1, y + 2]) for (const m of [mm(summer), mm(winter)]) if (m) c.push(`${yy}-${m}`);
  const pick = c.sort().find(x => strict ? x > cur : x >= cur);
  return pick ? `${pick}-01` : null;
}

/** Shared values and defaults for manual enrollment and the WEX import. */
export function planEnrollmentValues(actor, a, cid, loc, { allowUnknownWindows = false, allowMissingStart = false } = {}) {
  const missing = v => v === undefined || v === null || v === '';
  const custom = a.windows != null ? normalizeWindows(typeof a.windows === 'string' ? JSON.parse(a.windows) : a.windows) : null;
  const { s, w } = custom ? (() => { const l = legacyWindows(custom); return { s: l.summer_window, w: l.winter_window }; })()
    : allowUnknownWindows && missing(a.summer_window) && missing(a.winter_window)
    ? { s: null, w: null } : checkWindows(a.summer_window, a.winter_window);
  const today = azToday();
  const start = a.start_date || (allowMissingStart ? null : today);
  const base = start && start > today ? start : today;
  const result = { customer_id: cid, location_id: loc ?? null, plan_name: (a.plan_name || 'PPP').slice(0, 60), visits_per_year: a.visits_per_year == null ? 2 : +a.visits_per_year,
    price: a.price == null || a.price === '' ? null : +a.price, start_date: start, next_visit_due: nextWindowDue(base, s, w),
    summer_window: s, winter_window: w, alert_days: Math.min(60, Math.max(1, +a.alert_days || 14)),
    enrolled_by: actorLabel(actor), enrolled_at: new Date().toISOString() };
  if (custom) {
    result.windows = JSON.stringify(custom);
    result.visits_per_year = a.visits_per_year == null ? custom.length : +a.visits_per_year;
    const o = nextPlanWindow(result);
    result.next_visit_due = o ? (result.start_date && result.start_date > o.start ? result.start_date : o.start) : null;
  }
  return result;
}

export async function enrollPlan(env, actor, a, ctx) {
  mustOffice(actor);
  const cid = +a.customer_id;
  if (!cid) throw err('customer_id is required');
  const c = await one(env, 'SELECT id, name FROM customers WHERE id=?', cid);
  if (!c) throw err('Customer not found', 404);
  let details = {};
  if (hasDetailInput(a)) { await requirePlanWindows(env); details = planDetails(a); }
  const { s, w } = details.windows ? (() => { const l = legacyWindows(readWindows(details)); return { s: l.summer_window, w: l.winter_window }; })() : checkWindows(a.summer_window, a.winter_window);
  const dup = await one(env, `SELECT id FROM agreements WHERE customer_id=? AND ${currentPlanSql()}`, cid);
  if (dup) throw err('This customer already has an active plan. Change its windows instead.', 409, { agreement_id: dup.id });
  let loc = a.location_id ? +a.location_id : null;
  if (!loc) loc = (await one(env, 'SELECT id FROM locations WHERE customer_id=? ORDER BY id LIMIT 1', cid))?.id ?? null;
  const row = planEnrollmentValues(actor, { ...a, ...details, price: a.price ?? details.annual_price, start_date: undefined }, cid, loc);
  Object.assign(row, details);
  // New enrollments omit `active`; the column default is 1. Missing active must not look expired.
  if (row.active == null) row.active = 1;
  if (isInactivePlan(planStatus(row))) row.next_visit_due = null;
  const cols = Object.keys(row);
  const r = await env.DB.prepare(`INSERT INTO agreements (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) RETURNING id`)
    .bind(...cols.map(c => row[c])).first();
  await audit(env, actor, ctx, 'plan.enroll', 'agreement', r.id, { customer_id: cid, summer_window: s, winter_window: w });
  return one(env, 'SELECT * FROM agreements WHERE id=?', r.id);
}

export async function updatePlan(env, actor, a, ctx) {
  mustOffice(actor);
  const g = await one(env, 'SELECT * FROM agreements WHERE id=?', +a.id);
  if (!g) throw err('Plan not found', 404);
  // v40.31.0: office edits of the WEX plan details. An empty value clears that field.
  const wexEdit = {};
  if (a.wex_details && typeof a.wex_details === 'object') {
    if (!(await hasPlanWexColumns(env))) throw err('Plan details need database migration 0050_wex_checklist_plan_gaps.sql', 409);
    for (const k of ['plan_notes', 'contract_terms', 'visit_count', 'visits_remaining', 'payments_applied', 'remaining_balance', 'billing_terms']) {
      if (!(k in a.wex_details)) continue;
      const v = a.wex_details[k];
      if (v === null || v === '') { wexEdit[k] = null; continue; }
      try { Object.assign(wexEdit, k === 'billing_terms' ? { billing_terms: planDetails({ billing_terms: String(v) }).billing_terms ?? null } : planWexDetails({ [k]: v })); }
      catch (e) { throw err(e.message, 400); }
    }
  }
  if (Object.keys(wexEdit).length && !hasDetailInput(a) && a.active === undefined && a.summer_window === undefined && a.winter_window === undefined) {
    const keys = Object.keys(wexEdit);
    await env.DB.prepare('UPDATE agreements SET ' + keys.map(k => k + '=?').join(', ') + ' WHERE id=?').bind(...keys.map(k => wexEdit[k]), g.id).run();
    await audit(env, actor, ctx, 'plan.update', 'agreement', g.id, wexEdit);
    return one(env, 'SELECT * FROM agreements WHERE id=?', g.id);
  }
  if (hasDetailInput(a)) {
    await requirePlanWindows(env);
    if (a.active !== undefined && typeof a.active !== 'boolean') throw err('active must be true or false');
    const details = { ...planDetails(a, g), ...wexEdit };
    if (a.active === false && details.active === 1) throw err('status conflicts with active: false');
    const changes = { ...details };
    if (a.active === false) changes.active = 0;
    if (details.windows) changes.visits_per_year = readWindows(details).length;
    if (a.alert_days !== undefined) changes.alert_days = Math.min(60, Math.max(1, +a.alert_days || g.alert_days || 14));
    const merged = { ...g, ...changes };
    if (isCurrentPlan(merged)) {
      const dup = await one(env, 'SELECT id FROM agreements WHERE customer_id=? AND id<>? AND ' + currentPlanSql(), g.customer_id, g.id);
      if (dup) throw err('This customer already has an active plan.', 409, { agreement_id: dup.id });
    }
    if (isInactivePlan(planStatus(merged))) changes.next_visit_due = null;
    else if (readWindows(merged).length) {
      const last = (await lastCompletedVisits(env, [g.id], all, allIn)).get(+g.id) || null;
      const o = nextPlanWindow(merged, { lastCompleted: last });
      changes.next_visit_due = o ? (merged.start_date && merged.start_date > o.start ? merged.start_date : o.start) : null;
    }
    const keys = Object.keys(changes);
    if (keys.length) await env.DB.prepare('UPDATE agreements SET ' + keys.map(k => k + '=?').join(', ') + ' WHERE id=?').bind(...keys.map(k => changes[k] ?? null), g.id).run();
    await audit(env, actor, ctx, changes.cancelled ? 'plan.cancel' : 'plan.update', 'agreement', g.id, changes);
    return one(env, 'SELECT * FROM agreements WHERE id=?', g.id);
  }
  if (a.active === false || a.active === 0) {
    await env.DB.prepare('UPDATE agreements SET active=0 WHERE id=?').bind(g.id).run();
    await audit(env, actor, ctx, 'plan.end', 'agreement', g.id, {});
    return one(env, 'SELECT * FROM agreements WHERE id=?', g.id);
  }
  if (readWindows(g).length) {
    if (a.summer_window === undefined && a.winter_window === undefined) {
      await env.DB.prepare('UPDATE agreements SET alert_days=? WHERE id=?').bind(Math.min(60, Math.max(1, +a.alert_days || g.alert_days || 14)), g.id).run();
      await audit(env, actor, ctx, 'plan.update', 'agreement', g.id, { alert_days: a.alert_days });
      return one(env, 'SELECT * FROM agreements WHERE id=?', g.id);
    }
    const { s, w } = checkWindows(a.summer_window, a.winter_window);
    if (isInactivePlan(planStatus(g))) throw err('This maintenance plan is no longer active', 409);
    const due = nextWindowDue(azToday(), s, w);
    await env.DB.prepare('UPDATE agreements SET windows=NULL, summer_window=?, winter_window=?, next_visit_due=?, visits_per_year=2, alert_days=? WHERE id=?')
      .bind(s, w, due && (!g.end_date || due <= g.end_date) ? due : null, Math.min(60, Math.max(1, +a.alert_days || g.alert_days || 14)), g.id).run();
    await audit(env, actor, ctx, 'plan.update', 'agreement', g.id, { summer_window: s, winter_window: w });
    return one(env, 'SELECT * FROM agreements WHERE id=?', g.id);
  }
  const { s, w } = checkWindows(a.summer_window ?? g.summer_window, a.winter_window ?? g.winter_window);
  const open = await one(env, "SELECT id FROM jobs WHERE agreement_id=? AND job_status='opened' AND status NOT IN ('complete','canceled')", g.id);
  const due = open ? g.next_visit_due : nextWindowDue(azToday(), s, w);
  await env.DB.prepare('UPDATE agreements SET summer_window=?, winter_window=?, next_visit_due=?, alert_days=? WHERE id=?')
    .bind(s, w, due, Math.min(60, Math.max(1, +a.alert_days || g.alert_days || 14)), g.id).run();
  await audit(env, actor, ctx, 'plan.update', 'agreement', g.id, { summer_window: s, winter_window: w });
  return one(env, 'SELECT * FROM agreements WHERE id=?', g.id);
}

/** Office-only: active plans whose next visit is within `days` and not booked yet. alert=true inside alert_days, until acknowledged. */
export async function upcomingPlanVisits(env, actor, a = {}) {
  mustOffice(actor);
  const days = Math.min(365, Math.max(1, +a.days || UPCOMING_DAYS));
  const today = azToday();
  const rows = await all(env, `SELECT g.*,
      c.name customer, l.address, CAST(julianday(g.next_visit_due) - julianday(?) AS INTEGER) days_until
    FROM agreements g JOIN customers c ON c.id=g.customer_id LEFT JOIN locations l ON l.id=g.location_id
    WHERE ${currentPlanSql('g')}
    ORDER BY g.next_visit_due, g.id`, today);
  const limit = new Date(Date.parse(today + 'T00:00:00Z') + Math.trunc(days) * 86400000).toISOString().slice(0, 10);
  const openPlans = new Set((await all(env, "SELECT DISTINCT agreement_id FROM jobs WHERE agreement_id IS NOT NULL AND status NOT IN ('complete','canceled') AND job_status='opened'")).map(r => +r.agreement_id));
  const effective = (await withPlanNextVisits(env, rows))
    .filter(r => (r.next_visit_job && !r.next_visit_job.scheduled_start) || !openPlans.has(+r.id))
    .filter(r => r.next_visit_due && r.next_visit_due <= limit)
    .sort((a, b) => a.next_visit_due.localeCompare(b.next_visit_due) || a.id - b.id).slice(0, 200);
  rows.splice(0, rows.length, ...effective);
  for (const r of rows) {
    if (r.windows?.length) r.days_until = r.days_until_due;
    else if (r.next_visit_due) r.days_until = r.days_until_due ?? r.days_until;
    r.alert = r.days_until <= (r.alert_days || 14) && r.alert_ack_for !== r.next_visit_due;
  }
  return { today, days, count: rows.length, alerts: rows.filter(r => r.alert).length, items: rows };
}

export async function ackPlanAlert(env, actor, a, ctx) {
  mustOffice(actor);
  const stored = await one(env, 'SELECT * FROM agreements WHERE id=?', +a.id);
  if (!stored) throw err('Plan not found', 404);
  const [g] = await withPlanNextVisits(env, [stored]);
  await env.DB.prepare('UPDATE agreements SET alert_ack_for=? WHERE id=?').bind(g.next_visit_due, g.id).run();
  await audit(env, actor, ctx, 'plan.alert_ack', 'agreement', g.id, { for: g.next_visit_due });
  return { ok: true, id: g.id, alert_ack_for: g.next_visit_due };
}

// FSM has no plan-template table. PPP is the built-in plan; custom names are still allowed, as in enrollPlan.
export async function findPlanTemplate(env, name) {
  const norm = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const templates = [{ name: 'PPP', aliases: ['Maintenance Plan', 'Maintenance Plan Price'] }];
  const rows = await env.DB.prepare("SELECT value FROM settings WHERE key='plan_templates'").all();
  try {
    const custom = JSON.parse(rows.results?.[0]?.value || '[]');
    if (Array.isArray(custom)) for (const t of custom) if (t && typeof t.name === 'string') templates.push(t);
  } catch { /* ignore malformed optional settings */ }
  const n = norm(name);
  return templates.find(t => norm(t.name) === n || (Array.isArray(t.aliases) && t.aliases.some(a => norm(a) === n))) || null;
}

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
export function planJobWindow(plan, job, visits = [], lastCompleted = null) {
  if (readWindows(plan).length) return windowForJob(plan, job, visits, lastCompleted);
  const scheduled = visits.find(v => v.sched_date)?.sched_date || job.scheduled_start?.slice(0, 10) || null;
  const text = String(job.summary || '').toLowerCase();
  let season = /\b(spring|summer)\b/.test(text) ? 'summer' : /\b(fall|autumn|winter)\b/.test(text) ? 'winter' : null;
  let month = season === 'summer' ? plan.summer_window : season === 'winter' ? plan.winter_window : null;
  let date = scheduled;
  if (!date) {
    const today = azToday();
    const from = [today, plan.start_date || ''].sort().pop();
    if (season) date = month ? nextWindowDue(from, month, null) : null;
    else {
      date = plan.next_visit_due || nextWindowDue(from, plan.summer_window, plan.winter_window);
      if (date) {
        const m = date.slice(5, 7);
        season = SUMMER_MONTHS.includes(m) ? 'summer' : 'winter';
        month = m;
      }
    }
  } else if (!month) {
    month = date.slice(5, 7);
    if (!season) season = SUMMER_MONTHS.includes(month) ? 'summer' : 'winter';
  }
  const literal = text.match(/\b(spring|summer|fall|autumn|winter)\b/)?.[1];
  const name = literal === 'autumn' ? 'fall' : (literal || season);
  const window = name ? `${name[0].toUpperCase()}${name.slice(1)}${month ? ' (' + MONTHS[+month - 1] + ')' : ''}` : 'Season window not set';
  return { date: date || null, season: name || null, window, label: `${plan.plan_name} · ${window}` };
}

/** Read-only next visit: linked open checkup/maintenance jobs replace the stored due date. */
export async function withPlanNextVisits(env, plans, { openOnly = true } = {}) {
  if (!plans.length) return plans;
  const ids = plans.filter(p => !openOnly || !isInactivePlan(planStatus(p))).map(p => p.id);
  const completed = await lastCompletedVisits(env, plans.filter(p => readWindows(p).length).map(p => +p.id), all, allIn);
  const jobs = await allIn(all, env, ids, (ph, chunk) => [`SELECT id,job_number,agreement_id,type,label,summary,scheduled_start,status,job_status
    FROM jobs WHERE agreement_id IN (${ph}) AND job_status='opened' AND status NOT IN ('complete','canceled')
      AND (type='maintenance' OR upper(coalesce(label,'')) IN ('SYSTEM CHECKUP','SYSTEM SWITCHOVER','MAINTENANCE','INSPECTION','CHECKUP'))`, ...chunk]);
  const visits = await allIn(all, env, jobs.map(j => j.id), (ph, chunk) => [`SELECT id,job_id,sched_date,start_time,status FROM job_visits
    WHERE job_id IN (${ph}) AND deleted_at IS NULL ORDER BY sched_date IS NULL, sched_date, start_time, seq`, ...chunk]);
  return plans.map(original => {
    const status = planStatus(original);
    const p = { ...original, start_date: original.start_date || null, end_date: original.end_date || null, plan_status: status, is_current: status === 'active' };
    const ws = readWindows(original);
    if (Object.prototype.hasOwnProperty.call(original, 'windows')) p.windows = ws.length ? ws : null;
    const last = completed.get(+p.id) || null;
    if (isInactivePlan(status) && (openOnly || ws.length || status === 'cancelled'))
      return { ...p, stored_next_visit_due: original.next_visit_due, next_visit_due: null, days_until_due: null, days_until: null, open_job_id: null };
    const options = jobs.filter(j => +j.agreement_id === +p.id).map(j => {
      const vs = visits.filter(v => +v.job_id === +j.id && v.status !== 'complete');
      return { j, vs, info: planJobWindow(p, j, vs, last) };
    }).sort((a, b) => (a.info.date || '9999').localeCompare(b.info.date || '9999') || a.j.id - b.j.id);
    if (ws.length) {
      const today = azToday();
      const o = nextPlanWindow(p, { today, lastCompleted: last });
      const due = o ? (p.start_date && p.start_date > o.start ? String(p.start_date).slice(0, 10) : o.start) : null;
      const days = due ? Math.round((Date.parse(due + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000) : null;
      let chosen = options[0] || null;
      if (o) {
        const matching = options.filter(x => x.info.service_window?.start_date === o.start);
        if (matching.length) chosen = matching[0];
      }
      return { ...p, stored_next_visit_due: p.next_visit_due, next_visit_due: due, days_until_due: days, days_until: days,
        last_completed_visit: last,
        next_service_window: o ? { start_month: o.start_month, end_month: o.end_month, start_date: o.start, end_date: o.end, label: o.label } : null,
        alert: !!daysOrZero(days) && days <= (p.alert_days || 14) && p.alert_ack_for !== due && status === 'active',
        open_job_id: chosen ? chosen.j.id : null,
        ...(chosen ? { next_visit_job: { id: chosen.j.id, job_number: chosen.j.job_number, summary: chosen.j.summary,
          scheduled_start: chosen.vs[0]?.sched_date && chosen.vs[0]?.start_time ? chosen.vs[0].sched_date + 'T' + chosen.vs[0].start_time : (chosen.j.scheduled_start || null),
          label: chosen.info.label, season: chosen.info.season, window: chosen.info.window } } : {}) };
    }
    if (!options.length) return p;
    const { j, vs, info } = options[0];
    const today = azToday();
    const days = info.date ? Math.round((Date.parse(info.date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000) : null;
    return { ...p, stored_next_visit_due: p.next_visit_due, next_visit_due: info.date, days_until_due: days, days_until: days,
      open_job_id: j.id, next_visit_job: { id: j.id, job_number: j.job_number, summary: j.summary,
        scheduled_start: vs[0]?.sched_date && vs[0]?.start_time ? `${vs[0].sched_date}T${vs[0].start_time}` : (j.scheduled_start || null),
        label: info.label, season: info.season, window: info.window } };
  });
}

const daysOrZero = d => d !== null && d !== undefined;

export async function attachQueuePlans(env, jobs) {
  const ids = [...new Set(jobs.map(j => j.agreement_id).filter(Boolean))];
  if (!ids.length) return jobs;
  const plans = await allIn(all, env, ids, (ph, chunk) => [`SELECT * FROM agreements WHERE id IN (${ph})`, ...chunk]);
  const windowIds = plans.filter(p => readWindows(p).length).map(p => +p.id);
  const completed = await lastCompletedVisits(env, windowIds, all, allIn);
  const windowJobs = jobs.filter(j => windowIds.includes(+j.agreement_id));
  const visits = await allIn(all, env, windowJobs.map(j => j.id), (ph, chunk) =>
    ['SELECT id,job_id,sched_date,status FROM job_visits WHERE job_id IN (' + ph + ') AND deleted_at IS NULL ORDER BY sched_date IS NULL, sched_date, start_time, seq', ...chunk]);
  return jobs.map(j => {
    const p = plans.find(x => +x.id === +j.agreement_id);
    if (!p) return j;
    if (readWindows(p).length) {
      const vs = visits.filter(v => +v.job_id === +j.id && v.status !== 'canceled' && (j.status === 'complete' || v.status !== 'complete'));
      return { ...j, maintenance_plan: { id: p.id, plan_name: p.plan_name, ...planJobWindow(p, j, vs, completed.get(+p.id) || null),
        plan_status: planStatus(p), start_date: p.start_date || null, end_date: p.end_date || null } };
    }
    return { ...j, maintenance_plan: { id: p.id, plan_name: p.plan_name, ...planJobWindow(p, j), plan_status: planStatus(p), start_date: p.start_date || null, end_date: p.end_date || null } };
  });
}
