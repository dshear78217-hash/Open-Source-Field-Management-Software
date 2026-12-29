import { planStatus, isCurrentPlan, currentPlanSql, resolvePlanSql, hasPlanEndDate } from './plan-status.js';
import * as LS from './list-sort.js';
// WEX-style workflow pieces: work queue, notes, flags (follow-ups), price book, invoice dictation.
// See docs/wex-usage.md for the rules these follow.
import { listTemplates } from './checklists.js';
import { loadMatrices, priceItem } from './markup.js';
import { findItemDuplicates } from './dedupe.js';
import { must, can, err, audit, one, all, num, getJob, getDocument, createDocument, addLine, updateJob, decorate, attachContacts, assertServiceable, JOB_SELECT, actorLabel, aiSuffix, sigOf, DEFAULT_SIGNATURE, searchBook, canSeeCost, stripCost, getWorkflow, partMarkup, findDuplicates, LABELS, durationFromArgs, endFromStart, DEFAULT_JOB_DURATION_MIN } from './core.js';
import { isIsoDay } from './validate.js';
import { emit } from './webhooks.js';
import { queuedVisits, attachVisits, placeItem } from './visits.js';
import { attachQueuePlans } from './plans.js';
import { splitQueue, isHeld } from './queue-rules.js';
import { allIn } from './sql-in.js';
import { applyTechStatus } from './status.js';
import { jobNo } from './numbers.js';
import { azToday } from './trucks.js';

const isTechUser = a => a.type === 'user' && a.role === 'tech';
async function ownJobOrOffice(env, actor, jobId, scope = 'schedule') {
  const j = await one(env, 'SELECT * FROM jobs WHERE id=?', jobId);
  if (!j) throw err('Job not found', 404);
  if (isTechUser(actor)) { if (j.tech_id !== actor.id && !(await one(env, 'SELECT 1 x FROM job_techs WHERE job_id=? AND user_id=?', jobId, actor.id))) throw err('Not your job', 403); } else must(actor, scope);
  return j;
}
const aiLike = actor => actor.type === 'agent';
const createdBy = actor => actorLabel(actor);

