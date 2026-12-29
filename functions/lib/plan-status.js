import { azToday } from './trucks.js';

// The stored active flag remains the enabled/disabled flag. Effective status is computed
// on every read (Arizona date), so future plans start and expired plans end automatically.
// Start and end dates are inclusive. A missing start or end date leaves that side open.
export function planStatus(p, today = azToday()) {
  if (!p) return 'expired';
  if (Number(p.cancelled) === 1) return 'cancelled';
  if (Number(p.active) !== 1) return 'expired';
  if (p.end_date && String(p.end_date).slice(0, 10) < today) return 'expired';
  if (p.start_date && String(p.start_date).slice(0, 10) > today) return 'upcoming';
  return 'active';
}
export const isCurrentPlan = (p, today = azToday()) => planStatus(p, today) === 'active';
export const isInactivePlan = status => status === 'expired' || status === 'cancelled';

const TODAY_SQL = "date('now','-7 hours')";
export function currentPlanSql(alias = '') {
  const p = alias ? alias + '.' : '';
  return `(${p}active=1 AND (coalesce(${p}start_date,'')='' OR substr(${p}start_date,1,10)<=${TODAY_SQL}) /*plan-end:${p}*/)`;
}

const known = new WeakMap();
export async function hasPlanEndDate(env) {
  const db = env.DB;
  if (known.get(db)) return true;
  const r = await db.prepare("SELECT 1 AS x FROM pragma_table_info('agreements') WHERE name='end_date'").first();
  if (r) known.set(db, true);
  return !!r;
}

const cancelKnown = new WeakMap();
async function hasCancellation(env) {
  const db = env.DB;
  if (cancelKnown.get(db)) return true;
  const r = await db.prepare("SELECT 1 AS x FROM pragma_table_info('agreements') WHERE name='cancelled'").first();
  if (r) cancelKnown.set(db, true);
  return !!r;
}

export async function resolvePlanSql(env, sql) {
  if (typeof sql !== 'string' || !sql.includes('/*plan-end:')) return sql;
  const has = await hasPlanEndDate(env);
  const cancelled = await hasCancellation(env);
  return sql.replace(/\/\*plan-end:([\w.]*)\*\//g, (_, p) =>
    (has ? `AND (coalesce(${p}end_date,'')='' OR substr(${p}end_date,1,10)>=${TODAY_SQL})` : '') +
      (cancelled ? `AND coalesce(${p}cancelled,0)=0` : ''));
}
