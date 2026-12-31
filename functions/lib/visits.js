import { offlineStatusAt } from './status.js';
// Multi-visit jobs (migration 0023). One job = one request/job number; it can have several visits.
// Each visit: its own date + window, techs, planned duration (stored, then window, then 90), tech status and actuals.
//
// Rules (see AGENTS.md "Visits"):
// - Job-level scheduled_start/scheduled_end stay readable and mirror the EARLIEST active visit.
// - A visit's status never changes jobs.status and never sets invoice_prompt. Only the job-level status does.
// - A job with exactly one active visit keeps today's behaviour: its tech-status buttons drive the JOB status, and
//   the job status is mirrored onto that visit. With 2+ visits, visit buttons move only that visit.
// - Visits are soft-removed (deleted_at), never hard-deleted.
import { err, must, audit, assertServiceable, updateJob } from './core.js';
import { isIsoDay } from './validate.js';
import { DEFAULT_JOB_DURATION_MIN, parseJobDuration, durationFromArgs, effectiveDurationMin } from './duration.js';
import { normVisitType, VISIT_TYPE_LABEL, DEFAULT_VISIT_TYPE, defaultNewVisitType, jobTypeKeyFrom } from './types.js';
import { allIn } from './sql-in.js';


// v40.29.0: "Undo cancel" puts back the status the visit had before it was canceled (from the audit log), else Idle.
async function statusBeforeCancel(env, jobId, visitId) {
  try {
    const rows = await all(env, "SELECT detail FROM audit_log WHERE action='visit.status' AND entity='job' AND entity_id=? ORDER BY id DESC LIMIT 50", jobId);
    for (const r of rows) {
      let d; try { d = JSON.parse(r.detail || '{}'); } catch { continue; }
      if (+d.visit_id === +visitId && d.to === 'canceled' && ['idle', 'en_route', 'at_job', 'complete'].includes(d.from)) return d.from;
    }
  } catch { /* no audit */ }
  return 'idle';
}