// ---------------- Work queue ----------------
/** Service requests (no date/tech yet) and unassigned appointments. Scheduling a request converts it - never a second record. */
export async function getWorkQueue(env, actor, a = {}) {
  const out = await getWorkQueueDefault(env, actor, a);
  if (a.sort === 'priority') return out;
  const compare = (x, y) => LS.compareJobWork(x, y, a.sort === 'work_asc' ? 'asc' : 'desc');
  out.items = [...out.items].sort(compare);
  out.upcoming = [...out.upcoming].sort(compare);
  return out;
}
async function getWorkQueueDefault(env, actor, a = {}) {
  must(actor, 'read');
  if (isTechUser(actor)) throw err('Not allowed for your role', 403);
  const rows = (await attachContacts(env, (await all(env, `${JOB_SELECT} WHERE j.job_status='opened' AND j.status='idle' AND (j.scheduled_start IS NULL OR j.tech_id IS NULL)
     ORDER BY ${(a.sort === 'priority') ? "(j.priority='emergency') DESC, j.scheduled_start IS NULL DESC, j.scheduled_start, j.id" : LS.JOB_SORTS.work_desc}`)).map(decorate)));
  const split = await splitQueue(env, rows);
  rows.splice(0, rows.length, ...split.visible);
  const deferred = split.deferred;
  const requests = rows.filter(r => !r.scheduled_start), unassigned = rows.filter(r => r.scheduled_start && !r.tech_id);
  // Visits waiting to be placed (no time yet, or a time but no tech). The job's own first one rides on its row; extra ones from other jobs get their own card.
  const qv = await queuedVisits(env);
  // A deferred job must not re-enter through the extra-visit path.
  const rowIds = new Set([...rows, ...deferred].map(r => r.id));
  const extraJobIds = [...new Set(qv.filter(v => !rowIds.has(v.job_id)).map(v => v.job_id))];
  const extraJobs = extraJobIds.length ? (await attachContacts(env, (await allIn(all, env, extraJobIds, (ph, chunk) => [`${JOB_SELECT} WHERE j.id IN (${ph})`, ...chunk])).map(decorate))) : [];
  await attachVisits(env, [...rows, ...extraJobs]);
  for (const r of rows) {
    const v = qv.find(x => x.job_id === r.id);
    const sv = v ? (r.visits || []).find(x => x.id === v.id) : (r.visits || []).filter(x => !x.deleted_at)[0];
    r.visit_id = sv?.id ?? null;
    r.visit_type = sv?.visit_type ?? null;
    r.visit_type_label = sv?.visit_type_label ?? null;
  }
  const allVisitItems = qv.filter(v => !rowIds.has(v.job_id)).map(v => {
    const j = extraJobs.find(x => x.id === v.job_id), sv = (j.visits || []).find(x => x.id === v.id);
    return { ...j, queue_kind: 'unscheduled_visit', visit_id: v.id, visit_seq: v.seq, scheduled_start: sv?.scheduled_start ?? null, scheduled_end: sv?.scheduled_end ?? null,
      duration: sv?.duration ?? j.duration, duration_min: sv?.duration_min ?? j.duration_min,
      visit_type: sv?.visit_type ?? v.visit_type ?? null, visit_type_label: sv?.visit_type_label ?? null };
  });
  // Every additional pending unscheduled request on a job already in the queue gets its own card.
  for (const r of rows) {
    for (const v of qv.filter(x => x.job_id === r.id && x.id !== r.visit_id && (!x.sched_date || !x.start_time || String(x.visit_key || '').startsWith('wex-request:')))) {
      const sv = (r.visits || []).find(x => x.id === v.id);
      allVisitItems.push({ ...r, queue_kind: 'unscheduled_visit', visit_id: v.id, visit_seq: v.seq,
        scheduled_start: sv?.scheduled_start ?? null, scheduled_end: sv?.scheduled_end ?? null,
        duration: sv?.duration ?? r.duration, duration_min: sv?.duration_min ?? r.duration_min,
        visit_type: sv?.visit_type ?? v.visit_type ?? null, visit_type_label: sv?.visit_type_label ?? null });
    }
  }
  const visitItems = allVisitItems.filter(v => !isHeld(v));
  for (const v of allVisitItems.filter(isHeld)) deferred.push({ ...v, queue_deferred: 'hold' });
  const upcoming = await attachQueuePlans(env, deferred.map(r => ({ ...r, queue_kind: r.queue_kind || (r.scheduled_start ? 'unassigned_appointment' : 'service_request') })));
  const f = a.filter || 'all';
  if (f === 'upcoming') return { filter: f, counts: { all: rows.length + visitItems.length, requests: requests.length, unassigned_appointments: unassigned.length, unscheduled_visits: visitItems.length, upcoming: upcoming.length }, items: upcoming, upcoming, labels: LABELS };
  const base = (f === 'requests' ? requests : f === 'unassigned' ? unassigned : rows).map(r => ({ ...r, queue_kind: r.scheduled_start ? 'unassigned_appointment' : 'service_request',
    visit_seq: (r.visits || []).find(x => x.id === r.visit_id)?.seq ?? null, visit_type: r.visit_type, visit_type_label: r.visit_type_label }));
  const items = f === 'all' || f === 'visits' ? [...(f === 'visits' ? [] : base), ...visitItems] : base;
  return { filter: f, counts: { all: rows.length + visitItems.length, requests: requests.length, unassigned_appointments: unassigned.length, unscheduled_visits: visitItems.length, upcoming: upcoming.length },
    items, upcoming, labels: LABELS };
}
/** Schedule a queue item: sets tech + date/time ON THE SAME RECORD (request becomes the appointment). Customer notify stays OFF. */
export async function scheduleJob(env, actor, a, ctx) {
  must(actor, 'schedule');
  if (a.visit_id) {
    const v = await one(env, 'SELECT id,visit_key FROM job_visits WHERE id=? AND job_id=? AND deleted_at IS NULL', +a.visit_id, a.id);
    if (!v) throw err('Visit not found on this job', 404);
    if (String(v.visit_key || '').startsWith('wex-request:')) {
      if (!a.tech_id || !a.date || !a.start) throw err('tech_id, date (YYYY-MM-DD) and start (HH:MM) are required');
      return placeItem(env, actor, a, ctx);
    }
  }
  const j = await one(env, 'SELECT * FROM jobs WHERE id=?', a.id);
  if (!j) throw err('Job not found', 404);
  if (['complete', 'canceled'].includes(j.status)) throw err('This job is already complete/canceled', 409);
  if (!a.tech_id || !a.date || !a.start) throw err('tech_id, date (YYYY-MM-DD) and start (HH:MM) are required');
  await assertServiceable(env, actor, j.customer_id, a);
  const start = `${a.date}T${a.start}`;
  const parsed = durationFromArgs(a);
  const dur = Math.max(15, parsed ?? j.duration_min ?? DEFAULT_JOB_DURATION_MIN);
  const end = endFromStart(start, dur);
  const wasRequest = !j.scheduled_start;
  const job = await updateJob(env, actor, { id: a.id, tech_id: +a.tech_id, scheduled_start: start, scheduled_end: end, duration_min: dur, override_do_not_service: a.override_do_not_service }, ctx);
  const out = { ...job, converted_from_request: wasRequest, customer_notified: false };
  if (a.notify_customer) out.notify_note = 'Customer texts/emails are OFF; nothing was sent.';
  // New job for a tech who is not mid-job and is starting right now -> En Route right away. Otherwise stays Idle.
  if (a.start_now) {
    const fresh = await one(env, 'SELECT * FROM jobs WHERE id=?', a.id);
    const mid = await one(env, "SELECT id, job_number FROM jobs WHERE tech_id=? AND id!=? AND status IN ('en_route','at_job')", fresh.tech_id, fresh.id);
    if (mid) out.en_route = { started: false, reason: `Tech is mid-job on #${jobNo(mid)}; leaving Idle until that job is complete.` };
    else {
      try { await applyTechStatus(env, fresh, 'en_route', { source: actor.type === 'agent' ? 'system' : 'office', user_id: actor.type === 'user' ? actor.id : null, note: 'Assigned on the spot; tech is not mid-job, so En Route' }); out.en_route = { started: true }; }
      catch (e) { out.en_route = { started: false, reason: e.message }; }
    }
    out.status = (await one(env, 'SELECT status FROM jobs WHERE id=?', a.id)).status;
  }
  await audit(env, actor, ctx, 'job.schedule_from_queue', 'job', a.id, { wasRequest, start, tech_id: a.tech_id, start_now: !!a.start_now });
  return out;
}

// ---------------- Notes ----------------
export const NOTE_TYPES = ['initial_call', 'call', 'job', 'customer', 'invoice'];
export async function addNote(env, actor, a, ctx) {
  const j = await ownJobOrOffice(env, actor, a.job_id);
  if (!NOTE_TYPES.includes(a.type || 'job')) throw err(`type must be one of ${NOTE_TYPES.join(', ')}`);
  const type = a.type || 'job';
  if (!String(a.body || '').trim()) throw err('body is required');
  if (type === 'customer' && isTechUser(actor) === false && actor.type === 'agent') must(actor, 'schedule');
  const body = (aiLike(actor) || a.entered_by_ai) ? aiSuffix(a.body, sigOf(actor)) : String(a.body).trim();   // AI-entered notes end with the agent's signature (default "Entered By Work Flow.")
  // Three separate kinds: job notes (one job), customer notes (travel across jobs), invoice notes (one invoice only).
  let docId = null;
  if (type === 'invoice') {
    if (a.document_id) docId = +a.document_id;
    else { const ds = await all(env, "SELECT id FROM documents WHERE job_id=? AND kind='invoice'", j.id); if (ds.length === 1) docId = ds[0].id; }
    if (!docId) throw err('Invoice notes belong to one invoice: pass document_id (this job has no single invoice to use).', 400);
    const dd = await one(env, 'SELECT id FROM documents WHERE id=? AND job_id=?', docId, j.id);
    if (!dd) throw err('That invoice is not on this job', 400);
  }
  const r = await env.DB.prepare('INSERT INTO notes (customer_id,location_id,job_id,type,body,flagged,created_by,document_id) VALUES (?,?,?,?,?,?,?,?) RETURNING id')
    .bind(j.customer_id, j.location_id, type === 'customer' ? null : j.id, type, body, type === 'job' && a.flagged ? 1 : 0, createdBy(actor), docId).first();
  await audit(env, actor, ctx, 'note.add', 'job', j.id, { type, note_id: r.id });
  return getJob(env, { type: 'agent', scopes: ['read'] }, { id: j.id });
}
export async function setNoteFlag(env, actor, a, ctx) {
  const n = await one(env, 'SELECT * FROM notes WHERE id=?', a.id);
  if (!n) throw err('Note not found', 404);
  { const WN = await import('./wex-notes.js'); if (!WN.isOffice(actor) && await one(env, `SELECT 1 x FROM notes n WHERE n.id=? AND ${await WN.wexNoteSql(env)}`, n.id)) throw err('Note not found', 404); }
  if (!['job','proposal','appointment'].includes(n.type)) throw err('Only job notes can be flagged', 409);
  if (isTechUser(actor)) await ownJobOrOffice(env, actor, n.job_id); else must(actor, 'schedule');
  await env.DB.prepare('UPDATE notes SET flagged=? WHERE id=?').bind(a.flagged ? 1 : 0, a.id).run();
  await audit(env, actor, ctx, 'note.flag', 'note', a.id, { flagged: !!a.flagged });
  return one(env, 'SELECT * FROM notes WHERE id=?', a.id);
}

