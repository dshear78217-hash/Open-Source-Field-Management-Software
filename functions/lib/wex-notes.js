// v40.29.0 Office-only "WEX Notes".
// WEX-generated intake / job-type info (the "Imported from WEX ..." job summary blocks, and anything the
// WEX import marks with source "wex_intake") is stored in notes with office_only = 1.
// Only signed-in office users (users.role = 'admin') may receive these notes. Techs and agent API keys never do.

export const isOffice = actor => !!actor && actor.type === 'user' && actor.role === 'admin';

let colCache = null;
/** True once migration 0048 has added notes.office_only. Before that, the import blocks are recognised by wex_id. */
export async function hasOfficeOnlyColumn(env) {
  if (colCache === true) return true;
  try {
    const r = await env.DB.prepare("SELECT count(*) n FROM pragma_table_info('notes') WHERE name='office_only'").first();
    colCache = Number(r?.n) > 0;
  } catch { colCache = false; }
  return colCache;
}

/** SQL condition (for alias n) that is true for office-only WEX notes. */
export async function wexNoteSql(env, alias = 'n') {
  const legacy = `(${alias}.created_by = 'wex-import' AND ${alias}.wex_id LIKE 'NOTE-%-IMPORT' AND ${alias}.body LIKE 'Imported from WEX%')`;
  return (await hasOfficeOnlyColumn(env)) ? `(${alias}.office_only = 1 OR ${legacy})` : legacy;
}
/** " AND NOT <wex note>" for queries that return notes to the caller. */
export async function notWexSql(env, alias = 'n') { return ` AND NOT ${await wexNoteSql(env, alias)}`; }

const BRACKET = /^\[(proposal|appointment|WEX customer note)\][ \t]*/i;
const APPT = /^Appt\. \d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d{2} [ap]m - \d{1,2}:\d{2} [ap]m MST:[ \t]*(?:\r?\n[ \t]*)?/;

/** Same cleanup as migration 0048, applied to note text that arrives through the WEX import. */
export function cleanImportedNoteBody(body, { type, wex_id, wex_type } = {}) {
  let b = String(body ?? '');
  let bracketed = false;
  const m = b.match(BRACKET);
  if (m) { const rest = b.slice(m[0].length).replace(/^[\r\n]+/, ''); if (rest.trim()) { b = rest; bracketed = true; } }
  const apptNote = type === 'initial_call' || type === 'call' || wex_type === 'appointment' || wex_type === 'proposal' || /-APPOINTMENT-/i.test(String(wex_id || '')) || bracketed;
  if (apptNote) {
    const a = b.match(APPT);
    if (a) { const rest = b.slice(a[0].length); if (rest.trim()) b = rest; }
  }
  return b;
}

/** Decide whether an incoming import note is WEX-generated intake info. Returns { office, error }. */
export function importNoteOfficeFlag(o, wexId, body) {
  const src = o.source ?? o.note_source;
  if (src !== undefined && src !== null && src !== '') {
    const s = String(src).trim().toLowerCase();
    if (['wex_intake', 'wex-intake', 'wex_generated'].includes(s)) return { office: true };
    if (['wex', 'wex_note', 'human', 'manual'].includes(s)) return { office: false };
    return { error: `source must be "wex_intake" (office-only WEX Notes) or "wex" (normal note), got ${String(src).slice(0, 40)}` };
  }
  if (o.visibility !== undefined && o.visibility !== null && o.visibility !== '') {
    const v = String(o.visibility).trim().toLowerCase();
    if (v === 'office') return { office: true };
    if (['all', 'normal', 'everyone'].includes(v)) return { office: false };
    return { error: `visibility must be "office" or "all", got ${String(o.visibility).slice(0, 40)}` };
  }
  if (/^NOTE-.+-IMPORT$/i.test(String(wexId || '')) && /^Imported from WEX/i.test(String(body || ''))) return { office: true };
  return { office: false };
}

/** Office-only list of WEX notes for one customer or one job. */
export async function listWexNotes(env, actor, { customer_id, job_id }) {
  const { err, all } = await import('./core.js');
  const { jobNo } = await import('./numbers.js');
  if (!isOffice(actor)) throw err('WEX Notes are only available to the office', 403);
  const cond = await wexNoteSql(env, 'n');
  const w = ['n.deleted_at IS NULL', cond], b = [];
  if (job_id) { w.push('n.job_id=?'); b.push(+job_id); }
  else { w.push('n.customer_id=?'); b.push(+customer_id); }
  if (customer_id && !(await env.DB.prepare('SELECT 1 x FROM customers WHERE id=?').bind(+customer_id).first())) throw err('Customer not found', 404);
  if (job_id && !(await env.DB.prepare('SELECT 1 x FROM jobs WHERE id=?').bind(+job_id).first())) throw err('Job not found', 404);
  const rows = await all(env, `SELECT n.*, j.job_number, j.summary job_summary FROM notes n LEFT JOIN jobs j ON j.id=n.job_id
    WHERE ${w.join(' AND ')} ORDER BY n.created_at DESC, n.id DESC LIMIT 1000`, ...b);
  return { count: rows.length, items: rows.map(n => ({ id: n.id, wex_id: n.wex_id || null, type: n.type, body: n.body,
    customer_id: n.customer_id, job_id: n.job_id, job_no: n.job_id ? jobNo(n) : null, job_summary: n.job_summary || null,
    author: n.created_by || null, at: n.created_at })) };
}

/** Hide office-only note bodies that were written into the audit log (note edits/deletes) from non-office callers. */
export async function redactWexNoteHistory(env, actor, history) {
  if (!history || isOffice(actor) || !Array.isArray(history.rows)) return history;
  const ids = new Set();
  for (const r of history.rows) { const id = r?.detail && typeof r.detail === 'object' ? r.detail.note_id : null; if (id) ids.add(+id); }
  if (!ids.size) return history;
  const { all } = await import('./core.js');
  const cond = await wexNoteSql(env, 'n');
  const list = [...ids];
  const hidden = new Set((await all(env, `SELECT n.id FROM notes n WHERE ${cond} AND n.id IN (${list.map(() => '?').join(',')})`, ...list)).map(r => r.id));
  if (!hidden.size) return history;
  history.rows = history.rows.filter(r => !(r?.detail && typeof r.detail === 'object' && hidden.has(+r.detail.note_id)));
  return history;
}