export const VISIT_STATUSES = ['idle', 'en_route', 'at_job', 'complete', 'canceled'];
export const VISIT_LABEL = { idle: 'Idle', en_route: 'En Route', at_job: 'At Job', complete: 'Complete', canceled: 'Canceled' };
/** v40.29.0: a canceled visit stays on the job's visit history but leaves the schedule, boards, tech views and work-date sort. */
const LIVE = "deleted_at IS NULL AND status<>'canceled'";
const ORDER = { idle: 0, en_route: 1, at_job: 2, complete: 3 };
const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results || [];
const one = (env, sql, ...b) => env.DB.prepare(sql).bind(...b).first();
const qs = n => Array(n).fill('?').join(',');
const isDate = s => isIsoDay(s);
const isHm = s => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
const toM = hm => +hm.slice(0, 2) * 60 + +hm.slice(3, 5);
const fromM = m => { m = Math.max(0, Math.min(23 * 60 + 59, m)); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

/** 'En Route' | 'en route' | 'en_route' | 'At Job' | 'Completed' | 'Done' -> code. undefined when empty, throws when unknown. */
export function normVisitStatus(v) {
  if (v === undefined || v === null || v === '') return undefined;
  const s = String(v).trim().toLowerCase().replace(/[\s-]+/g, '_');
  const m = { idle: 'idle', scheduled: 'idle', en_route: 'en_route', enroute: 'en_route', at_job: 'at_job', on_site: 'at_job', in_progress: 'at_job',
    complete: 'complete', completed: 'complete', done: 'complete', finished: 'complete',
    canceled: 'canceled', cancelled: 'canceled', cancel: 'canceled' }[s];
  if (!m) throw err(`visit status must be Idle, En Route, At Job, Complete or Canceled, not ${String(v).slice(0, 20)}`);
  return m;
}
/** '9:30', '09:30', '9:30 AM', '1:00 pm' -> 'HH:MM'. */
export function normClock(v, what = 'time') {
  if (v === undefined || v === null || v === '') return undefined;
  const s = String(v).trim();
  const m = /^(\d{1,2}):([0-5]\d)(?::\d\d)?\s*([ap]\.?m\.?)?$/i.exec(s);
  if (!m) throw err(`${what} must be HH:MM (Arizona local), not ${s.slice(0, 20)}`);
  let h = +m[1];
  if (m[3]) { const pm = /^p/i.test(m[3]); if (h < 1 || h > 12) throw err(`${what}: bad hour in ${s}`); h = (h % 12) + (pm ? 12 : 0); }
  if (h > 23) throw err(`${what}: bad hour in ${s}`);
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}
/** Visit window from loose input: {date|sched_date, start|start_time, end|end_time, scheduled_start/scheduled_end (local YYYY-MM-DDTHH:MM)}. */
export function visitWindow(a) {
  let date = a.sched_date ?? a.date, start = a.start_time ?? a.start, end = a.end_time ?? a.end;
  if (a.scheduled_start) { const s = String(a.scheduled_start); date = date ?? s.slice(0, 10); start = start ?? s.slice(11, 16); }
  if (a.scheduled_end) { const s = String(a.scheduled_end); end = end ?? s.slice(11, 16); }
  if (date !== undefined && date !== null && date !== '' && !isDate(date)) throw err(`visit date must be a real calendar date YYYY-MM-DD between 2000 and 2100, not ${String(date).slice(0, 20)}`);
  return { date: date || undefined, start: normClock(start, 'visit start'), end: normClock(end, 'visit end') };
}
export function visitDuration(v, fallback = DEFAULT_JOB_DURATION_MIN) {
  if (v.duration_min != null && v.duration_min !== '') return +v.duration_min;
  if (v.start_time && v.end_time) { const d = toM(v.end_time) - toM(v.start_time); if (d > 0) return d; }
  return fallback;
}
export const endFor = (start, dur) => fromM(toM(start) + Math.max(0, +dur || 0));

function shape(v, techs, now = Date.now()) {
  const dur = visitDuration(v);
  const end = v.end_time || (v.start_time ? endFor(v.start_time, dur) : null);
  const actual_min = v.actual_start && v.actual_end ? Math.max(0, Math.round((Date.parse(v.actual_end) - Date.parse(v.actual_start)) / 60000)) : null;
  const running_min = v.actual_start && !v.actual_end && (v.status === 'en_route' || v.status === 'at_job')
    ? Math.max(0, Math.round((now - Date.parse(v.actual_start)) / 60000)) : null;
  return { id: v.id, job_id: v.job_id, visit_key: v.visit_key, wex_id: v.wex_id ?? null, seq: v.seq, visit_no: v.seq,
    date: v.sched_date, start: v.start_time, end, sched_date: v.sched_date, start_time: v.start_time, end_time: v.end_time,
    scheduled_start: v.sched_date && v.start_time ? `${v.sched_date}T${v.start_time}` : null,
    scheduled_end: v.sched_date && end ? `${v.sched_date}T${end}` : null,
    duration_min: v.duration_min ?? null, duration: dur,
    status: v.status, status_label: VISIT_LABEL[v.status] || v.status, status_at: v.status_at, en_route_at: v.en_route_at,
    actual_start: v.actual_start, actual_end: v.actual_end, actual_min, running_min, notes: v.notes,
    visit_type: v.visit_type || DEFAULT_VISIT_TYPE, visit_type_label: VISIT_TYPE_LABEL[v.visit_type || DEFAULT_VISIT_TYPE] || v.visit_type,
    techs, tech_ids: techs.map(t => t.id), deleted_at: v.deleted_at || null, created_at: v.created_at, updated_at: v.updated_at };
}

/** Lazily turns a scheduled job that has no visit rows at all (created before 0023 or by an old path) into visit #1. */
export async function ensureLegacyVisits(env, jobs) {
  const cand = jobs.filter(j => j && j.scheduled_start && j.status !== 'canceled');
  if (!cand.length) return;
  let have;
  try { have = new Set((await allIn(all, env, cand.map(j => j.id), (ph, chunk) => [`SELECT DISTINCT job_id FROM job_visits WHERE job_id IN (${ph})`, ...chunk])).map(r => r.job_id)); }
  catch { return; }   // database without 0023
  for (const j of cand) if (!have.has(j.id)) await createVisitRow(env, j, {
    date: j.scheduled_start.slice(0, 10), start: j.scheduled_start.slice(11, 16), end: j.scheduled_end ? j.scheduled_end.slice(11, 16) : null,
    duration_min: j.duration_min ?? null, status: ['idle', 'en_route', 'at_job', 'complete'].includes(j.status) ? j.status : 'idle',
    actual_start: j.actual_start || null, actual_end: j.actual_end || null, en_route_at: j.status !== 'idle' ? (j.actual_start || null) : null,
    tech_ids: [j.tech_id, ...((j.techs || []).map(t => t.id))].filter(Boolean), visit_type: jobTypeKeyFrom(j) });
}

async function createVisitRow(env, job, v) {
  const rows = await all(env, 'SELECT id,seq,visit_key FROM job_visits WHERE job_id=?', job.id);
  const seq = rows.reduce((m, r) => Math.max(m, r.seq || 0), 0) + 1;
  let key = v.visit_key || (v.date && v.start ? `${v.date}T${v.start}` : `queued-${seq}`);
  if (rows.some(r => r.visit_key === key)) key = `${key}#${seq}`;
  const at = nowIso();
  const vtype = v.visit_type || await autoVisitType(env, job);
  const r = await env.DB.prepare(`INSERT INTO job_visits (job_id,visit_key,seq,sched_date,start_time,end_time,duration_min,status,status_at,en_route_at,actual_start,actual_end,notes,visit_type,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`).bind(job.id, key, seq, v.date ?? null, v.start ?? null, v.end ?? null, v.duration_min ?? null, v.status || 'idle',
    v.status_at || at, v.en_route_at ?? null, v.actual_start ?? null, v.actual_end ?? null, v.notes ?? null, vtype, at, at).first();
  for (const uid of [...new Set(v.tech_ids || [])]) await env.DB.prepare('INSERT OR IGNORE INTO job_visit_techs (visit_id,user_id) VALUES (?,?)').bind(r.id, uid).run();
  return r.id;
}

/** Adds visits[] + rollup (visit_count, total_actual_min, in_progress_min, visits_running) to job rows. */
export async function attachVisits(env, jobs, o = {}) {
  if (!jobs.length) return jobs;
  let vs, ts;
  try {
    const del = o.withDeleted ? '' : 'AND deleted_at IS NULL';
    vs = await allIn(all, env, jobs.map(j => j.id), (ph, chunk) => [`SELECT * FROM job_visits WHERE job_id IN (${ph}) ${del} ORDER BY sched_date, start_time, seq`, ...chunk]);
    ts = vs.length ? await allIn(all, env, vs.map(v => v.id), (ph, chunk) => [`SELECT vt.visit_id, u.id, u.name, u.nickname FROM job_visit_techs vt JOIN users u ON u.id=vt.user_id WHERE vt.visit_id IN (${ph}) ORDER BY u.name`, ...chunk]) : [];
  } catch { for (const j of jobs) Object.assign(j, { visits: [], visit_count: 0, total_actual_min: 0, in_progress_min: 0, callback_count: 0 }); return jobs; }
  const now = Date.now();
  for (const j of jobs) {
    const mine = vs.filter(v => v.job_id === j.id).map(v => shape(v, ts.filter(t => t.visit_id === v.id).map(t => ({ id: t.id, name: t.name, nickname: t.nickname, primary: t.id === j.tech_id })), now));
    const active = mine.filter(v => !v.deleted_at && v.status !== 'canceled');   // canceled visits stay listed on the job but don't count
    j.visits = mine;
    j.visit_count = active.length;
    // total_actual_min: FINISHED visits only (actual_end - actual_start). in_progress_min: running time of visits that are En Route/At Job now.
    j.total_actual_min = active.reduce((s, v) => s + (v.actual_min || 0), 0);
    j.in_progress_min = active.reduce((s, v) => s + (v.running_min || 0), 0);
    j.visits_complete = active.filter(v => v.status === 'complete').length;
    j.callback_count = active.filter(v => v.visit_type === 'callback').length;
  }
  return jobs;
}

/** Job-level scheduled_start/end mirror the earliest active visit (back-compat readers). */
export async function syncJobFromVisits(env, jobId) {
  const v = await one(env, `SELECT * FROM job_visits WHERE job_id=? AND ${LIVE} AND sched_date IS NOT NULL ORDER BY sched_date, start_time, seq LIMIT 1`, jobId);
  if (!v) return;
  const s = `${v.sched_date}T${v.start_time}`, e = `${v.sched_date}T${v.end_time || endFor(v.start_time, visitDuration(v))}`;
  await env.DB.prepare('UPDATE jobs SET scheduled_start=?, scheduled_end=?, updated_at=? WHERE id=? AND (scheduled_start IS NOT ? OR scheduled_end IS NOT ?)').bind(s, e, nowIso(), jobId, s, e).run();
}

/** After a job-level reschedule/assign: move the earliest active visit to the job's window (or create visit #1). */
export async function syncVisitFromJob(env, jobId, prev = null) {
  try {
    const j = await one(env, 'SELECT * FROM jobs WHERE id=?', jobId);
    if (!j || !j.scheduled_start || j.status === 'canceled') return;
    const act = await all(env, `SELECT * FROM job_visits WHERE job_id=? AND ${LIVE} ORDER BY sched_date, start_time, seq`, jobId);
    const date = j.scheduled_start.slice(0, 10), start = j.scheduled_start.slice(11, 16), end = j.scheduled_end ? j.scheduled_end.slice(11, 16) : null;
    const jt = (await all(env, 'SELECT user_id FROM job_techs WHERE job_id=?', jobId)).map(r => r.user_id);
    if (!act.length) {
      await createVisitRow(env, j, { date, start, end, duration_min: j.duration_min ?? null, status: VISIT_STATUSES.includes(j.status) ? j.status : 'idle',
        actual_start: j.actual_start, actual_end: j.actual_end, tech_ids: [j.tech_id, ...jt].filter(Boolean) });
      return;
    }
    const v = act[0];
    await env.DB.prepare('UPDATE job_visits SET sched_date=?, start_time=?, end_time=?, duration_min=coalesce(?,duration_min), updated_at=? WHERE id=?')
      .bind(date, start, end, j.duration_min ?? null, nowIso(), v.id).run();
    if (prev && prev.tech_id !== j.tech_id) {
      if (prev.tech_id) await env.DB.prepare('DELETE FROM job_visit_techs WHERE visit_id=? AND user_id=?').bind(v.id, prev.tech_id).run();
    }
    const want = act.length === 1 ? [j.tech_id, ...jt] : [j.tech_id];
    for (const uid of [...new Set(want.filter(Boolean))]) await env.DB.prepare('INSERT OR IGNORE INTO job_visit_techs (visit_id,user_id) VALUES (?,?)').bind(v.id, uid).run();
  } catch { /* database without 0023 */ }
}

/** Job status moved (status.js): mirror it onto the job's only active visit. Never runs the other way. */
export async function mirrorJobStatusToVisit(env, jobId, to, at) {
  try {
    const act = await all(env, `SELECT id FROM job_visits WHERE job_id=? AND ${LIVE}`, jobId);
    if (act.length !== 1 || !VISIT_STATUSES.includes(to) || to === 'canceled') return;
    await env.DB.prepare(visitStatusSql(to)).bind(...visitStatusBind(to, at), act[0].id).run();
  } catch { /* database without 0023 */ }
}
// v40.29.0: canceling a visit or undoing a cancellation changes only the status, so recorded actual times stay as they were.
const visitStatusOnlySql = () => 'UPDATE job_visits SET status=?, status_at=?, updated_at=? WHERE id=?';
function visitStatusSql(to) {
  const sets = ['status=?', 'status_at=?', 'updated_at=?'];
  if (to === 'en_route') sets.push('en_route_at=coalesce(en_route_at,?)', 'actual_start=coalesce(actual_start,?)', 'actual_end=NULL');
  else if (to === 'at_job') sets.push('actual_start=coalesce(actual_start,?)', 'actual_end=NULL');
  else if (to === 'complete') sets.push('actual_start=coalesce(actual_start,?)', 'actual_end=?');
  else sets.push('en_route_at=NULL', 'actual_start=NULL', 'actual_end=NULL');
  return `UPDATE job_visits SET ${sets.join(',')} WHERE id=?`;
}
function visitStatusBind(to, at) {
  const b = [to, at, at];
  if (to === 'en_route') b.push(at, at); else if (to === 'at_job') b.push(at); else if (to === 'complete') b.push(at, at);
  return b;
}

async function loadJob(env, id) { const j = await one(env, 'SELECT * FROM jobs WHERE id=?', id); if (!j) throw err('Job not found', 404); return j; }
async function loadVisit(env, jobId, vid) {
  const v = await one(env, 'SELECT * FROM job_visits WHERE id=? AND job_id=?', vid, jobId);
  if (!v) throw err('Visit not found on this job', 404);
  return v;
}
async function techIdsFrom(env, a) {
  if (a.tech_ids === undefined && a.tech_id === undefined) return undefined;
  const ids = [...new Set([...(Array.isArray(a.tech_ids) ? a.tech_ids : []), ...(a.tech_id ? [a.tech_id] : [])].map(Number).filter(Boolean))];
  if (ids.length) {
    const ok = await allIn(all, env, ids, (ph, chunk) => [`SELECT id FROM users WHERE id IN (${ph}) AND active=1`, ...chunk]);
    if (ok.length !== ids.length) throw err('tech_ids: one or more users not found or inactive', 404);
  }
  return ids;
}
const after = async (env, jobId) => { await syncJobFromVisits(env, jobId); };

export async function listVisits(env, actor, a) {
  must(actor, 'read');
  const j = await loadJob(env, a.job_id);
  await attachVisits(env, [j], { withDeleted: !!a.include_removed });
  return { job_id: j.id, visit_count: j.visit_count, callback_count: j.callback_count || 0, total_actual_min: j.total_actual_min, in_progress_min: j.in_progress_min, visits: j.visits };
}

/** v34: Callback only when a real prior visit logged on-site time (see types.js defaultNewVisitType).
 *  Looks at every visit row of the job, removed ones included (Return to Service Queue soft-removes them), plus
 *  job-level At Job / Complete events for jobs that never had visit rows. */
export async function autoVisitType(env, job) {
  let prior = [];
  try { prior = await all(env, 'SELECT status, actual_start, en_route_at FROM job_visits WHERE job_id=?', job.id); } catch { /* pre-0023 */ }
  let ev = false;
  try { ev = !!(await one(env, "SELECT 1 x FROM job_events WHERE job_id=? AND status IN ('at_job','complete') LIMIT 1", job.id)); } catch { /* ignore */ }
  return defaultNewVisitType(job, prior, { jobEventsOnSite: ev });
}

async function resolveNewVisitType(env, job, a) {
  const asked = normVisitType(a.visit_type ?? a.type);
  if (asked) return asked;
  return autoVisitType(env, job);
}

export async function createVisit(env, actor, a, ctx) {
  must(actor, 'schedule');
  const j = await loadJob(env, a.job_id);
  if (j.status === 'canceled') throw err('This job is canceled', 409);
  // Same job, new visit (usually a Callback): reopen a completed/closed job so the visit can be scheduled and listed.
  if (j.status === 'complete' || j.job_status === 'closed') {
    const at = nowIso();
    await env.DB.prepare("UPDATE jobs SET status=CASE WHEN status='complete' THEN 'idle' ELSE status END, job_status='opened', invoice_prompt=0, updated_at=? WHERE id=?").bind(at, j.id).run();
    await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,NULL,?,?,?)")
      .bind(j.id, 'Job reopened for a new visit', actor.type === 'agent' ? 'system' : 'office', actor.type === 'user' ? actor.id : null).run();
    j.status = j.status === 'complete' ? 'idle' : j.status;
    j.job_status = 'opened';
  }
  const w = visitWindow(a);
  if (a.unscheduled === true || a.unscheduled === 'true') {   // a visit that waits in the Schedule queue until someone drags it onto a tech's time block
    const udur = durationFromArgs(a);
    const uid = await createVisitRow(env, j, { visit_key: a.visit_key ? String(a.visit_key).trim().slice(0, 80) : null, date: null, start: null, end: null, duration_min: udur ?? null,
      notes: a.notes ? String(a.notes).slice(0, 2000) : null, tech_ids: [], visit_type: await resolveNewVisitType(env, j, a) });
    await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,NULL,?,?,?)")
      .bind(j.id, 'Visit added to the schedule queue (no time yet)', actor.type === 'agent' ? 'system' : 'office', actor.type === 'user' ? actor.id : null).run();
    await audit(env, actor, ctx, 'visit.create', 'job', j.id, { visit_id: uid, unscheduled: true });
    return getVisit(env, j.id, uid);
  }
  if (!w.date || !w.start) throw err('date (YYYY-MM-DD) and start (HH:MM) are required for a visit');
  const dur = durationFromArgs(a);
  const end = w.end || endFor(w.start, dur ?? j.duration_min ?? DEFAULT_JOB_DURATION_MIN);
  if (toM(end) <= toM(w.start)) throw err('visit end must be after start');
  const key = a.visit_key ? String(a.visit_key).trim().slice(0, 80) : `${w.date}T${w.start}`;
  const dup = await one(env, 'SELECT id, deleted_at FROM job_visits WHERE job_id=? AND visit_key=?', j.id, key);
  if (dup) throw err(dup.deleted_at ? `A removed visit already uses key ${key}; restore it or pick another time/key` : `This job already has a visit at ${key}`, 409, { visit_id: dup.id });
  const ids = (await techIdsFrom(env, a)) ?? [j.tech_id].filter(Boolean);
  const id = await createVisitRow(env, j, { visit_key: key, date: w.date, start: w.start, end, duration_min: dur ?? null, notes: a.notes ? String(a.notes).slice(0, 2000) : null, tech_ids: ids, visit_type: await resolveNewVisitType(env, j, a) });
  await after(env, j.id);
  await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,NULL,?,?,?)")
    .bind(j.id, `Visit added: ${w.date} ${w.start}–${end}`, actor.type === 'agent' ? 'system' : 'office', actor.type === 'user' ? actor.id : null).run();
  await audit(env, actor, ctx, 'visit.create', 'job', j.id, { visit_id: id, visit_key: key, date: w.date, start: w.start, end });
  return getVisit(env, j.id, id);
}

