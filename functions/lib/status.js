// Tech status engine shared by the UI/REST/MCP (core.js) and the Verizon GPS rules (engine.js).
// Rules (modelled on how the shop runs WEX):
//  * Tech status: idle | en_route | at_job | complete.  En Route starts Actual start; Complete sets Actual end.
//  * Only ONE job per tech may be En Route or At Job.  Manual En Route while another is active -> 409 (unless force).
//  * When a job goes At Job, any OTHER active job for that tech gets a "looks done" suggestion.
//  * When a tech completes a job, their next idle job today goes En Route automatically (not mid-job),
//    and the tech is prompted to dictate the invoice for the job just finished.
import { emit } from './webhooks.js';
import { jobNo } from './numbers.js';
import { mirrorJobStatusToVisit } from './visits.js';
export const ACTIVE = ['en_route', 'at_job'];
export const ORDER = { idle: 0, en_route: 1, at_job: 2, complete: 3 };
export const TECH_LABEL = { idle: 'Idle', en_route: 'En Route', at_job: 'At Job', complete: 'Complete', canceled: 'Canceled' };
const E = (m, s, data) => Object.assign(new Error(m), { status: s, data });
// Offline taps must be bounded, ordered and checked against the server state.
export function offlineStatusAt(value,expected,latest,start){
  if(value===undefined||value===null)return null;
  if(!expected||!Number.isSafeInteger(value)||value<Date.now()-7*86400000||value>Date.now()+60000)
    throw E('Saved status time is invalid or too old. Review the actual time with the office.',409);
  const at=new Date(value).toISOString().replace(/\.\d+Z$/,'Z');
  if([latest,start].some(v=>v&&Date.parse(v)>Date.parse(at)))throw E('A more recent status/time exists. Review this saved tap instead of applying it.',409);
  return at;
}
const azDay = iso => new Date(Date.parse(iso) - 7 * 3600e3).toISOString().slice(0, 10);
async function wf(env) {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key='workflow'").first();
  return { next_job_en_route: true, prompt_invoice_dictation: true, ...(r ? JSON.parse(r.value) : {}) };
}

/** What WOULD change if this status were applied. Used for the confirm step; applies nothing. */
export async function previewStatus(env, job, to, at = new Date().toISOString().replace(/\.\d+Z$/, 'Z')) {
  let start = job.actual_start, end = job.actual_end;
  if (to === 'en_route' || to === 'at_job') { start = start || at; end = null; }
  else if (to === 'complete') { start = start || at; end = at; }
  else if (to === 'idle') { start = null; end = null; }
  const mins = (a, b) => a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 60000) : null;
  const diff = { job_no: jobNo(job), from: job.status, to, from_label: TECH_LABEL[job.status], to_label: TECH_LABEL[to],
    actual_start: { from: job.actual_start, to: start }, actual_end: { from: job.actual_end, to: end },
    job_time_min: { from: mins(job.actual_start, job.actual_end), to: mins(start, end) }, time_entries_changed: [], other: [] };
  if (start !== job.actual_start) diff.time_entries_changed.push('Actual start');
  if (end !== job.actual_end) diff.time_entries_changed.push('Actual end');
  if (job.tech_id && (to === 'en_route' || to === 'at_job')) {
    const others = (await env.DB.prepare("SELECT id, job_number FROM jobs WHERE tech_id=? AND id!=? AND status IN ('en_route','at_job')").bind(job.tech_id, job.id).all()).results;
    if (to === 'en_route' && others.length) diff.other.push(`BLOCKED: tech is already active on #${jobNo(others[0])}`);
    if (to === 'at_job') for (const o of others) diff.other.push(`#${jobNo(o)} will get a "mark Done?" suggestion (still active until confirmed)`);
  }
  if (to === 'complete' && job.tech_id) {
    const w = await wf(env);
    if (w.next_job_en_route) {
      const next = await env.DB.prepare(`SELECT id, job_number FROM jobs WHERE tech_id=? AND status='idle' AND job_status='opened' AND approval IS NULL AND scheduled_start IS NOT NULL
         AND substr(scheduled_start,1,10)=? ORDER BY scheduled_start LIMIT 1`).bind(job.tech_id, azDay(at)).first();
      if (next) diff.other.push(`Next job #${jobNo(next)} will go En Route automatically`);
    }
    diff.other.push('Tech will be prompted to dictate the invoice');
  }
  diff.other.push('Time clock punches are NOT changed by status changes.');
  diff.requires_confirm = diff.time_entries_changed.length > 0 || to === 'canceled';
  return diff;
}

/**
 * Move one job to a new tech status.
 * o = { source:'office'|'tech'|'verizon'|'system', user_id, lat, lng, accuracy, note, at, force, noChain }
 * Returns { changed, from, to, suggestions:[jobIds], next_job:{id}|null, prompt_invoice:bool }
 */
