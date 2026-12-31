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

// v40.30.2: import-added wrappers that are not part of the WEX note text (the "no extra WEX tags" rule).
const W_SUFFIX = /\s*\(WEX: created [^()]*?\)\s*$/i;                                   // "...\n(WEX: created 12/17/2026, modified 12/18/2026)"
const W_CAPTURE = /^\[WEX capture note:[^\]]*\][ \t]*/i;                                  // "[WEX capture note: original text was not copied verbatim] "
const W_DATE = String.raw`\d{1,2}\/\d{1,2}(?:\/\d{2,4})?`;
const W_TIME = String.raw`(?:\d{1,2}:\d{2}\s*[ap]m(?:\s*MST)?)`;
const W_TYPEWORD = String.raw`(?:Initial Call|Invoice note|Invoice|Proposal note|Proposal|Job note|Job|Customer note|Appointment note|Appointment|Call)`;
const W_PREFIXES = [
  new RegExp(String.raw`^Job,\s*${W_DATE}(?:\s+${W_TIME})?\s+by\s+[^:\n()]{1,60}?(?:\s*\([^)\n]*\))?\s*:\s*`, 'i'),   // "Job, 12/09/2026 10:28 am MST by Jane Doe (...):"
  new RegExp(String.raw`^${W_DATE}(?:\s+${W_TIME})?\s+${W_TYPEWORD}(?:\s*\([^)\n]*\))?\s*:\s*`, 'i'),               // "12/08 Initial Call:", "12/10 Initial Call (Sam Tech 9:09am):"
  new RegExp(String.raw`^(?:Invoice note|Job note|Proposal note|Customer note|Appointment note)\s*(?:\([^)\n]*\)|,\s*${W_DATE}(?:,\s*modified\s+${W_DATE})?|\s+${W_DATE}(?:\s+${W_TIME})?(?:\s*\([^)\n]*\)|,\s*[^:\n()]{1,60})?)\s*:\s*`, 'i'), // "Invoice note 12/18/2026 3:49 PM (Alex Tech):"
  new RegExp(String.raw`^${W_DATE}\s+(?:${W_TIME}\s+)?[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,3}(?:\s*\([^)\n]*\))?\s+(?:invoice|job|proposal|initial call)\s*:\s*`), // "12/14 Jane Doe (Office) invoice:"
  new RegExp(String.raw`^Initial Call\s+${W_DATE}\s*:\s*`, 'i'),                           // "Initial Call 12/14/2026: Appt. ... MST: ..."
  /^Job note \/ Part Order flag\s*\([^)\n]*\)\s*:\s*/i,                                   // "Job note / Part Order flag (created ...):"
  /^Customer note banner\s*:\s*/i,
  /^WEX attachments\s*:\s*/i,
];
const W_CHECKLIST = /^WEX checklist(?:\s*\([^)\n]*\))?\s*:\s*/i;
const DOC_HEADER = /^WEX (?:invoice|proposal) \S+:[^\n]*(?:\n|$)/i;

/** Same cleanup as migration 0048, plus the v40.30.2 wrapper removal, applied to note text that arrives through the WEX import. */
export function cleanImportedNoteBody(body, { type, wex_id, wex_type } = {}) {
  let b = String(body ?? '');
  let bracketed = false;
  const m = b.match(BRACKET);
  if (m) { const rest = b.slice(m[0].length).replace(/^[\r\n]+/, ''); if (rest.trim()) { b = rest; bracketed = true; } }
  const cut = re => { const x = b.match(re); if (x) { const rest = b.slice(x[0].length); if (rest.trim()) { b = rest; return true; } } return false; };
  cut(W_CAPTURE);
  let prefixed = false;
  for (const re of W_PREFIXES) {
    if (re.source.startsWith('^Initial')) { if (cut(re)) prefixed = true; }
    else cut(re);
  }
  const apptNote = type === 'initial_call' || type === 'call' || wex_type === 'appointment' || wex_type === 'proposal' || /-APPOINTMENT-/i.test(String(wex_id || '')) || bracketed || prefixed;
  if (apptNote) cut(APPT);
  if (W_SUFFIX.test(b)) { const rest = b.replace(W_SUFFIX, ''); if (rest.trim()) b = rest; }
  if (W_CHECKLIST.test(b)) b = b.split('\n').map(l => l.replace(W_CHECKLIST, '')).join('\n');
  return b;
}

/** v40.30.2: drop generated "WEX invoice I-...: WEX status: ..." / "WEX proposal P-...: ..." header lines from invoice/proposal document notes. */
export function cleanImportedDocumentNotes(notes) {
  if (typeof notes !== 'string') return notes;
  const lines = notes.split('\n');
  if (!lines.some(l => DOC_HEADER.test(l + '\n'))) return notes;
  return lines.filter(l => !DOC_HEADER.test(l + '\n')).join('\n').replace(/^\n+/, '');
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