export async function getVisit(env, jobId, vid) {
  const j = await loadJob(env, jobId);
  await attachVisits(env, [j], { withDeleted: true });
  const v = j.visits.find(x => x.id === +vid);
  if (!v) throw err('Visit not found on this job', 404);
  return { ...v, job_visit_count: j.visit_count, job_total_actual_min: j.total_actual_min, job_in_progress_min: j.in_progress_min };
}

export async function updateVisit(env, actor, a, ctx) {
  must(actor, 'schedule');
  const j = await loadJob(env, a.job_id);
  const v = await loadVisit(env, j.id, a.visit_id);
  if (v.deleted_at) throw err('This visit was removed', 409);
  const w = visitWindow(a);
  const dur = durationFromArgs(a);
  const date = w.date ?? v.sched_date, start = w.start ?? v.start_time;
  let end = w.end;
  if (end === undefined) {
    if (dur !== undefined) end = endFor(start, dur);
    else if (w.start && v.end_time) end = endFor(start, Math.max(15, toM(v.end_time) - toM(v.start_time)));
    else end = v.end_time;
  }
  if (end && toM(end) <= toM(start)) throw err('visit end must be after start');
  const ids = await techIdsFrom(env, a);
  const at = nowIso();
  const vtype = (a.visit_type !== undefined || a.type !== undefined) ? (normVisitType(a.visit_type ?? a.type, { allowOncall: v.visit_type === 'oncall' }) ?? v.visit_type ?? DEFAULT_VISIT_TYPE) : (v.visit_type || DEFAULT_VISIT_TYPE);
  // v40.29.0: office users can cancel a visit (status "canceled") or undo it (any other status) through the visit edit.
  let newStatus = null;
  if (a.status !== undefined && a.status !== null && a.status !== '') {
    newStatus = String(a.status).trim().toLowerCase() === 'uncancel' && v.status === 'canceled' ? await statusBeforeCancel(env, j.id, v.id) : normVisitStatus(a.status);
    if ((newStatus === 'canceled' || v.status === 'canceled') && !(actor.type === 'user' && actor.role === 'admin')) throw err('Only the office can cancel a visit or undo a cancellation', 403);
    if (newStatus === v.status) newStatus = null;
  }
  await env.DB.prepare('UPDATE job_visits SET sched_date=?, start_time=?, end_time=?, duration_min=?, notes=?, visit_type=?, updated_at=? WHERE id=?')
    .bind(date, start, end ?? null, dur !== undefined ? dur : v.duration_min, a.notes !== undefined ? (a.notes ? String(a.notes).slice(0, 2000) : null) : v.notes, vtype, at, v.id).run();
  if (ids !== undefined) {
    await env.DB.prepare('DELETE FROM job_visit_techs WHERE visit_id=?').bind(v.id).run();
    for (const uid of ids) await env.DB.prepare('INSERT OR IGNORE INTO job_visit_techs (visit_id,user_id) VALUES (?,?)').bind(v.id, uid).run();
  }
  if (newStatus) {
    if (newStatus === 'canceled' || v.status === 'canceled') await env.DB.prepare(visitStatusOnlySql()).bind(newStatus, at, at, v.id).run();
    else await env.DB.prepare(visitStatusSql(newStatus)).bind(...visitStatusBind(newStatus, at), v.id).run();
    await env.DB.prepare('INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,NULL,?,?,?)')
      .bind(j.id, `Visit #${v.seq} (${date} ${start}): ${VISIT_LABEL[v.status]} → ${VISIT_LABEL[newStatus]}`, 'office', actor.id ?? null).run();
    await audit(env, actor, ctx, 'visit.status', 'job', j.id, { visit_id: v.id, from: v.status, to: newStatus });
  }
  await after(env, j.id);
  await audit(env, actor, ctx, 'visit.update', 'job', j.id, { visit_id: v.id, date, start, end, tech_ids: ids, visit_type: vtype });
  return getVisit(env, j.id, v.id);
}

