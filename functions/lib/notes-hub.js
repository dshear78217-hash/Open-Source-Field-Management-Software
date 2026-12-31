// Read routes that gather things for the "dedicated screens":
//  - job timeline (one chronological history of a job)
//  - all notes for a customer, merged across the three separate kinds (job / customer / invoice), each with its source
// Kinds stay separate: job notes live on one job, customer notes travel across jobs, invoice notes live on one invoice.
import { must, err, one, all, entityHistory, getDocument, audit, actorLabel } from './core.js';
import { jobNo } from './numbers.js';
import { notWexSql, wexNoteSql, isOffice } from './wex-notes.js';

const isTech = a => a.type === 'user' && a.role === 'tech';
export const NOTE_KINDS = ['job', 'customer', 'invoice'];
const kindOf = t => t === 'customer' ? 'customer' : t === 'invoice' ? 'invoice' : 'job';
const TYPE_LABEL = { initial_call: 'Initial call', call: 'Call note', job: 'Job note', customer: 'Customer note', invoice: 'Invoice note', proposal: 'Proposal note', appointment: 'Appointment note' };

async function assertJobAccess(env, actor, id) {
  const j = await one(env, 'SELECT j.*, c.name customer FROM jobs j JOIN customers c ON c.id=j.customer_id WHERE j.id=?', id);
  if (!j) throw err('Job not found', 404);
  if (isTech(actor) && j.tech_id !== actor.id && !(await one(env, 'SELECT 1 x FROM job_techs WHERE job_id=? AND user_id=?', id, actor.id))
    && !(await one(env, 'SELECT 1 x FROM job_visits v JOIN job_visit_techs vt ON vt.visit_id=v.id WHERE v.job_id=? AND vt.user_id=? AND v.deleted_at IS NULL', id, actor.id))) throw err('Not your job', 403);
  return j;
}

/** Everything that happened on one job, newest first. Techs do not get money events. */
export async function jobTimeline(env, actor, { id, limit }) {
  must(actor, 'read');
  const j = await assertJobAccess(env, actor, id), tech = isTech(actor), no = jobNo(j), ev = [];
  const push = (at, kind, title, body, by, extra = {}) => { if (at) ev.push({ at, kind, title, body: body || null, by: by || null, ...extra }); };
  push(j.created_at, 'job', `${no} created`, j.summary, j.created_by);
  for (const e of await all(env, 'SELECT e.*, u.name user FROM job_events e LEFT JOIN users u ON u.id=e.user_id WHERE e.job_id=?', id))
    push(e.at, 'status', e.status ? `Status: ${e.status.replace('_', ' ')}` : 'Status note', e.note, e.user || e.source);
  for (const v of await all(env, 'SELECT * FROM job_visits WHERE job_id=?', id)) {
    const when = [v.sched_date, v.start_time].filter(Boolean).join(' ');
    push(v.created_at, 'visit', `Visit ${v.seq} added${when ? ' for ' + when : ''}`, v.notes, null, { visit_id: v.id });
    if (v.actual_end) push(v.actual_end, 'visit', `Visit ${v.seq} finished`, null, null, { visit_id: v.id });
    if (v.deleted_at) push(v.deleted_at, 'visit', `Visit ${v.seq} removed`, null, null, { visit_id: v.id });
  }
  for (const n of await all(env, "SELECT * FROM notes n WHERE n.job_id=? AND n.type!='invoice' AND n.deleted_at IS NULL" + await notWexSql(env), id)) push(n.created_at, 'note', TYPE_LABEL[n.type] || 'Note', n.body, n.created_by, { note_kind: 'job' });
  for (const f of await all(env, 'SELECT f.*, u.name assignee FROM flags f LEFT JOIN users u ON u.id=f.assignee_id WHERE f.job_id=?', id))
    push(f.created_at, 'flag', `Follow-up: ${f.type}${f.complete ? ' (done)' : ''}`, f.note, f.created_by);
  for (const p of await all(env, 'SELECT * FROM job_photos WHERE job_id=?', id)) push(p.at, 'file', `Photo: ${p.kind || 'photo'}`, p.filename, null);
  if (!tech) {
    for (const d of await all(env, 'SELECT id,kind,number,status,created_at,created_by FROM documents WHERE job_id=?', id))
      push(d.created_at, 'document', `${d.kind === 'estimate' ? 'Proposal' : 'Invoice'} ${d.number} created`, `Status: ${d.status}`, d.created_by, { document_id: d.id });
    for (const p of await all(env, 'SELECT p.*, d.number FROM payments p JOIN documents d ON d.id=p.document_id WHERE d.job_id=?', id))
      push(String(p.paid_at).length === 10 ? p.paid_at + 'T12:00:00Z' : p.paid_at, 'payment', `Payment $${(+p.amount).toFixed(2)} (${p.method || 'other'})`, `On invoice ${p.number}`, p.recorded_by, { document_id: p.document_id });
    for (const n of await all(env, "SELECT * FROM notes n WHERE n.job_id=? AND n.type='invoice' AND n.deleted_at IS NULL" + await notWexSql(env), id)) push(n.created_at, 'note', 'Invoice note', n.body, n.created_by, { note_kind: 'invoice', document_id: n.document_id });
  }
  const h = await entityHistory(env, 'job', id, 120);
  for (const r of h.rows) push(r.at, 'edit', `Edited: ${r.action}`, null, r.actor_name);
  ev.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { job_id: id, job_no: no, count: ev.length, items: ev.slice(0, Math.min(+limit || 300, 600)) };
}