// ---------------- Flags / follow-ups ----------------
export const FLAG_TYPES = ['Additional Services Needed', 'Awaiting Duct Measurements', 'Awaiting Electrical Upgrade', 'Awaiting Equipment', 'Awaiting for a Response', 'General', 'Part Order', 'Payment Collection', 'Portable Pick Up', 'Proposal', 'Reschedule'];
export async function createFlag(env, actor, a, ctx) {
  const j = await ownJobOrOffice(env, actor, a.job_id);
  if (!a.type) throw err(`Follow-up type is required: ${FLAG_TYPES.join(', ')}`);
  if (!FLAG_TYPES.includes(a.type)) throw err(`type must be one of ${FLAG_TYPES.join(', ')} (there is no "Other"; use General)`);
  const assignee = a.assignee_id ?? j.tech_id;   // default assignee = the job's tech
  if (!assignee) throw err('assignee_id is required (this job has no tech to default to)');
  if (!(await one(env, 'SELECT id FROM users WHERE id=? AND active=1', assignee))) throw err('assignee_id is not an active user');
  const due = a.due_date || azToday();             // default due today
  if (!isIsoDay(due)) throw err('due_date must be a real calendar date YYYY-MM-DD between 2000 and 2100');
  const note = a.note ? ((aiLike(actor) || a.entered_by_ai) ? aiSuffix(a.note, sigOf(actor)) : String(a.note).trim()) : null;
  const r = await env.DB.prepare('INSERT INTO flags (job_id,type,assignee_id,due_date,complete,note,created_by,status) VALUES (?,?,?,?,?,?,?,?) RETURNING id')
    .bind(j.id, a.type, assignee, due, a.complete ? 1 : 0, note, createdBy(actor), a.complete ? 'done' : 'open').first();
  await audit(env, actor, ctx, 'flag.create', 'job', j.id, { flag_id: r.id, type: a.type, assignee_id: assignee, due });
  await emit(env, 'flag.added', { flag_id: r.id, job_id: j.id, job_no: jobNo(j), type: a.type, assignee_id: assignee, due_date: due, created_by: createdBy(actor) });
  return one(env, 'SELECT f.*, u.name assignee FROM flags f JOIN users u ON u.id=f.assignee_id WHERE f.id=?', r.id);
}
export async function updateFlag(env, actor, a, ctx) {
  const f = await one(env, 'SELECT * FROM flags WHERE id=?', a.id);
  if (!f) throw err('Flag not found', 404);
  await ownJobOrOffice(env, actor, f.job_id);
  if (a.type !== undefined && !FLAG_TYPES.includes(a.type)) throw err(`type must be one of ${FLAG_TYPES.join(', ')}`);
  const note = a.note !== undefined ? ((aiLike(actor) || a.entered_by_ai) ? aiSuffix(a.note, sigOf(actor)) : a.note) : null;
  await env.DB.prepare('UPDATE flags SET type=coalesce(?,type), assignee_id=coalesce(?,assignee_id), due_date=coalesce(?,due_date), complete=coalesce(?,complete), note=coalesce(?,note) WHERE id=?')
    .bind(a.type ?? null, a.assignee_id ?? null, a.due_date ?? null, a.complete === undefined ? (a.status === undefined ? null : (['done', 'canceled'].includes(a.status) ? 1 : 0)) : (a.complete ? 1 : 0), note, a.id).run();
  if (a.complete !== undefined || a.status !== undefined) {
    const done = a.complete !== undefined ? !!a.complete : ['done', 'canceled'].includes(a.status);
    const st = done ? (a.status === 'canceled' ? 'canceled' : 'done') : 'open';
    await env.DB.prepare("UPDATE flags SET status=?, completed_at=?, completed_by=? WHERE id=?").bind(st, done ? new Date().toISOString().replace(/\.\d+Z$/, 'Z') : null, done ? actorLabel(actor) : null, a.id).run();
  }
  await audit(env, actor, ctx, 'flag.update', 'job', f.job_id, a);
  return one(env, 'SELECT f.*, u.name assignee FROM flags f JOIN users u ON u.id=f.assignee_id WHERE f.id=?', a.id);
}
export async function listFlags(env, actor, a = {}) {
  must(actor, 'read');
  const w = [], b = [];
  if (a.job_id) { w.push('f.job_id=?'); b.push(+a.job_id); }
  if (a.assignee_id) { w.push('f.assignee_id=?'); b.push(+a.assignee_id); }
  if (a.customer_id) { w.push('j.customer_id=?'); b.push(+a.customer_id); }
  if (a.status) { w.push("coalesce(f.status, CASE WHEN f.complete=1 THEN 'done' ELSE 'open' END)=?"); b.push(String(a.status)); }
  if (a.open === '1' || a.open === true || a.open === 1) w.push('f.complete=0');
  if (isTechUser(actor)) { w.push('(f.assignee_id=? OR j.tech_id=?)'); b.push(actor.id, actor.id); }
  const extended = LS.hasListOptions(a);
  const range = extended ? LS.dateRange(a) : null;
  if (extended && range.active) {
    const c = LS.dayConditions(LS.sqlDay('f.due_date'), range); w.push(c.sql); b.push(...c.binds);
  }
  const flagSorts = {
    default: 'f.complete, f.due_date, f.id',
    newest: LS.sqlTime('f.created_at') + ' DESC, f.id DESC',
    oldest: LS.sqlTime('f.created_at') + ' ASC, f.id ASC',
    due_asc: LS.sqlAscNullLast('f.due_date') + ', f.id',
    due_desc: LS.sqlAscNullLast('f.due_date', 'DESC') + ', f.id',
    customer: LS.sqlText('c.name') + ', f.id',
    assignee: LS.sqlText('u.name') + ', f.id',
    type: LS.sqlText('f.type') + ', f.id',
    status: 'f.complete, f.due_date, f.id'
  };
  const flagOrder = extended && LS.own(flagSorts, a.sort) ? flagSorts[a.sort] : 'f.complete, f.due_date, f.id';
  if (extended && LS.isPaged(a)) {
    const total = Number((await one(env, 'SELECT count(*) n FROM flags f JOIN users u ON u.id=f.assignee_id JOIN jobs j ON j.id=f.job_id JOIN customers c ON c.id=j.customer_id ' + (w.length ? 'WHERE ' + w.join(' AND ') : ''), ...b))?.n || 0);
    const pg = LS.clampPage(a, total);
    const items = await all(env, 'SELECT f.*, coalesce(f.status, CASE WHEN f.complete=1 THEN ' + "'done'" + ' ELSE ' + "'open'" + ' END) status, u.name assignee, j.job_number job_no, j.summary, c.name customer FROM flags f JOIN users u ON u.id=f.assignee_id JOIN jobs j ON j.id=f.job_id JOIN customers c ON c.id=j.customer_id ' + (w.length ? 'WHERE ' + w.join(' AND ') : '') + ' ORDER BY ' + flagOrder + ' LIMIT ' + pg.limit + ' OFFSET ' + pg.offset, ...b);
    return LS.envelope(items, total, pg, range);
  }
  return all(env, `SELECT f.*, coalesce(f.status, CASE WHEN f.complete=1 THEN 'done' ELSE 'open' END) status, u.name assignee, j.job_number job_no, j.summary, c.name customer FROM flags f JOIN users u ON u.id=f.assignee_id JOIN jobs j ON j.id=f.job_id JOIN customers c ON c.id=j.customer_id
    ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ${flagOrder} LIMIT 200`, ...b);
}