export async function removeVisit(env, actor, a, ctx) {
  must(actor, 'schedule');
  const j = await loadJob(env, a.job_id);
  const v = await loadVisit(env, j.id, a.visit_id);
  if (v.deleted_at) return getVisit(env, j.id, v.id);
  if (['en_route', 'at_job'].includes(v.status)) throw err('This visit is in progress (En Route/At Job). Set it back to Idle or Complete before removing it.', 409);
  await env.DB.prepare('UPDATE job_visits SET deleted_at=?, updated_at=? WHERE id=?').bind(nowIso(), nowIso(), v.id).run();
  await after(env, j.id);
  await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,NULL,?,?,?)")
    .bind(j.id, `Visit #${v.seq} removed (${v.sched_date} ${v.start_time})`, actor.type === 'agent' ? 'system' : 'office', actor.type === 'user' ? actor.id : null).run();
  await audit(env, actor, ctx, 'visit.remove', 'job', j.id, { visit_id: v.id, seq: v.seq });
  return getVisit(env, j.id, v.id);
}

/** Per-visit tech status. Never touches jobs.status or invoice_prompt. */
export async function setVisitStatus(env, actor, a, ctx) {
  const j = await loadJob(env, a.job_id);
  const v = await loadVisit(env, j.id, a.visit_id);
  if (v.deleted_at) throw err('This visit was removed', 409);
  const isTech = actor.type === 'user' && actor.role === 'tech';
  if (actor.type === 'agent') throw err('Agents cannot set tech statuses; they come from the techs and truck GPS', 403);
  if (isTech) {
    const on = j.tech_id === actor.id || await one(env, 'SELECT 1 x FROM job_visit_techs WHERE visit_id=? AND user_id=?', v.id, actor.id) || await one(env, 'SELECT 1 x FROM job_techs WHERE job_id=? AND user_id=?', j.id, actor.id);
    if (!on) throw err('Not your visit', 403);
  } else must(actor, 'admin');
  const to = String(a.status ?? '').trim().toLowerCase() === 'uncancel' && v.status === 'canceled' ? await statusBeforeCancel(env, j.id, v.id) : normVisitStatus(a.status);
  if (!to) throw err('status is required');
  if (to === v.status) return getVisit(env, j.id, v.id);
  // v40.29.0: only the office can cancel a visit or undo a cancellation.
  if ((to === 'canceled' || v.status === 'canceled') && (isTech || actor.role !== 'admin')) throw err('Only the office can cancel a visit or undo a cancellation', 403);
  if (isTech && ORDER[to] < ORDER[v.status]) throw err('Only the office can move a visit backward', 403);
  if (a.expect_status && normVisitStatus(a.expect_status) !== v.status) throw err(`This visit is now ${VISIT_LABEL[v.status]} (someone else changed it). Reload first.`, 409, { current_status: v.status });
  const queuedAt=offlineStatusAt(a.queued_at,a.expect_status,v.updated_at,v.actual_start);
  const at = queuedAt || a.at || nowIso();
  if (to === 'canceled' || v.status === 'canceled') await env.DB.prepare(visitStatusOnlySql()).bind(to, at, at, v.id).run();
  else await env.DB.prepare(visitStatusSql(to)).bind(...visitStatusBind(to, at), v.id).run();
  await env.DB.prepare('INSERT INTO job_events (job_id,status,note,source,user_id,lat,lng,at) VALUES (?,NULL,?,?,?,?,?,?)')
    .bind(j.id, `Visit #${v.seq} (${v.sched_date} ${v.start_time}): ${VISIT_LABEL[v.status]} → ${VISIT_LABEL[to]}`, isTech ? 'tech' : 'office', actor.id ?? null, a.lat ?? null, a.lng ?? null, at).run();
  await audit(env, actor, ctx, 'visit.status', 'job', j.id, { visit_id: v.id, from: v.status, to });
  if (to === 'canceled' || v.status === 'canceled') await syncJobFromVisits(env, j.id);
  return getVisit(env, j.id, v.id);
}