/** All notes for a customer across the three kinds, each labeled with its type and where it lives. */
export async function customerAllNotes(env, actor, { id, kind, limit }) {
  must(actor, 'read');
  if (actor.type === 'user' && actor.role === 'tech') throw err('Customer-wide records are office only; open the assigned job for site details', 403);
  if (!(await one(env, 'SELECT 1 x FROM customers WHERE id=?', id))) throw err('Customer not found', 404);
  await promoteProfileNotes(env, actor, id);
  const rows = await all(env, `SELECT n.*, j.job_number, j.summary job_summary, d.number doc_number, d.kind doc_kind, l.label location_label
    FROM notes n LEFT JOIN jobs j ON j.id=n.job_id LEFT JOIN documents d ON d.id=n.document_id LEFT JOIN locations l ON l.id=n.location_id
    WHERE n.customer_id=? AND n.deleted_at IS NULL` + await notWexSql(env) + ' ORDER BY n.created_at DESC, n.id DESC', id);
  const tech = isTech(actor), counts = { job: 0, customer: 0, invoice: 0 };
  let items = rows.map(n => {
    const k = kindOf(n.type);
    const source = k === 'customer' ? { label: 'Customer record', href: `#/customers/${id}` }
      : k === 'invoice' ? { label: n.doc_number ? `${n.doc_kind === 'estimate' ? 'Proposal' : 'Invoice'} ${n.doc_number}` : `Invoice (job ${jobNo(n)})`, document_id: n.document_id || null, job_id: n.job_id, job_no: jobNo(n) }
      : { label: `Job ${jobNo(n)}`, job_id: n.job_id, job_no: jobNo(n), summary: n.job_summary || null };
    return { id: n.id, kind: k, note_type: n.type, type_label: k === 'customer' ? 'Customer note' : k === 'invoice' ? 'Invoice note' : (TYPE_LABEL[n.type] || 'Job note'),
      body: n.body, flagged: !!n.flagged, author: n.created_by || null, at: n.created_at, edited_at: n.edited_at || null, edited_by: n.edited_by || null,
      can_manage: canManageNote(actor, n), location: n.location_label || null, source };
  }).filter(x => !(tech && x.kind === 'invoice'));
  // CB-121: the note printed on an invoice (documents.notes, "Service notes") is an invoice note too.
  // Include it unless the same text is already filed as a notes-table invoice note on that invoice.
  if (!tech) {
    const norm = v => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const filed = new Set(rows.filter(n => n.type === 'invoice' && n.document_id).map(n => n.document_id + '|' + norm(n.body)));
    const docs = await all(env, `SELECT d.id, d.number, d.job_id, d.notes, d.issue_date, d.created_at, d.created_by, d.status, j.job_number
      FROM documents d LEFT JOIN jobs j ON j.id=d.job_id
      WHERE d.customer_id=? AND d.kind='invoice' AND d.notes IS NOT NULL AND trim(d.notes)<>'' AND d.status<>'void'`, id);
    for (const d of docs) {
      const body = String(d.notes).trim();
      if (filed.has(d.id + '|' + norm(body))) continue;
      items.push({ id: 'doc-' + d.id, kind: 'invoice', note_type: 'invoice', type_label: 'Invoice note', body, flagged: false,
        author: d.created_by || null, at: d.issue_date ? d.issue_date + 'T12:00:00Z' : d.created_at, edited_at: null, edited_by: null,
        can_manage: false, from_document: true, invoice_date: d.issue_date || String(d.created_at || '').slice(0, 10) || null, location: null,
        source: { label: `Invoice ${d.number}`, document_id: d.id, job_id: d.job_id || null, job_no: d.job_id ? jobNo(d) : null } });
    }
    items.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  }
  for (const x of items) counts[x.kind]++;
  if (kind && NOTE_KINDS.includes(kind)) items = items.filter(x => x.kind === kind);
  const out = { customer_id: id, count: items.length, counts, items: items.slice(0, Math.min(+limit || 300, 600)) };
  if (isOffice(actor)) out.wex_notes_count = Number((await one(env, `SELECT count(*) n FROM notes n WHERE n.customer_id=? AND n.deleted_at IS NULL AND ${await wexNoteSql(env)}`, id))?.n || 0);
  return out;
}

