// Optional sorting, date filtering and paging for list endpoints. Dates are America/Phoenix (UTC-7, no DST).
export const given = v => v !== undefined && v !== null && String(v).trim() !== '';
export const isPaged = a => ['1', 'true', 'yes'].includes(String(a.paged ?? '').toLowerCase());
const bad = msg => Object.assign(new Error(msg), { status: 400 });
const collator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });
const empty = v => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (typeof v === 'number' && !Number.isFinite(v));

export function cmp(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return collator.compare(String(a), String(b));
}
/** Missing values always go last, in either direction. Ties keep a stable newest-first order. */
export function sortRows(rows, getter, dir = 'asc', tie = (a, b) => (b.id || 0) - (a.id || 0)) {
  return rows.map((r, i) => ({ r, i, v: getter(r) })).sort((x, y) => {
    const ex = empty(x.v), ey = empty(y.v);
    if (ex || ey) { if (ex !== ey) return ex ? 1 : -1; }
    else { const c = cmp(x.v, y.v); if (c) return dir === 'desc' ? -c : c; }
    return tie(x.r, y.r) || x.i - y.i;
  }).map(x => x.r);
}
export const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);

export function phoenixDay(v) {
  if (!given(v)) return '';
  const s = String(v).trim();
  if (s.length <= 10) return s;
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s.slice(10))) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) return new Date(t - 7 * 3600e3).toISOString().slice(0, 10);
  }
  return s.slice(0, 10);
}
export function timeKey(v) {
  if (!given(v)) return '';
  const s = String(v).trim();
  if (s.length > 10 && /(Z|[+-]\d{2}:?\d{2})$/i.test(s.slice(10))) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) return new Date(t - 7 * 3600e3).toISOString().slice(0, 19);
  }
  return s.replace(' ', 'T');
}
export const sqlDay = x => `(CASE WHEN ${x} IS NULL OR ${x}='' THEN NULL WHEN length(${x})<=10 THEN ${x}
  WHEN upper(substr(${x},-1))='Z' OR substr(${x},20) LIKE '%+%' OR substr(${x},20) LIKE '%-%' THEN date(${x},'-7 hours')
  ELSE substr(${x},1,10) END)`;
export const sqlTime = x => `(CASE WHEN ${x} IS NULL OR ${x}='' THEN NULL
  WHEN length(${x})>10 AND (upper(substr(${x},-1))='Z' OR substr(${x},20) LIKE '%+%' OR substr(${x},20) LIKE '%-%') THEN replace(datetime(${x},'-7 hours'),' ','T')
  ELSE replace(${x},' ','T') END)`;

const add = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
function validDay(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
}
export const DATE_PRESETS = ['today', 'this_week', 'last_7', 'this_month', 'last_month', 'last_30', 'last_90', 'this_year', 'all', 'custom'];
export function dateRange(a = {}, now = Date.now()) {
  const t = new Date(now - 7 * 3600e3).toISOString().slice(0, 10);
  let p = given(a.date_range) ? String(a.date_range) : (given(a.date_from) || given(a.date_to) ? 'custom' : 'all');
  if (!DATE_PRESETS.includes(p)) throw bad('Unknown date range');
  const y = +t.slice(0, 4), m = +t.slice(5, 7);
  const first = (yy, mm) => new Date(Date.UTC(yy, mm - 1, 1)).toISOString().slice(0, 10);
  let from = '', to = '';
  switch (p) {
    case 'today': from = to = t; break;
    case 'this_week': { const dow = new Date(t + 'T00:00:00Z').getUTCDay(); from = add(t, -((dow + 6) % 7)); to = add(from, 6); break; }
    case 'last_7': from = add(t, -6); to = t; break;
    case 'this_month': from = first(y, m); to = add(first(y, m + 1), -1); break;
    case 'last_month': from = first(y, m - 1); to = add(first(y, m), -1); break;
    case 'last_30': from = add(t, -29); to = t; break;
    case 'last_90': from = add(t, -89); to = t; break;
    case 'this_year': from = `${y}-01-01`; to = `${y}-12-31`; break;
    case 'custom':
      from = given(a.date_from) ? String(a.date_from).trim() : '';
      to = given(a.date_to) ? String(a.date_to).trim() : '';
      if ((from && !validDay(from)) || (to && !validDay(to))) throw bad('Dates must be valid YYYY-MM-DD dates');
      if (from && to && from > to) throw bad('The start date must be on or before the end date');
      break;
  }
  return { preset: p, from, to, active: !!(from || to), timezone: 'America/Phoenix' };
}
export function dayConditions(expr, range) {
  const parts = [], binds = [];
  if (range.from) { parts.push(`${expr} >= ?`); binds.push(range.from); }
  if (range.to) { parts.push(`${expr} <= ?`); binds.push(range.to); }
  return { sql: parts.join(' AND '), binds };
}
export function inRange(v, range) {
  if (!range.active) return true;
  const d = phoenixDay(v);
  return !!d && (!range.from || d >= range.from) && (!range.to || d <= range.to);
}
export function hasListOptions(a = {}) {
  return isPaged(a) || given(a.sort) || given(a.date_range) || given(a.date_from) || given(a.date_to) || given(a.list_filter);
}
export function pageArgs(a = {}) {
  let limit = 50;
  const n = Math.floor(Number(a.limit));
  if (given(a.limit) && Number.isFinite(n) && n > 0) limit = Math.min(n, 500);
  let offset = 0;
  if (given(a.offset)) { const o = Math.floor(Number(a.offset)); if (Number.isFinite(o) && o > 0) offset = o; }
  else if (given(a.page)) { const p = Math.floor(Number(a.page)); if (Number.isFinite(p) && p > 1) offset = (p - 1) * limit; }
  return { limit, offset };
}
export function clampPage(a, total) {
  let { limit, offset } = pageArgs(a);
  const pages = Math.max(1, Math.ceil(total / limit));
  if (offset >= total) offset = total ? (pages - 1) * limit : 0;
  return { limit, offset, pages, page: Math.floor(offset / limit) + 1 };
}
export function envelope(items, total, pg, range, extra = {}) {
  return { items, total, limit: pg.limit, offset: pg.offset, page: pg.page, pageSize: pg.limit, pages: pg.pages, hasMore: pg.offset + items.length < total, date_range: range, ...extra };
}
export function paginate(rows, a, range, extra = {}) {
  const pg = clampPage(a, rows.length);
  return envelope(rows.slice(pg.offset, pg.offset + pg.limit), rows.length, pg, range, extra);
}

