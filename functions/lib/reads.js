// Read-only listings for agents and the UI: contacts, customer/job/location notes.
import { must, err, one, all, techCanReadJob } from './core.js';
import { jobNo } from './numbers.js';
import { wexNoteSql, isOffice } from './wex-notes.js';

const parseJson = s => { try { return s ? JSON.parse(s) : []; } catch { return []; } };

export async function listContacts(env, actor, a = {}) {
  must(actor, 'read');
  if (actor.type === 'user' && actor.role === 'tech' && (!a.job_id || !(await techCanReadJob(env, actor, +a.job_id)))) throw err('Open a permitted job for this information', 403);
  const w = [], b = [];
  if (a.customer_id) { w.push('c.customer_id=?'); b.push(+a.customer_id); }
  if (a.location_id) { w.push('c.location_id=?'); b.push(+a.location_id); }
  if (a.job_id) { w.push('(c.job_id=? OR (c.job_id IS NULL AND c.customer_id=(SELECT customer_id FROM jobs WHERE id=?) AND (c.location_id IS NULL OR c.location_id=(SELECT location_id FROM jobs WHERE id=?))))'); b.push(+a.job_id, +a.job_id, +a.job_id); }
  if (a.role) { w.push('c.role=?'); b.push(String(a.role)); }
  if (a.q) { w.push('(c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ? OR c.extra_phones LIKE ?)'); const q = `%${a.q}%`; b.push(q, q, q, q); }
  if (!w.length) throw err('Pass customer_id, location_id, job_id or q', 400);
  const rows = await all(env, `SELECT c.*, cu.name customer, l.label location_label, l.address location_address FROM contacts c JOIN customers cu ON cu.id=c.customer_id LEFT JOIN locations l ON l.id=c.location_id WHERE ${w.join(' AND ')} ORDER BY c.customer_id, c.id LIMIT 500`, ...b);
  return { count: rows.length, items: rows.map(r => ({ id: r.id, wex_id: r.wex_id || null, customer_id: r.customer_id, customer: r.customer, location_id: r.location_id, location: r.location_label || r.location_address || null,
    job_id: r.job_id, role: r.role, role_label: r.role_label || null, name: r.name, phone: r.phone, extra_phones: parseJson(r.extra_phones), email: r.email, notes: r.notes, preferred_contact: r.preferred_contact || null })) };
}

/** Notes (customer-level, location-level, and job notes). type = initial_call|call|job|customer|invoice. */
export async function listNotes(env, actor, a = {}) {
  must(actor, 'read');
  if (actor.type === 'user' && actor.role === 'tech' && (!a.job_id || !(await techCanReadJob(env, actor, +a.job_id)))) throw err('Open a permitted job for this information', 403);
  const w = [], b = [];
  if (a.customer_id) { w.push('n.customer_id=?'); b.push(+a.customer_id); }
  if (a.location_id) { w.push('n.location_id=?'); b.push(+a.location_id); }
  if (a.job_id) { w.push('n.job_id=?'); b.push(+a.job_id); }
  if (a.type) { w.push('n.type=?'); b.push(String(a.type)); }
  if (a.scope === 'customer') w.push('n.job_id IS NULL');
  if (a.flagged === '1' || a.flagged === true) w.push('n.flagged=1');
  if (!w.length) throw err('Pass customer_id, location_id or job_id', 400);
  w.push('n.deleted_at IS NULL');
  // Office-only WEX Notes: office users can ask for them with wex=1; everyone else never gets them.
  const wantWex = isOffice(actor) && (a.wex === '1' || a.wex === true);
  if (wantWex) w.push(await wexNoteSql(env));
  else w.push('NOT ' + await wexNoteSql(env));
  const rows = await all(env, `SELECT n.*, j.job_number, l.label location_label FROM notes n LEFT JOIN jobs j ON j.id=n.job_id LEFT JOIN locations l ON l.id=n.location_id WHERE ${w.join(' AND ')} ORDER BY n.created_at DESC, n.id DESC LIMIT ${Math.min(+a.limit || 200, 500)}`, ...b);
  const { canManageNote } = await import('./notes-hub.js');
  return { count: rows.length, items: rows.map(n => ({ id: n.id, wex_id: n.wex_id || null, type: n.type, body: n.body, flagged: !!n.flagged, author: n.created_by || null, at: n.created_at,
    edited_at: n.edited_at || null, edited_by: n.edited_by || null, can_manage: canManageNote(actor, n),
    customer_id: n.customer_id, location_id: n.location_id, location: n.location_label || null, job_id: n.job_id, job_no: n.job_number || null, document_id: n.document_id || null })) };
}