// ---------------- Price book ----------------
export async function listPriceBook(env, actor, a = {}) {
  must(actor, 'read');
  const costs = canSeeCost(actor), lc = v => String(v ?? '').trim().toLowerCase();
  const status = costs && ['inactive', 'all'].includes(a.status) ? a.status : 'active';
  let rows = await searchBook(env, a.q, { status, wide: true, costs });   // name + SKU + aliases (+ description, category) ranked ("ser" -> Service Call/Diagnostic)
  if (a.category) rows = rows.filter(r => lc(r.category) === lc(a.category));
  if (a.kind) rows = rows.filter(r => r.kind === a.kind);
  if (costs && a.vendor) rows = rows.filter(r => lc(r.vendor) === lc(a.vendor));
  if (!costs) rows = rows.map(r => stripCost({ ...r }));
  const pbRange = LS.dateRange(a);
  if (pbRange.active) rows = rows.filter(r => costs && LS.inRange(r.cost_updated_at, pbRange));
  if (LS.given(a.sort)) {
    const n = v => v == null || v === '' ? null : +v;
    const pbSorts = {
      newest: [r => r.id, 'desc'], oldest: [r => r.id, 'asc'],
      name: [r => r.name, 'asc'], name_desc: [r => r.name, 'desc'],
      price_desc: [r => n(r.regular_price), 'desc'], price_asc: [r => n(r.regular_price), 'asc'],
      category: [r => r.category, 'asc'], sku: [r => r.sku, 'asc'],
      kind: [r => r.kind, 'asc'], status: [r => r.active === 0 ? 1 : 0, 'asc']
    };
    if (costs) {
      pbSorts.cost_desc = [r => n(r.cost), 'desc'];
      pbSorts.cost_asc = [r => n(r.cost), 'asc'];
      pbSorts.vendor = [r => r.vendor, 'asc'];
      pbSorts.margin_desc = [r => r.cost != null && r.regular_price ? (r.regular_price - r.cost) / r.regular_price : null, 'desc'];
    }
    if (LS.own(pbSorts, a.sort)) {
      const [get, dir] = pbSorts[a.sort];
      rows = LS.sortRows(rows, get, dir, () => 0);
    }
  }
  if (!(a.paged === '1' || a.paged === 1 || a.paged === true)) return rows;
  const limit = Math.min(Math.max(+a.limit || 50, 1), 200), offset = Math.max(+a.offset || 0, 0);
  return { total: rows.length, limit, offset, items: rows.slice(offset, offset + limit) };
}
/** Categories, kinds and counts for the filters on the Price book page. */
export async function priceBookFacets(env, actor) {
  must(actor, 'read');
  const costs = canSeeCost(actor);
  const cat = await all(env, "SELECT coalesce(category,'') category, count(*) n FROM price_book WHERE active=1 GROUP BY 1 ORDER BY 1");
  const cnt = await one(env, 'SELECT sum(active=1) active, sum(active=0) inactive, count(*) total FROM price_book');
  return { categories: cat.filter(c => c.category), uncategorized: cat.find(c => !c.category)?.n || 0, kinds: ['service', 'part', 'checklist'], active: cnt.active || 0, inactive: costs ? cnt.inactive || 0 : undefined, total: costs ? cnt.total : cnt.active || 0,
    vendors: costs ? (await all(env, "SELECT vendor, count(*) n FROM price_book WHERE vendor IS NOT NULL AND vendor!='' GROUP BY 1 ORDER BY 1")) : undefined };
}
const PB_LIMITS = { name: 200, sku: 60, supplier_sku: 80, unit: 20, category: 60, description: 500, note: 500, aliases: 300, vendor: 80, cost_category: 60, internal_note: 1000 };
const azDay = () => new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
export async function savePriceItem(env, actor, a, ctx) {
  must(actor, 'admin');
  const KINDS = ['service', 'part', 'checklist'];
  if (a.kind !== undefined && !KINDS.includes(a.kind)) throw err(`kind must be one of ${KINDS.join(', ')}`);
  for (const k of ['regular_price', 'lower_price', 'cost']) {
    if (a[k] === undefined || a[k] === null || a[k] === '') continue;
    const n = num(a[k]); if (n == null) throw err(`${k} must be a number`);
    if (n < 0) throw err(`${k} cannot be negative`); if (n > 10000000) throw err(`${k} is too large`);
  }
  for (const [k, max] of Object.entries(PB_LIMITS)) if (a[k] !== undefined && a[k] !== null && String(a[k]).trim().length > max) throw err(`${k} is too long (max ${max} characters)`);
  const hasId = a.id !== undefined && a.id !== null && a.id !== '';
  const id = hasId ? +a.id : null;
  if (hasId && (!Number.isInteger(id) || id <= 0)) throw err('Price book item not found', 404);
  const before = hasId ? await one(env, 'SELECT * FROM price_book WHERE id=?', id) : null;
  if (hasId && !before) throw err('Price book item not found', 404);
  if (hasId) a.id = id;
  if (a.name !== undefined && !String(a.name ?? '').trim()) throw err('name cannot be empty');
  if (a.name !== undefined) {
    const dup = await one(env, 'SELECT id FROM price_book WHERE name=? COLLATE NOCASE AND id!=?', String(a.name).trim(), a.id ?? -1);
    if (dup) throw err(`A price book item named "${String(a.name).trim()}" already exists`, 409);
  }
  if (a.sku !== undefined && String(a.sku ?? '').trim()) {
    const dup = await one(env, 'SELECT id,name FROM price_book WHERE sku=? COLLATE NOCASE AND id!=?', String(a.sku).trim(), a.id ?? -1);
    if (dup) throw err(`SKU "${String(a.sku).trim()}" is already used by "${dup.name}"`, 409);
  }
  // likely duplicates of a NEW item: ask first, never merge silently (on_duplicate: keep_both | merge_into: <id>)
  if (!a.id && a.merge_into === undefined && a.on_duplicate !== 'keep_both') {
    const dups = await findItemDuplicates(env, actor, { name: a.name, sku: a.sku, description: a.description, supplier_sku: a.supplier_sku, vendor: a.vendor });
    if (dups.length) throw err(`This looks like an existing item: "${dups[0].name}" (${Math.round(dups[0].score * 100)}% match, ${dups[0].reasons.join('; ')}). Choose merge, keep both (on_duplicate=keep_both) or skip.`, 409, { duplicates: dups, needs_decision: true });
  }
  if (a.merge_into !== undefined && !a.id) {   // fold the typed values into the existing item (blank fields only), keep its name, remember the typed name as an alias
    const tgt = await one(env, 'SELECT * FROM price_book WHERE id=?', +a.merge_into);
    if (!tgt) throw err('merge_into item not found', 404);
    const fill = {}, al = new Set(String(tgt.aliases || '').split(',').map(s => s.trim()).filter(Boolean));
    if (a.name && String(a.name).trim().toLowerCase() !== tgt.name.toLowerCase()) al.add(String(a.name).trim());
    fill.aliases = [...al].join(', ').slice(0, 300);
    for (const k of ['sku', 'description', 'category', 'unit', 'vendor', 'supplier_sku', 'cost_category', 'internal_note']) if ((tgt[k] === null || tgt[k] === '') && a[k]) fill[k] = String(a[k]).trim();
    for (const k of ['regular_price', 'cost']) if (tgt[k] == null && a[k] !== undefined && a[k] !== '' && num(a[k]) != null) fill[k] = num(a[k]);
    const ks = Object.keys(fill);
    await env.DB.prepare(`UPDATE price_book SET ${ks.map(k => `${k}=?`).join(',')} WHERE id=?`).bind(...ks.map(k => fill[k]), tgt.id).run();
    await audit(env, actor, ctx, 'price_book.save', 'price_book', tgt.id, { op: 'merge_manual_add', name: tgt.name, typed_name: a.name, filled: ks });
    return await one(env, 'SELECT * FROM price_book WHERE id=?', tgt.id);
  }
  const cols = {};
  for (const k of ['name', 'kind', 'note', 'sku', 'aliases', 'description', 'category', 'unit', 'cost_category', 'vendor', 'internal_note', 'supplier_sku']) if (a[k] !== undefined) cols[k] = a[k] === null || a[k] === '' ? null : String(a[k]).trim();
  for (const k of ['regular_price', 'lower_price', 'cost']) if (a[k] !== undefined) cols[k] = a[k] === null || a[k] === '' ? null : num(a[k]);
  if (a.taxable !== undefined) cols.taxable = a.taxable === false || a.taxable === 0 || a.taxable === '0' || a.taxable === 'false' ? 0 : 1;
  if (a.price_locked !== undefined) cols.price_locked = a.price_locked === true || a.price_locked === 1 || a.price_locked === '1' || a.price_locked === 'true' ? 1 : 0;
  if (a.active !== undefined) cols.active = a.active === false || a.active === 0 || a.active === '0' || a.active === 'false' ? 0 : 1;
  // cost edited by hand -> the markup matrix re-prices the item when the global matrix has "apply on cost change" on, the item is not locked and no price was typed
  if (cols.cost != null && String(cols.cost) !== String(before?.cost ?? '') && a.regular_price === undefined) {
    const ms = await loadMatrices(env), g = ms.find(m => m.scope === 'global');
    const locked = (cols.price_locked ?? before?.price_locked) ? 1 : 0;
    if (g && g.active && g.auto_on_cost && !locked) {
      const r = priceItem(ms, { vendor: cols.vendor !== undefined ? cols.vendor : before?.vendor, category: cols.category !== undefined ? cols.category : before?.category }, cols.cost);
      if (r) { cols.regular_price = r.sell; cols.markup_pct = r.markup_pct; if (a.lower_price === undefined) cols.lower_price = Math.round(r.sell * 0.95 * 100) / 100; }
    }
  }
  if (cols.regular_price != null && a.lower_price === undefined && (!before || before.lower_price == null)) cols.lower_price = Math.round(cols.regular_price * 0.95 * 100) / 100;
  if (cols.cost !== undefined && String(cols.cost ?? '') !== String(before?.cost ?? '')) { cols.cost_updated_at = azDay(); cols.cost_source = 'manual'; }
  if (a.id) {
    const ks = Object.keys(cols);
    if (ks.length) await env.DB.prepare(`UPDATE price_book SET ${ks.map(k => `${k}=?`).join(',')} WHERE id=?`).bind(...ks.map(k => cols[k]), a.id).run();
  } else {
    if (!cols.name) throw err('name is required');
    const ks = Object.keys(cols);
    a.id = (await env.DB.prepare(`INSERT INTO price_book (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')}) RETURNING id`).bind(...ks.map(k => cols[k])).first()).id;
  }
  const after = await one(env, 'SELECT * FROM price_book WHERE id=?', a.id);
  const changes = Object.keys(cols).map(k => ({ field: k, from: before?.[k] ?? null, to: after[k] ?? null })).filter(c => String(c.from ?? '') !== String(c.to ?? ''));
  const op = !before ? 'create' : (changes.some(c => c.field === 'active') ? (after.active ? 'reactivate' : 'deactivate') : 'update');
  await audit(env, actor, ctx, 'price_book.save', 'price_book', a.id, { op, name: after.name, changes });
  return after;
}
/** Copy an item (new name "X (copy)", no SKU/supplier SKU/wex_id so nothing collides). */
export async function duplicatePriceItem(env, actor, a, ctx) {
  must(actor, 'admin');
  const src = await one(env, 'SELECT * FROM price_book WHERE id=?', a.id);
  if (!src) throw err('Price book item not found', 404);
  let name = String(a.name || '').trim() || `${src.name} (copy)`, n = 2;
  if (name.length > PB_LIMITS.name) name = name.slice(0, PB_LIMITS.name);
  while (await one(env, 'SELECT 1 x FROM price_book WHERE name=? COLLATE NOCASE', name)) name = `${src.name} (copy ${n++})`;
  const r = await env.DB.prepare(`INSERT INTO price_book (name,kind,regular_price,lower_price,note,active,description,category,cost,taxable,unit,aliases,cost_category,vendor,internal_note,cost_updated_at,cost_source)
    VALUES (?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`).bind(name, src.kind, src.regular_price, src.lower_price, src.note, src.description, src.category, src.cost, src.taxable, src.unit, src.aliases, src.cost_category, src.vendor, src.internal_note, src.cost_updated_at, src.cost_source).first();
  await audit(env, actor, ctx, 'price_book.save', 'price_book', r.id, { op: 'duplicate', name: r.name, from_id: src.id, from_name: src.name });
  return r;
}