// SQL ordering helpers. All expressions come from fixed whitelists.
export const sqlText = (x, dir = 'ASC') => `CASE WHEN ${x} IS NULL OR trim(${x})='' THEN 1 ELSE 0 END, trim(${x}) COLLATE NOCASE ${dir}`;
export const sqlAscNullLast = (x, dir = 'ASC') => `CASE WHEN ${x} IS NULL OR ${x}='' THEN 1 ELSE 0 END, ${x} ${dir}`;

export const displayedBalance = d => d.kind === 'invoice' && !['draft', 'void'].includes(d.status) && d.balance > 0 ? d.balance : 0;
export const invoiceDate = d => d.kind === 'invoice' && given(d.issue_date) ? d.issue_date : d.created_at;

const invStatus = { draft: 0, pending_approval: 1, final: 2, sent: 3, partial: 4, paid: 5, void: 6 };
const propStatus = { draft: 0, presented: 1, signed: 2, finished: 3, declined: 4, void: 5 };
const statusRank = d => d.kind === 'estimate' ? (propStatus[d.proposal_status] ?? 9) : (invStatus[d.status] ?? 9);
const docDateKey = d => {
  const v = invoiceDate(d);
  // Date-only invoice dates: use the creation time as a secondary ordering within the same day.
  return v ? phoenixDay(v) + ' ' + (String(v).length > 10 ? timeKey(v) : timeKey(d.created_at)) : '';
};
export const DOC_SORTS = {
  newest: [docDateKey, 'desc'],
  oldest: [docDateKey, 'asc'],
  balance_desc: [displayedBalance, 'desc'],
  balance_asc: [displayedBalance, 'asc'],
  total_desc: [d => d.total, 'desc'],
  total_asc: [d => d.total, 'asc'],
  due_asc: [d => d.due_date, 'asc'],
  due_desc: [d => d.due_date, 'desc'],
  overdue_desc: [d => d.days_overdue || 0, 'desc'],
  overdue_asc: [d => d.days_overdue || 0, 'asc'],
  customer: [d => d.customer, 'asc'],
  customer_desc: [d => d.customer, 'desc'],
  status: [statusRank, 'asc'],
  number: [d => d.number, 'asc'],
  number_desc: [d => d.number, 'desc'],
  tech: [d => d.tech, 'asc']
};
export const DOC_FILTERS = {
  invoices: {
    all: () => true,
    draft: d => d.status === 'draft',
    open: d => ['final', 'sent', 'partial'].includes(d.status) && d.kind === 'invoice',
    overdue: d => d.overdue,
    overdue_1_30: d => d.overdue && d.days_overdue >= 1 && d.days_overdue <= 30,
    overdue_31_60: d => d.overdue && d.days_overdue >= 31 && d.days_overdue <= 60,
    overdue_61_90: d => d.overdue && d.days_overdue >= 61 && d.days_overdue <= 90,
    overdue_90_plus: d => d.overdue && d.days_overdue >= 91,
    paid: d => d.status === 'paid',
    proposals: d => d.kind === 'estimate'
  },
  proposals: {
    all: d => !['declined', 'void'].includes(d.proposal_status),
    draft: d => d.proposal_status === 'draft',
    presented: d => d.proposal_status === 'presented',
    signed: d => d.proposal_status === 'signed',
    finished: d => d.proposal_status === 'finished',
    declined: d => d.proposal_status === 'declined',
    void: d => d.proposal_status === 'void'
  }
};
export function sumMoney(rows, fn) { return Math.round(rows.reduce((s, r) => s + Math.round((+fn(r) || 0) * 100), 0)) / 100; }