export async function applyTechStatus(env, job, to, o = {}) {
  const at = o.at || new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const from = job.status;
  const res = { job_id: job.id, changed: false, from, to, suggestions: [], next_job: null, prompt_invoice: false };
  if (from === to) return res;
  if (job.approval === 'pending' && ORDER[to] > 0) throw E('This booking is still waiting for office approval', 409);

  if (job.tech_id && ACTIVE.includes(to)) {
    const others = (await env.DB.prepare("SELECT id, job_number FROM jobs WHERE tech_id=? AND id!=? AND status IN ('en_route','at_job')").bind(job.tech_id, job.id).all()).results;
    if (to === 'en_route' && others.length && !o.force)
      throw E(`This tech is already active on job #${jobNo(others[0])} (En Route/At Job). Only one active job per tech: complete it first.`, 409);
  }

  const sets = ['status=?', "updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')"], b = [to];
  if (to === 'en_route') { sets.push('actual_start=coalesce(actual_start,?)', 'actual_end=NULL'); b.push(at); }
  else if (to === 'at_job') { sets.push('actual_start=coalesce(actual_start,?)', 'actual_end=NULL'); b.push(at); }
  else if (to === 'complete') { sets.push('actual_start=coalesce(actual_start,?)', 'actual_end=?'); b.push(at, at); if (job.tech_id) sets.push('invoice_prompt=1'); }
  else if (to === 'idle') { sets.push('actual_start=NULL', 'actual_end=NULL'); }
  if (o.pauseAuto) sets.push('auto_status=0');
  await env.DB.batch([
    env.DB.prepare(`UPDATE jobs SET ${sets.join(',')} WHERE id=?`).bind(...b, job.id),
    env.DB.prepare('INSERT INTO job_events (job_id,status,note,source,user_id,lat,lng,accuracy_m,at) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(job.id, to, o.note ? String(o.note).slice(0, 2000) : null, o.source || 'office', o.user_id ?? null, o.lat ?? null, o.lng ?? null, o.accuracy ?? null, at),
    env.DB.prepare("UPDATE job_suggestions SET resolved='accepted' WHERE job_id=? AND resolved IS NULL AND ?='complete'").bind(job.id, to),
  ]);
  job.status = to; res.changed = true;
  await mirrorJobStatusToVisit(env, job.id, to, at);   // single-visit jobs: the visit follows the job (never the reverse)
  // Per-tech actual times: the person who acted (when they are on the job), otherwise the primary tech.
  try {
    let who = job.tech_id || null;
    if (o.user_id && o.user_id !== who && await env.DB.prepare('SELECT 1 x FROM job_techs WHERE job_id=? AND user_id=?').bind(job.id, o.user_id).first()) who = o.user_id;
    if (who) {
      const st = to === 'idle' ? null : at, en = to === 'complete' ? at : null;
      await env.DB.prepare(`INSERT INTO job_techs (job_id,user_id,is_primary,source,actual_start,actual_end) VALUES (?,?,?,?,?,?)
        ON CONFLICT(job_id,user_id) DO UPDATE SET actual_start=${to === 'idle' ? 'NULL' : 'coalesce(job_techs.actual_start, excluded.actual_start)'}, actual_end=excluded.actual_end`)
        .bind(job.id, who, who === job.tech_id ? 1 : 0, 'status', st, en).run();
    }
  } catch { /* older databases without the columns keep working */ }
  await emit(env, 'job.status_changed', { job_id: job.id, job_no: jobNo(job), from, to, source: o.source || 'office', tech_id: job.tech_id, at, lat: o.lat ?? null, lng: o.lng ?? null });

  // One active job per tech: when this job goes At Job, suggest Done for the tech's other active jobs.
  if (to === 'at_job' && job.tech_id && !o.noChain) {
    const others = (await env.DB.prepare("SELECT id, job_number FROM jobs WHERE tech_id=? AND id!=? AND status IN ('en_route','at_job')").bind(job.tech_id, job.id).all()).results;
    for (const x of others) {
      const open = await env.DB.prepare("SELECT id FROM job_suggestions WHERE job_id=? AND kind='done' AND resolved IS NULL").bind(x.id).first();
      if (open) continue;
      await env.DB.batch([
        env.DB.prepare("INSERT INTO job_suggestions (job_id,kind,lat,lng,at) VALUES (?,'done',?,?,?)").bind(x.id, o.lat ?? null, o.lng ?? null, at),
        env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,lat,lng,at) VALUES (?,NULL,?,?,?,?,?)")
          .bind(x.id, `Tech is now At Job on #${jobNo(job)}. Suggested: mark this job Done (needs confirmation).`, o.source === 'verizon' ? 'verizon' : 'system', o.lat ?? null, o.lng ?? null, at),
      ]);
      res.suggestions.push(x.id);
    }
  }

  // Completed: next job goes En Route (if tech not mid-job) and tech is prompted to dictate the invoice.
  if (to === 'complete' && job.tech_id) {
    const w = await wf(env);
    res.prompt_invoice = !!w.prompt_invoice_dictation;
    if (w.next_job_en_route && !o.noChain) {
      const active = await env.DB.prepare("SELECT id, job_number FROM jobs WHERE tech_id=? AND status IN ('en_route','at_job') LIMIT 1").bind(job.tech_id).first();
      if (!active) {
        const next = await env.DB.prepare(`SELECT * FROM jobs WHERE tech_id=? AND status='idle' AND job_status='opened' AND approval IS NULL
           AND scheduled_start IS NOT NULL AND substr(scheduled_start,1,10)=? ORDER BY scheduled_start LIMIT 1`).bind(job.tech_id, azDay(at)).first();
        if (next) {
          await applyTechStatus(env, next, 'en_route', { source: 'system', at, note: `Auto: previous job #${jobNo(job)} completed, next job goes En Route`, noChain: true });
          res.next_job = { id: next.id, job_no: jobNo(next) };
        }
      }
    }
  }
  return res;
}