// ---------------- Invoice dictation ----------------
// Tech dictates -> a DRAFT (lines + polished note) is proposed -> tech approves -> only then the invoice is saved as a draft.
// The built-in drafter is rule-based (no LLM on the server). An AI agent over MCP can send its own `lines` and `note`;
// they go through the same approval step. Nothing is ever finalized, sent or paid from here.
const CLOSING = 'Tested unit function, no other issues at this time.';
const FILLER = /\b(um+|uh+|you know|like,|basically|okay so|ok so|so yeah)\b[, ]*/gi;
const PARTS = /(capacitor|contactor|motor|float switch|thermostat|filter|igniter|flame sensor|relay|fuse|breaker|transformer|pump|valve|belt|board|blower|coil|sensor)/i;

export function polishNote(text) {
  let t = String(text || '').replace(FILLER, '').replace(/\s+/g, ' ').trim();
  const sentences = t.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean).map(s => {
    s = s.replace(/^(and|then|so)\s+/i, '');
    s = s.charAt(0).toUpperCase() + s.slice(1);
    return /[.!?]$/.test(s) ? s : s + '.';
  });
  // "I" / "we" -> neutral invoice voice
  return sentences.map(s => s.replace(/\bI (found|replaced|cleaned|checked|tested|measured|installed|repaired|reset|cleared|changed|tightened)\b/g, (m, v) => v.charAt(0).toUpperCase() + v.slice(1)).replace(/^We /, '')).join(' ');
}
export async function draftLinesFromText(env, text) {
  const t = String(text || '').toLowerCase();
  const book = await all(env, "SELECT * FROM price_book WHERE active=1");
  const by = n => book.find(b => b.name.toLowerCase().startsWith(n.toLowerCase()));
  const lines = [], questions = [];
  const add = (item, why) => { if (item && !lines.some(l => l.price_book_id === item.id)) lines.push({ price_book_id: item.id, description: item.name, qty: 1, kind: item.kind, why }); };
  if (/diagnos|\bdiag\b|service call|troubleshoot|not cooling|no cool|no heat|not heating|wouldn'?t (start|turn)/.test(t)) add(by('Service Call'), 'diagnosed / service call');
  if (/clean ?out|condensation|drain line|clogged drain|cleared (the )?drain/.test(t)) add(by('Condensation Cleanout'), 'tech said clean out');
  if (/wiring|wire\b|wires\b|loose connection|burnt wire/.test(t)) add(by('Wiring Repair'), 'wiring work');
  if (/\b(replaced|repaired|fixed|swapped|changed|installed)\b/.test(t) && !lines.some(l => l.description.startsWith('Wiring'))) {
    if (/\b(t2|tier (2|two))\b/.test(t)) { add(by('Standard Service/Repair T2'), 'tech said T2'); questions.push('T2 price is not set in the price book; enter the price.'); }
    else if (/\b(t3|tier (3|three))\b/.test(t)) { add(by('Standard Service/Repair T3'), 'tech said T3'); questions.push('T3 price is not set in the price book; enter the price.'); }
    else add(by('Standard Service/Repair T1'), 'repair (T1 unless the tech says T2/T3)');
  }
  if (/fall.*(gas|inspection)|gas split.*inspection|winter.*inspection|heat inspection/.test(t)) { add(by('Fall Gas Split'), 'seasonal gas split inspection'); questions.push('Fall Gas Split System Inspection price is not set; confirm the price.'); }
  // Parts with a receipt amount: "capacitor, $38 receipt" / "bought a contactor for $22.50"
  const re = new RegExp(PARTS.source + '[^$.]{0,50}\\$\\s?(\\d+(?:\\.\\d{1,2})?)', 'gi');
  let m;
  while ((m = re.exec(text || ''))) {
    const part = m[1].toLowerCase(), receipt = +m[2];
    const item = book.find(b => b.kind === 'part' && b.name.toLowerCase().includes(part)) || book.find(b => b.kind === 'part' && /generic|misc/i.test(b.name));
    if (item) { const mk = partMarkup(receipt, item.regular_price > 0 ? item.regular_price : null); lines.push({ price_book_id: item.id, description: `${part.charAt(0).toUpperCase() + part.slice(1)}`, qty: 1, kind: 'part', receipt_cost: receipt, unit_price: mk.unit_price, why: `receipt $${receipt} +${mk.markup_pct}%` }); }
  }
  if (PARTS.test(t) && !lines.some(l => l.kind === 'part')) questions.push('A part was mentioned but no receipt amount was heard; what did it cost?');
  if (!lines.length) questions.push('No price book item matched what was dictated. Which item should be on the invoice?');
  return { lines, questions };
}
export async function draftInvoiceFromDictation(env, actor, a, ctx) {
  const j = await ownJobOrOffice(env, actor, a.job_id, 'invoice');
  if (!a.transcript && !a.lines) throw err('transcript is required');
  const auto = await draftLinesFromText(env, a.transcript);
  let lines = auto.lines, questions = auto.questions;
  if (Array.isArray(a.lines) && a.lines.length) {   // an AI agent supplied its own interpretation
    lines = [];
    for (const l of a.lines) {
      const book = l.price_book_id ? await one(env, 'SELECT * FROM price_book WHERE id=?', l.price_book_id) : l.item ? await (async () => { const h = await searchBook(env, l.item); if (h.length > 1 && (h[0].score < 100 || h[1].score >= 100)) throw err(`"${l.item}" is ambiguous in the price book (${h.slice(0, 5).map(x => x.name).join('; ')}). Ask the tech which one.`, 409); return h[0] || null; })() : null;
      const line = { price_book_id: book?.id ?? null, description: l.description || book?.name, qty: l.qty ?? 1, kind: book?.kind || 'custom', unit_price: l.unit_price, receipt_cost: l.receipt_cost };
      if (book?.kind === 'part' && l.receipt_cost) line.unit_price = partMarkup(l.receipt_cost, book.regular_price > 0 ? book.regular_price : null).unit_price;
      if (!line.description) throw err('each line needs item, price_book_id or description');
      lines.push(line);
    }
    questions = [];
  }
  const unresolved = /\b(still|not working|need to order|waiting|come back|follow ?up)\b/i.test(a.transcript || '');
  if (unresolved) questions.push('This sounds unfinished. Consider adding a follow-up flag (Part Order / Awaiting Equipment / Reschedule).');
  // Price every line now so the tech sees the total before approving: regular price, lower only for plan customers / cash.
  const hasPlan = !!(await one(env, `SELECT 1 x FROM agreements WHERE customer_id=? AND ${currentPlanSql()}`, j.customer_id));
  for (const l of lines) {
    if (l.price_book_id) {
      const b = await one(env, 'SELECT * FROM price_book WHERE id=?', l.price_book_id);
      l.book_price = b.regular_price;
      if (l.unit_price == null || l.unit_price === '') l.unit_price = hasPlan && b.lower_price != null && b.kind === 'service' ? b.lower_price : b.regular_price;
      if (l.unit_price == null) questions.push(`Price for "${b.name}" is not set in the price book; enter it.`);
      if (b.rule === 'only_if_tech_says' && !/\b(t2|t3|tier (2|3|two|three))\b/i.test(a.transcript || '') && !(a.lines || []).length) questions.push(`${b.name} is only used when the tech says so.`);
    }
    if (l.unit_price == null && l.kind === 'custom') questions.push(`No price for "${l.description}".`);
  }
  const total = Math.round(lines.reduce((t, l) => t + (+l.qty || 1) * (+l.unit_price || 0), 0) * 100) / 100;
  // Notes go in VERBATIM (what was dictated, not rewritten), ending with the agent's signature (default "Entered By Work Flow.").
  const sig = actor.type === 'agent' ? sigOf(actor) : ((await getWorkflow(env)).dictation_signature || DEFAULT_SIGNATURE);
  const note = aiSuffix(a.note ? String(a.note).trim() : String(a.transcript || '').trim(), sig);
  const r = await env.DB.prepare('INSERT INTO invoice_drafts (job_id,transcript,lines,note,questions,drafted_by) VALUES (?,?,?,?,?,?) RETURNING id')
    .bind(j.id, a.transcript ?? null, JSON.stringify(lines), note, JSON.stringify(questions), createdBy(actor)).first();
  await audit(env, actor, ctx, 'invoice.dictation_draft', 'job', j.id, { draft_id: r.id, lines: lines.length });
  return getDraft(env, r.id);
}
async function getDraft(env, id) {
  const d = await one(env, 'SELECT * FROM invoice_drafts WHERE id=?', id);
  if (!d) throw err('Draft not found', 404);
  d.lines = JSON.parse(d.lines); d.questions = JSON.parse(d.questions || '[]'); const jn = await one(env, 'SELECT job_number FROM jobs WHERE id=?', d.job_id); d.job_no = jobNo(jn);
  d.needs_tech_approval = d.status === 'proposed';
  d.total = Math.round(d.lines.reduce((t, l) => t + (+l.qty || 1) * (+l.unit_price || 0), 0) * 100) / 100;   // before tax; shown to the tech with the note
  return d;
}
export async function listDrafts(env, actor, a = {}) {
  must(actor, 'read');
  if (a.job_id) await ownJobOrOffice(env, actor, +a.job_id, 'read');
  const rows = await all(env, `SELECT id FROM invoice_drafts ${a.job_id ? 'WHERE job_id=?' : "WHERE status='proposed'"} ORDER BY id DESC LIMIT 20`, ...(a.job_id ? [+a.job_id] : []));
  const out = []; for (const r of rows) out.push(await getDraft(env, r.id)); return out;
}
/** Tech (or office) approval: ONLY now is the invoice created/filled, as a draft. Agents cannot approve. */
export async function approveDraft(env, actor, a, ctx) {
  if (actor.type !== 'user') throw err('Only the tech or the office can approve a dictated draft', 403);
  const d = await getDraft(env, a.id);
  await ownJobOrOffice(env, actor, d.job_id, 'read');
  if (d.status !== 'proposed') throw err(`Draft is already ${d.status}`, 409);
  const lines = Array.isArray(a.lines) ? a.lines : d.lines;      // tech may have edited lines
  const note = a.note !== undefined ? a.note : d.note;
  const sys = { ...actor, role: 'admin' };                          // internal elevation: approval is the authorization
  const j = await one(env, 'SELECT * FROM jobs WHERE id=?', d.job_id);
  let doc = await one(env, "SELECT id FROM documents WHERE job_id=? AND kind='invoice' AND status='draft' ORDER BY id LIMIT 1", d.job_id);
  if (!doc) doc = await createDocument(env, sys, { kind: 'invoice', job_id: d.job_id }, ctx);
  for (const l of lines) {
    await addLine(env, sys, { document_id: doc.id, price_book_id: l.price_book_id, description: l.description, qty: l.qty ?? 1, unit_price: (l.unit_price === '' || l.unit_price == null || (l.kind !== 'part' && l.book_price != null && +l.unit_price === +l.book_price)) ? undefined : l.unit_price, receipt_cost: l.receipt_cost, taxable: l.taxable }, ctx, true);
  }
  await env.DB.batch([
    env.DB.prepare('UPDATE documents SET notes=? WHERE id=?').bind(note, doc.id),
    env.DB.prepare("INSERT INTO notes (customer_id,location_id,job_id,type,body,created_by,document_id) VALUES (?,?,?,'invoice',?,?,?)").bind(j.customer_id, j.location_id, j.id, note, `ai-draft approved by ${actor.email}`, doc.id),
    env.DB.prepare("UPDATE invoice_drafts SET status='approved', approved_by=?, document_id=? WHERE id=?").bind(actor.email, doc.id, a.id),
    env.DB.prepare('UPDATE jobs SET invoice_prompt=0 WHERE id=?').bind(j.id),
  ]);
  await audit(env, actor, ctx, 'invoice.dictation_approved', 'document', doc.id, { draft_id: a.id, lines: lines.length });
  await emit(env, 'invoice.draft_saved', { document_id: doc.id, job_id: d.job_id, job_no: jobNo(d), saved_by: actorLabel(actor), from: 'dictation' });
  return getDocument(env, sys, { id: doc.id });   // stays "Open-Draft Unpaid": never sent, presented, paid or finalized
}
export async function rejectDraft(env, actor, a, ctx) {
  if (actor.type !== 'user') throw err('Only the tech or the office can reject a draft', 403);
  const d = await getDraft(env, a.id);
  await ownJobOrOffice(env, actor, d.job_id, 'read');
  await env.DB.prepare("UPDATE invoice_drafts SET status='rejected', approved_by=? WHERE id=? AND status='proposed'").bind(actor.email, a.id).run();
  await audit(env, actor, ctx, 'invoice.dictation_rejected', 'job', d.job_id, { draft_id: a.id });
  return getDraft(env, a.id);
}
export { findDuplicates };

// ---------------- Parts: nameplate/part photo + one-tap Part Order / Awaiting Equipment flag ----------------
export async function createPartRequest(env, actor, a, ctx) {
  const j = await ownJobOrOffice(env, actor, a.job_id);
  const type = a.type || 'Part Order';
  if (!['Part Order', 'Awaiting Equipment'].includes(type)) throw err('type must be Part Order or Awaiting Equipment');
  let photo = null;
  if (a.photo_id) { photo = await one(env, 'SELECT id,filename,kind FROM job_photos WHERE id=? AND job_id=?', a.photo_id, j.id); if (!photo) throw err('photo_id is not a photo on this job', 404); }
  const bits = [a.model && `Model: ${a.model}`, a.serial && `Serial: ${a.serial}`, a.part_number && `Part #: ${a.part_number}`, a.note, photo && `Photo on job: #${photo.id} (${photo.kind}).`].filter(Boolean);
  if (!bits.length) throw err('Give at least a model, serial, part number, note or photo so the office can order the right part');
  return createFlag(env, actor, { job_id: j.id, type, note: bits.join('. '), assignee_id: a.assignee_id, due_date: a.due_date }, ctx);
}

// ---------------- Checklists (see checklists.js) ----------------
export { toggleChecklistItem, attachChecklist } from './checklists.js';
export const listChecklists = (env, actor, a) => listTemplates(env, actor, a);
export async function priceRules(env, actor) {
  must(actor, 'read');
  const w = await getWorkflow(env);
  return { default_price: 'regular', lower_price_pct: w.lower_price_pct, lower_price_applies_to: ['maintenance-plan customers', 'cash payers'], checks: 'pay regular price', card_surcharge_pct: w.card_surcharge_pct,
    labor_tiers: 'T1 is the default. Use T2/T3 only if the tech says so.',
    part_markup: { rule: 'Add the book $0 part item and type the price. Receipt +25% if $1-$500, otherwise +20%. Keep the book price if already more than 20% over the receipt.', low_pct: 25, high_pct: 20, range: [1, 500] },
    unclear_item: 'If the book item is unclear, ask before adding a line.' };
}