/** Schedule blocks: one per active visit on `date`. Each block is the job row with the visit's window/status/techs laid over it. */
export function visitBlocks(jobs, date) {
  const out = [];
  for (const j of jobs) {
    const vs = (j.visits || []).filter(v => !v.deleted_at && v.status !== 'canceled' && v.date === date);
    for (const v of vs) {
      const vt = v.techs || [];
      const primary = vt.find(t => t.id === j.tech_id) || vt[0] || null;
      out.push({ ...j, job_tech_status: j.status, job_scheduled_start: j.scheduled_start, job_scheduled_end: j.scheduled_end,
        visit_id: v.id, visit_seq: v.seq, visit_key: v.visit_key, visit_status: v.status,
        visit_type: v.visit_type || DEFAULT_VISIT_TYPE, visit_type_label: v.visit_type_label || VISIT_TYPE_LABEL[v.visit_type || DEFAULT_VISIT_TYPE],
        scheduled_start: v.scheduled_start, scheduled_end: v.scheduled_end, duration: v.duration, duration_min: v.duration_min ?? j.duration_min,
        status: j.status === 'canceled' ? 'canceled' : (j.visit_count > 1 ? v.status : j.status),
        actual_start: v.actual_start, actual_end: v.actual_end,
        tech_id: primary ? primary.id : null, tech: primary ? primary.name : null, tech_nickname: primary ? primary.nickname : null,
        techs: vt.map(t => ({ ...t, primary: primary && t.id === primary.id })) });
    }
  }
  return out.sort((a, b) => (a.scheduled_start || '').localeCompare(b.scheduled_start || '') || a.id - b.id);
}

