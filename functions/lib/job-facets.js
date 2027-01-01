// v40.29.0: Jobs page facet counts. Each option's count applies every OTHER active filter plus that option.
import * as LS from './list-sort.js';

const PRESETS = ['all', 'today', 'this_week', 'last_7', 'this_month', 'last_month', 'last_30', 'last_90', 'this_year'];

export const VISIT_TECH_SQL = 'j.id IN (SELECT v.job_id FROM job_visits v JOIN job_visit_techs vt ON vt.visit_id=v.id WHERE v.deleted_at IS NULL AND vt.user_id = ?)';

export function addJobFilters(w,b,a) {
  if (a.priority) { w.push('j.priority = ?'); b.push(String(a.priority)); }
  if (a.permit_status) { w.push('j.permit_status = ?'); b.push(String(a.permit_status)); }
  if (String(a.city||'').trim()) { w.push('trim(l.city) = ? COLLATE NOCASE'); b.push(String(a.city).trim()); }
  if (a.tech_id) { w.push(`(j.tech_id = ? OR j.id IN (SELECT job_id FROM job_techs WHERE user_id = ?) OR ${VISIT_TECH_SQL})`); b.push(+a.tech_id, +a.tech_id, +a.tech_id); }
}

export async function jobFacetCounts(env, actor, a, deps) {
  const { all, allIn, getSettings, totalsFromCents, SQL_SUB_C, SQL_TAXABLE_C, JOB_LABEL_SQL, teamJobRead } = deps;
  const tech = actor.type === 'user' && actor.role === 'tech';
  const scope = [];
  const binds = [];
  addJobFilters(scope,binds,a);
  if (tech && !(teamJobRead && await teamJobRead(env))) {
    scope.push(`(j.tech_id = ? OR j.id IN (SELECT job_id FROM job_techs WHERE user_id = ?) OR j.id IN (SELECT v.job_id FROM job_visits v JOIN job_visit_techs vt ON vt.visit_id=v.id WHERE v.deleted_at IS NULL AND vt.user_id = ?))`);
    binds.push(actor.id, actor.id, actor.id);
  }
  if (a.customer_id) { scope.push('j.customer_id = ?'); binds.push(+a.customer_id); }
  if (a.q) {
    const raw = String(a.q).trim(); const q = `%${raw}%`; const digits = raw.replace(/\D/g, '');
    scope.push('(c.name LIKE ? OR j.summary LIKE ? OR l.address LIKE ? OR l.unit LIKE ? OR j.job_number LIKE ? OR (? != "" AND j.job_number = ?))');
    binds.push(q, q, q, q, q, raw.toUpperCase(), raw.toUpperCase().startsWith('J-') ? raw.toUpperCase() : 'J-' + digits);
  }
  const where = scope.length ? 'WHERE ' + scope.join(' AND ') : '';
  const jobs = await all(env, `SELECT j.id, j.status, j.job_status, j.tech_id, j.scheduled_start, ${LS.jobWorkDay('j')} AS work_date, ${LS.sqlDay('j.created_at')} AS created_day,
      upper(${JOB_LABEL_SQL}) AS label
    FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN locations l ON l.id=j.location_id ${where}`, ...binds);
  const ids = jobs.map(j => j.id);
  const visits = ids.length ? await allIn(all, env, ids, (ph, chunk) => [`SELECT job_id, sched_date FROM job_visits WHERE deleted_at IS NULL AND status<>'canceled' AND sched_date IS NOT NULL AND job_id IN (${ph})`, ...chunk]) : [];
  const vdays = new Map();
  for (const v of visits) { if (!vdays.has(v.job_id)) vdays.set(v.job_id, []); vdays.get(v.job_id).push(String(v.sched_date).slice(0, 10)); }

  const completed = jobs.filter(j => j.status === 'complete').map(j => j.id);
  const billed = new Set();
  if (!tech && completed.length) {
    const wf = await getSettings(env).catch(() => ({}));
    const docs = await allIn(all, env, completed, (ph, chunk) => [`SELECT d.job_id, d.status, d.pay_method, d.tax_rate,d.tax_exempt,d.card_surcharge_pct_snapshot, d.discount_type, d.discount_value, ${SQL_SUB_C('d.id')} sub_c, ${SQL_TAXABLE_C('d.id')} taxable_c
      FROM documents d WHERE d.kind='invoice' AND d.status != 'void' AND d.job_id IN (${ph})`, ...chunk]);
    for (const d of docs) if (totalsFromCents(d, d, wf.card_surcharge_pct, 0).total > 0) billed.add(d.job_id);
  }

  const isOpen = j => j.job_status === 'opened' && !['complete', 'canceled'].includes(j.status);
  const isClosed = j => j.job_status === 'closed' || ['complete', 'canceled'].includes(j.status);
  const isUnbilled = j => j.status === 'complete' && !billed.has(j.id);
  const tab = a.uninvoiced === '1' || a.uninvoiced === 1 ? 'unbilled' : a.closed === '1' ? 'closed' : a.open === '1' || a.open === 1 ? 'open' : 'all';
  const tabOk = (j, t) => t === 'open' ? isOpen(j) : t === 'closed' ? isClosed(j) : t === 'unbilled' ? isUnbilled(j) : true;
  const label = a.label ? String(a.label).trim().toUpperCase() : '';
  const labelOk = (j, lab) => !lab || j.label === lab;
  const field = a.date_field === 'created' || a.date_field === 'work' ? a.date_field : 'scheduled';
  const inRange = (j, range) => {
    if (!range || !range.active) return true;
    const lo = range.from || '0000-00-00', hi = range.to || '9999-12-31';
    const hit = d => d && d >= lo && d <= hi;
    if (field === 'created') return hit(j.created_day);
    if (field === 'work') return hit(j.work_date ? String(j.work_date).slice(0, 10) : '');
    if (hit(j.scheduled_start ? String(j.scheduled_start).slice(0, 10) : '')) return true;
    return (vdays.get(j.id) || []).some(hit);
  };
  const range = LS.hasListOptions(a) ? LS.dateRange(a) : { active: false, preset: 'all' };
  const base = j => labelOk(j, label) && inRange(j, range);

  const status = {};
  for (const t of ['open', 'closed', 'unbilled', 'all']) status[t] = jobs.filter(j => base(j) && tabOk(j, t)).length;
  if (tech) delete status.unbilled;

  const labels = {};
  const labelBase = jobs.filter(j => tabOk(j, tab) && inRange(j, range));
  labels[''] = labelBase.length;
  for (const j of labelBase) labels[j.label] = (labels[j.label] || 0) + 1;

  const dates = {};
  const dateBase = jobs.filter(j => tabOk(j, tab) && labelOk(j, label));
  for (const p of PRESETS) {
    const r = LS.dateRange({ date_range: p });
    dates[p] = dateBase.filter(j => inRange(j, r)).length;
  }
  dates.custom = range.preset === 'custom' ? dateBase.filter(j => inRange(j, range)).length : dates.all;

  return { status, labels, date_ranges: dates, tab, date_field: field };
}