/** One invoice's own notes. */
export async function documentNotes(env, actor, { id }) {
  must(actor, 'read');
  if (isTech(actor)) throw err('Invoices are office-only', 403);
  const d = await getDocument(env, actor, { id });
  return { document_id: id, number: d.number, count: d.invoice_notes.length, items: d.invoice_notes };
}

/** Non-office callers cannot edit or delete an office-only WEX note (reported as not found). */
async function assertWexNoteVisible(env, actor, n) {
  if (isOffice(actor)) return;
  if (await one(env, `SELECT 1 x FROM notes n WHERE n.id=? AND ${await wexNoteSql(env)}`, n.id)) throw err('Note not found', 404);
}

const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

export function isNoteAuthor(actor, n) {
  const by = String(n?.created_by || '');
  if (!by || !actor) return false;
  const labels = [];
  if (actor.type === 'agent') {
    if (actor.name) labels.push('agent:' + actor.name, actor.name);
  } else {
    if (actor.email) labels.push('user:' + actor.email, actor.email);
  }
  return labels.some(l => l && by === l);
}

/** Office/admin can manage any note. The author can manage their own (techs: not invoice notes; job notes only on a job they can access, checked in assertCanManageNote). */
export function canManageNote(actor, n) {
  if (!actor || !n || n.deleted_at) return false;
  if (isTech(actor) && n.type === 'invoice') return false;
  if (actor.type === 'user' && actor.role === 'admin') return true;
  if (actor.type === 'agent') return Array.isArray(actor.scopes) && actor.scopes.includes('schedule');
  return isNoteAuthor(actor, n);
}

async function assertCanManageNote(env, actor, n) {
  if (!n || n.deleted_at) throw err('Note not found', 404);
  if (isTech(actor) && n.type === 'invoice') throw err('Invoices are office-only', 403);
  if (n.job_id) await assertJobAccess(env, actor, n.job_id);
  if (actor.type === 'user' && actor.role === 'admin') return n;
  if (actor.type === 'agent') { must(actor, 'schedule'); return n; }
  if (isNoteAuthor(actor, n)) return n;
  throw err('Not allowed for your role', 403);
}

/** One-time: turn a leftover customers.notes text box into a regular customer note, then clear the column. */
export async function promoteProfileNotes(env, actor, customerId, ctx) {
  const c = await one(env, 'SELECT id, notes FROM customers WHERE id=?', customerId);
  if (!c || c.notes == null || String(c.notes).trim() === '') return false;
  const body = String(c.notes).trim();
  const r = await env.DB.prepare(`INSERT INTO notes (customer_id,location_id,job_id,type,body,flagged,created_by)
    SELECT ?, NULL, NULL, 'customer', ?, 0, 'system:profile-notes'
    WHERE NOT EXISTS (SELECT 1 FROM notes WHERE customer_id=? AND type='customer' AND job_id IS NULL AND deleted_at IS NULL AND trim(body)=?)
    RETURNING id`).bind(customerId, body, customerId, body).first();
  await env.DB.prepare('UPDATE customers SET notes=NULL WHERE id=?').bind(customerId).run();
  if (r?.id) await audit(env, actor, ctx, 'note.add', 'customer', customerId, { type: 'customer', note_id: r.id, from: 'profile_notes' });
  return true;
}

export async function updateNote(env, actor, a, ctx) {
  must(actor, 'read');
  const n = await one(env, 'SELECT * FROM notes WHERE id=?', a.id);
  await assertCanManageNote(env, actor, n);
  await assertWexNoteVisible(env, actor, n);
  const body = String(a.body ?? '').trim();
  if (!body) throw err('body is required');
  if (body === n.body) return decorateNote(actor, n);
  await env.DB.prepare('UPDATE notes SET body=?, edited_at=?, edited_by=? WHERE id=?').bind(body, nowIso(), actorLabel(actor), a.id).run();
  await audit(env, actor, ctx, 'note.edit', 'note', a.id, { type: n.type, customer_id: n.customer_id, job_id: n.job_id, document_id: n.document_id || null, from: n.body, to: body });
  return decorateNote(actor, await one(env, 'SELECT * FROM notes WHERE id=?', a.id));
}

export async function deleteNote(env, actor, a, ctx) {
  must(actor, 'read');
  const n = await one(env, 'SELECT * FROM notes WHERE id=?', a.id);
  await assertCanManageNote(env, actor, n);
  await assertWexNoteVisible(env, actor, n);
  const at = nowIso();
  await env.DB.prepare('UPDATE notes SET deleted_at=? WHERE id=?').bind(at, a.id).run();
  await audit(env, actor, ctx, 'note.delete', 'note', a.id, { type: n.type, customer_id: n.customer_id, job_id: n.job_id, document_id: n.document_id || null, body: n.body });
  return { ok: true, id: n.id, deleted_at: at };
}

function decorateNote(actor, n) {
  if (!n) return n;
  return { ...n, flagged: !!n.flagged, author: n.created_by || null, at: n.created_at, can_manage: canManageNote(actor, n) };
}