/** Visits that are waiting to be placed: no date/time yet, or a time but no tech. (Used by the Schedule queue panel.) */
export async function queuedVisits(env) {
  try {
    return await all(env, `SELECT v.* FROM job_visits v JOIN jobs j ON j.id=v.job_id
      WHERE v.deleted_at IS NULL AND v.status='idle'
        AND ((j.job_status='opened' AND j.status NOT IN ('complete','canceled'))
          OR v.sched_date IS NULL OR v.start_time IS NULL
          OR (substr(v.visit_key,1,12)='wex-request:' AND v.status='idle' AND j.status<>'canceled'))
        AND (v.sched_date IS NULL OR v.start_time IS NULL OR NOT EXISTS (SELECT 1 FROM job_visit_techs t WHERE t.visit_id=v.id))
      ORDER BY v.sched_date IS NULL DESC, v.sched_date, v.start_time, v.id`);
  } catch { return []; }   // database without 0023
}

const snapVisit = async (env, v) => ({ id: v.id, sched_date: v.sched_date ?? null, start_time: v.start_time ?? null, end_time: v.end_time ?? null, duration_min: v.duration_min ?? null, visit_type: v.visit_type || DEFAULT_VISIT_TYPE,
  tech_ids: (await all(env, 'SELECT user_id FROM job_visit_techs WHERE visit_id=? ORDER BY user_id', v.id)).map(r => r.user_id) });
const snapJob = j => ({ tech_id: j.tech_id ?? null, scheduled_start: j.scheduled_start ?? null, scheduled_end: j.scheduled_end ?? null });

/**
 * Drag-and-drop / tap-to-schedule: put one queue item (or move one scheduled block) onto a tech's time block.
 * Always goes through the visits model: the job's first visit is created/moved (job-level mirror kept), or the named visit of a multi-visit job is moved.
 * Body: {date, start, tech_id (null = Due Today, no tech), visit_id?, from_tech_id?, duration_min?, override_do_not_service?}
 * The end comes from duration_min, else the item's own length/stored duration, else 90. Returns an `undo` token for place/undo.
 */