export const JOB_LABEL_SQL = `coalesce(nullif(j.label,''), CASE j.type WHEN 'repair' THEN 'SERVICE CALL' WHEN 'maintenance' THEN 'MAINTENANCE' WHEN 'install' THEN 'INSTALL' WHEN 'swamp_cooler' THEN 'SWAMP COOLER' WHEN 'water_heater' THEN 'WATER HEATER' WHEN 'emergency' THEN 'EMERGENCY CALL' ELSE 'SERVICE CALL' END)`;
const techDisplay = `CASE WHEN trim(coalesce(u.nickname,''))<>'' THEN trim(u.nickname) ELSE u.name END`;
// Same work-date rule for imported WEX jobs and jobs created directly in FSM.
// Multi-visit jobs use the earliest active dated visit; deleted and undated visits are ignored.
export const jobWorkDay = (a = 'j') => `coalesce(
  (SELECT substr(wv.sched_date,1,10) FROM job_visits wv
    WHERE wv.job_id=${a}.id AND wv.deleted_at IS NULL AND wv.status<>'canceled' AND wv.sched_date IS NOT NULL AND wv.sched_date<>''
    ORDER BY wv.sched_date ASC LIMIT 1),
  CASE WHEN EXISTS (SELECT 1 FROM job_visits cv WHERE cv.job_id=${a}.id AND cv.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM job_visits lv WHERE lv.job_id=${a}.id AND lv.deleted_at IS NULL AND lv.status<>'canceled')
    THEN NULL ELSE ${sqlDay(`nullif(${a}.scheduled_start,'')`)} END,
  ${sqlDay(`${a}.created_at`)})`;

// Numeric part of WEX ids such as JOB-10001 or bare numbers. FSM-only jobs have none.
export const jobWexNumber = (a = 'j') => `(CASE
  WHEN ${a}.wex_id GLOB '[0-9]*' THEN CAST(${a}.wex_id AS INTEGER)
  WHEN instr(${a}.wex_id,'-') > 0 AND substr(${a}.wex_id, instr(${a}.wex_id,'-') + 1) GLOB '[0-9]*'
    THEN CAST(substr(${a}.wex_id, instr(${a}.wex_id,'-') + 1) AS INTEGER)
  ELSE NULL END)`;

export function jobOrder(expr, dir = 'ASC', a = 'j') {
  const w = jobWexNumber(a);
  return `${expr} ${dir}, (${w}) IS NULL ASC, ${w} ${dir}, ${a}.id ${dir}`;
}
export const jobWorkOrder = (dir = 'ASC', a = 'j') => jobOrder(jobWorkDay(a), dir, a);
export const JOB_SORTS = {
  work_asc: jobWorkOrder('ASC'),
  work_desc: jobWorkOrder('DESC'),
  newest: jobOrder(sqlTime('j.created_at'), 'DESC'),
  oldest: jobOrder(sqlTime('j.created_at'), 'ASC'),
  scheduled_asc: `${sqlAscNullLast('j.scheduled_start', 'ASC')}, j.id DESC`,
  scheduled_desc: `${sqlAscNullLast('j.scheduled_start', 'DESC')}, j.id DESC`,
  customer: `${sqlText('c.name')}, j.id DESC`,
  customer_desc: `${sqlText('c.name', 'DESC')}, j.id DESC`,
  status: `CASE WHEN j.job_status='closed' OR j.status IN ('complete','canceled') THEN 1 ELSE 0 END,
    CASE j.status WHEN 'at_job' THEN 0 WHEN 'en_route' THEN 1 WHEN 'idle' THEN 2 WHEN 'complete' THEN 3 WHEN 'canceled' THEN 4 ELSE 2 END, j.id DESC`,
  type: `${sqlText(JOB_LABEL_SQL)}, j.id DESC`,
  tech: `${sqlText(techDisplay)}, j.id DESC`,
  priority: `CASE j.priority WHEN 'emergency' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, j.id DESC`,
  number: `CAST(substr(j.job_number,3) AS INTEGER) ASC, j.id ASC`
};


export function wexNumber(id) {
  if (id === undefined || id === null) return null;
  const s = String(id);
  if (/^\d/.test(s)) return parseInt(s, 10);
  const i = s.indexOf('-');
  if (i > 0 && /^\d/.test(s.slice(i + 1))) return parseInt(s.slice(i + 1), 10);
  return null;
}
// Queue items are assembled from several queries; their work dates were computed in SQL.
export function compareJobWork(a, b, dir = 'asc') {
  const sign = dir === 'desc' ? -1 : 1;
  const da = a.work_date || '', db = b.work_date || '';
  if (da !== db) return (da < db ? -1 : 1) * sign;
  const wa = wexNumber(a.wex_id), wb = wexNumber(b.wex_id);
  if ((wa === null) !== (wb === null)) return wa === null ? 1 : -1;
  if (wa !== null && wb !== null && wa !== wb) return (wa - wb) * sign;
  return ((a.id || 0) - (b.id || 0)) * sign;
}
