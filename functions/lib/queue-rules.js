// v40.23.0 Service Queue exclusions. Maintenance checkups with no visit or appointment wait in "Upcoming maintenance".
import { allIn } from './sql-in.js';

const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results || [];
const normalize = s => String(s ?? '').toLowerCase().replace(/[_\-/]+/g, ' ').replace(/\s+/g, ' ').trim();
const MAINT = /\b(maintenance|system check(?:\s*-?\s*up|up)?s?|check\s*ups?|checkups?|tune\s*ups?|pm|preventive maintenance|preventative maintenance|system switchover|switchover|inspection)\b/;
const TITLE_MAINT = /\b(maintenance|system check(?:\s*up)?s?|check\s*ups?|tune\s*ups?)\b/;

export function isMaintenanceJob(j) {
  if (String(j.type || '').toLowerCase() === 'emergency' || j.priority === 'emergency') return false;
  if (String(j.type || '').toLowerCase() === 'maintenance') return true;
  if (j.agreement_id !== null && j.agreement_id !== undefined && j.agreement_id !== '') return true;
  const label = normalize(j.label);
  if (label) return MAINT.test(label);
  return TITLE_MAINT.test(normalize(j.summary));
}

export async function hasQueueHold(env) {
  try {
    await env.DB.prepare('SELECT queue_hold FROM jobs LIMIT 0').first();
    return true;
  } catch (e) {
    if (/no such column/i.test(String(e?.message || e))) return false;
    throw e;
  }
}

export const isHeld = j => j.queue_hold === 1 || j.queue_hold === true || j.queue_hold === '1';

/** Split existing queue candidates into the visible queue and the secondary list. Never writes. */
export async function splitQueue(env, jobs) {
  const candidates = jobs.filter(j => !isHeld(j) && !(j.queue_hold === 0 || j.queue_hold === '0') && !j.scheduled_start && isMaintenanceJob(j));
  const withVisits = new Set();
  if (candidates.length) {
    try {
      const rows = await allIn(all, env, candidates.map(j => j.id), (ph, chunk) =>
        [`SELECT DISTINCT job_id FROM job_visits WHERE deleted_at IS NULL AND job_id IN (${ph})`, ...chunk]);
      for (const r of rows) withVisits.add(+r.job_id);
    } catch (e) {
      if (!/no such table.*job_visits/i.test(String(e?.message || e))) throw e;
    }
  }
  const candidateIds = new Set(candidates.map(j => j.id));
  const visible = [], deferred = [];
  for (const j of jobs) {
    if (isHeld(j)) deferred.push({ ...j, queue_deferred: 'hold' });
    else if (candidateIds.has(j.id) && !withVisits.has(+j.id)) deferred.push({ ...j, queue_deferred: 'maintenance' });
    else visible.push(j);
  }
  return { visible, deferred };
}