export async function placeItem(env, actor, a, ctx) {
  must(actor, 'schedule');
  if (actor.type === 'user' && actor.role === 'tech') throw err('Techs cannot change the schedule', 403);
  const j = await loadJob(env, a.job_id);
  const requested = a.visit_id ? await one(env, "SELECT * FROM job_visits WHERE id=? AND job_id=? AND deleted_at IS NULL", +a.visit_id, j.id) : null;
  const pendingRequest = !!requested && requested.status === 'idle' &&
    (String(requested.visit_key || '').startsWith('wex-request:') || !requested.sched_date || !requested.start_time) &&
    (['complete'].includes(j.status) || j.job_status === 'closed' || String(requested.visit_key || '').startsWith('wex-request:'));
  if (j.status === 'canceled' || (j.status === 'complete' && !pendingRequest)) throw err('This job is already complete/canceled', 409);
  const w = visitWindow(a);
  if (!w.date || !w.start) throw err('date (YYYY-MM-DD) and start (HH:MM) are required');
  const techId = a.tech_id === undefined || a.tech_id === null || a.tech_id === '' || +a.tech_id === 0 ? null : +a.tech_id;
  if (techId && !(await one(env, 'SELECT id FROM users WHERE id=? AND active=1', techId))) throw err('tech not found or inactive', 404);
  await assertServiceable(env, actor, j.customer_id, a);
  const act = await all(env, 'SELECT * FROM job_visits WHERE job_id=? AND deleted_at IS NULL ORDER BY sched_date, start_time, seq', j.id);
  let target = null;
  if (a.visit_id) { target = act.find(v => v.id === +a.visit_id); if (!target) throw err('Visit not found on this job (or removed)', 404); }
  const explicitDur = durationFromArgs(a);
  const prev = { job: snapJob(j), visit: null, created_visit_id: null };
  if (pendingRequest) {
    const dur = Math.max(15, explicitDur ?? visitDuration(target, j.duration_min ?? DEFAULT_JOB_DURATION_MIN));
    const start = w.start, end = endFor(start, dur);
    const snapshot = await snapVisit(env, target);
    const chosenType = normVisitType(a.visit_type ?? a.type) || target.visit_type;
    const at = nowIso();
    await env.DB.batch([
      env.DB.prepare('UPDATE job_visits SET sched_date=?, start_time=?, end_time=?, duration_min=?, visit_type=?, updated_at=? WHERE id=?').bind(w.date, start, end, dur, chosenType, at, target.id),
      env.DB.prepare('DELETE FROM job_visit_techs WHERE visit_id=?').bind(target.id),
      ...(techId ? [env.DB.prepare('INSERT INTO job_visit_techs (visit_id,user_id) VALUES (?,?)').bind(target.id, techId)] : [])
    ]);
    await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,NULL,?,?,?)")
      .bind(j.id, `Placed on the schedule (visit #${target.seq}): ${w.date} ${start}–${end}${techId ? '' : ', no tech'}`, actor.type === 'agent' ? 'system' : 'office', actor.type === 'user' ? actor.id : null).run();
    await audit(env, actor, ctx, 'schedule.place', 'job', j.id, { visit_id: target.id, date: w.date, start, tech_id: techId, service_request: true });
    return { ok: true, job_id: j.id, visit_id: target.id, visit_seq: target.seq, date: w.date, start, end, tech_id: techId,
      undo: { job_id: j.id, visit_id: target.id, job: snapJob(j), visit: snapshot, created_visit_id: null, set_job_tech: null, job_level: false, service_request: true } };
  }
  const job_level = act.length <= 1 && (!target || target.id === act[0]?.id);
  let visitId;
  if (job_level) {
    const v0 = act[0] || null;
    if (j.status !== 'idle') throw err('This job has started (En Route/At Job). Finish or reset it before moving it.', 409);
    if (v0 && v0.status !== 'idle') throw err('This visit has started. Move it from the job page after setting it back to Idle.', 409);
    if (v0) prev.visit = await snapVisit(env, v0);
    const base = j.scheduled_start && j.scheduled_end ? effectiveDurationMin(j, DEFAULT_JOB_DURATION_MIN) : (v0?.duration_min ?? j.duration_min ?? DEFAULT_JOB_DURATION_MIN);
    const dur = Math.max(15, explicitDur ?? base);
    const start = `${w.date}T${w.start}`, end = `${w.date}T${endFor(w.start, dur)}`;
    const patch = { id: j.id, tech_id: techId, scheduled_start: start, scheduled_end: end, override_do_not_service: a.override_do_not_service };
    if (explicitDur !== undefined) patch.duration_min = dur;
    await updateJob(env, actor, patch, ctx);
    const v = await one(env, 'SELECT * FROM job_visits WHERE job_id=? AND deleted_at IS NULL ORDER BY sched_date, start_time, seq LIMIT 1', j.id);
    visitId = v?.id ?? null;
    if (!v0 && visitId) prev.created_visit_id = visitId;
  } else {
    if (!target) throw err('This job has several visits: say which one (visit_id)', 400);
    if (target.status !== 'idle') throw err('This visit has started. Move it from the job page after setting it back to Idle.', 409);
    prev.visit = await snapVisit(env, target);
    const cur = prev.visit.tech_ids;
    let ids;
    const from = a.from_tech_id ? +a.from_tech_id : null;
    if (from && cur.includes(from)) ids = cur.map(x => x === from ? techId : x).filter(Boolean);
    else ids = techId ? [techId] : [];
    ids = [...new Set(ids)];
    const body = { job_id: j.id, visit_id: target.id, date: w.date, start: w.start, tech_ids: ids };
    if (explicitDur !== undefined) body.duration_min = Math.max(15, explicitDur);
    else if (!target.end_time) body.duration_min = Math.max(15, visitDuration(target, j.duration_min ?? DEFAULT_JOB_DURATION_MIN));
    await updateVisit(env, actor, body, ctx);
    if (techId && !j.tech_id) { await env.DB.prepare('UPDATE jobs SET tech_id=?, updated_at=? WHERE id=?').bind(techId, nowIso(), j.id).run(); prev.set_job_tech = techId; }
    visitId = target.id;
  }
  const placedType = normVisitType(a.visit_type ?? a.type);
  if (placedType && visitId) await env.DB.prepare('UPDATE job_visits SET visit_type=?, updated_at=? WHERE id=?').bind(placedType, nowIso(), visitId).run();
  const v = visitId ? await getVisit(env, j.id, visitId) : null;
  await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,NULL,?,?,?)")
    .bind(j.id, `Placed on the schedule${v ? ` (visit #${v.seq})` : ''}: ${w.date} ${w.start}–${v?.end ?? ''}${techId ? '' : ', no tech'}`, actor.type === 'agent' ? 'system' : 'office', actor.type === 'user' ? actor.id : null).run();
  await audit(env, actor, ctx, 'schedule.place', 'job', j.id, { visit_id: visitId, date: w.date, start: w.start, tech_id: techId, from_tech_id: a.from_tech_id ?? null, job_level });
  return { ok: true, job_id: j.id, visit_id: visitId, visit_seq: v?.seq ?? null, date: w.date, start: w.start, end: v?.end ?? null, tech_id: techId, duration: v?.duration ?? null,
    undo: { job_id: j.id, visit_id: visitId, job: prev.job, visit: prev.visit, created_visit_id: prev.created_visit_id, set_job_tech: prev.set_job_tech ?? null, job_level } };
}

/** Undo a place: puts the visit (and, for single-visit jobs, the job) back exactly as the undo token says. A brand-new placement goes back to the queue (the visit stays, unscheduled). */
export async function undoPlace(env, actor, a, ctx) {
  must(actor, 'schedule');
  const u = a.undo || a;
  const j = await loadJob(env, a.job_id);
  const vid = +u.visit_id;
  const undoVisit = vid ? await loadVisit(env, j.id, vid) : null;
  const undoRequest = !!u.service_request && !!undoVisit && j.status !== 'canceled' &&
    (String(undoVisit.visit_key || '').startsWith('wex-request:') || (undoVisit.status === 'idle' && (!u.visit?.sched_date || !u.visit?.start_time)));
  if (['complete', 'canceled'].includes(j.status) && !undoRequest) throw err('This job is already complete/canceled', 409);
  const v = vid ? await loadVisit(env, j.id, vid) : null;
  if (v && (v.deleted_at || v.status !== 'idle')) throw err('That visit changed since (started or removed), so it can no longer be undone', 409);
  if (j.status !== 'idle' && u.job_level) throw err('That job has started, so it can no longer be undone', 409);
  const okDate = x => x === null || x === undefined || isDate(x), okHm = x => x === null || x === undefined || isHm(x);
  const okDt = x => x === null || x === undefined || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(x));
  const pv = u.visit, pj = u.job || {};
  if (pv && (!okDate(pv.sched_date) || !okHm(pv.start_time) || !okHm(pv.end_time))) throw err('bad undo token');
  if (!okDt(pj.scheduled_start) || !okDt(pj.scheduled_end)) throw err('bad undo token');
  const ids = pv ? (Array.isArray(pv.tech_ids) ? pv.tech_ids : []).map(Number).filter(Boolean) : [];
  if (ids.length && (await allIn(all, env, ids, (ph, chunk) => [`SELECT id FROM users WHERE id IN (${ph})`, ...chunk])).length !== ids.length) throw err('bad undo token');
  const at = nowIso();
  if (v) {
    const toQueue = !!u.created_visit_id || !pv;
    const typ = (!toQueue && pv && pv.visit_type) ? pv.visit_type : (v.visit_type || DEFAULT_VISIT_TYPE);
    await env.DB.prepare('UPDATE job_visits SET sched_date=?, start_time=?, end_time=?, duration_min=?, visit_type=?, updated_at=? WHERE id=?')
      .bind(toQueue ? null : pv.sched_date ?? null, toQueue ? null : pv.start_time ?? null, toQueue ? null : pv.end_time ?? null, toQueue ? (v.duration_min ?? null) : pv.duration_min ?? null, typ, at, v.id).run();
    await env.DB.prepare('DELETE FROM job_visit_techs WHERE visit_id=?').bind(v.id).run();
    if (!toQueue) for (const uid of ids) await env.DB.prepare('INSERT OR IGNORE INTO job_visit_techs (visit_id,user_id) VALUES (?,?)').bind(v.id, uid).run();
  }
  if (u.job_level) {
    await env.DB.prepare('UPDATE jobs SET tech_id=?, scheduled_start=?, scheduled_end=?, updated_at=? WHERE id=?').bind(pj.tech_id ? +pj.tech_id : null, pj.scheduled_start ?? null, pj.scheduled_end ?? null, at, j.id).run();
  } else if (!undoRequest) {
    if (u.set_job_tech && j.tech_id === +u.set_job_tech) await env.DB.prepare('UPDATE jobs SET tech_id=NULL, updated_at=? WHERE id=?').bind(at, j.id).run();
    await after(env, j.id);
  }
  await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,NULL,?,?,?)")
    .bind(j.id, 'Schedule change undone', actor.type === 'agent' ? 'system' : 'office', actor.type === 'user' ? actor.id : null).run();
  await audit(env, actor, ctx, 'schedule.undo', 'job', j.id, { visit_id: vid || null, job_level: !!u.job_level });
  return { ok: true, job_id: j.id, visit_id: vid || null, back_in_queue: !!u.created_visit_id || (pj.scheduled_start == null && !!u.job_level) };
}

export { parseJobDuration };
