import { business } from './business.js';
import { reconcileDocumentStock, reconcileJobStock } from './invoice-stock.js';
import { jobFacetCounts, addJobFilters, VISIT_TECH_SQL } from './job-facets.js';
import { isOverdue, daysOverdue } from './overdue.js';
import { tenantPhoneFromNotes } from './contact-roles.js';
import * as PW from './plan-windows.js';
import { planStatus, isCurrentPlan, currentPlanSql, resolvePlanSql, hasPlanEndDate } from './plan-status.js';
// Business operations shared by the web UI, the REST API (/api/v1) and the MCP server (/mcp).
// Every function: (env, actor, args, ctx) where ctx = { via: 'ui'|'rest'|'mcp' }.
import { normEquipType, unitTypeFor, normDate } from './equipment.js';
import { listFiles } from './files.js';
import { jobChecklists, autoAttachToJob, autoAttachToDocument } from './checklists.js';
import { azToday, truckPositions } from './trucks.js';
import { onCallFor } from './on-call.js';
import * as PAY from './payments/index.js';
import { computeTotals, totalsFromCents, SQL_SUB_C, SQL_TAXABLE_C, statusAfterPayment } from './invoice-math.js';
import { distanceM, getSettings } from './engine.js';
import { applyTechStatus, offlineStatusAt, previewStatus, TECH_LABEL, ORDER as TORDER } from './status.js';
import { nextWindowDue, withPlanNextVisits, attachQueuePlans } from './plans.js';
import { jobNo, allocJobNumber, assignDocumentNumber, reserveDocumentNumber, diffFields } from './numbers.js';
import { emit } from './webhooks.js';
import { geocode, lookupAddress } from './geocode.js';
import { parseJobDuration, durationFromArgs, endFromStart, effectiveDurationMin, DEFAULT_JOB_DURATION_MIN } from './duration.js';
import { attachVisits, ensureLegacyVisits, syncVisitFromJob, visitBlocks } from './visits.js';
import { notWexSql, isOffice as isOfficeUser, redactWexNoteHistory } from './wex-notes.js';
import { splitUnit, cleanUnit } from './address-unit.js';
import { pickMainLocation, decorateServiceLocations, billingFromLocation, locationFromBilling, hasBillingAddress, billingFields } from './service-address.js';
import { num, isIsoDay, isAzTime, reqStr, optStr, moneyCents, parseTaxRate, MAX_QTY, MAX_UNIT_PRICE, DATE_RANGE_MSG, TIME_RANGE_MSG } from './validate.js';
import { allIn } from './sql-in.js';
import * as LS from './list-sort.js';
import { splitQueue, hasQueueHold, isMaintenanceJob, isHeld } from './queue-rules.js';
export { geocode, lookupAddress, parseJobDuration, durationFromArgs, endFromStart, effectiveDurationMin, DEFAULT_JOB_DURATION_MIN };
export { num, isIsoDay, isAzTime, reqStr, optStr, moneyCents, parseTaxRate };

export const JOB_TYPES = ['repair', 'maintenance', 'install', 'swamp_cooler', 'water_heater', 'emergency'];
export const PRIORITIES = ['low', 'normal', 'high', 'emergency'];
export const LABELS = ['SERVICE CALL', 'SYSTEM CHECKUP', 'SYSTEM SWITCHOVER', 'CALLBACK', 'PROPOSAL', 'INSTALL', 'MAINTENANCE', 'SWAMP COOLER', 'WATER HEATER', 'EMERGENCY CALL', 'EMERGENCY SERVICE CALL', 'OVERTIME CALL', 'FOLLOW UP', 'WARRANTY', 'ON CALL', 'RETURN WITH PART', 'MEASURE DUCT', 'CANCELLED', 'NO CHARGE', 'LOW PRIORITY', 'PORTABLE PICKUP'];
/** Labels a NEW job may use (v30): no CALLBACK (visit type) and no ON CALL (schedule indicator). LABELS stays the display list. */
export const CREATE_LABELS = LABELS.filter(l => l !== 'ON CALL');
const TYPE_LABEL = { repair: 'SERVICE CALL', maintenance: 'MAINTENANCE', install: 'INSTALL', swamp_cooler: 'SWAMP COOLER', water_heater: 'WATER HEATER', emergency: 'EMERGENCY CALL' };
const STATUS_ALIAS = { scheduled: 'idle', on_site: 'at_job', onsite: 'at_job', done: 'complete', completed: 'complete' };   // old names still accepted
const normTechStatus = v => { const k = String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_'); return STATUS_ALIAS[k] || k; };
export const DEFAULT_SIGNATURE = 'Entered By Work Flow.';
export const sigOf = actor => (actor && actor.signature) || DEFAULT_SIGNATURE;     // per-agent, configurable on the AI agents page
export const aiSuffix = (t, sig = DEFAULT_SIGNATURE) => { t = String(t || '').trim(); return t.endsWith(sig) ? t : (t ? t + ' ' : '') + sig; };

/** Adds the three WEX statuses + job number + job time to a job row. */
export function decorate(j) {
  if (!j) return j;
  j.job_no = j.job_number || jobNo(j);
  j.tech_status = j.status; j.tech_status_label = TECH_LABEL[j.status] || j.status;
  j.job_status_label = j.job_status === 'closed' ? 'Closed' : 'Opened';
  j.appointment_status = j.status === 'canceled' ? 'Canceled' : !j.scheduled_start ? 'Service request (not scheduled)'
    : j.status === 'idle' ? 'Scheduled' : j.status === 'complete' ? 'Complete' : 'In Progress';
  j.confirmed_label = j.confirmed ? 'Confirmed' : 'Not Confirmed';
  j.job_time_min = j.actual_start && j.actual_end ? Math.round((Date.parse(j.actual_end) - Date.parse(j.actual_start)) / 60000) : null;
  j.label = j.label || TYPE_LABEL[j.type] || 'SERVICE CALL';
  j.duration = effectiveDurationMin(j, DEFAULT_JOB_DURATION_MIN);
  // One job per request for life: request -> scheduled -> in_progress -> complete (never forks into a second record)
  j.lifecycle = j.status === 'canceled' ? 'canceled' : j.status === 'complete' ? 'complete' : (j.status === 'en_route' || j.status === 'at_job') ? 'in_progress' : j.scheduled_start ? 'scheduled' : 'request';
  return j;
}
const normAddr = a => String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const digits = p => String(p || '').replace(/\D/g, '').replace(/^1(\d{10})$/, '$1');
const WORKDAY = { start: 7 * 60, end: 17 * 60 }; // Arizona local minutes
const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

export function err(msg, status = 400, data) { return Object.assign(new Error(msg), { status, data }); }
const isTime = isAzTime;
const isDate = isIsoDay;
const toMin = s => +s.slice(11, 13) * 60 + +s.slice(14, 16);
const fmtMin = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const actorLabel = a => a.type === 'agent' ? `agent:${a.name}` : `user:${a.email}`;

export function can(actor, need) {
  if (actor.type === 'agent') return need !== 'admin' && need !== 'tech_status' && actor.scopes.includes(need);
  if (actor.role === 'admin') return true;
  return need === 'read' || need === 'tech_status'; // tech
}
/** Internal cost data (price book cost, vendor, cost category, internal note, supplier SKU, line cost snapshots).
 *  Visible to office admins and to import-scope agent keys only. NEVER part of an invoice, estimate, print view or any customer-facing output. */
export const COST_FIELDS = ['cost', 'cost_category', 'vendor', 'internal_note', 'supplier_sku', 'cost_updated_at', 'cost_source', 'receipt_cost', 'unit_cost', 'markup_pct', 'price_locked'];
export const canSeeCost = actor => !!actor && ((actor.type === 'user' && actor.role === 'admin') || (actor.type === 'agent' && Array.isArray(actor.scopes) && actor.scopes.includes('import')));
export function stripCost(o) { if (o && typeof o === 'object') for (const k of COST_FIELDS) delete o[k]; return o; }
export function must(actor, need) {
  if (!can(actor, need)) throw err(actor.type === 'agent' ? `This API key lacks the "${need}" scope` : 'Not allowed for your role', 403);
}
async function agentSettings(env) {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key='agents'").first();
  return { require_approval: true, rate_limit_per_min: 60, ...(r ? JSON.parse(r.value) : {}) };
}
async function needsApproval(env, actor) { return actor.type === 'agent' && (await agentSettings(env)).require_approval; }

export function actorStamp(actor, ctx) {
  const via = ctx?.via || 'ui';
  if (via === 'import' || ctx?.source === 'wex-import' || actor?.type === 'wex-import' || actor?.auth === 'wex-import')
    return { actor_type: 'wex-import', actor_name: 'wex-import', via: 'import' };
  if (actor?.type === 'verizon' || via === 'verizon' || actor?.auth === 'verizon' || ctx?.source === 'verizon')
    return { actor_type: 'verizon', actor_name: 'verizon', via: 'verizon' };
  if (actor?.type === 'agent')
    return { actor_type: 'agent', actor_name: actor.name || 'agent', agent_id: actor.agent_id, via };
  const name = actor?.email || actor?.name || 'unknown';
  const label = actor?.auth === 'demo' ? `${name} (demo)` : name;
  return { actor_type: actor?.type || 'user', actor_name: label, via: via + (actor?.auth ? ':' + actor.auth : '') };
}
export async function audit(env, actor, ctx, action, entity, entity_id, detail) {
  const s = actorStamp(actor, ctx);
  const number = detail?.number || detail?.job_no || detail?.job_number || null;
  try {
    await env.DB.prepare('INSERT INTO audit_log (actor_type,actor_name,agent_id,via,action,entity,entity_id,entity_number,detail) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(s.actor_type, s.actor_name, s.agent_id ?? actor?.agent_id ?? null, s.via, action, entity, entity_id ?? null, number, detail ? JSON.stringify(detail).slice(0, 8000) : null).run();
  } catch (e) {
    // Pre-0012 databases may lack entity_number; still record the row.
    await env.DB.prepare('INSERT INTO audit_log (actor_type,actor_name,agent_id,via,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?,?,?)')
      .bind(s.actor_type, s.actor_name, s.agent_id ?? actor?.agent_id ?? null, s.via, action, entity, entity_id ?? null, detail ? JSON.stringify(detail).slice(0, 8000) : null).run();
  }
}
export async function listAudit(env, actor, a = {}) {
  must(actor, 'admin');
  const w = [], b = [];
  if (a.entity) { w.push('entity=?'); b.push(a.entity); }
  if (a.entity_id) { w.push('entity_id=?'); b.push(+a.entity_id); }
  if (a.actor) { w.push('actor_name LIKE ?'); b.push('%' + a.actor + '%'); }
  if (a.actor_type) { w.push('actor_type=?'); b.push(a.actor_type); }
  if (a.action) { w.push('action LIKE ?'); b.push('%' + a.action + '%'); }
  if (a.q) { w.push('(actor_name LIKE ? OR action LIKE ? OR entity LIKE ? OR entity_number LIKE ? OR detail LIKE ?)'); const q = '%' + a.q + '%'; b.push(q, q, q, q, q); }
  if (a.from) { w.push('at >= ?'); b.push(a.from); }
  if (a.to) { w.push('at <= ?'); b.push(a.to + (String(a.to).length === 10 ? 'T23:59:59Z' : '')); }
  const extended = LS.hasListOptions(a);
  const range = extended ? LS.dateRange(a) : null;
  if (extended && range.active) {
    const c = LS.dayConditions(LS.sqlDay('at'), range); w.push(c.sql); b.push(...c.binds);
  }
  const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
  if (extended && LS.isPaged(a)) {
    const sorts = {
      newest: LS.sqlTime('at') + ' DESC, id DESC',
      oldest: LS.sqlTime('at') + ' ASC, id ASC',
      actor: LS.sqlText('actor_name') + ', id DESC',
      action: LS.sqlText('action') + ', id DESC',
      entity: LS.sqlText('entity') + ', id DESC',
      via: LS.sqlText('via') + ', id DESC'
    };
    const order = LS.own(sorts, a.sort) ? sorts[a.sort] : sorts.newest;
    const total = Number((await one(env, 'SELECT count(*) n FROM audit_log ' + where, ...b))?.n || 0);
    const pg = LS.clampPage(a, total);
    const rows = await all(env, 'SELECT id,actor_type,actor_name,via,action,entity,entity_id,entity_number,detail,at FROM audit_log ' + where + ' ORDER BY ' + order + ' LIMIT ' + pg.limit + ' OFFSET ' + pg.offset, ...b);
    rows.forEach(r => { try { r.detail = r.detail ? JSON.parse(r.detail) : null; } catch { /* keep string */ } });
    return { ...LS.envelope(rows, total, pg, range), rows, count: rows.length };
  }
  const limit = Math.min(+a.limit || 100, 500);
  const rows = await all(env, `SELECT id,actor_type,actor_name,via,action,entity,entity_id,entity_number,detail,at FROM audit_log ${where} ORDER BY id DESC LIMIT ?`, ...b, limit);
  rows.forEach(r => { try { r.detail = r.detail ? JSON.parse(r.detail) : null; } catch { /* keep string */ } });
  return { rows, count: rows.length };
}
export async function entityHistory(env, entity, entity_id, limit = 80) {
  const rows = await all(env, `SELECT id,actor_type,actor_name,via,action,entity,entity_id,entity_number,detail,at FROM audit_log WHERE entity=? AND entity_id=? ORDER BY id DESC LIMIT ?`, entity, entity_id, limit);
  const n = rows.length < limit ? rows.length : ((await one(env, 'SELECT count(*) n FROM audit_log WHERE entity=? AND entity_id=?', entity, entity_id))?.n || rows.length);
  rows.forEach(r => { try { r.detail = r.detail ? JSON.parse(r.detail) : null; } catch { /* keep */ } });
  return { rows, count: n, last: rows[0] || null };
}

const isTechActor = a => !!a && a.type === 'user' && a.role === 'tech';
/** Jobs a tech is on: primary tech, extra job tech, or tech on a (non-deleted) visit. */
const TECH_JOB_SQL = (alias = 'j') => `(${alias}.tech_id = ?1 OR EXISTS (SELECT 1 FROM job_techs jt WHERE jt.job_id=${alias}.id AND jt.user_id = ?1) OR EXISTS (SELECT 1 FROM job_visits v JOIN job_visit_techs vt ON vt.visit_id=v.id WHERE v.job_id=${alias}.id AND vt.user_id = ?1 AND v.deleted_at IS NULL))`;
export async function techAssignedToJob(env, actor, jobId) {
  if (!jobId) return false;
  return !!(await one(env, `SELECT 1 x FROM jobs j WHERE j.id=?2 AND ${TECH_JOB_SQL('j')}`, actor.id, jobId));
}
// Operational reads can be team-wide without granting changes to another tech's job.
async function teamJobRead(env) {
  const row=await one(env,"SELECT value FROM settings WHERE key='access_fields'");
  try { return !row || JSON.parse(row.value).team_job_read!==false; } catch {return false;}
}
export async function techCanReadJob(env,actor,jobId) {
  if(actor.type!=='user'||actor.role!=='tech')return false;
  return (await teamJobRead(env)) ? !!(await one(env,'SELECT 1 x FROM jobs WHERE id=?',jobId)) : techAssignedToJob(env,actor,jobId);
}
/** Edit history with access control. Office admins and agent keys (read scope) see any entity's history.
 *  Techs may only read the edit history of jobs they are assigned to; customer and invoice/estimate edit history
 *  (which can include before/after gate/access codes and money changes) is office-only. */
export async function entityHistoryFor(env, actor, entity, entity_id) {
  must(actor, 'read');
  if (isTechActor(actor)) {
    if (!Number.isInteger(entity_id) || entity_id <= 0) throw err('id must be a positive integer', 400);
    if (entity !== 'job') throw err('Edit history for this record is only available to the office', 403);
    if (!(await one(env, 'SELECT 1 x FROM jobs WHERE id=?', entity_id))) throw err('Job not found', 404);
    if (!(await techAssignedToJob(env, actor, entity_id))) throw err('Not your job', 403);
  }
  return redactWexNoteHistory(env, actor, await entityHistory(env, entity, entity_id));
}

export const all = async (env, sql, ...b) => (await env.DB.prepare(await resolvePlanSql(env, sql)).bind(...b).all()).results;
export const one = async (env, sql, ...b) => env.DB.prepare(await resolvePlanSql(env, sql)).bind(...b).first();

/** Per-job totals for lists: non-deleted visits and non-void invoices. Counts only — no money. */
export async function attachVisitInvoiceCounts(env, jobs) {
  if (!jobs || !jobs.length) return jobs || [];
  const ids = jobs.map(j => j.id).filter(id => id != null);
  if (!ids.length) return jobs;
  const vrows = await allIn(all, env, ids, (ph, chunk) => [`SELECT job_id, count(*) AS n FROM job_visits WHERE deleted_at IS NULL AND status<>'canceled' AND job_id IN (${ph}) GROUP BY job_id`, ...chunk]);
  const irows = await allIn(all, env, ids, (ph, chunk) => [`SELECT job_id, count(*) AS n FROM documents WHERE kind='invoice' AND status!='void' AND job_id IN (${ph}) GROUP BY job_id`, ...chunk]);
  const vmap = new Map(vrows.map(r => [r.job_id, r.n]));
  const imap = new Map(irows.map(r => [r.job_id, r.n]));
  for (const j of jobs) {
    j.visit_count = vmap.get(j.id) || 0;
    j.invoice_count = imap.get(j.id) || 0;
  }
  return jobs;
}

// ---------------- people & trucks ----------------
export async function me(env, actor) {
  const out = { ...actor, read_only: !!actor.readonly, demo_open: false, can_sign_in: !!(env.SESSION_SECRET) };
  return out;
}
/** People who appear on the schedule and in tech pickers: an active tech, or anyone marked "works in the field". */
export const FIELD_TECH_SQL = "active=1 AND (role='tech' OR on_schedule=1)";
export const fieldTechWhere = (alias = 'u') => `${alias}.active=1 AND (${alias}.role='tech' OR ${alias}.on_schedule=1)`;
const TECH_SELECT = `SELECT u.id,u.name,u.nickname,u.username,u.wex_id,u.email,u.phone,u.skills,u.color,u.on_schedule,u.role,u.truck_id,t.name truck, CASE WHEN u.photo_r2_key IS NOT NULL OR u.photo_data IS NOT NULL THEN 1 ELSE 0 END AS has_photo, u.photo_at`;
const TECH_ORDER_BY = 'CASE WHEN u.schedule_order IS NULL THEN 1 ELSE 0 END, u.schedule_order, u.name';
export async function listTechs(env, actor) {
  must(actor, 'read');
  try {
    return await all(env, `${TECH_SELECT.replace('u.truck_id,t.name', 'u.truck_id,u.schedule_order,t.name')} FROM users u LEFT JOIN trucks t ON t.id=u.truck_id WHERE ${fieldTechWhere('u')} ORDER BY ${TECH_ORDER_BY}`);
  } catch {
    return all(env, `${TECH_SELECT} FROM users u LEFT JOIN trucks t ON t.id=u.truck_id WHERE ${fieldTechWhere('u')} ORDER BY u.name`);
  }
}
/** Current schedule-board tech order (admin-set; null schedule_order = A-Z). Due Today is not a user and is not listed. */
export async function getScheduleTechOrder(env, actor) {
  const techs = await listTechs(env, actor);
  return { techs, customized: techs.some(t => t.schedule_order != null) };
}
/** Admin: set the shared schedule tech order. Body: {tech_ids:[...]} in the desired order (everyone sees this). */
export async function setScheduleTechOrder(env, actor, a = {}, ctx) {
  must(actor, 'admin');
  const current = await listTechs(env, actor);
  const allowed = new Set(current.map(t => t.id));
  const raw = Array.isArray(a.tech_ids) ? a.tech_ids : Array.isArray(a.ids) ? a.ids : [];
  const ids = raw.map(x => +x).filter(n => Number.isInteger(n) && n > 0);
  if (!ids.length) throw err('tech_ids must be a non-empty array of user ids', 400);
  if (new Set(ids).size !== ids.length) throw err('tech_ids must not contain duplicates', 400);
  const unknown = ids.filter(id => !allowed.has(id));
  if (unknown.length) throw err(`Unknown or off-schedule tech id: ${unknown[0]}`, 400);
  // Listed techs get 1..n; any on-schedule tech omitted from the list is cleared (sorts A-Z after the numbered ones).
  const listed = new Set(ids);
  await env.DB.prepare('UPDATE users SET schedule_order=NULL').run();
  for (let i = 0; i < ids.length; i++) {
    await env.DB.prepare('UPDATE users SET schedule_order=? WHERE id=?').bind(i + 1, ids[i]).run();
  }
  const omitted = current.filter(t => !listed.has(t.id)).map(t => t.id);
  await audit(env, actor, ctx, 'schedule_order.update', 'settings', null, { tech_ids: ids, omitted });
  return getScheduleTechOrder(env, actor);
}
/** Admin: clear every schedule_order so the board falls back to A-Z. */
export async function resetScheduleTechOrder(env, actor, a = {}, ctx) {
  must(actor, 'admin');
  await env.DB.prepare('UPDATE users SET schedule_order=NULL').run();
  await audit(env, actor, ctx, 'schedule_order.reset', 'settings', null, {});
  return getScheduleTechOrder(env, actor);
}
export async function listTrucks(env, actor) { must(actor, 'read'); return all(env, 'SELECT t.*, u.id tech_id, u.name tech FROM trucks t LEFT JOIN users u ON u.truck_id=t.id AND u.active=1 ORDER BY t.id'); }
export async function truckMap(env, actor) { must(actor, 'admin'); return truckPositions(env); }

// ---------------- customers ----------------
export async function listCustomers(env, actor, a = {}) {
  must(actor, 'read');
  if (actor.type === 'user' && actor.role === 'tech') throw err('Not allowed for your role', 403);
  const q = `%${(a.q || '').trim()}%`;
  // List address is the main/billing address, never a sub-location.
  const mainAddr = `(SELECT l.address FROM locations l WHERE l.customer_id=c.id ORDER BY l.is_main DESC, l.id LIMIT 1)`;
  const mainUnit = `(SELECT l.unit FROM locations l WHERE l.customer_id=c.id ORDER BY l.is_main DESC, l.id LIMIT 1)`;
  const mainCity = `(SELECT l.city FROM locations l WHERE l.customer_id=c.id ORDER BY l.is_main DESC, l.id LIMIT 1)`;
  return all(env, `SELECT c.*,
      coalesce(nullif(c.billing_address,''), ${mainAddr}) AS address,
      coalesce(c.billing_unit, ${mainUnit}) AS unit,
      coalesce(nullif(c.billing_city,''), ${mainCity}) AS list_city
    FROM customers c WHERE c.name LIKE ?1 OR c.phone LIKE ?1 OR c.email LIKE ?1
    OR coalesce(c.billing_address,'') LIKE ?1 OR coalesce(c.billing_unit,'') LIKE ?1
    OR c.id IN (SELECT customer_id FROM locations WHERE address LIKE ?1 OR coalesce(unit,'') LIKE ?1) ORDER BY c.name LIMIT 100`, q);
}
export async function getCustomer(env, actor, { id }) {
  must(actor, 'read');
  if (actor.type === 'user' && actor.role === 'tech') throw err('Customer-wide records are office only; open the assigned job for site details', 403);
  let c = await one(env, 'SELECT * FROM customers WHERE id=?', id);
  if (!c) throw err('Customer not found', 404);
  if (c.notes && String(c.notes).trim()) {
    const { promoteProfileNotes } = await import('./notes-hub.js');
    await promoteProfileNotes(env, actor, id);
    c = await one(env, 'SELECT * FROM customers WHERE id=?', id) || c;
  }
  const locations = decorateServiceLocations(c, await all(env, 'SELECT * FROM locations WHERE customer_id=? ORDER BY id', id));
  for (const l of locations) l.equipment = await all(env, 'SELECT * FROM equipment WHERE location_id=? ORDER BY id', l.id);
  return { ...c, locations,
    jobs: await attachVisitInvoiceCounts(env, (await all(env, `SELECT j.id,j.job_number,j.wex_id,j.created_at,j.type,j.status,j.job_status,j.label,j.summary,j.scheduled_start,j.scheduled_end,j.tech_id,j.approval,${LS.jobWorkDay('j')} AS work_date FROM jobs j WHERE j.customer_id=? ORDER BY ${LS.JOB_SORTS.work_desc}`, id)).map(decorate)),
    agreements: await withPlanNextVisits(env, await all(env, 'SELECT * FROM agreements WHERE customer_id=?', id)),
    documents: await customerDocuments(env, id) };
}
export async function createCustomer(env, actor, a, ctx) {
  must(actor, 'schedule');
  a = { ...a, name: reqStr(a.name, 'name'), phone: optStr(a.phone, 'phone'), email: optStr(a.email, 'email'), notes: optStr(a.notes, 'notes') };
  if (a.address != null && a.address !== '') a.address = reqStr(a.address, 'address');
  if (a.city != null && a.city !== '') a.city = reqStr(a.city, 'city');
  const createKey = String(a.idempotency_key || ctx?.idempotency_key || '').trim().slice(0, 200);
  if (createKey) {
    try {
      const hit = await one(env, 'SELECT customer_id FROM customer_create_keys WHERE idempotency_key=?', createKey);
      if (hit?.customer_id) return { ...(await getCustomer(env, actor, { id: hit.customer_id })), idempotent_replay: true };
    } catch (e) { if (!String(e?.message || e).includes('no such table')) throw e; }
  }
  const dup = await findDuplicates(env, actor, a);
  if (dup.has_strong_match && !(actor.type === 'user' && a.force_duplicate)) {
    const d = dup.duplicates.find(x => x.strong);
    throw err(`This looks like an existing customer: #${d.customer_id} ${d.name} (matched ${d.matched.join(' + ')}). Use that customer${d.open_jobs.length ? ` — open job(s): ${d.open_jobs.map(j => '#' + j.job_no).join(', ')}` : ''} instead of creating a duplicate.`, 409);
  }
  if (!(actor.type === 'user' && a.force_duplicate)) {   // same phone or email, or the same name + address written differently
    const like = await (await import('./dedupe.js')).findCustomerDuplicates(env, { name: a.name, phone: a.phone, email: a.email, address: a.address });
    if (like.length) throw err(`This looks like an existing customer: #${like[0].id} ${like[0].name} (${like[0].reasons.join(', ')}). Use that customer, or create a new one anyway (force_duplicate) if it really is a different customer.`, 409, { duplicates: like, needs_decision: true });
  }
  const { CUSTOMER_TYPES, PAYMENTS, PREF_CONTACT } = await import('./profile.js');
  for (const [key, choices] of [['customer_type', CUSTOMER_TYPES], ['preferred_payment', PAYMENTS], ['preferred_contact', PREF_CONTACT]]) {
    if (a[key] && !choices.includes(a[key])) throw err(key + ' must be one of ' + choices.join(', '));
  }
  const locations = [];
  if (a.address) locations.push(await prepareLocation(env, { ...a.location, address: a.address, unit: a.unit,
    city: a.city, state: a.state, zip: a.zip, lat: a.lat, lng: a.lng, geofence_radius_m: a.geofence_radius_m,
    is_main: 1, label: a.label || 'Main' }));
  const billing = locations[0]?.a;
  if (a.service_location) locations.push(await prepareLocation(env, { ...a.service_location, is_main: 0 }));
  const insert = env.DB.prepare(`INSERT INTO customers
    (name,phone,email,notes,billing_address,billing_unit,billing_city,billing_state,billing_zip,
     customer_type,customer_type_source,preferred_payment,preferred_contact,tags)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`).bind(...[a.name,a.phone,a.email,a.notes,
      billing?.address, billing?.unit, billing && (billing.city ?? 'Tucson'), billing && (billing.state ?? 'AZ'), billing?.zip,
      a.customer_type || 'residential', a.customer_type ? 'staff' : null, a.preferred_payment, a.preferred_contact,
      Array.isArray(a.tags) ? a.tags.join(',') : a.tags].map(v => v ?? null));
  // D1 batches are transactional. An automatically allocated INTEGER PRIMARY KEY
  // is the highest customer id throughout this batch, including after location inserts.
  const stamp = actorStamp(actor, ctx);
  const auditInsert = (action, entity, entityIdSql, detail) => env.DB.prepare(
    `INSERT INTO audit_log (actor_type,actor_name,agent_id,via,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?,${entityIdSql},?)`
  ).bind(stamp.actor_type, stamp.actor_name, stamp.agent_id ?? actor?.agent_id ?? null, stamp.via, action, entity, detail ? JSON.stringify(detail).slice(0, 8000) : null);
  const stmts = [insert, ...locations.map(l => locationInsert(env, l, true))];
  stmts.push(auditInsert('customer.create', 'customer', '(SELECT MAX(id) FROM customers)', { name: a.name }));
  if (createKey) {
    stmts.push(env.DB.prepare('INSERT INTO customer_create_keys (idempotency_key, customer_id) VALUES (?, (SELECT MAX(id) FROM customers))').bind(createKey));
  }
  let results;
  try { results = await env.DB.batch(stmts); }
  catch (e) {
    if (createKey && /unique|constraint/i.test(String(e?.message || e))) {
      const hit = await one(env, 'SELECT customer_id FROM customer_create_keys WHERE idempotency_key=?', createKey);
      if (hit?.customer_id) return { ...(await getCustomer(env, actor, { id: hit.customer_id })), idempotent_replay: true };
    }
    throw e;
  }
  const created = results[0];
  const r = created.results?.[0] || { id: created.meta?.last_row_id };
  if (!r?.id) throw err('Customer was not created', 500);
  for (const [i, l] of locations.entries()) {
    const locId = results[i + 1]?.results?.[0]?.id || results[i + 1]?.meta?.last_row_id;
    if (locId) await auditLocation(env, actor, ctx, l, r.id, locId);
  }
  const geo = { geocode_warning: locations.find(l => l.warn)?.warn };
  return { ...(await getCustomer(env, actor, { id: r.id })), ...(geo?.geocode_warning ? { geocode_warning: geo.geocode_warning } : {}) };
}
async function customerDocuments(env, customerId) {
  const rows = await all(env, 'SELECT id,kind,number,status,issue_date,due_date,created_at,customer_po FROM documents WHERE customer_id=? ORDER BY id DESC', customerId);
  const money = await documentMoneyByIds(env, rows.map(d => d.id));
  return rows.map(d => {
    const m = money.get(d.id) || {};
    return { ...d, total: m.total ?? 0, balance: m.balance ?? 0, paid: m.paid ?? 0 };
  });
}
export async function addLocation(env, actor, a, ctx) {
  must(actor, 'schedule');
  if (a.customer_id == null || a.customer_id === '') throw err('customer_id and address are required');
  const cid = +a.customer_id;
  if (!Number.isInteger(cid) || cid <= 0 || !(await one(env, 'SELECT id FROM customers WHERE id=?', cid))) throw err('Customer not found', 404);
  a.customer_id = cid;
  const l = await prepareLocation(env, a);
  if (l.isMain) await env.DB.prepare('UPDATE locations SET is_main=0 WHERE customer_id=?').bind(cid).run();
  const r = await locationInsert(env,l,false).first();
  await auditLocation(env,actor,ctx,l,cid,r.id);
  return l.warn ? { ...r, geocode_warning:l.warn } : r;
}
async function prepareLocation(env,a) {
  if (!a.address) throw err('customer_id and address are required');
  a.address = reqStr(a.address, 'address');
  // v34: Unit# is its own field. A unit typed into the street line ("…, Unit 2202") is moved into it when no Unit# was given.
  const split = splitUnit(a.address);
  const unit = a.unit !== undefined && a.unit !== null && String(a.unit).trim() !== '' ? cleanUnit(a.unit) : split.unit;
  a = { ...a, address: split.unit ? split.street : String(a.address).trim() };
  let lat = num(a.lat), lng = num(a.lng), warn = null;
  if (lat == null || lng == null) {   // no pin given: look the address up; on any failure keep going and warn
    const g = await geocode(env, a.address, a.city ?? 'Tucson', a.zip);
    if (g) { lat = g.lat; lng = g.lng; } else warn = 'Nothing was found for that address. Check the street, city, and ZIP, or drop a pin by hand.';
  }
  const radius = a.geofence_radius_m != null ? Math.max(30, Math.min(2000, +a.geofence_radius_m)) : null;
  const isMain = a.is_main ? 1 : 0;
  return { a: {...a,unit}, lat,lng,warn,radius,isMain };
}
function locationInsert(env,{a,lat,lng,radius,isMain},fresh) {
  const parent = fresh ? '(SELECT MAX(id) FROM customers)' : '?';
  return env.DB.prepare(`INSERT INTO locations (customer_id,label,address,unit,city,state,zip,lat,lng,gate_code,notes,access_code,access_notes,property_type,geofence_radius_m,is_main)
    VALUES (${parent},?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
    .bind(...(fresh ? [] : [a.customer_id]), a.label ?? null, a.address, a.unit ?? null, a.city ?? 'Tucson', a.state ?? 'AZ', a.zip ?? null, lat, lng, a.gate_code ?? null, a.notes ?? null, a.access_code ?? a.gate_code ?? null, a.access_notes ?? null, a.property_type ?? null, radius, isMain);
}
async function auditLocation(env,actor,ctx,{a,lat,lng,warn,isMain},customer_id,id) {
  await audit(env,actor,ctx,'location.create','location',id,{customer_id,address:a.address,lat,lng,geocoded:!warn && num(a.lat)==null,is_main:isMain});
}

/** Mark one location as the customer's main address (clears the flag on the others). */
export async function markMainLocation(env, customerId, locationId) {
  await env.DB.prepare('UPDATE locations SET is_main=0 WHERE customer_id=?').bind(customerId).run();
  await env.DB.prepare('UPDATE locations SET is_main=1 WHERE id=? AND customer_id=?').bind(locationId, customerId).run();
}

/** The main location for a customer, creating one from the billing address if needed. Does not change billing. */
export async function ensureMainLocation(env, actor, customerId, ctx) {
  const c = await one(env, 'SELECT * FROM customers WHERE id=?', customerId);
  if (!c) throw err('Customer not found', 404);
  const locs = await all(env, 'SELECT * FROM locations WHERE customer_id=? ORDER BY id', customerId);
  let main = pickMainLocation(c, locs);
  if (main) {
    if (!Number(main.is_main)) await markMainLocation(env, customerId, main.id);
    return await one(env, 'SELECT * FROM locations WHERE id=?', main.id);
  }
  if (!hasBillingAddress(c)) return null;
  const src = locationFromBilling(c);
  return addLocation(env, actor, { customer_id: customerId, ...src, is_main: 1 }, ctx);
}

/** Keep the is_main location's street/unit/city/zip in lockstep with billing. Does not create a location if billing is empty. */
export async function syncMainLocationFromBilling(env, actor, customerId, ctx) {
  const c = await one(env, 'SELECT * FROM customers WHERE id=?', customerId);
  if (!c || !hasBillingAddress(c)) return null;
  const locs = await all(env, 'SELECT * FROM locations WHERE customer_id=? ORDER BY id', customerId);
  let main = pickMainLocation(c, locs);
  const b = billingFields(c);
  if (!main) return addLocation(env, actor, { customer_id: customerId, ...locationFromBilling(c) }, ctx);
  await markMainLocation(env, customerId, main.id);
  const cur = await one(env, 'SELECT * FROM locations WHERE id=?', main.id);
  const same = cur.address === (b.address || '') && (cur.unit || '') === (b.unit || '') && (cur.city || '') === (b.city || cur.city || '') && (cur.zip || '') === (b.zip || cur.zip || '');
  if (same) return cur;
  const f = ['address', 'unit', 'city', 'state', 'zip'];
  const vals = [b.address, b.unit, b.city || cur.city || 'Tucson', b.state || cur.state || 'AZ', b.zip];
  await env.DB.prepare(`UPDATE locations SET ${f.map(k => k + '=?').join(',')} WHERE id=?`).bind(...vals, main.id).run();
  const g = await geocode(env, b.address, b.city || cur.city, b.zip || cur.zip);
  if (g) await env.DB.prepare('UPDATE locations SET lat=?, lng=? WHERE id=?').bind(g.lat, g.lng, main.id).run();
  await audit(env, actor, ctx, 'location.update', 'location', main.id, { synced_from: 'billing', address: b.address, unit: b.unit });
  return one(env, 'SELECT * FROM locations WHERE id=?', main.id);
}

/** Copy the main location into the customer's billing_* columns (they are one and the same). */
export async function syncBillingFromMainLocation(env, actor, location, ctx) {
  if (!location) return;
  const b = billingFromLocation(location);
  await env.DB.prepare('UPDATE customers SET billing_address=?, billing_unit=?, billing_city=?, billing_state=?, billing_zip=? WHERE id=?')
    .bind(b.billing_address, b.billing_unit, b.billing_city, b.billing_state, b.billing_zip, location.customer_id).run();
  await audit(env, actor, ctx, 'customer.update', 'customer', location.customer_id, { synced_from: 'main_location', ...b });
}
export async function addEquipment(env, actor, a, ctx) {
  must(actor, 'schedule');
  let loc = null;
  if (a.location_id) loc = await one(env, 'SELECT id,customer_id FROM locations WHERE id=?', a.location_id);
  else if (a.customer_id) {
    const ls = await all(env, 'SELECT id,customer_id FROM locations WHERE customer_id=? ORDER BY id', a.customer_id);
    if (ls.length === 1) loc = ls[0]; else throw err(ls.length ? 'This customer has several locations; pass location_id' : 'This customer has no service location yet; add one first', 400);
  }
  if (!loc) throw err('location_id (or a customer with one location) is required', a.location_id ? 404 : 400);
  const type = normEquipType(a.equip_type ?? a.type ?? a.unit_type);
  if (!type && !a.unit_type) throw err('type is required (ac, furnace, heat_pump, mini_split, package, other)');
  const brand = a.brand ?? a.make ?? null;
  const r = await env.DB.prepare('INSERT INTO equipment (location_id,customer_id,unit_type,equip_type,brand,model,serial,install_date,notes,warranty_end,filter_size,refrigerant,tonnage,label,data_tag_notes,wex_id,source,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *')
    .bind(loc.id, loc.customer_id, unitTypeFor(type, a.unit_type ?? a.type), type || 'other', brand, a.model ?? null, a.serial ?? null, a.install_date ? (normDate(a.install_date) || a.install_date) : null, a.notes ?? null, a.warranty_end ?? null, a.filter_size ?? null, a.refrigerant ?? null, num(a.tonnage),
      a.label ?? null, a.data_tag_notes ?? null, a.wex_id ? String(a.wex_id) : null, actor.type === 'agent' ? 'agent' : 'ui', new Date().toISOString().replace(/\.\d+Z$/, 'Z')).first();
  await audit(env, actor, ctx, 'equipment.create', 'equipment', r.id, a);
  return r;
}
/** Address lookup is in geocode.js (Nominatim + Census, D1 cache). GEOCODER_URL overrides for tests. */
/* num() lives in validate.js (rejects NaN / Infinity / non-numbers) and is re-exported above. */

// ---------------- jobs ----------------
export const JOB_SELECT = `SELECT j.*, ${LS.jobWorkDay('j')} AS work_date, c.name customer, c.phone customer_phone, c.customer_type, c.customer_type_source, l.address, l.unit, l.city, l.lat, l.lng, l.geofence_radius_m location_radius_m, l.gate_code, l.access_code loc_access_code, l.access_notes loc_access_notes, l.property_type, l.label location_label, c.do_not_service, c.alert_note customer_alert, (SELECT 1 FROM agreements ag WHERE ag.customer_id=j.customer_id AND ${currentPlanSql('ag')} LIMIT 1) customer_plan,
  u.name tech, u.nickname tech_nickname, CASE WHEN u.photo_r2_key IS NOT NULL OR u.photo_data IS NOT NULL THEN 1 ELSE 0 END AS tech_has_photo, u.photo_at AS tech_photo_at, t.name truck FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN locations l ON l.id=j.location_id
  LEFT JOIN users u ON u.id=j.tech_id LEFT JOIN trucks t ON t.id=j.truck_id`;

// The Jobs table needs basic display fields only. Full details (including notes,
// visits, contacts and access information) still load when a job is opened.
const JOB_COMPACT_SELECT = `SELECT j.id,j.job_number,j.wex_id,j.type,j.label,j.summary,j.status,j.job_status,j.scheduled_start,j.scheduled_end,j.created_at,j.tech_id,j.priority,j.confirmed,
  ${LS.jobWorkDay('j')} AS work_date,c.name customer,u.name tech,u.nickname tech_nickname
  FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN locations l ON l.id=j.location_id LEFT JOIN users u ON u.id=j.tech_id LEFT JOIN trucks t ON t.id=j.truck_id`;

export async function getWorkflow(env) {
  const r = await one(env, "SELECT value FROM settings WHERE key='workflow'");
  return { next_job_en_route: true, prompt_invoice_dictation: true, show_purchase_order: false, card_surcharge_pct: 5, lower_price_pct: 5, ...(r ? JSON.parse(r.value) : {}) };
}
/** Proposal list/life statuses: Draft, Presented, Signed, Finished (declined/void are muted). */
export function proposalLife(d) {
  const st = d.status;
  const conv = d.converted_to || [];
  const live = conv.filter(x => x.status && x.status !== 'void');
  const paid = conv.some(x => x.status === 'paid');
  if (st === 'declined') return { key: 'declined', label: 'Declined', muted: true };
  if (st === 'void') return { key: 'void', label: 'Void', muted: true };
  if (live.length || paid) return { key: 'finished', label: 'Finished', muted: false };
  if (st === 'accepted') return { key: 'signed', label: 'Signed', muted: false };
  if (st === 'sent') return { key: 'presented', label: 'Presented', muted: false };
  if (st === 'final') return { key: 'draft', label: 'Ready to send', muted: false };  // finalized, not yet presented
  return { key: 'draft', label: 'Draft', muted: false };
}
export const docStatusLabel = d => d.kind === 'invoice'
  ? ({ draft: 'Open-Draft Unpaid', pending_approval: 'Pending office approval', final: 'Final Unpaid', sent: 'Sent Unpaid', partial: 'Partially Paid', paid: 'Paid', void: 'Void' }[d.status] || d.status)
  : proposalLife(d).label;
/** Job progress bar: Appointment > Proposal > Purchase Order (hidden, unused) > Invoice > Payment. */
const usd = n => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "Mon 12/2 9:00am" from an Arizona-local YYYY-MM-DDTHH:MM timestamp. */
export function fmtAppt(t) {
  if (!t) return '';
  const [y, mo, d] = t.slice(0, 10).split('-').map(Number);
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(y, mo - 1, d, 12)).getUTCDay()];
  let h = +t.slice(11, 13); const min = t.slice(14, 16); const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return `${dow} ${mo}/${d} ${h}:${min}${ap}`;
}
const PROP_DETAIL = { draft: 'Draft', pending_approval: 'Draft', final: 'Sent', sent: 'Sent', accepted: 'Accepted', declined: 'Declined' };
const INV_DETAIL = { draft: 'Draft', pending_approval: 'Draft', final: 'Final unpaid', sent: 'Final unpaid', paid: 'Paid' };
/** Derived job stages (not advanced by hand): Appointment > Proposal (optional) > Invoice > Payment. */
export function progress(j, docs, showPO) {
  const live = d => d.status !== 'void';
  const prop = docs.filter(d => d.kind === 'estimate' && live(d));
  const inv = docs.filter(d => d.kind === 'invoice' && live(d));
  const rankP = d => d.status === 'accepted' ? 4 : d.status === 'declined' ? 1 : (d.status === 'sent' || d.status === 'final') ? 3 : 2;
  const rankI = d => d.status === 'paid' ? 3 : (d.status === 'sent' || d.status === 'final' || d.status === 'partial') ? 2 : 1;
  const bestProp = [...prop].sort((a, b) => rankP(b) - rankP(a) || b.id - a.id)[0];
  const bestInv = [...inv].sort((a, b) => rankI(b) - rankI(a) || b.id - a.id)[0];
  const billed = inv.filter(d => ['final', 'sent', 'partial', 'paid'].includes(d.status));
  let owed = 0, paidAmt = 0;
  for (const d of billed) {
    const tot = d.totals?.total ?? 0, pd = d.totals?.paid ?? 0;
    paidAmt += pd; owed += Math.max(0, tot - pd);
  }
  owed = Math.round(owed * 100) / 100; paidAmt = Math.round(paidAmt * 100) / 100;
  const payDetail = !billed.length ? 'None' : (owed <= 0.004 ? `Paid ${usd(paidAmt || billed.reduce((sum, d) => sum + (d.totals?.total || 0), 0))}` : `${usd(owed)} owed`);
  const payDoc = billed.find(d => (d.totals?.total ?? 0) - (d.totals?.paid ?? 0) > 0.004) || billed[billed.length - 1] || bestInv;
  const booked = !!(j.scheduled_start && j.tech_id);
  const apptDone = j.status === 'complete' || j.status === 'canceled';
  const apptDetail = j.status === 'canceled' ? 'Canceled'
    : j.status === 'complete' ? 'Complete'
    : (j.status === 'en_route' || j.status === 'at_job') ? 'In progress'
    : booked ? `Scheduled ${fmtAppt(j.scheduled_start)}`
    : j.scheduled_start ? `Scheduled ${fmtAppt(j.scheduled_start)} (no tech)`
    : 'Not scheduled';
  const propAccepted = bestProp?.status === 'accepted';
  const propOpen = !!bestProp && !propAccepted && bestProp.status !== 'declined';   // draft or sent, and appointment must also be done before this is current
  const invFinalized = !!(bestInv && ['final', 'sent', 'partial', 'paid'].includes(bestInv.status));
  const payDone = billed.length > 0 && owed <= 0.004;
  const items = [
    { key: 'appointment', label: 'Appointment', detail: apptDetail, state: apptDone ? 'done' : 'todo', document_id: null },
    { key: 'proposal', label: 'Proposal', detail: bestProp ? (PROP_DETAIL[bestProp.status] || 'Draft') : 'None', state: propAccepted ? 'done' : (bestProp ? 'todo' : 'skipped'), document_id: bestProp?.id ?? null },
    { key: 'purchase_order', label: 'Purchase Order', hidden: !showPO, state: 'todo', detail: 'None' },
    { key: 'invoice', label: 'Invoice', detail: bestInv ? (INV_DETAIL[bestInv.status] || 'Draft') : 'None', state: invFinalized ? 'done' : 'todo', document_id: bestInv?.id ?? null },
    { key: 'payment', label: 'Payment', detail: payDetail, state: payDone ? 'done' : 'todo', document_id: payDoc?.id ?? null, owed, paid: paidAmt,
      fill_pct: (() => { const tot = billed.reduce((sum, d) => sum + (d.totals?.total || 0), 0); return payDone ? 100 : (tot > 0 ? Math.max(0, Math.min(99, Math.floor(paidAmt / tot * 100))) : 0); })() },
  ];
  // One current stage, derived in order. Proposal is optional (dimmed None) when there is no estimate.
  const current = !apptDone ? 'appointment'
    : propOpen ? 'proposal'
    : !invFinalized ? 'invoice'
    : !payDone ? 'payment'
    : null;
  if (current) items.find(p => p.key === current).state = 'current';
  return items;
}
export async function findDuplicates(env, actor, a = {}) {
  must(actor, 'read');
  const name = String(a.name || '').trim().toLowerCase(), addr = normAddr(a.address), ph = digits(a.phone);
  const cands = await all(env, `SELECT c.id,c.name,c.phone,(SELECT group_concat(address,' | ') FROM locations WHERE customer_id=c.id) addresses FROM customers c`);
  const locs = await all(env, 'SELECT customer_id,address FROM locations');
  const out = [];
  for (const c of cands) {
    const m = [];
    if (name && c.name.toLowerCase().replace(/^demo – /, '') === name.replace(/^demo – /, '')) m.push('name');
    if (ph && digits(c.phone) === ph) m.push('phone');
    if (addr && locs.some(l => l.customer_id === c.id && normAddr(l.address) === addr)) m.push('address');
    if (m.length) out.push({ customer_id: c.id, name: c.name, phone: c.phone, addresses: c.addresses, matched: m, strong: m.length >= 2 });
  }
  for (const d of out) d.open_jobs = await all(env, `SELECT j.id,j.job_number job_no,j.summary,j.status,j.scheduled_start FROM jobs j WHERE customer_id=? AND job_status='opened' AND status NOT IN ('complete','canceled') ORDER BY ${LS.JOB_SORTS.work_desc}`, d.customer_id);
  return { duplicates: out, has_strong_match: out.some(d => d.strong), rule: 'Match on customer name + address + phone; 2 or more matching fields counts as the same customer.' };
}

export const CONTACT_ROLES = ['customer', 'spouse', 'tenant', 'property_manager', 'on_site', 'billing', 'other'];
/** Adds job.contacts (role + phone, job-specific plus the customer's standing contacts) to rows, for schedule cards and mobile. */
export async function attachContacts(env, jobs) {
  if (!jobs.length) return jobs;
  const jobIds = jobs.map(j => j.id), custIds = [...new Set(jobs.map(j => j.customer_id))];
  // Two separate chunked queries: a single query with both IN lists would hit D1's 100-bind cap once job+customer counts grow.
  const byJob = await allIn(all, env, jobIds, (ph, chunk) => [`SELECT * FROM contacts WHERE job_id IN (${ph})`, ...chunk]);
  const byCust = await allIn(all, env, custIds, (ph, chunk) => [`SELECT * FROM contacts WHERE job_id IS NULL AND customer_id IN (${ph})`, ...chunk]);
  const rows = [...byJob, ...byCust].sort((a, b) => a.id - b.id);
  const noteRows = await allIn(all, env, [...new Set(jobIds)], (ph, chunk) => [
    "SELECT id, job_id, body, created_at FROM notes WHERE job_id IN (" + ph + ") AND deleted_at IS NULL AND (body LIKE '%tenant%' OR body LIKE '%renter%' OR body LIKE '%resident%') ORDER BY created_at DESC, id DESC", ...chunk]);
  noteRows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')) || b.id - a.id);
  let profileReady = true;
  try { await env.DB.prepare('SELECT maintenance_contact_phone FROM customers LIMIT 0').first(); }
  catch (e) { if (/no such column/i.test(String(e?.message || e))) profileReady = false; else throw e; }
  const profileByCustomer = new Map();
  if (profileReady) {
    const profiles = await allIn(all, env, custIds, (ph, chunk) => [
      'SELECT c.id, c.main_contact_name, c.main_contact_role, c.maintenance_contact_name, c.maintenance_contact_phone, m.name AS manager_name, m.phone AS manager_phone FROM customers c LEFT JOIN customers m ON m.id=c.managed_by WHERE c.id IN (' + ph + ')', ...chunk]);
    for (const x of profiles) profileByCustomer.set(x.id, x);
  } else {
    const profiles = await allIn(all, env, custIds, (ph, chunk) => [
      'SELECT c.id, m.name AS manager_name, m.phone AS manager_phone FROM customers c LEFT JOIN customers m ON m.id=c.managed_by WHERE c.id IN (' + ph + ')', ...chunk]);
    for (const x of profiles) profileByCustomer.set(x.id, x);
  }
  const notesByJob = new Map();
  for (const n of noteRows) { if (!notesByJob.has(n.job_id)) notesByJob.set(n.job_id, []); notesByJob.get(n.job_id).push(n); }
  const jt = await allIn(all, env, jobIds, (ph, chunk) => [`SELECT jt.job_id, jt.is_primary, jt.actual_start, jt.actual_end, u.id, u.name, u.nickname, CASE WHEN u.photo_r2_key IS NOT NULL OR u.photo_data IS NOT NULL THEN 1 ELSE 0 END has_photo, u.photo_at
    FROM job_techs jt JOIN users u ON u.id=jt.user_id WHERE jt.job_id IN (${ph}) ORDER BY jt.is_primary DESC, u.name`, ...chunk]);
  for (const j of jobs) {
    const jrows = jt.filter(x => x.job_id === j.id);
    j.techs = jrows.map(x => ({ id: x.id, name: x.name, nickname: x.nickname, primary: x.id === j.tech_id, has_photo: x.has_photo, photo_at: x.photo_at, actual_start: x.actual_start || null, actual_end: x.actual_end || null }));
    if (j.tech_id && !j.techs.some(x => x.id === j.tech_id)) j.techs.unshift({ id: j.tech_id, name: j.tech, nickname: j.tech_nickname, primary: true, has_photo: j.tech_has_photo, photo_at: j.tech_photo_at });
    j.techs.sort((x, y) => (y.primary ? 1 : 0) - (x.primary ? 1 : 0));
    j.contacts = [{ role: 'customer', name: j.customer, phone: j.customer_phone, primary: true },
      ...rows.filter(c => c.job_id === j.id || (c.job_id === null && c.customer_id === j.customer_id && (c.location_id == null || c.location_id === j.location_id)))
        .map(c => ({ id: c.id, job_id: c.job_id, location_id: c.location_id, role: c.role, role_label: c.role_label, name: c.name, phone: c.phone, email: c.email, notes: c.notes, extra_phones: c.extra_phones }))];
    j.profile_contacts = profileByCustomer.get(j.customer_id) || {};
    j.note_tenant_phone = tenantPhoneFromNotes([...(notesByJob.get(j.id) || []), ...(j.notes ? [{ body: j.notes }] : [])]);
    j.access = { code: j.access_code || j.loc_access_code || j.gate_code || null, gate_code: j.gate_code || null, location_code: j.loc_access_code || null, notes: j.access_notes || j.loc_access_notes || null,
      source: j.access_code ? 'job' : (j.loc_access_code || j.gate_code) ? 'location' : null, property_type: j.property_type || null };
  }
  return jobs;
}

async function applyTechFieldVisibility(env,actor,jobs) {
  if(!isTechActor(actor))return jobs;
  const r=await one(env,"SELECT value FROM settings WHERE key='access_fields'");
  if(!r)return jobs;
  let fields;try{fields=JSON.parse(r.value).fields;}catch{fields=[];}
  if(!Array.isArray(fields))return jobs;
  for(const j of jobs){
    const assigned=j.tech_id===actor.id||(j.techs||[]).some(t=>t.id===actor.id)||(j.visits||[]).some(v=>(v.techs||[]).some(t=>t.id===actor.id));
    const allowed=k=>fields.some(f=>f.key===k&&(f.visibility==='team'||(f.visibility==='assigned'&&assigned)));
    if(!allowed('gate_code')){j.gate_code=null;if(j.access)j.access.gate_code=null;}
    if(!allowed('access_code')){j.access_code=null;j.loc_access_code=null;if(j.access)j.access.location_code=null;}
    if(!allowed('access_notes')){j.access_notes=null;j.loc_access_notes=null;if(j.access)j.access.notes=null;}
    if(j.access)j.access.code=j.access_code||j.loc_access_code||j.gate_code||null;
    if(!allowed('tenant_phone')){
      j.tenant_phone=null;j.note_tenant_phone=null;
      if(j.tenant_contact){j.tenant_contact={...j.tenant_contact,phone:null,extra_phones:null};}
      if(Array.isArray(j.contacts))j.contacts=j.contacts.map(c=>c.role==='tenant'?{...c,phone:null,extra_phones:null}:c);
      // Also cover customer profile's structured role-specific fields (not free-form notes).
      if(j.profile_contacts&&typeof j.profile_contacts==='object'){
        const p=j.profile_contacts;
        j.profile_contacts=Object.fromEntries(Object.entries(p).map(([k,v])=>/tenant|resident/i.test(k)?
          [k,Array.isArray(v)?v.map(x=>typeof x==='object'&&x?{...x,phone:null,extra_phones:null}:null):typeof v==='object'&&v?{...v,phone:null,extra_phones:null}:null]:[k,v]));
      }
    }
  }
  return jobs;
}
async function withVisits(env, jobs) { await ensureLegacyVisits(env, jobs); return attachVisits(env, jobs); }
/** Keep completed jobs whose non-void invoices (if any) total $0. Adds invoice_count / invoice_total / unbilled_reason for the list. */
async function onlyUnbilled(env, rows, limit) {
  if (!rows.length) return rows;
  const wf = await getSettings(env).catch(() => ({}));
  const out = [];
  for (let i = 0; i < rows.length && out.length < limit; i += 80) {
    const chunk = rows.slice(i, i + 80), ids = chunk.map(r => r.id);
    const docs = await all(env, `SELECT d.id, d.job_id, d.status, d.pay_method, d.tax_rate,d.tax_exempt,d.card_surcharge_pct_snapshot, d.discount_type, d.discount_value, ${SQL_SUB_C('d.id')} sub_c, ${SQL_TAXABLE_C('d.id')} taxable_c
      FROM documents d WHERE d.kind='invoice' AND d.status != 'void' AND d.job_id IN (${ids.map(() => '?').join(',')})`, ...ids);
    const by = {};
    for (const d of docs) (by[d.job_id] ||= []).push(totalsFromCents(d, d, wf.card_surcharge_pct, 0).total);
    for (const r of chunk) {
      const totals = by[r.id] || [];
      if (totals.some(t => t > 0)) continue;
      out.push({ ...r, invoice_count: totals.length, invoice_total: 0, unbilled_reason: totals.length ? 'zero_invoice' : 'no_invoice' });
      if (out.length >= limit) break;
    }
  }
  return out;
}
export async function listJobs(env, actor, a = {}) {
  must(actor, 'read');
  const w = [], b = [];
  const from = a.date || a.from, to = a.date || a.to;
  // Date filters match the job window OR any active visit in range (multi-visit jobs).
  if (from || to) {
    const lo = from || '0000-00-00', hi = to || '9999-12-31';
    w.push('(substr(j.scheduled_start,1,10) BETWEEN ? AND ? OR j.id IN (SELECT job_id FROM job_visits WHERE deleted_at IS NULL AND sched_date BETWEEN ? AND ?))'); b.push(lo, hi, lo, hi);
  }
  if (a.status) { w.push('j.status = ?'); b.push(a.status); }
  addJobFilters(w,b,a);
  if (a.label) { w.push('upper(' + LS.JOB_LABEL_SQL + ') = ?'); b.push(String(a.label).trim().toUpperCase()); }
  if (a.customer_id) { w.push('j.customer_id = ?'); b.push(+a.customer_id); }
  if (a.approval) { w.push('j.approval = ?'); b.push(a.approval); }
  if (a.open === '1' || a.open === 1 || a.open === true) w.push("j.job_status='opened' AND j.status NOT IN ('complete','canceled')");
  if (a.closed === '1') w.push("(j.job_status='closed' OR j.status IN ('complete','canceled'))");
  // v31: completed jobs that were never billed (no invoice, or only $0 / void invoices). Office only (money).
  const unbilled = a.uninvoiced === '1' || a.uninvoiced === 1 || a.uninvoiced === true;
  if (unbilled) {
    if (actor.type === 'user' && actor.role === 'tech') throw err('Not allowed for your role', 403);
    w.push("j.status = 'complete'");
  }
  if (a.q) { const raw = String(a.q).trim(); const q = `%${raw}%`; const digits = raw.replace(/\D/g, ''); w.push('(c.name LIKE ? OR j.summary LIKE ? OR l.address LIKE ? OR l.unit LIKE ? OR j.job_number LIKE ? OR (? != "" AND j.job_number = ?))'); b.push(q, q, q, q, q, raw.toUpperCase(), raw.toUpperCase().startsWith('J-') ? raw.toUpperCase() : ('J-' + digits)); }
  if (actor.type === 'user' && actor.role === 'tech' && !(await teamJobRead(env))) { w.push(`(j.tech_id = ? OR j.id IN (SELECT job_id FROM job_techs WHERE user_id = ?) OR ${VISIT_TECH_SQL})`); b.push(actor.id, actor.id, actor.id); }
  const facetDeps={all,allIn,getSettings,totalsFromCents,SQL_SUB_C,SQL_TAXABLE_C,JOB_LABEL_SQL:LS.JOB_LABEL_SQL,teamJobRead};
  if(a.facets_only==='1'||a.facets_only===true)return {facets:await jobFacetCounts(env,actor,a,facetDeps)};
  if (LS.hasListOptions(a)) {
    const compact=a.compact==='1'||a.compact===true;
    const select=compact?JOB_COMPACT_SELECT:JOB_SELECT;
    const range = LS.dateRange(a);
    if (range.active) {
      if (a.date_field === 'created' || a.date_field === 'work') {
        const c = LS.dayConditions(a.date_field === 'work' ? LS.jobWorkDay('j') : LS.sqlDay('j.created_at'), range); w.push(c.sql); b.push(...c.binds);
      } else {
        const c = LS.dayConditions(LS.sqlDay('j.scheduled_start'), range);
        const v = LS.dayConditions(LS.sqlDay('jv.sched_date'), range);
        w.push('((' + c.sql + ') OR j.id IN (SELECT jv.job_id FROM job_visits jv WHERE jv.deleted_at IS NULL AND ' + v.sql + '))');
        b.push(...c.binds, ...v.binds);
      }
    }
    const order = LS.own(LS.JOB_SORTS, a.sort) ? LS.JOB_SORTS[a.sort] : (from || to || a.tech_id ? 'j.scheduled_start, j.id' : LS.JOB_SORTS.work_desc);
    const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
    if (LS.isPaged(a)) {
      let rows, total, pg;
      if (unbilled) {
        const candidates = (await all(env, `${select} ${where} ORDER BY ${order}`, ...b)).map(decorate);
        const filtered = await onlyUnbilled(env, candidates, Infinity);
        total = filtered.length; pg = LS.clampPage(a, total);
        rows = filtered.slice(pg.offset, pg.offset + pg.limit);
      } else {
        total = Number((await one(env, `SELECT count(*) n FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN locations l ON l.id=j.location_id ${where}`, ...b))?.n || 0);
        pg = LS.clampPage(a, total);
        rows = (await all(env, `${select} ${where} ORDER BY ${order} LIMIT ${pg.limit} OFFSET ${pg.offset}`, ...b)).map(decorate);
      }
      const envl = LS.envelope(compact?rows:await applyTechFieldVisibility(env,actor,await withVisits(env, await attachContacts(env, rows))), total, pg, range);
      if (a.facets === '1' || a.facets === 1 || a.facets === true) envl.facets = await jobFacetCounts(env, actor, a, facetDeps);
      return envl;
    }
    let rows = (await all(env, `${JOB_SELECT} ${where} ORDER BY ${order} LIMIT ${unbilled ? 5000 : Math.min(Math.max(+a.limit || 500, 1), 1000)} OFFSET ${Math.max(+a.offset || 0, 0)}`, ...b)).map(decorate);
    if (unbilled) rows = await onlyUnbilled(env, rows, Math.min(Math.max(+a.limit || 500, 1), 1000));
    return applyTechFieldVisibility(env,actor,await withVisits(env, await attachContacts(env, rows)));
  }
  let rows = (await all(env, `${JOB_SELECT} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ${from || to || a.tech_id ? 'j.scheduled_start, j.id' : LS.JOB_SORTS.work_desc} LIMIT ${unbilled ? 5000 : Math.min(Math.max(+a.limit || 500, 1), 1000)} OFFSET ${Math.max(+a.offset || 0, 0)}`, ...b)).map(decorate);
  if (unbilled) rows = await onlyUnbilled(env, rows, Math.min(Math.max(+a.limit || 500, 1), 1000));
  return applyTechFieldVisibility(env,actor,await withVisits(env, await attachContacts(env, rows)));
}
export async function getJob(env, actor, { id }) {
  must(actor, 'read');
  const j = await one(env, `${JOB_SELECT} WHERE j.id=?`, id);
  if (!j) throw err('Job not found', 404);
  const covering = isTechActor(actor) && !(await techAssignedToJob(env,actor,id));
  if (covering && !(await techCanReadJob(env,actor,id))) throw err('Not your job',403);
  decorate(j);
  await attachContacts(env, [j]);
  await ensureLegacyVisits(env, [j]);
  await attachVisits(env, [j], { withDeleted: true });
  j.visit_count = j.visits.filter(v => !v.deleted_at && v.status !== 'canceled').length;
  j.callback_count = j.callback_count ?? j.visits.filter(v => !v.deleted_at && v.visit_type === 'callback').length;
  j.events = await all(env, `SELECT e.*, u.name user FROM job_events e LEFT JOIN users u ON u.id=e.user_id WHERE job_id=? ORDER BY at, e.id`, id);
  j.equipment = j.location_id ? await all(env, 'SELECT * FROM equipment WHERE location_id=?', j.location_id) : [];
  const wf = await getWorkflow(env);
  j.documents = await all(env, `SELECT d.id,d.kind,d.number,d.wex_number,d.status,d.due_date,d.visit_id,d.pay_method,d.tax_rate,d.tax_exempt,d.card_surcharge_pct_snapshot,d.discount_type,d.discount_value,
      ${SQL_SUB_C('d.id')} sub_c, ${SQL_TAXABLE_C('d.id')} taxable_c,
      coalesce((SELECT sum(amount - coalesce(refunded_amount,0)) FROM payments WHERE document_id=d.id),0) paid
    FROM documents d WHERE d.job_id=? ORDER BY d.id`, id);
  j.documents.forEach(d => {
    d.display_status = docStatusLabel(d);
    d.totals = totalsFromCents(d, d, wf.card_surcharge_pct, d.paid);
    d.overdue = isOverdue(d, azToday(), d.totals.balance);
    d.days_overdue = d.overdue ? daysOverdue(d, azToday()) : 0;
    delete d.sub_c; delete d.taxable_c;
  });
  j.billed = j.documents.some(documentIsBilledInvoice);
  { // v40.5 job money summary (customer-facing numbers only; no cost or markup)
    const r2 = n => Math.round(n * 100) / 100, live = j.documents.filter(d => d.status !== 'void' && d.status !== 'draft' || d.status === 'draft');
    const inv = live.filter(d => d.kind === 'invoice' && d.status !== 'void'), est = live.filter(d => d.kind === 'estimate' && !['void', 'declined'].includes(d.status));
    const billedInv = inv.filter(d => d.status !== 'draft');
    j.money_summary = { proposed: r2(est.reduce((s, d) => s + (+d.totals?.total || 0), 0)), invoiced: r2(billedInv.reduce((s, d) => s + (+d.totals?.total || 0), 0)),
      draft_invoices: r2(inv.filter(d => d.status === 'draft').reduce((s, d) => s + (+d.totals?.total || 0), 0)),
      paid: r2(inv.reduce((s, d) => s + (+d.totals?.paid || 0), 0)), balance: r2(billedInv.reduce((s, d) => s + Math.max(0, +d.totals?.balance || 0), 0)), invoices: billedInv.length };
  }
  j.can_return_to_queue = !j.billed && !!j.scheduled_start && j.status !== 'canceled';
  // Customer-facing roll-up across the job and its visits (cost/markup stay internal and are not included).
  const sumDocs = ds => Math.round(ds.filter(d => d.kind === 'invoice' && d.status !== 'void').reduce((s, d) => s + (+d.totals?.total || 0), 0) * 100) / 100;
  for (const v of j.visits) { const ds = j.documents.filter(d => d.visit_id === v.id); v.invoices = ds.map(d => d.id); v.charges_total = sumDocs(ds); }
  j.invoice_count = j.documents.filter(d => d.kind === 'invoice' && d.status !== 'void').length;
  j.visit_rollup = { visit_count: j.visit_count, invoice_count: j.invoice_count, visits_complete: j.visits.filter(v => !v.deleted_at && v.status === 'complete').length,
    callback_count: j.callback_count || j.visits.filter(v => !v.deleted_at && v.visit_type === 'callback').length,
    total_actual_min: j.total_actual_min, in_progress_min: j.in_progress_min,
    job_level_charges: sumDocs(j.documents.filter(d => !d.visit_id)), visit_charges: sumDocs(j.documents.filter(d => d.visit_id)), charges_total: sumDocs(j.documents) };
  j.history = await redactWexNoteHistory(env, actor, await entityHistory(env, 'job', id));
  j.suggestions = await all(env, 'SELECT * FROM job_suggestions WHERE job_id=? AND resolved IS NULL', id);
  j.notes_list = await all(env, 'SELECT * FROM notes n WHERE n.job_id=? AND n.deleted_at IS NULL' + await notWexSql(env) + ' ORDER BY n.created_at, n.id', id);
  j.customer_notes = await all(env, "SELECT * FROM notes n WHERE n.customer_id=? AND n.type='customer' AND n.deleted_at IS NULL AND (n.location_id IS NULL OR n.location_id IS ?)" + await notWexSql(env) + ' ORDER BY n.id', j.customer_id, j.location_id);
  j.prior_notes = j.location_id ? (await all(env, `SELECT n.*, jb.job_number job_no, jb.summary job_summary FROM notes n JOIN jobs jb ON jb.id=n.job_id
      WHERE n.location_id=? AND n.job_id IS NOT NULL AND n.job_id!=? AND n.type!='customer' AND n.deleted_at IS NULL` + await notWexSql(env) + ' ORDER BY n.created_at DESC LIMIT 30', j.location_id, id)) : [];
  j.flags = await all(env, 'SELECT f.*, u.name assignee FROM flags f JOIN users u ON u.id=f.assignee_id WHERE f.job_id=? ORDER BY f.complete, f.due_date, f.id', id);
  j.open_flags = j.flags.filter(f => !f.complete).length;
  j.billing_contact = { name: j.customer, phone: j.customer_phone, note: 'Customer / billing contact (often the property manager)' };
  const ten = j.contacts.find(c => c.role === 'tenant') || (j.tenant_name || j.tenant_phone ? { name: j.tenant_name, phone: j.tenant_phone } : null);
  j.tenant_contact = ten ? { name: ten.name, phone: ten.phone, email: ten.email || null } : null;
  j.checklists = await jobChecklists(env, id);
  if (j.agreement_id) {
    const plan = await one(env, 'SELECT * FROM agreements WHERE id=?', j.agreement_id);
    if (plan && PW.readWindows(plan).length) j.maintenance_plan = (await attachQueuePlans(env, [j]))[0].maintenance_plan;
  }
  j.job_notes = await all(env, 'SELECT id,type,body,flagged,created_by,created_at,edited_at,edited_by,wex_id FROM notes n WHERE n.job_id=? AND n.deleted_at IS NULL' + await notWexSql(env) + ' ORDER BY n.created_at DESC, n.id DESC', id);
  if (isOfficeUser(actor)) { const { listWexNotes } = await import('./wex-notes.js'); j.wex_notes = (await listWexNotes(env, actor, { job_id: id })).items; }
  j.linked_equipment = await all(env, 'SELECT e.id,e.label,e.equip_type,e.unit_type,e.brand,e.model,e.serial FROM job_equipment je JOIN equipment e ON e.id=je.equipment_id WHERE je.job_id=? ORDER BY e.id', id);
  j.files = (await listFiles(env, { type: 'agent', scopes: ['read'] }, { job_id: id })).items;
  j.photos = j.files;
  j.progress = progress(j, j.documents, wf.show_purchase_order);
  const s = await getSettings(env);
  j.geofence = { radius_m: j.geofence_radius_m || j.location_radius_m || s.default_radius_m, default_radius_m: s.default_radius_m, location_id: j.location_id || null };
  if(covering) {
    j.documents=[]; j.money_summary=null; j.history={rows:[],count:0,last:null};
    j.covering=true;
  }
  await applyTechFieldVisibility(env,actor,[j]);
  return j;
}
/** On call is a schedule indicator (Settings → On-call schedule) and cannot be a job's type. Callback can (v40.22). */
export function rejectNonJobType(label, type) {
  const l = String(label || ''), t = String(type || '').toLowerCase().replace(/[\s_-]+/g, '');
  if (/\bON[\s_-]?CALL\b/i.test(l) || t === 'oncall') throw err('On call is a schedule indicator, not a job type', 400);
}
async function validateJobInput(env, a, partial) {
  if (a.type !== undefined && /^on[\s_-]?call$/i.test(String(a.type))) rejectNonJobType(null, a.type);
  if (a.type !== undefined && /^callback$/i.test(String(a.type))) { if (!a.label) a.label = 'CALLBACK'; a.type = 'repair'; }
  if (a.type !== undefined && /^(overtime([ _-]call)?|measure[ _-]duct|call[ -]back)$/i.test(String(a.type).trim())) {
    const native = String(a.type).trim().toLowerCase();
    const mapped = native.startsWith('overtime') ? 'OVERTIME CALL' : native.startsWith('measure') ? 'MEASURE DUCT' : 'CALLBACK';
    if (!a.label) a.label = mapped;
    a.type = 'repair';
  }
  if (!partial || a.type !== undefined) if (!JOB_TYPES.includes(a.type)) throw err(`type must be one of ${JOB_TYPES.join(', ')}`);
  if (a.priority !== undefined && !PRIORITIES.includes(a.priority)) throw err(`priority must be one of ${PRIORITIES.join(', ')}`);
  for (const k of ['scheduled_start', 'scheduled_end']) if (a[k] != null && !isTime(a[k])) throw err(`${k} must be ${TIME_RANGE_MSG}`);
  if (a.scheduled_start && a.scheduled_end && a.scheduled_end <= a.scheduled_start) throw err('scheduled_end must be after scheduled_start');
  if (a.tech_id) { const t = await one(env, "SELECT id,truck_id FROM users WHERE id=? AND active=1 AND (role='tech' OR on_schedule=1)", a.tech_id); if (!t) throw err('tech_id is not an active technician (or is not marked to show on the schedule)'); if (a.truck_id === undefined) a.truck_id = t.truck_id; }
}
async function addContactRow(env, c) {
  if (!CONTACT_ROLES.includes(c.role || 'other')) throw err(`contact role must be one of ${CONTACT_ROLES.join(', ')}`);
  if (!c.name) throw err('contact name is required');
  return env.DB.prepare('INSERT INTO contacts (customer_id,location_id,job_id,role,name,phone,email,notes) VALUES (?,?,?,?,?,?,?,?) RETURNING *')
    .bind(c.customer_id, c.location_id ?? null, c.job_id ?? null, c.role || 'other', c.name, c.phone ?? null, c.email ?? null, c.notes ?? null).first();
}
/** Checklists are only SUGGESTED for a job type (see checklists.js suggestions()); nothing is attached silently. */
async function attachChecklists(env, jobId, type) { await autoAttachToJob(env, jobId, type); }
export async function addContact(env, actor, a, ctx) {
  must(actor, 'schedule');
  const j = await one(env, 'SELECT customer_id,location_id FROM jobs WHERE id=?', a.job_id);
  if (!j) throw err('Job not found', 404);
  const row = await addContactRow(env, { ...a, customer_id: j.customer_id, location_id: j.location_id, job_id: a.standing ? null : a.job_id });
  await audit(env, actor, ctx, 'contact.add', 'job', a.job_id, { role: row.role, name: row.name });
  return getJob(env, { type: 'agent', scopes: ['read'] }, { id: a.job_id });
}
export async function updateContact(env, actor, a, ctx) {
  must(actor, 'schedule');
  const c = await one(env, 'SELECT * FROM contacts WHERE id=?', a.id);
  if (!c) throw err('Contact not found', 404);
  if (a.role && !CONTACT_ROLES.includes(a.role)) throw err(`contact role must be one of ${CONTACT_ROLES.join(', ')}`);
  await env.DB.prepare('UPDATE contacts SET role_label=CASE WHEN ? IS NOT NULL AND ?<>role THEN NULL ELSE role_label END,role=coalesce(?,role),name=coalesce(?,name),phone=coalesce(?,phone),email=coalesce(?,email),notes=coalesce(?,notes),preferred_contact=coalesce(?,preferred_contact) WHERE id=?')
    .bind(a.role || null, a.role || null, a.role || null, a.name ?? null, a.phone ?? null, a.email ?? null, a.notes ?? null, a.preferred_contact ?? null, a.id).run();
  await audit(env, actor, ctx, 'contact.update', 'contact', a.id, a);
  return one(env, 'SELECT * FROM contacts WHERE id=?', a.id);
}
/** Do Not Service customers can't be booked or scheduled. Only an office admin may override, with an explicit flag. Agents never can. */
export async function assertServiceable(env, actor, customerId, a = {}) {
  const c = await one(env, 'SELECT name,do_not_service,alert_note FROM customers WHERE id=?', customerId);
  if (!c?.do_not_service) return;
  const canOverride = actor.type === 'user' && actor.role === 'admin';
  if (canOverride && a.override_do_not_service) return;
  throw err(`${c.name} is marked DO NOT SERVICE${c.alert_note ? ': ' + c.alert_note : ''}. ${actor.type === 'agent' ? 'Agents cannot book this customer; ask the office.' : canOverride ? 'To book anyway, confirm the override.' : 'Ask the office.'}`, 409, { do_not_service: true, can_override: canOverride });
}
/** Resolve which service location a new job should use.
 *  use_main / location_id "main" → the customer's main/billing address (created from billing if needed).
 *  new_location → add a sub-location under the customer (never changes billing) and use it.
 *  location_id → that location, which must belong to the customer.
 *  Omitted: the main/only location when there is at most one; otherwise 400 so the office must pick. */
async function resolveJobLocationId(env, actor, a, ctx) {
  const customerId = +a.customer_id;
  const wantNew = a.new_location && typeof a.new_location === 'object' && String(a.new_location.address || '').trim();
  const wantMain = a.use_main === true || a.use_main === 1 || a.use_main === '1' || a.use_main === 'true' || String(a.location_id || '').toLowerCase() === 'main';
  if (wantNew && (a.location_id || wantMain)) throw err('Pass either new_location or location_id / use_main, not both', 400);
  if (wantNew) {
    const created = await addLocation(env, actor, { ...a.new_location, customer_id: customerId, is_main: 0 }, ctx);
    return created.id;
  }
  if (wantMain) {
    const main = await ensureMainLocation(env, actor, customerId, ctx);
    if (!main) throw err('This customer has no main/billing address yet. Add the main address, or pass a service location_id or new_location.', 400);
    return main.id;
  }
  if (a.location_id != null && a.location_id !== '') {
    const l = await one(env, 'SELECT id,customer_id FROM locations WHERE id=?', +a.location_id);
    if (!l) throw err('Location not found', 404);
    if (+l.customer_id !== customerId) throw err('That service address does not belong to this customer', 400);
    return l.id;
  }
  const locs = await all(env, 'SELECT * FROM locations WHERE customer_id=? ORDER BY id', customerId);
  const c = await one(env, 'SELECT * FROM customers WHERE id=?', customerId);
  const main = pickMainLocation(c, locs);
  const subs = decorateServiceLocations(c, locs).filter(l => l.role === 'service');
  if (locs.length <= 1) return main?.id ?? locs[0]?.id ?? null;
  if (!subs.length && main) return main.id;
  throw err('This customer has several service addresses. Pass location_id, use_main=true for the main/billing address, or new_location to add a sub-location.', 400);
}

const PERMIT_STATUSES = ['needed', 'applied', 'issued', 'inspection_scheduled', 'passed', 'failed', 'closed'];
const clipOffice = (v, n) => { const s = String(v ?? '').trim(); return s ? s.slice(0, n) : null; };
function normPermitStatus(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const s = String(v).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!PERMIT_STATUSES.includes(s)) throw err(`permit_status must be one of ${PERMIT_STATUSES.join(', ')}`);
  return s;
}
async function optionalColumn(env, sql, ...binds) {
  try { return await one(env, sql, ...binds); }
  catch (e) { if (String(e?.message || e).includes('no such column')) return null; throw e; }
}
async function saveJobOfficeFields(env, id, a) {
  const patch = {};
  if (a.customer_po !== undefined) patch.customer_po = clipOffice(a.customer_po, 80);
  if (a.permit_number !== undefined) patch.permit_number = clipOffice(a.permit_number, 80);
  if (a.permit_jurisdiction !== undefined) patch.permit_jurisdiction = clipOffice(a.permit_jurisdiction, 80);
  if (a.permit_status !== undefined) patch.permit_status = normPermitStatus(a.permit_status);
  if (a.inspection_date !== undefined) {
    if (a.inspection_date && !isIsoDay(a.inspection_date)) throw err(`inspection_date must be ${DATE_RANGE_MSG}`);
    patch.inspection_date = a.inspection_date || null;
  }
  const cols = Object.keys(patch);
  if (!cols.length) return;
  await env.DB.prepare(`UPDATE jobs SET ${cols.map(c => `${c}=?`).join(',')} WHERE id=?`).bind(...cols.map(c => patch[c]), id).run();
}

export async function createJob(env, actor, a, ctx) {
  must(actor, 'schedule');
  if (a.customer_id == null || a.customer_id === '') throw err('customer_id and summary are required');
  if (!(await one(env, 'SELECT id FROM customers WHERE id=?', a.customer_id))) throw err('Customer not found', 404);
  a.summary = reqStr(a.summary, 'summary');
  a.type = a.type || 'repair';
  if (a.label && !LABELS.includes(String(a.label).toUpperCase())) throw err(`label must be one of ${LABELS.join(', ')}`);
  rejectNonJobType(a.label, a.type);
  await validateJobInput(env, a, false);
  await assertServiceable(env, actor, a.customer_id, a);
  const loc = await resolveJobLocationId(env, actor, a, ctx);
  // A customer/location may have several open requests at once. Soft warning (409 + the list) unless create_anyway=true.
  // Hard block ONLY for an exact repeat submission: same creator, same customer/address/summary/label/time within 2 minutes.
  const sameBody = await one(env, `SELECT id, job_number FROM jobs WHERE customer_id=? AND location_id IS ? AND summary=? AND coalesce(label,'')=? AND coalesce(scheduled_start,'')=? AND created_by=?
     AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 minutes')`, a.customer_id, loc, a.summary, a.label ? String(a.label).toUpperCase() : '', a.scheduled_start || '', actorLabel(actor));
  if (sameBody && !ctx?.allowDup) throw err(`This looks like the same request submitted twice (${jobNo(sameBody)} was just created with identical details). Open it instead.`, 409, { exact_repeat: true, job_id: sameBody.id, job_no: jobNo(sameBody) });
  if (!(ctx?.allowDup || a.create_anyway || a.force_duplicate)) {
    const open = await all(env, `SELECT j.id,j.job_number,j.label,j.type,j.summary,j.status,j.scheduled_start FROM jobs j WHERE customer_id=? AND job_status='opened' AND status NOT IN ('complete','canceled') ORDER BY ${LS.JOB_SORTS.work_desc}`, a.customer_id);
    if (open.length) {
      const list = open.map(o => ({ id: o.id, job_no: jobNo(o), label: o.label || TYPE_LABEL[o.type] || 'SERVICE CALL', summary: o.summary, status: o.status, scheduled_start: o.scheduled_start }));
      const nice = l => l.charAt(0) + l.slice(1).toLowerCase();
      throw err(`This customer already has ${open.length} open job${open.length > 1 ? 's' : ''}: ${list.map(o => `${o.job_no} ${nice(o.label)}`).join(', ')}. Open one of them, or pass create_anyway=true to create a new request.`, 409, { duplicate_warning: true, open_jobs: list });
    }
  }
  const parsedDur = durationFromArgs(a);
  if (parsedDur !== undefined) a.duration_min = parsedDur;
  if (a.scheduled_start && !a.scheduled_end) a.scheduled_end = endFromStart(a.scheduled_start, a.duration_min ?? DEFAULT_JOB_DURATION_MIN);
  const pending = await needsApproval(env, actor);
  const job_number = await allocJobNumber(env);
  const r = await env.DB.prepare(`INSERT INTO jobs (customer_id,location_id,agreement_id,type,priority,summary,notes,scheduled_start,scheduled_end,tech_id,truck_id,geofence_radius_m,approval,created_by,label,tenant_name,tenant_phone,requested_window,duration_min,job_number)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`).bind(a.customer_id, loc, a.agreement_id ?? null, a.type, a.priority || (a.type === 'emergency' ? 'emergency' : 'normal'),
    a.summary, null, a.scheduled_start ?? null, a.scheduled_end ?? null, a.tech_id ?? null, a.truck_id ?? null, num(a.geofence_radius_m), pending ? 'pending' : null, actorLabel(actor), a.label ? String(a.label).toUpperCase() : null, null, null, a.requested_window ? String(a.requested_window).slice(0, 80) : null, num(a.duration_min), job_number).first();
  if (a.access_code || a.access_notes) await env.DB.prepare('UPDATE jobs SET access_code=?, access_notes=? WHERE id=?').bind(a.access_code ?? null, a.access_notes ?? null, r.id).run();
  await saveJobOfficeFields(env, r.id, a);
  const custRow = await one(env, 'SELECT customer_id FROM jobs WHERE id=?', r.id);
  const people = [...(Array.isArray(a.contacts) ? a.contacts : []), ...(a.tenant_name || a.tenant_phone ? [{ role: 'tenant', name: a.tenant_name || 'Tenant', phone: a.tenant_phone }] : [])];
  for (const c of people) await addContactRow(env, { ...c, customer_id: custRow.customer_id, location_id: loc, job_id: r.id });
  await attachChecklists(env, r.id, a.type);
  const callNote = String(a.initial_call || a.notes || '').trim();
  if (callNote) {   // what the customer called about -> Initial Call note (empty/whitespace creates none)
    const body = actor.type === 'agent' ? aiSuffix(callNote, sigOf(actor)) : callNote;
    const cust = await one(env, 'SELECT customer_id FROM jobs WHERE id=?', r.id);
    await env.DB.prepare("INSERT INTO notes (customer_id,location_id,job_id,type,body,created_by) VALUES (?,?,?,'initial_call',?,?)").bind(cust.customer_id, loc, r.id, body, actorLabel(actor)).run();
  }
  await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,'idle',?,?,?)")
    .bind(r.id, `${a.scheduled_start ? 'Appointment' : 'Service request'} created by ${actorLabel(actor)}${pending ? ' — pending office approval' : ''}`, actor.type === 'agent' ? 'system' : 'office', actor.type === 'user' ? actor.id : null).run();
  await audit(env, actor, ctx, 'job.create', 'job', r.id, { number: job_number, job_no: job_number, type: a.type, label: a.label, summary: a.summary, pending_approval: pending });
  await emit(env, 'job.created', { job_id: r.id, job_no: job_number, customer_id: a.customer_id, label: a.label || TYPE_LABEL[a.type], lifecycle: a.scheduled_start ? 'scheduled' : 'request', scheduled_start: a.scheduled_start ?? null, tech_id: a.tech_id ?? null, created_by: actorLabel(actor), approval: pending ? 'pending' : null });
  if (a.scheduled_start) await syncVisitFromJob(env, r.id);
  return getJob(env, { type: 'agent', scopes: ['read'] }, { id: r.id });
}

/** A job is billed once any invoice document exists that is not void and not draft.
 *  $0 invoices count (a finalized no-charge / warranty invoice is still a bill).
 *  Drafts and voids do not. Estimates never count. pending_approval and later statuses do. */
export function documentIsBilledInvoice(d) {
  return !!d && d.kind === 'invoice' && d.status !== 'void' && d.status !== 'draft';
}
export async function jobHasBilledInvoice(env, jobId) {
  return !!(await one(env, "SELECT id FROM documents WHERE job_id=? AND kind='invoice' AND status NOT IN ('void','draft') LIMIT 1", jobId));
}
export async function techOnJob(env, j, userId) {
  if (j.tech_id === userId) return true;
  if (await one(env, 'SELECT 1 x FROM job_techs WHERE job_id=? AND user_id=?', j.id, userId)) return true;
  return !!(await one(env, 'SELECT 1 x FROM job_visits v JOIN job_visit_techs vt ON vt.visit_id=v.id WHERE v.job_id=? AND vt.user_id=? AND v.deleted_at IS NULL', j.id, userId));
}

/** Return a scheduled job to the Service Queue: clear the window and assignment, reset tech status to idle,
 *  end any running job/visit time (time-clock punches are left alone), and soft-remove every active visit. */
async function returnToServiceQueue(env, actor, j, a, ctx) {
  if (!a.confirm_unschedule) throw err('Returning this job puts it back in the Service Queue. Pass confirm_unschedule=true to do it on purpose.', 409);
  if (j.status === 'canceled') throw err('A canceled job cannot be returned to the Service Queue', 409);
  if (await jobHasBilledInvoice(env, j.id)) throw err('This job has been billed with an invoice, so it cannot be returned to the Service Queue', 409);
  const at = now();
  const running = j.actual_start && !j.actual_end;
  const ranMin = running ? Math.max(0, Math.round((Date.parse(at) - Date.parse(j.actual_start)) / 60000)) : null;
  if (running) {
    await env.DB.prepare('UPDATE jobs SET actual_end=? WHERE id=?').bind(at, j.id).run();
    try { await env.DB.prepare('UPDATE job_techs SET actual_end=coalesce(actual_end,?) WHERE job_id=? AND actual_start IS NOT NULL AND actual_end IS NULL').bind(at, j.id).run(); } catch { /* older db */ }
    try { await env.DB.prepare('UPDATE job_visits SET actual_end=?, updated_at=? WHERE job_id=? AND deleted_at IS NULL AND actual_start IS NOT NULL AND actual_end IS NULL').bind(at, at, j.id).run(); } catch { /* pre-0023 */ }
  }
  await env.DB.prepare(`UPDATE jobs SET scheduled_start=NULL, scheduled_end=NULL, tech_id=NULL, truck_id=NULL, status='idle', actual_start=NULL, actual_end=NULL, invoice_prompt=0, job_status='opened', updated_at=? WHERE id=?`).bind(at, j.id).run();
  try { await env.DB.prepare('UPDATE job_visits SET deleted_at=?, updated_at=? WHERE job_id=? AND deleted_at IS NULL').bind(at, at, j.id).run(); } catch { /* pre-0023 */ }
  try { await env.DB.prepare('DELETE FROM job_techs WHERE job_id=?').bind(j.id).run(); } catch { /* older db */ }
  // Deliberately returning a job to the Service Queue puts it back in the normal queue.
  if ((isMaintenanceJob(j) || j.queue_hold) && await hasQueueHold(env))
    await env.DB.prepare('UPDATE jobs SET queue_hold=0 WHERE id=?').bind(j.id).run();
  const who = actorLabel(actor);
  const ended = running ? ` Ended active tech time (${ranMin} min from ${j.actual_start} to ${at}).` : (j.actual_start ? ` Previous job time ${j.actual_start}–${j.actual_end || 'open'} was cleared for a clean queue.` : '');
  const note = `Returned to the Service Queue by ${who}. Previous status: ${TECH_LABEL[j.status] || j.status}. Previous tech: ${j.tech_id ?? 'none'}.${ended} Time-clock punches were not changed.`;
  await env.DB.prepare('INSERT INTO job_events (job_id,status,note,source,user_id,at) VALUES (?,?,?,?,?,?)')
    .bind(j.id, 'idle', note, actor.type === 'agent' ? 'system' : (actor.role === 'tech' ? 'tech' : 'office'), actor.type === 'user' ? actor.id : null, at).run();
  await audit(env, actor, ctx, 'job.unschedule', 'job', j.id, {
    number: j.job_number, previous_status: j.status, previous_tech_id: j.tech_id, previous_start: j.scheduled_start,
    ended_active_time: !!running, ended_min: ranMin, previous_actual_start: j.actual_start, previous_actual_end: running ? at : j.actual_end
  });
  await emit(env, 'job.scheduled', { job_id: j.id, job_no: jobNo(j), scheduled_start: null, scheduled_end: null, previous_start: j.scheduled_start, by: who });
  if (j.tech_id) await emit(env, 'job.assigned', { job_id: j.id, job_no: jobNo(j), tech_id: null, previous_tech_id: j.tech_id, by: who });
  return getJob(env, { type: 'agent', scopes: ['read'] }, { id: j.id });
}

export async function updateJob(env, actor, a, ctx) {
  // Reschedule / assign / edit. Techs may confirm their own appointments, or return a job they are on to the Service Queue.
  const j = await one(env, 'SELECT * FROM jobs WHERE id=?', a.id);
  if (!j) throw err('Job not found', 404);
  if (a.scheduled_start || a.tech_id) await assertServiceable(env, actor, j.customer_id, a);
  const keys = ['type', 'priority', 'summary', 'label', 'confirmed', 'access_code', 'access_notes', 'scheduled_start', 'scheduled_end', 'tech_id', 'truck_id', 'location_id', 'geofence_radius_m', 'auto_status', 'duration_min', 'customer_po', 'permit_number', 'permit_jurisdiction', 'permit_status', 'inspection_date'];
  if (a.duration_min === undefined && (a.duration_minutes !== undefined || a.duration !== undefined)) a.duration_min = durationFromArgs(a);
  else if (a.duration_min !== undefined && a.duration_min !== null && a.duration_min !== '') a.duration_min = parseJobDuration(a.duration_min);
  const patch = Object.fromEntries(keys.filter(k => a[k] !== undefined).map(k => [k, a[k] === '' ? null : a[k]]));
  if (patch.summary != null) patch.summary = reqStr(patch.summary, 'summary');
  if (patch.customer_po !== undefined) patch.customer_po = clipOffice(patch.customer_po, 80);
  if (patch.permit_number !== undefined) patch.permit_number = clipOffice(patch.permit_number, 80);
  if (patch.permit_jurisdiction !== undefined) patch.permit_jurisdiction = clipOffice(patch.permit_jurisdiction, 80);
  if (patch.permit_status !== undefined) patch.permit_status = normPermitStatus(patch.permit_status);
  if (patch.inspection_date !== undefined) {
    if (patch.inspection_date && !isIsoDay(patch.inspection_date)) throw err(`inspection_date must be ${DATE_RANGE_MSG}`);
    patch.inspection_date = patch.inspection_date || null;
  }

  const isUnschedule = 'scheduled_start' in patch && patch.scheduled_start === null;
  if (actor.type === 'user' && actor.role === 'tech') {
    const touched = Object.keys(patch);
    const unscheduleOnly = isUnschedule && touched.every(k => k === 'scheduled_start');
    const confirmOnly = touched.length > 0 && touched.every(k => k === 'confirmed');
    if (confirmOnly) {
      if (j.tech_id !== actor.id) throw err('Techs can only confirm their own appointments (use notes for the rest)', 403);
    } else if (unscheduleOnly) {
      if (!(await techOnJob(env, j, actor.id))) throw err('Not your job', 403);
    } else {
      throw err('Techs can only confirm their own appointments or return a job to the Service Queue', 403);
    }
  } else must(actor, 'schedule');
  // Taking a job OFF the schedule (back to the Service Queue) is deliberate, never a side effect.
  if (isUnschedule) return returnToServiceQueue(env, actor, j, a, ctx);
  if (patch.auto_status !== undefined && actor.type === 'agent') throw err('Agents cannot change automation settings', 403);
  const durForEnd = patch.duration_min != null ? +patch.duration_min : effectiveDurationMin({ ...j, duration_min: patch.duration_min !== undefined ? patch.duration_min : j.duration_min }, DEFAULT_JOB_DURATION_MIN);
  if (patch.scheduled_start && !patch.scheduled_end) {
    patch.scheduled_end = endFromStart(patch.scheduled_start, j.scheduled_end && j.scheduled_start && patch.duration_min == null
      ? Math.max(15, toMin(j.scheduled_end) - toMin(j.scheduled_start))
      : durForEnd);
  } else if (patch.duration_min != null && !('scheduled_end' in patch)) {
    const start = patch.scheduled_start || j.scheduled_start;
    if (start) patch.scheduled_end = endFromStart(start, patch.duration_min);
  }
  if ('tech_id' in patch && patch.tech_id === null && patch.truck_id === undefined) patch.truck_id = null;
  await validateJobInput(env, patch, true);
  if (patch.location_id != null && patch.location_id !== '') {
    const l = await one(env, 'SELECT id,customer_id FROM locations WHERE id=?', +patch.location_id);
    if (!l) throw err('Location not found', 404);
    if (+l.customer_id !== +j.customer_id) throw err('That service address does not belong to this customer', 400);
    patch.location_id = l.id;
  }
  if (patch.truck_id === undefined) delete patch.truck_id;
  const schedChange = ['scheduled_start', 'tech_id', 'truck_id'].some(k => k in patch);
  if (schedChange && await needsApproval(env, actor)) patch.approval = 'pending';
  if (patch.label && /\bON CALL\b/i.test(String(patch.label)) && !/\bON CALL\b/i.test(String(j.label || ''))) {
    throw err('On call is a schedule indicator, not a job type', 400);
  }
  const cols = Object.keys(patch);
  if (!cols.length) throw err('Nothing to update');
  await env.DB.prepare(`UPDATE jobs SET ${cols.map(c => `${c}=?`).join(',')}, updated_at=? WHERE id=?`).bind(...cols.map(c => patch[c]), now(), a.id).run();
  const what = schedChange ? `Rescheduled/assigned by ${actorLabel(actor)}: ${cols.filter(c => c !== 'approval').map(c => `${c}=${patch[c] ?? '—'}`).join(', ')}${patch.approval ? ' — pending office approval' : ''}` : null;
  if (what) await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,NULL,?,?,?)").bind(a.id, what, actor.type === 'agent' ? 'system' : 'office', actor.type === 'user' ? actor.id : null).run();
  await audit(env, actor, ctx, schedChange ? 'job.reschedule' : 'job.update', 'job', a.id, { number: j.job_number, changes: diffFields(pick(j, cols), patch, cols) });
  if ('tech_id' in patch && patch.tech_id !== j.tech_id) await emit(env, 'job.assigned', { job_id: a.id, job_no: jobNo(j), tech_id: patch.tech_id, previous_tech_id: j.tech_id, by: actorLabel(actor) });
  if (['scheduled_start', 'scheduled_end', 'tech_id', 'duration_min'].some(k => k in patch) && patch.scheduled_start !== null) await syncVisitFromJob(env, a.id, j);
  if ('scheduled_start' in patch && patch.scheduled_start !== j.scheduled_start) await emit(env, 'job.scheduled', { job_id: a.id, job_no: jobNo(j), scheduled_start: patch.scheduled_start ?? j.scheduled_start, scheduled_end: patch.scheduled_end ?? j.scheduled_end, previous_start: j.scheduled_start, by: actorLabel(actor) });
  return getJob(env, { type: 'agent', scopes: ['read'] }, { id: a.id });
}
const pick = (o, ks) => Object.fromEntries(ks.map(k => [k, o[k]]));
export const assignTech = (env, actor, a, ctx) => updateJob(env, actor, { id: a.id, tech_id: a.tech_id, truck_id: a.truck_id }, ctx);

export async function setJobStatus(env, actor, a, ctx) {
  // TECH status: idle | en_route | at_job | complete (+ canceled, office only). See status.js for the rules.
  const j = await one(env, 'SELECT * FROM jobs WHERE id=?', a.id);
  if (!j) throw err('Job not found', 404);
  const isTech = actor.type === 'user' && actor.role === 'tech';
  if (isTech && j.tech_id !== actor.id) throw err('Not your job', 403);
  const agentCancelOnly = actor.type === 'agent' && !actor.scopes.includes('status');
  if (isTech) { /* checked above */ }
  else if (actor.type === 'agent') { if (agentCancelOnly) must(actor, 'schedule'); }
  else must(actor, 'admin');
  const to = normTechStatus(a.status);
  if (!(to in TORDER) && to !== 'canceled') throw err('status must be idle, en_route, at_job (on_site), complete (completed/done) or canceled');
  const backward = to === 'canceled' || TORDER[to] < TORDER[j.status];
  if (backward && isTech) throw err('Only the office can move a job backward or cancel it', 403);
  if (actor.type === 'agent' && to === 'canceled') must(actor, 'schedule');
  if (agentCancelOnly && to !== 'canceled') throw err('Agents can cancel jobs but tech statuses need the "status" scope', 403);
  if (actor.type === 'agent' && to !== 'canceled') must(actor, 'status');
  let agentUserId = null;
  if (actor.type === 'agent' && a.user_id !== undefined && a.user_id !== null && a.user_id !== '') {
    agentUserId = Number(a.user_id);
    if (!Number.isInteger(agentUserId) || !(await one(env, 'SELECT 1 x FROM users WHERE id=?', agentUserId))) throw err('user_id must be an existing user id');
  }
  if (a.expect_status && a.expect_status !== j.status) throw err(`This job is now ${TECH_LABEL[j.status]} (someone else changed it). Reload and check before changing it.`, 409, { current_status: j.status });
  const last=a.queued_at==null?null:await one(env,"SELECT max(at) at FROM job_events WHERE job_id=? AND status IS NOT NULL",j.id);
  const queuedAt=offlineStatusAt(a.queued_at,a.expect_status,last?.at,j.actual_start);
  const byPerson = actor.type === 'user';
  if (byPerson && to !== j.status) {   // time-affecting changes show a diff and need an explicit confirm; closing a dialog never applies anything
    const diff = await previewStatus(env, j, to, queuedAt||undefined);
    if (diff.requires_confirm && !a.confirm) throw err(`Confirm this status change: ${diff.from_label} -> ${diff.to_label} updates ${diff.time_entries_changed.join(' and ') || 'time entries'}.`, 409, { needs_confirmation: true, diff });
  }
  const notify = a.notify_customer ? ' (customer notification requested but customer texts/emails are OFF)' : '';
  // Manual override always wins: moving a job backward or canceling pauses GPS automation for it.
  const r = await applyTechStatus(env, j, to, { source: isTech ? 'tech' : (actor.type === 'agent' ? 'system' : 'office'), user_id: actor.type === 'user' ? actor.id : agentUserId,
    lat: num(a.lat), lng: num(a.lng), accuracy: num(a.accuracy), note: (a.note ? String(a.note) : '') + notify || null, force: actor.type === 'user' && !!a.force, pauseAuto: backward, at:queuedAt||undefined, noChain:!!queuedAt });
  await audit(env, actor, ctx, 'job.status', 'job', a.id, { from: r.from, to, automation_paused: backward || undefined, note: a.note, next_job: r.next_job?.job_no, suggested_done: r.suggestions });
  const job = await getJob(env, isTech?actor:{ type: 'agent', scopes: ['read'] }, { id: a.id });
  const sugRows = r.suggestions.length
    ? await allIn(all, env, r.suggestions, (ph, chunk) => [`SELECT id, job_number FROM jobs WHERE id IN (${ph})`, ...chunk])
    : [];
  const sugNo = Object.fromEntries(sugRows.map(s => [s.id, jobNo(s)]));
  job.effects = { next_job_en_route: r.next_job, prompt_invoice_dictation: r.prompt_invoice, done_suggestions_for: r.suggestions.map(id => sugNo[id] || '') };
  return job;
}
/** MCP set_tech_status: tech statuses only (never cancel), requires the agent's "status" scope. */
export async function setTechStatusByAgent(env, actor, a, ctx) {
  must(actor, 'status');
  const to = normTechStatus(a.status);
  if (to === 'canceled') throw err('set_tech_status does not cancel jobs; use cancel_job');
  if (!(to in TORDER)) throw err('status must be idle, en_route, at_job (on_site), or complete (completed/done)');
  const id = Number(a.id);
  if (!Number.isInteger(id) || id <= 0) throw err('job_id must be the numeric job id');
  return setJobStatus(env, actor, { ...a, id }, ctx);
}
export async function previewJobStatus(env, actor, a) {
  must(actor, 'read');
  const j = await one(env, 'SELECT * FROM jobs WHERE id=?', a.id);
  if (!j) throw err('Job not found', 404);
  if (actor.type === 'user' && actor.role === 'tech' && j.tech_id !== actor.id) throw err('Not your job', 403);
  const to = normTechStatus(a.status);
  if (!(to in TORDER) && to !== 'canceled') throw err('status must be idle, en_route, at_job, complete or canceled');
  return previewStatus(env, j, to);
}
export const cancelJob = (env, actor, a, ctx) => setJobStatus(env, actor, { id: a.id, status: 'canceled', note: a.reason || 'Canceled' }, ctx);
export async function setJobOpenClosed(env, actor, a, ctx) {
  must(actor, 'admin');   // Opened/Closed is an office decision; never automated and never changed by agents
  if (!['opened', 'closed'].includes(a.job_status)) throw err('job_status must be opened or closed');
  await env.DB.prepare('UPDATE jobs SET job_status=?, updated_at=? WHERE id=?').bind(a.job_status, now(), a.id).run();
  await audit(env, actor, ctx, 'job.open_close', 'job', a.id, a);
  return getJob(env, actor, { id: a.id });
}
export async function approveJob(env, actor, a, ctx) {
  must(actor, 'admin');
  await env.DB.prepare('UPDATE jobs SET approval=NULL, updated_at=? WHERE id=?').bind(now(), a.id).run();
  await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,user_id) VALUES (?,NULL,'Agent booking approved by office','office',?)").bind(a.id, actor.id).run();
  await audit(env, actor, ctx, 'job.approve', 'job', a.id);
  return getJob(env, actor, { id: a.id });
}

// ---------------- schedule & availability ----------------
export async function getSchedule(env, actor, a = {}) {
  must(actor, 'read');
  const date = a.date || azToday();
  const techs = await listTechs(env, actor);
  // One block per active visit on this day (a multi-visit job can show several blocks, on other days too).
  const team=actor.type==='user'&&actor.role==='tech'&&await teamJobRead(env);
  const jobs = visitBlocks(await listJobs(env, actor, { date }), date)
    .filter(j => team || !(actor.type === 'user' && actor.role === 'tech') || j.tech_id === actor.id || (j.techs || []).some(t => t.id === actor.id) || j.job_tech_id === actor.id);

  // v30: who is on call that day (schedule indicator band; never a job). Due Today is never on call.
  const on_call = await onCallFor(env, date).catch(() => null);
  return { date, timezone: 'America/Phoenix', on_call, on_call_tech_ids: on_call ? [on_call.tech_id] : [],
    techs: techs.map(t => ({ ...t, on_call: !!on_call && on_call.tech_id === t.id, jobs: jobs.filter(j => j.tech_id === t.id || (j.techs || []).some(x => x.id === t.id)).map(j => j.tech_id === t.id ? j : { ...j, helper_for_tech_id: t.id }) })),
    unassigned: jobs.filter(j => !j.tech_id) };
}
const driveMin = (a, b) => (a && b && a.lat != null && b.lat != null) ? Math.round(distanceM(a, b) / 1000 * 1.35 / 40 * 60) : 0;

export async function findAvailableSlots(env, actor, a = {}) {
  must(actor, 'read');
  const from = a.date_from || a.date || azToday(), to = a.date_to || a.date || addDays(from, 2);
  if (!isDate(from) || !isDate(to)) throw err('date_from/date_to must be YYYY-MM-DD');
  const dur = Math.max(30, Math.min(600, +a.duration_min || 120));
  const step = 30, limit = Math.min(+a.limit || 20, 100);
  const winStart = a.window_start ? toMin('0000-00-00T' + a.window_start) : WORKDAY.start;
  const winEnd = a.window_end ? toMin('0000-00-00T' + a.window_end) : WORKDAY.end;
  let target = null;
  if (a.location_id) target = await one(env, 'SELECT lat,lng FROM locations WHERE id=?', a.location_id);
  else if (a.customer_id) target = await one(env, 'SELECT lat,lng FROM locations WHERE customer_id=? ORDER BY id LIMIT 1', a.customer_id);
  else if (a.lat != null && a.lng != null) target = { lat: +a.lat, lng: +a.lng };
  const shop = (await getSettings(env)).shop;
  let techs = await listTechs(env, actor);
  if (a.tech_id) techs = techs.filter(t => t.id === +a.tech_id);
  if (a.skill) techs = techs.filter(t => (t.skills || '').split(',').includes(a.skill));
  const nowAz = new Date(Date.now() - 7 * 3600000).toISOString();
  const slots = [];
  for (let d = from; d <= to && d <= addDays(from, 13); d = addDays(d, 1)) {
    const jobs = await all(env, `SELECT j.id,j.tech_id,j.scheduled_start s,j.scheduled_end e,l.lat,l.lng FROM jobs j LEFT JOIN locations l ON l.id=j.location_id
      WHERE substr(j.scheduled_start,1,10)=? AND j.status!='canceled' AND j.tech_id IS NOT NULL ORDER BY j.scheduled_start`, d);
    for (const t of techs) {
      const tj = jobs.filter(j => j.tech_id === t.id).map(j => ({ ...j, sm: toMin(j.s), em: j.e ? toMin(j.e) : toMin(j.s) + 120 }));
      for (let s = winStart; s + dur <= winEnd; s += step) {
        if (d === nowAz.slice(0, 10) && s < toMin(nowAz) + 60) continue; // need an hour's notice today
        const e = s + dur;
        const prev = [...tj].reverse().find(j => j.em <= s + 1e-9) || null;
        const next = tj.find(j => j.sm >= e) || null;
        if (tj.some(j => j.sm < e && j.em > s)) continue;
        const dPrev = driveMin(prev || shop, target), dNext = next ? driveMin(target, next) : 0;
        if (prev && prev.em + dPrev > s) continue;
        if (next && e + dNext > next.sm) continue;
        if (a.max_drive_min && dPrev > +a.max_drive_min) continue;
        slots.push({ date: d, start: `${d}T${fmtMin(s)}`, end: `${d}T${fmtMin(e)}`, tech_id: t.id, tech: t.name, truck_id: t.truck_id, truck: t.truck,
          drive_min_from_previous: target ? dPrev : null, previous_job_id: prev?.id ?? null });
      }
    }
  }
  slots.sort((x, y) => x.start.localeCompare(y.start) || (x.drive_min_from_previous ?? 0) - (y.drive_min_from_previous ?? 0));
  return { timezone: 'America/Phoenix', duration_min: dur, count: Math.min(slots.length, limit), slots: slots.slice(0, limit),
    note: target ? 'Drive times are straight-line estimates (x1.35 at 40 km/h).' : 'Pass location_id/customer_id/lat+lng to rank by drive time.' };
}

// ---------------- estimates & invoices ----------------
export async function getDocument(env, actor, { id, internal }) {   // `internal` is only ever passed by server code that needs the cost snapshot (never from a request)
  must(actor, 'read');
  const d = await one(env, `SELECT d.*, c.name customer, c.phone customer_phone, c.email customer_email, l.address, l.unit, l.city, l.state, l.zip, j.summary job_summary, j.job_number
    FROM documents d JOIN customers c ON c.id=d.customer_id LEFT JOIN jobs j ON j.id=d.job_id LEFT JOIN locations l ON l.id=j.location_id WHERE d.id=?`, id);
  if (!d) throw err('Document not found', 404);
  if (isTechActor(actor) && !(await techAssignedToJob(env, actor, d.job_id))) throw err('Not your job', 403);
  d.lines = await all(env, 'SELECT l.*, p.name book_item FROM line_items l LEFT JOIN price_book p ON p.id=l.price_book_id WHERE document_id=? ORDER BY l.id', id);
  const wf = await getWorkflow(env);
  d.payments = await all(env, 'SELECT id,amount,method,reference,paid_at,recorded_by,provider,provider_payment_id,wallet,mode,status pay_status,refunded_amount FROM payments WHERE document_id=? ORDER BY paid_at, id', id);
  const paid = d.payments.reduce((sum, p) => sum + p.amount - (+p.refunded_amount || 0), 0);   // refunds put the balance back; test-mode payments never live in this table
  d.card_rate = d.card_surcharge_pct_snapshot ?? wf.card_surcharge_pct;
  d.totals = computeTotals(d.lines, d, wf.card_surcharge_pct, paid);
  if (!internal) for (const l of d.lines) stripCost(l);   // invoices never carry cost
  for (const l of d.lines) l.line_total = Math.round((+l.qty || 0) * (+l.unit_price || 0) * 100 + 1e-7) / 100;
  if (d.source_document_id) d.source_document = await one(env, 'SELECT id,number,kind,wex_number FROM documents WHERE id=?', d.source_document_id);
  d.converted_to = await all(env, 'SELECT id,number,kind,status FROM documents WHERE source_document_id=? ORDER BY id', id);
  if (d.kind === 'estimate') {
    const life = proposalLife(d); d.proposal_status = life.key; d.proposal_status_label = life.label; d.proposal_muted = life.muted;
    const sg = await one(env, 'SELECT signer_name name, signed_at, method, captured_by, strokes, signature_png png FROM proposal_signatures WHERE document_id=?', id).catch(() => null);
    let strokes = []; try { strokes = sg ? JSON.parse(sg.strokes || '[]') : []; } catch { strokes = []; }
    d.signature = sg ? { name: sg.name, signed_at: sg.signed_at, method: sg.method, captured_by: sg.captured_by, strokes, png: sg.png } : null;   // never ip / user agent
  }
  d.display_status = docStatusLabel(d);
  d.overdue = isOverdue(d, azToday(), d.totals?.balance);
  d.days_overdue = d.overdue ? daysOverdue(d, azToday()) : 0;
  d.job_no = d.job_number || null;
  d.history = isTechActor(actor) ? { rows: [], count: 0, last: null } : await entityHistory(env, 'document', id);
  // Invoice notes: only this invoice's own. Older ones not filed to an invoice show here only when this is the job's single invoice.
  d.invoice_notes = await all(env, `SELECT id,type,body,created_by,created_at,edited_at,edited_by FROM notes n WHERE n.type='invoice' AND n.deleted_at IS NULL AND (n.document_id=? OR (n.document_id IS NULL AND n.job_id IS NOT NULL AND n.job_id=? AND (SELECT count(*) FROM documents x WHERE x.job_id=? AND x.kind='invoice')=1))` + await notWexSql(env) + ' ORDER BY n.created_at DESC, n.id DESC', id, d.job_id, d.job_id);
  d.customer_has_plan = !!(await one(env, `SELECT 1 x FROM agreements WHERE customer_id=? AND ${currentPlanSql()}`, d.customer_id));
  d.balance = d.totals.balance;
  if (d.kind === 'invoice' && actor?.role === 'admin' && actor?.type !== 'agent') d.pay = await PAY.invoicePayInfo(env, d).catch(() => null);
  return d;
}
const round2 = n => Math.round(n * 100) / 100;
export async function listDocuments(env, actor, a = {}) {
  must(actor, 'read');
  const w = [], b = [];
  if (isTechActor(actor)) {
    w.push('(d.job_id IN (SELECT j.id FROM jobs j WHERE j.tech_id=? OR EXISTS (SELECT 1 FROM job_techs jt WHERE jt.job_id=j.id AND jt.user_id=?) OR EXISTS (SELECT 1 FROM job_visits v JOIN job_visit_techs vt ON vt.visit_id=v.id WHERE v.job_id=j.id AND vt.user_id=? AND v.deleted_at IS NULL)))');
    b.push(actor.id, actor.id, actor.id);
  }
  if (a.kind) { w.push('d.kind=?'); b.push(a.kind); }
  if (a.status) { w.push('d.status=?'); b.push(a.status); }
  if (a.job_id) { w.push('d.job_id=?'); b.push(+a.job_id); }
  if (a.customer_id) { w.push('d.customer_id=?'); b.push(+a.customer_id); }
  if (a.q) {
    const term = `%${String(a.q).trim().slice(0, 80)}%`;
    w.push('(c.name LIKE ? OR d.number LIKE ? OR IFNULL(d.wex_number,"") LIKE ? OR IFNULL((SELECT job_number FROM jobs WHERE id=d.job_id),"") LIKE ?)');
    b.push(term, term, term, term);
  }
  const extended = LS.hasListOptions(a) || LS.given(a.limit) || LS.given(a.offset) || LS.given(a.page);
  const range = extended ? LS.dateRange(a) : null;
  if (extended && range.active) {
    const c = LS.dayConditions(LS.sqlDay("(CASE WHEN d.kind='invoice' THEN coalesce(nullif(d.issue_date,''),d.created_at) ELSE d.created_at END)"), range);
    w.push(c.sql); b.push(...c.binds);
  }
  const wf = await getWorkflow(env);
  let rows = await all(env, `SELECT d.id,d.kind,d.number,d.wex_number,d.status,d.due_date,${extended ? 'd.issue_date,' : ''}d.invoice_name,(SELECT u.name FROM jobs jj JOIN users u ON u.id=jj.tech_id WHERE jj.id=d.job_id) tech,d.job_id,d.customer_id,d.created_at,d.created_by,d.pay_method,d.tax_rate,d.tax_exempt,d.card_surcharge_pct_snapshot,d.discount_type,d.discount_value,d.qb_id,d.qb_exported_at,c.name customer, (SELECT job_number FROM jobs WHERE id=d.job_id) job_no,
     ${SQL_SUB_C('d.id')} sub_c, ${SQL_TAXABLE_C('d.id')} taxable_c,
     coalesce((SELECT sum(amount - coalesce(refunded_amount,0)) FROM payments WHERE document_id=d.id),0) paid_amt
     FROM documents d JOIN customers c ON c.id=d.customer_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY d.id DESC${extended ? '' : ' LIMIT 200'}`, ...b);
  const estIds = rows.filter(r => r.kind === 'estimate').map(r => r.id);
  const conv = {};
  if (estIds.length) {
    const linked = extended && estIds.length > 90
      ? await all(env, 'SELECT id, number, kind, status, source_document_id FROM documents WHERE source_document_id IS NOT NULL ORDER BY id')
      : await allIn(all, env, estIds, (ph, chunk) => [`SELECT id, number, kind, status, source_document_id FROM documents WHERE source_document_id IN (${ph}) ORDER BY id`, ...chunk]);
    for (const x of linked) (conv[x.source_document_id] ||= []).push({ id: x.id, number: x.number, kind: x.kind, status: x.status });
  }
  for (const r of rows) {
    const t = totalsFromCents(r, r, wf.card_surcharge_pct, r.paid_amt); r.subtotal = t.subtotal; r.total = t.total; r.balance = t.balance; r.paid = t.paid; delete r.sub_c; delete r.taxable_c; delete r.paid_amt;
    if (r.kind === 'estimate') {
      r.converted_to = conv[r.id] || [];
      const life = proposalLife(r);
      r.proposal_status = life.key; r.proposal_status_label = life.label; r.proposal_muted = life.muted;
    }
    r.display_status = docStatusLabel(r);
    r.overdue = isOverdue(r, azToday(), r.balance);
    r.days_overdue = r.overdue ? daysOverdue(r, azToday()) : 0;
  }
  if (a.proposal_status) rows = rows.filter(r => r.kind !== 'estimate' || r.proposal_status === a.proposal_status);
  if (!extended) return rows;
  const counts = {};
  if (LS.given(a.list_filter)) {
    const group = a.list_view === 'proposals' ? 'proposals' : 'invoices';
    const filters = LS.DOC_FILTERS[group];
    for (const [k, fn] of Object.entries(filters)) counts[k] = rows.filter(fn).length;
    if (LS.own(filters, a.list_filter)) rows = rows.filter(filters[a.list_filter]);
    else throw err('Unknown list filter');
  }
  if (LS.own(LS.DOC_SORTS, a.sort)) {
    const [get, dir] = LS.DOC_SORTS[a.sort];
    rows = LS.sortRows(rows, get, dir, a.sort === 'oldest' ? (x, y) => x.id - y.id : (x, y) => y.id - x.id);
  }
  if (LS.isPaged(a)) {
    const totals = {
      total: LS.sumMoney(rows.filter(d => d.status !== 'void'), d => d.total),
      balance: LS.sumMoney(rows, LS.displayedBalance)
    };
    return LS.paginate(rows, a, range, { counts, totals });
  }
  const limit = LS.given(a.limit) ? LS.pageArgs(a).limit : 200;
  const offset = LS.given(a.offset) || LS.given(a.page) ? LS.pageArgs({ ...a, limit }).offset : 0;
  return rows.slice(offset, offset + limit);
}

/** Totals for many documents in a few queries. Same math as getDocument / listDocuments (tax, discount, card surcharge, payments). */
export async function documentMoneyByIds(env, ids, wf) {
  const map = new Map();
  const uniq = [...new Set((ids || []).map(Number).filter(Boolean))];
  if (!uniq.length) return map;
  if (!wf) wf = await getWorkflow(env);
  for (let i = 0; i < uniq.length; i += 80) {
    const chunk = uniq.slice(i, i + 80);
    const rows = await all(env, `SELECT d.id, d.pay_method, d.tax_rate,d.tax_exempt,d.card_surcharge_pct_snapshot, d.discount_type, d.discount_value,
      ${SQL_SUB_C('d.id')} sub_c, ${SQL_TAXABLE_C('d.id')} taxable_c,
      coalesce((SELECT sum(amount - coalesce(refunded_amount,0)) FROM payments WHERE document_id=d.id),0) paid_amt
      FROM documents d WHERE d.id IN (${chunk.map(() => '?').join(',')})`, ...chunk);
    for (const r of rows) map.set(r.id, totalsFromCents(r, r, wf.card_surcharge_pct, r.paid_amt));
  }
  return map;
}
export const PAY_METHODS = ['check', 'cash', 'card', 'plan'];
function noNotify(actor, a) {
  if (a.notify_customer) throw err(actor.type === 'agent' ? 'Assistants cannot turn on customer notify' : 'Customer texts/emails are OFF for the whole shop and cannot be enabled on an invoice', actor.type === 'agent' ? 403 : 409);
}
const DRAFT_ONLY = 'Assistants/agents can only create and edit invoice drafts and Save Progress. Present, send, pay, record and finalize belong to the office';
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Net 30 / Net 15 / Due on receipt -> due date from the issue date. */
export function dueFromTerms(issue, terms) {
  if (!issue || !terms) return null;
  const m = String(terms).match(/net\s*-?\s*(\d{1,3})/i);
  const days = m ? +m[1] : (/(due\s+(on|upon)\s+receipt|on receipt|cod|cash)/i.test(terms) ? 0 : null);
  if (days === null) return null;
  return new Date(Date.parse(issue + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}
/** issue_date, payment_terms, due_date from a request body (only the keys that were sent), validated. due_date is derived from the terms when not sent. */
export function checkDocDates(a, base = {}) {
  const out = { issue_date: base.issue_date ?? null, payment_terms: base.payment_terms ?? null, due_date: base.due_date ?? null };
  if (a.issue_date !== undefined) { if (a.issue_date && !isIsoDay(a.issue_date)) throw err(`issue_date must be ${DATE_RANGE_MSG}`); out.issue_date = a.issue_date || null; }
  if (a.payment_terms !== undefined) out.payment_terms = String(a.payment_terms || '').trim().slice(0, 60) || null;
  if (a.due_date !== undefined) { if (a.due_date && !isIsoDay(a.due_date)) throw err(`due_date must be ${DATE_RANGE_MSG}`); out.due_date = a.due_date || null; }
  else if (a.payment_terms !== undefined || a.issue_date !== undefined) out.due_date = dueFromTerms(out.issue_date, out.payment_terms) ?? out.due_date;
  return out;
}

/** Techs may create and edit draft invoices on jobs they are assigned to. Finalize, payments, markup and void stay with the office. */
async function mustInvoiceOrTechDraft(env, actor, { document_id, job_id, kind, creating } = {}) {
  if (can(actor, 'invoice')) return;
  if (actor.type === 'user' && actor.role === 'tech') {
    let jobId = job_id, status = creating ? 'draft' : null, docKind = kind || 'invoice';
    if (document_id) {
      const d = await one(env, 'SELECT job_id, status, kind FROM documents WHERE id=?', document_id);
      if (!d) throw err('Document not found', 404);
      jobId = d.job_id; status = d.status; docKind = d.kind;
    }
    if (!['invoice', 'estimate'].includes(docKind)) throw err('Not allowed for your role', 403);   // v40.5: techs may also draft proposals (estimates) on their jobs
    if (status !== 'draft') throw err('Not allowed for your role', 403);
    if (!jobId) throw err('Not allowed for your role', 403);
    const j = await one(env, 'SELECT id, tech_id FROM jobs WHERE id=?', jobId);
    if (!j || !(await techOnJob(env, j, actor.id))) throw err('Not your job', 403);
    return;
  }
  must(actor, 'invoice');
}


/** Last 5 invoices at this job's service location, newest first. Date, tech, job type, invoice notes and line descriptions only — never cost or markup. */
export async function jobWorkHistory(env, actor, { id }) {
  must(actor, 'read');
  const j = await one(env, 'SELECT id, tech_id, location_id FROM jobs WHERE id=?', id);
  if (!j) throw err('Job not found', 404);
  if (actor.type === 'user' && actor.role === 'tech' && !(await techOnJob(env, j, actor.id))) throw err('Not your job', 403);
  if (!j.location_id) return { items: [] };
  const docs = await all(env, `SELECT d.id, d.number, d.status, d.notes, d.created_at, d.issue_date,
       j.id job_id, j.job_number job_no, j.summary, j.label, j.type, j.scheduled_start,
       u.name tech, u.nickname tech_nickname
    FROM documents d JOIN jobs j ON j.id=d.job_id LEFT JOIN users u ON u.id=j.tech_id
    WHERE j.location_id=? AND d.kind='invoice' AND d.status!='void'
    ORDER BY coalesce(d.issue_date, substr(d.created_at,1,10)) DESC, d.id DESC LIMIT 5`, j.location_id);
  const items = [];
  for (const d of docs) {
    const lines = await all(env, 'SELECT name, description, qty FROM line_items WHERE document_id=? ORDER BY id', d.id);
    const notes = await all(env, `SELECT body, created_at FROM notes n WHERE n.deleted_at IS NULL AND n.type='invoice' AND (n.document_id=? OR (n.job_id=? AND n.document_id IS NULL))` + await notWexSql(env) + ' ORDER BY n.created_at DESC, n.id DESC LIMIT 8', d.id, d.job_id);
    items.push({
      document_id: d.id, number: d.number, status: d.status,
      date: d.issue_date || (d.scheduled_start || d.created_at || '').slice(0, 10),
      job_id: d.job_id, job_no: d.job_no, summary: d.summary || '',
      job_type: d.label || d.type || '',
      tech: d.tech_nickname || d.tech || '',
      invoice_notes: (d.notes || '').trim(),
      lines: lines.map(l => ({ name: l.name || null, description: l.description || '', qty: l.qty })),
      notes: notes.map(n => ({ body: n.body, at: n.created_at })),
    });
  }
  return { items };
}

export async function createDocument(env, actor, a, ctx) {
  await mustInvoiceOrTechDraft(env, actor, { job_id: a.job_id, kind: a.kind || 'invoice', creating: true }); noNotify(actor, a);
  const kind = a.kind || 'invoice';
  if (!['estimate', 'invoice'].includes(kind)) throw err('kind must be estimate or invoice');
  let customer = a.customer_id;
  if (a.job_id) { const j = await one(env, 'SELECT customer_id FROM jobs WHERE id=?', a.job_id); if (!j) throw err('Job not found', 404); customer = j.customer_id; }
  if (!customer) throw err('job_id or customer_id is required');
  if (a.pay_method && !PAY_METHODS.includes(a.pay_method)) throw err(`pay_method must be one of ${PAY_METHODS.join(', ')}`);
  // Optional per-visit invoice/estimate: visit_id must belong to job_id. Default (null) = job-level, as before.
  const visitId = a.visit_id ? +a.visit_id : null;
  if (visitId) {
    if (!a.job_id) throw err('visit_id needs job_id');
    if (!(await one(env, 'SELECT 1 x FROM job_visits WHERE id=? AND job_id=?', visitId, a.job_id))) throw err('visit_id is not a visit on this job', 404);
  }
  const defaults = await business(env);
  if (kind==='invoice' && a.payment_terms===undefined && defaults.terms) a={...a,payment_terms:defaults.terms};
  const dates = checkDocDates(a, { issue_date: azToday() });
  const jobPo = a.job_id ? (await optionalColumn(env, 'SELECT customer_po FROM jobs WHERE id=?', a.job_id))?.customer_po : null;
  const po = clipOffice(a.customer_po !== undefined ? a.customer_po : jobPo, 80);
  let r;
  try {
    r = await env.DB.prepare("INSERT INTO documents (kind,number,job_id,customer_id,tax_rate,notes,created_by,pay_method,issue_date,payment_terms,due_date,customer_po) VALUES (?,'pending',?,?,?,?,?,?,?,?,?,?) RETURNING id")
      .bind(kind, a.job_id ?? null, customer, parseTaxRate(a.tax_rate, defaults.tax), a.notes ?? null, actorLabel(actor), a.pay_method ?? null, dates.issue_date, dates.payment_terms, dates.due_date, po).first();
  } catch (e) {
    if (!/no such column|no column named/i.test(String(e?.message || e))) throw e;
    r = await env.DB.prepare("INSERT INTO documents (kind,number,job_id,customer_id,tax_rate,notes,created_by,pay_method,issue_date,payment_terms,due_date) VALUES (?,'pending',?,?,?,?,?,?,?,?,?) RETURNING id")
      .bind(kind, a.job_id ?? null, customer, parseTaxRate(a.tax_rate, defaults.tax), a.notes ?? null, actorLabel(actor), a.pay_method ?? null, dates.issue_date, dates.payment_terms, dates.due_date).first();
  }
  const custEx = (await one(env, 'SELECT tax_exempt FROM customers WHERE id=?', customer))?.tax_exempt;
  const exempt = a.tax_exempt != null && actor.type === 'user' && actor.role === 'admin' ? (a.tax_exempt ? 1 : 0) : (custEx ? 1 : 0);
  if (exempt) await env.DB.prepare('UPDATE documents SET tax_exempt=1 WHERE id=?').bind(r.id).run();
  // INV-10001 / EST-10001, then -2, -3 for later documents on the same job.
  const number = await assignDocumentNumber(env, { kind, job_id: a.job_id ?? null, customer_id: customer, id: r.id });
  await env.DB.prepare('UPDATE documents SET number=?, visit_id=? WHERE id=?').bind(number, visitId, r.id).run();
  for (const l of a.lines || []) await addLine(env, actor, { document_id: r.id, ...l }, ctx, true);
  await audit(env, actor, ctx, `${kind}.create`, 'document', r.id, { number, job_id: a.job_id, customer_id: customer, lines: (a.lines || []).length });
  if (kind === 'invoice' && a.job_id) await autoAttachToDocument(env, { id: r.id, kind, job_id: a.job_id }, actorLabel(actor));
  const jobRow = a.job_id ? await one(env, 'SELECT job_number FROM jobs WHERE id=?', a.job_id) : null;
  await emit(env, 'invoice.draft_saved', { document_id: r.id, kind, number, job_id: a.job_id ?? null, job_no: jobNo(jobRow), saved_by: actorLabel(actor) });
  return getDocument(env, { type: 'agent', scopes: ['read'] }, { id: r.id });
}
/** Part markup: receipt +25% for $1-$500, +20% outside that range; keep the book price if it is already >20% over the receipt. */
export function partMarkup(receipt, bookPrice) {
  const r = +receipt;
  if (!(r > 0)) throw err('receipt_cost must be greater than 0');
  const pct = r >= 1 && r <= 500 ? 25 : 20;
  const marked = Math.round(r * (1 + pct / 100) * 100) / 100;
  const keep = bookPrice != null && bookPrice > r * 1.2;
  return { receipt_cost: r, markup_pct: pct, marked_up_price: marked, book_price: bookPrice ?? null, unit_price: keep ? bookPrice : marked, kept_book_price: keep };
}
const tierFor = (hasPlan, payMethod, wf) => (hasPlan || payMethod === 'cash' || payMethod === 'plan') ? 'lower' : 'regular';
/** Price book search over name + SKU + aliases, ranked. Exact name/SKU/alias = 100, prefix 80, word prefix 60, contains 40. */
export async function searchBook(env, q, opts = {}) {   // opts.status: active (default) | inactive | all; opts.wide: also search description, category and supplier SKU
  q = String(q || '').trim().toLowerCase();
  const st = opts.status === 'all' ? '' : opts.status === 'inactive' ? 'WHERE active=0' : 'WHERE active=1';
  const rows = await all(env, `SELECT * FROM price_book ${st} ORDER BY kind, name`);
  if (!q) return rows.map(r => ({ ...r, score: 0 }));
  const out = [];
  for (const r of rows) {
    const keys = [r.name, r.sku, ...(r.aliases || '').split(',')].map(x => (x || '').trim().toLowerCase()).filter(Boolean);
    let sc = 0;
    if (opts.wide) for (const k of [r.description, r.category, ...(opts.costs ? [r.supplier_sku, r.vendor] : [])].map(x => (x || '').toLowerCase())) if (k && k.includes(q)) sc = Math.max(sc, k === q ? 70 : 30);
    for (const k of keys) {
      if (k === q) sc = Math.max(sc, 100);
      else if (k.startsWith(q)) sc = Math.max(sc, 80);
      else if (k.split(/[\s/]+/).some(w => w.startsWith(q))) sc = Math.max(sc, 60);
      else if (k.includes(q)) sc = Math.max(sc, 40);
    }
    if (sc) out.push({ ...r, score: sc });
  }
  return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
async function lookupBook(env, a) {
  if (a.price_book_id) return one(env, 'SELECT * FROM price_book WHERE id=? AND active=1', a.price_book_id);
  if (a.item) {
    const q = String(a.item).trim();
    const hits = await searchBook(env, q);
    // exact name/SKU/alias wins; otherwise it must be unambiguous. "ser" is an alias for Service Call/Diagnostic.
    if (hits.length > 1 && (hits[0].score < 100 || hits[1].score >= 100)) throw err(`"${q}" matches several price book items (${hits.slice(0, 5).map(h => h.name).join('; ')}). Be more specific (SKU or full name) or pass price_book_id.`, 409);
    return hits[0] || null;
  }
  return null;
}
export async function addLine(env, actor, a, ctx, quiet) {
  await mustInvoiceOrTechDraft(env, actor, { document_id: a.document_id });
  const d = await one(env, 'SELECT status,customer_id,pay_method FROM documents WHERE id=?', a.document_id);
  if (!d) throw err('Document not found', 404);
  if (d.status !== 'draft') throw err('Only draft documents can be edited', 409);
  const book = await lookupBook(env, a);
  if ((a.price_book_id || a.item) && !book) throw err('Price book item not found', 404);
  let description = a.description, price = num(a.unit_price), tier = 'custom', receipt = num(a.receipt_cost), name = a.name || null;
  const isTech = actor.type === 'user' && actor.role === 'tech';
  let useMarkup = false, manualPrice = 0;
  if (book) {
    name = name || book.name;
    description = description || book.description || book.name;
    const wf = await getWorkflow(env);
    const hasPlan = !!(await one(env, `SELECT 1 x FROM agreements WHERE customer_id=? AND ${currentPlanSql()}`, d.customer_id));
    const want = a.price_tier || tierFor(hasPlan, d.pay_method, wf);   // regular by default; lower only for plan customers / cash
    if (book.kind === 'part') {
      if (receipt != null) { const m = partMarkup(receipt, price ?? (book.regular_price || null)); price = m.unit_price; tier = 'custom'; }
      else if (price == null) price = book.regular_price ?? 0;   // $0 part item: editable price
      else tier = 'custom';
    } else if (price == null) {
      price = want === 'lower' && book.lower_price != null ? book.lower_price : book.regular_price;
      tier = want === 'lower' && book.lower_price != null ? 'lower' : 'regular';
      if (price == null) throw err(`Price for "${book.name}" is not set in the price book (placeholder). Pass unit_price or ask the office to set it.`, 409);
    }
  } else {
    // Custom line only: Use markup (default when a receipt is sent and no unit price) or a typed price.
    if (a.use_markup == null) useMarkup = receipt != null && (a.unit_price === undefined || a.unit_price === null || a.unit_price === '');
    else useMarkup = !!(a.use_markup && a.use_markup !== '0' && a.use_markup !== 'false');
    if (useMarkup) {
      if (receipt == null) throw err('What you paid is required when using markup', 400);
      price = partMarkup(receipt, null).unit_price;
      manualPrice = 0;
    } else if (a.unit_price !== undefined && a.unit_price !== null && a.unit_price !== '') {
      manualPrice = 1;
    }
  }
  if (!description) throw err('description (or price_book_id / item) is required');
  // Price book items keep their set price for techs. Custom + Use markup uses the computed sell price (cost/markup stay internal).
  if (!useMarkup && !(book && isTech) && a.unit_price !== undefined && a.unit_price !== null && a.unit_price !== '') {
    const given = moneyCents(a.unit_price);
    if (given == null) throw err('unit_price must be a number');
    price = given;
  }
  let qty;
  if (a.qty === undefined || a.qty === null || a.qty === '') qty = 1;
  else { qty = num(a.qty); if (qty == null) throw err('qty must be a number'); }
  if (Math.abs(qty) > MAX_QTY) throw err('qty is too large');
  if (!(qty > 0) && !(a.allow_negative && qty < 0)) throw err('qty must be greater than 0');
  if (price != null && price < 0 && !a.allow_negative) throw err('unit_price cannot be negative');
  if (price != null && Math.abs(price) > MAX_UNIT_PRICE) throw err('unit_price is too large');
  if (price != null) price = moneyCents(price);
  const taxable = a.taxable === false || a.taxable === 0 ? 0 : (a.taxable === undefined && book && book.taxable === 0 ? 0 : 1);
  // internal cost snapshot (staff only): the part receipt if there is one, else the price book cost at this moment; an admin may type it
  let unitCost = receipt ?? (book?.cost ?? null);
  if (a.unit_cost !== undefined && a.unit_cost !== null && a.unit_cost !== '' && canSeeCost(actor)) { const uc = num(a.unit_cost); if (uc == null || uc < 0) throw err('unit_cost must be a number, 0 or more'); unitCost = uc; }
  const r = await env.DB.prepare('INSERT INTO line_items (document_id,description,qty,unit_price,taxable,price_book_id,price_tier,receipt_cost,name,unit_cost,cost_category,manual_price,use_markup) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id')
    .bind(a.document_id, description, qty, price ?? 0, taxable, book?.id ?? null, tier, receipt, name, unitCost, book?.cost_category ?? null, manualPrice ? 1 : 0, book ? null : (useMarkup ? 1 : (manualPrice ? 0 : null))).first();
  try { await env.DB.prepare('UPDATE line_items SET visit_id=(SELECT visit_id FROM documents WHERE id=?) WHERE id=?').bind(a.document_id, r.id).run(); } catch { /* pre-0023 */ }
  const jobId = (await one(env, 'SELECT job_id FROM documents WHERE id=?', a.document_id))?.job_id;
  if (jobId) await clearInvoicePrompt(env, jobId);
  if (!quiet) { await audit(env, actor, ctx, 'document.add_line', 'document', a.document_id, { line_id: r.id, name, description, qty, unit_price: price, taxable, price_book_id: book?.id ?? null, price_tier: tier, manual_price: manualPrice ? 1 : 0 });
    await emit(env, 'invoice.draft_saved', { document_id: a.document_id, line_added: description, saved_by: actorLabel(actor) }); }
  await reconcileDocumentStock(env, actor, a.document_id, [book?.id]);
  return quiet ? r : getDocument(env, { type: 'agent', scopes: ['read'] }, { id: a.document_id });
}
/** Edit a line on a draft (qty, price, description, taxable, or re-point at a price book item). Totals are always recomputed on the server. */
export async function updateLine(env, actor, a, ctx) {
  await mustInvoiceOrTechDraft(env, actor, { document_id: a.document_id });
  const d = await one(env, 'SELECT status FROM documents WHERE id=?', a.document_id);
  if (!d) throw err('Document not found', 404);
  if (d.status !== 'draft') throw err('Only draft documents can be edited', 409);
  const l = await one(env, 'SELECT * FROM line_items WHERE id=? AND document_id=?', a.line_id, a.document_id);
  if (!l) throw err('Line not found', 404);
  const before = await getDocument(env, actor, { id: a.document_id });
  const next = { ...l };
  if (a.price_book_id || a.item) {
    const book = await lookupBook(env, a);
    if (!book) throw err('Price book item not found', 404);
    next.price_book_id = book.id; next.unit_cost = book.cost ?? null; next.cost_category = book.cost_category ?? null; next.name = book.name; next.description = a.description || book.description || book.name;
    if (a.unit_price === undefined) { if (book.regular_price == null) throw err(`Price for "${book.name}" is not set in the price book`, 409); next.unit_price = book.regular_price; next.price_tier = 'regular'; }
    if (a.taxable === undefined) next.taxable = book.taxable === 0 ? 0 : 1;
  }
  if (a.name !== undefined) next.name = a.name || null;
  if (a.description !== undefined) { if (!String(a.description).trim()) throw err('description cannot be empty'); next.description = String(a.description); }
  if (a.qty !== undefined) {
    const q = num(a.qty);
    if (q == null) throw err('qty must be a number');
    if (Math.abs(q) > MAX_QTY) throw err('qty is too large');
    if (!(q > 0) && !(a.allow_negative && q < 0)) throw err('qty must be greater than 0');
    next.qty = q;
  }
  const isTech = actor.type === 'user' && actor.role === 'tech';
  if (next.price_book_id && isTech && a.unit_price !== undefined) throw err('Price book items keep their set price', 403);
  if (!next.price_book_id && a.use_markup != null) {
    const on = !!(a.use_markup && a.use_markup !== '0' && a.use_markup !== 'false');
    if (on) {
      const receipt = num(a.receipt_cost) ?? num(l.receipt_cost);
      if (receipt == null) throw err('What you paid is required when using markup', 400);
      const m = partMarkup(receipt, null);
      next.unit_price = m.unit_price;
      next.receipt_cost = m.receipt_cost;
      next.manual_price = 0;
      next.use_markup = 1;
      next.price_tier = 'custom';
    } else {
      next.manual_price = 1;
      next.use_markup = 0;
    }
  }
  if (a.unit_price !== undefined) {
    if (next.price_book_id && isTech) throw err('Price book items keep their set price', 403);
    const u = moneyCents(a.unit_price);
    if (u == null) throw err('unit_price must be a number');
    if (u < 0 && !a.allow_negative) throw err('unit_price cannot be negative');
    if (Math.abs(u) > MAX_UNIT_PRICE) throw err('unit_price is too large');
    // Custom + Use markup already set the computed price above; don't let a typed price overwrite it.
    const markupOn = !next.price_book_id && a.use_markup != null && !!(a.use_markup && a.use_markup !== '0' && a.use_markup !== 'false');
    if (!markupOn) {
      next.unit_price = u;
      if (a.price_book_id === undefined) next.price_tier = 'custom';
      if (!next.price_book_id) { next.manual_price = 1; next.use_markup = 0; }
    }
  }
  if (a.taxable !== undefined) next.taxable = a.taxable === false || a.taxable === 0 ? 0 : 1;
  if (a.unit_cost !== undefined && canSeeCost(actor)) { const uc = a.unit_cost === null || a.unit_cost === '' ? null : num(a.unit_cost); if (uc !== null && (uc == null || uc < 0)) throw err('unit_cost must be a number, 0 or more'); next.unit_cost = uc; }
  await env.DB.prepare('UPDATE line_items SET name=?, description=?, qty=?, unit_price=?, taxable=?, price_book_id=?, price_tier=?, unit_cost=?, cost_category=?, receipt_cost=?, manual_price=?, use_markup=? WHERE id=?')
    .bind(next.name ?? null, next.description, next.qty, next.unit_price, next.taxable, next.price_book_id ?? null, next.price_tier ?? null, next.unit_cost ?? null, next.cost_category ?? null, next.receipt_cost ?? null, next.manual_price ? 1 : 0, next.price_book_id ? null : (next.use_markup == null ? null : (next.use_markup ? 1 : 0)), l.id).run();
  const after = await getDocument(env, actor, { id: a.document_id });
  await audit(env, actor, ctx, 'document.update_line', 'document', a.document_id, { line_id: l.id,
    changes: diffFields(l, next, ['name', 'description', 'qty', 'unit_price', 'taxable', 'price_book_id', 'price_tier', 'manual_price', 'use_markup']),
    manual_price: next.manual_price ? 1 : 0,
    total_before: before.totals.total, total_after: after.totals.total });
  await emit(env, 'invoice.draft_saved', { document_id: a.document_id, line_updated: l.id, saved_by: actorLabel(actor) });
  await reconcileDocumentStock(env, actor, a.document_id, [l.price_book_id, next.price_book_id]);
  return after;
}
/** Markup helper: with line_id it sets that line's price from the receipt; otherwise it just calculates. */
export async function applyPartMarkup(env, actor, a, ctx) {
  must(actor, 'invoice');
  if (!a.line_id) return partMarkup(a.receipt_cost, num(a.book_price));
  const l = await one(env, 'SELECT l.*, d.status dstatus FROM line_items l JOIN documents d ON d.id=l.document_id WHERE l.id=? AND l.document_id=?', a.line_id, a.document_id);
  if (!l) throw err('Line not found', 404);
  if (l.dstatus !== 'draft') throw err('Only draft documents can be edited', 409);
  const book = l.price_book_id ? await one(env, 'SELECT regular_price FROM price_book WHERE id=?', l.price_book_id) : null;
  const m = partMarkup(a.receipt_cost, num(a.book_price) ?? (book?.regular_price > 0 ? book.regular_price : null));
  await env.DB.prepare("UPDATE line_items SET unit_price=?, receipt_cost=?, price_tier='custom' WHERE id=?").bind(m.unit_price, m.receipt_cost, a.line_id).run();
  await audit(env, actor, ctx, 'document.part_markup', 'document', a.document_id, { line_id: a.line_id, ...m });
  return { ...m, document: await getDocument(env, actor, { id: a.document_id }) };
}
export async function removeLine(env, actor, a, ctx) {
  await mustInvoiceOrTechDraft(env, actor, { document_id: a.document_id });
  if (actor.type === 'agent' && !a.user_requested) throw err('Delete line items only when the tech/office asked you to; pass user_requested=true', 403);
  const d = await one(env, 'SELECT status FROM documents WHERE id=?', a.document_id);
  if (d?.status !== 'draft') throw err('Only draft documents can be edited', 409);
  const gone = await one(env, 'SELECT description,qty,unit_price,price_book_id FROM line_items WHERE id=? AND document_id=?', a.line_id, a.document_id);
  await env.DB.prepare('DELETE FROM line_items WHERE id=? AND document_id=?').bind(a.line_id, a.document_id).run();
  await audit(env, actor, ctx, 'document.remove_line', 'document', a.document_id, { line_id: a.line_id, removed: gone });
  await reconcileDocumentStock(env, actor, a.document_id, [gone?.price_book_id]);
  return getDocument(env, actor, { id: a.document_id });
}
export async function updateDocument(env, actor, a, ctx) {   // = "Save Progress"
  await mustInvoiceOrTechDraft(env, actor, { document_id: a.id }); noNotify(actor, a);
  const d = await one(env, 'SELECT * FROM documents WHERE id=?', a.id);
  if (d?.status !== 'draft') throw err('Only draft documents can be edited', 409);
  if (a.pay_method && !PAY_METHODS.includes(a.pay_method)) throw err(`pay_method must be one of ${PAY_METHODS.join(', ')}`);
  if (a.tax_rate !== undefined && a.tax_rate !== null && a.tax_rate !== '') parseTaxRate(a.tax_rate);
  if (a.tax_exempt != null && !(actor.role === 'admin' || (actor.type === 'user' && actor.role === 'admin'))) {
    if (!!a.tax_exempt !== !!d.tax_exempt) throw err('Only the office can change tax exempt', 403);
  }
  let dType = d.discount_type, dVal = d.discount_value;
  if (a.discount_type !== undefined || a.discount_value !== undefined) {
    const t = a.discount_type === undefined ? d.discount_type : (a.discount_type === 'none' || a.discount_type === '' ? null : a.discount_type);
    if (t !== null && !['percent', 'amount'].includes(t)) throw err('discount_type must be percent, amount or none');
    const v = t === null ? 0 : (a.discount_value === undefined ? d.discount_value : num(a.discount_value));
    if (t !== null && (v == null || v < 0)) throw err('discount_value must be 0 or more');
    if (t === 'percent' && v > 100) throw err('A percent discount cannot be more than 100');
    dType = t; dVal = v;
  }
  const before = await getDocument(env, actor, { id: a.id });
  const dts = checkDocDates(a, d);
  await env.DB.prepare('UPDATE documents SET tax_rate=coalesce(?,tax_rate), notes=coalesce(?,notes), pay_method=coalesce(?,pay_method), discount_type=?, discount_value=?, issue_date=?, payment_terms=?, due_date=?, invoice_name=?, customer_po=? WHERE id=?')
    .bind(num(a.tax_rate), a.notes ?? null, a.pay_method ?? null, dType, dVal ?? 0, dts.issue_date, dts.payment_terms, dts.due_date, a.invoice_name === undefined ? (d.invoice_name ?? null) : (String(a.invoice_name || '').trim().slice(0, 80) || null), a.customer_po === undefined ? (d.customer_po ?? null) : clipOffice(a.customer_po, 80), a.id).run();
  if (a.tax_exempt != null && (actor.role === 'admin' || (actor.type === 'user' && actor.role === 'admin'))) {
    await env.DB.prepare('UPDATE documents SET tax_exempt=? WHERE id=?').bind(a.tax_exempt ? 1 : 0, a.id).run();
  }
  if (a.pay_method) {   // re-price book lines: regular for check/card, lower for cash and maintenance-plan customers
    const hasPlan = !!(await one(env, `SELECT 1 x FROM agreements WHERE customer_id=? AND ${currentPlanSql()}`, d.customer_id));
    const tier = tierFor(hasPlan, a.pay_method);
    for (const l of await all(env, "SELECT l.id,p.regular_price,p.lower_price FROM line_items l JOIN price_book p ON p.id=l.price_book_id WHERE l.document_id=? AND l.price_tier IN ('regular','lower') AND p.kind='service'", a.id)) {
      const price = tier === 'lower' && l.lower_price != null ? l.lower_price : l.regular_price;
      if (price != null) await env.DB.prepare('UPDATE line_items SET unit_price=?, price_tier=? WHERE id=?').bind(price, tier === 'lower' && l.lower_price != null ? 'lower' : 'regular', l.id).run();
    }
  }
  const after = await getDocument(env, actor, { id: a.id });
  await audit(env, actor, ctx, 'document.save_progress', 'document', a.id, { ...a,
    changes: diffFields(d, { tax_rate: num(a.tax_rate) ?? d.tax_rate, notes: a.notes ?? d.notes, pay_method: a.pay_method ?? d.pay_method, discount_type: dType, discount_value: dVal ?? 0 }, ['tax_rate', 'notes', 'pay_method', 'discount_type', 'discount_value']),
    total_before: before.totals.total, total_after: after.totals.total });
  await emit(env, 'invoice.draft_saved', { document_id: a.id, saved_by: actorLabel(actor) });
  return after;
}
export async function finalizeDocument(env, actor, a, ctx) {
  if (actor.type === 'agent') throw err(DRAFT_ONLY, 403);
  if (!can(actor, 'admin')) { // v40.5: a tech may finalize their OWN job's proposal (estimate) only; invoices stay office-only
    const x = await one(env, 'SELECT kind, job_id FROM documents WHERE id=?', a.id);
    const j = x?.kind === 'estimate' && x.job_id ? await one(env, 'SELECT id, tech_id FROM jobs WHERE id=?', x.job_id) : null;
    if (!j || !(await techOnJob(env, j, actor.id))) throw err('Not allowed for your role', 403);
  }
  const d = await getDocument(env, actor, { id: a.id });
  if (d.status !== 'draft') throw err(`Document is ${d.status}, not draft`, 409);
  if (!d.lines.length) throw err('Add at least one line item first', 409);
  const status = 'final';
  await env.DB.prepare("UPDATE documents SET status=?, finalized_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?").bind(status, a.id).run();
  await audit(env, actor, ctx, 'document.finalize', 'document', a.id, { status, total: d.totals.total });
  return getDocument(env, actor, { id: a.id });
}
export async function approveDocument(env, actor, a, ctx) {
  must(actor, 'admin');
  const d = await one(env, 'SELECT status FROM documents WHERE id=?', a.id);
  if (d?.status !== 'pending_approval') throw err('Document is not waiting for approval', 409);
  await env.DB.prepare("UPDATE documents SET status='final' WHERE id=?").bind(a.id).run();
  await audit(env, actor, ctx, 'document.approve', 'document', a.id);
  return getDocument(env, actor, { id: a.id });
}
const MARKS = { invoice: { sent: ['final'], paid: ['final', 'sent', 'partial'], void: ['draft', 'pending_approval', 'final', 'sent'] },
  estimate: { sent: ['final'], accepted: ['final', 'sent'], declined: ['final', 'sent'], void: ['draft', 'pending_approval', 'final', 'sent'] } };
export const PAYMENT_METHODS = ['check', 'cash', 'card', 'plan', 'other'];
const azDate = () => new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);
/** Record a payment (office only; nothing is processed). Status becomes partial, then paid when the balance reaches zero. */
export async function recordPayment(env, actor, a, ctx) {
  if (actor.type === 'agent') throw err(DRAFT_ONLY, 403);
  must(actor, 'admin');
  const d = await getDocument(env, actor, { id: a.id });
  if (d.kind !== 'invoice') throw err('Payments are recorded on invoices, not estimates', 409);
  if (!['final', 'sent', 'partial'].includes(d.status)) throw err(`Cannot record a payment on an invoice that is ${d.display_status}${d.status === 'draft' ? ' (finalize it first)' : ''}`, 409);
  const amt = num(a.amount) ?? d.totals.balance;
  if (!(amt > 0)) throw err('amount must be greater than 0');
  if (Math.round(amt * 100) > Math.round(d.totals.balance * 100)) throw err(`Payment ${amt.toFixed(2)} is more than the balance due ${d.totals.balance.toFixed(2)}`, 409);
  const method = a.method || d.pay_method || 'other';
  if (!PAYMENT_METHODS.includes(method)) throw err(`method must be one of ${PAYMENT_METHODS.join(', ')}`);
  const paidAt = a.paid_at || azDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidAt)) throw err('paid_at must be YYYY-MM-DD');
  const payKey = String(a.idempotency_key || ctx?.idempotency_key || '').trim().slice(0, 200) || null;
  if (payKey) {
    try {
      const existing = await one(env, 'SELECT id, document_id FROM payments WHERE idempotency_key=?', payKey);
      if (existing) {
        if (+existing.document_id !== +a.id) throw err('This payment key was already used on another invoice', 409);
        return getDocument(env, actor, { id: a.id });
      }
    } catch (e) { if (e.status) throw e; if (!/no such column/i.test(String(e?.message || e))) throw e; }
  }
  const centsAmt = Math.round(amt * 100) / 100;
  const total = Math.round(d.totals.total * 100) / 100;
  const stamp = actorStamp(actor, ctx);
  const insertSql = payKey
    ? `INSERT INTO payments (document_id,customer_id,amount,method,reference,paid_at,recorded_by,provider,idempotency_key)
       SELECT ?,?,?,?,?,?,?,?,?
       WHERE round(? - coalesce((SELECT sum(amount - coalesce(refunded_amount,0)) FROM payments WHERE document_id=? AND coalesce(mode,'live')='live'),0), 2) >= round(?, 2)`
    : `INSERT INTO payments (document_id,customer_id,amount,method,reference,paid_at,recorded_by,provider)
       SELECT ?,?,?,?,?,?,?,?
       WHERE round(? - coalesce((SELECT sum(amount - coalesce(refunded_amount,0)) FROM payments WHERE document_id=? AND coalesce(mode,'live')='live'),0), 2) >= round(?, 2)`;
  const insertBinds = payKey
    ? [a.id, d.customer_id, centsAmt, method, a.reference ?? null, paidAt, actorLabel(actor), 'manual', payKey, total, a.id, centsAmt]
    : [a.id, d.customer_id, centsAmt, method, a.reference ?? null, paidAt, actorLabel(actor), 'manual', total, a.id, centsAmt];
  const paidAfter = `coalesce((SELECT sum(amount - coalesce(refunded_amount,0)) FROM payments WHERE document_id=? AND coalesce(mode,'live')='live'),0)`;
  const nextStatus = d.totals.total - (d.totals.paid + centsAmt) <= 0.004 ? 'paid' : 'partial';
  try {
    const batch = [
      env.DB.prepare(insertSql).bind(...insertBinds),
      env.DB.prepare(`UPDATE documents SET status=? WHERE id=? AND ${paidAfter} > 0`).bind(nextStatus, a.id, a.id),
      env.DB.prepare('INSERT INTO audit_log (actor_type,actor_name,agent_id,via,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?,?,?)')
        .bind(stamp.actor_type, stamp.actor_name, stamp.agent_id ?? actor?.agent_id ?? null, stamp.via, 'payment.record', 'document', a.id,
          JSON.stringify({ amount: centsAmt, method, reference: a.reference ?? null, status_from: d.status, status_to: nextStatus, idempotency_key: payKey }).slice(0, 8000)),
    ];
    const results = await env.DB.batch(batch);
    if (!results[0]?.meta?.changes) {
      if (payKey) {
        const existing = await one(env, 'SELECT id, document_id FROM payments WHERE idempotency_key=?', payKey);
        if (existing && +existing.document_id === +a.id) return getDocument(env, actor, { id: a.id });
      }
      const fresh = await getDocument(env, actor, { id: a.id });
      throw err(`Payment ${centsAmt.toFixed(2)} is more than the balance due ${fresh.totals.balance.toFixed(2)}`, 409);
    }
  } catch (e) {
    if (e.status) throw e;
    if (payKey && /unique|constraint/i.test(String(e?.message || e))) {
      const existing = await one(env, 'SELECT id, document_id FROM payments WHERE idempotency_key=?', payKey);
      if (existing && +existing.document_id === +a.id) return getDocument(env, actor, { id: a.id });
    }
    if (/no such column/i.test(String(e?.message || e))) {
      const pay = await env.DB.prepare('INSERT INTO payments (document_id,customer_id,amount,method,reference,paid_at,recorded_by,provider) VALUES (?,?,?,?,?,?,?,?) RETURNING id')
        .bind(a.id, d.customer_id, centsAmt, method, a.reference ?? null, paidAt, actorLabel(actor), 'manual').first();
      const after = await getDocument(env, actor, { id: a.id });
      const st = statusAfterPayment(after.totals.total, after.totals.paid) || d.status;
      if (st !== d.status) await env.DB.prepare('UPDATE documents SET status=? WHERE id=?').bind(st, a.id).run();
      await audit(env, actor, ctx, 'payment.record', 'document', a.id, { payment_id: pay.id, amount: amt, method, reference: a.reference ?? null, status_from: d.status, status_to: st, balance_after: after.totals.balance });
      return getDocument(env, actor, { id: a.id });
    }
    throw e;
  }
  return getDocument(env, actor, { id: a.id });
}
export async function markDocument(env, actor, a, ctx) {   // present / send / paid / void: office only
  if (actor.type === 'agent') throw err(DRAFT_ONLY, 403);
  must(actor, 'admin');
  const d = await one(env, 'SELECT kind,status FROM documents WHERE id=?', a.id);
  if (!d) throw err('Document not found', 404);
  const allowed = MARKS[d.kind][a.status];
  if (!allowed) throw err(`status must be one of ${Object.keys(MARKS[d.kind]).join(', ')}`);
  if (!allowed.includes(d.status)) throw err(`Cannot mark ${d.kind} ${a.status} from ${d.status}${d.status === 'pending_approval' ? ' (waiting for office approval)' : ''}`, 409);
  if (a.status === 'void') {
    const n = await one(env, 'SELECT count(*) n FROM payments WHERE document_id=?', a.id);
    if (n.n) throw err('This invoice has payments recorded, so it cannot be voided', 409);
    try { await env.DB.prepare('UPDATE invoice_view_tokens SET revoked_at=? WHERE document_id=? AND revoked_at IS NULL').bind(new Date().toISOString().replace(/\.\d+Z$/, 'Z'), a.id).run(); }
    catch (e) { if (!String(e?.message || e).includes('no such table')) throw e; }
  }
  if (a.status === 'declined') {
    try { await env.DB.prepare('UPDATE invoice_view_tokens SET revoked_at=? WHERE document_id=? AND revoked_at IS NULL').bind(new Date().toISOString().replace(/\.\d+Z$/, 'Z'), a.id).run(); }
    catch (e) { if (!String(e?.message || e).includes('no such table')) throw e; }
  }
  if (d.kind === 'invoice' && a.status === 'paid') {   // "Record paid" = pay the remaining balance (or a.amount)
    const doc = await getDocument(env, actor, { id: a.id });
    if (doc.totals.balance > 0) return recordPayment(env, actor, { ...a, id: a.id, amount: num(a.amount) ?? doc.totals.balance }, ctx);
    await env.DB.prepare("UPDATE documents SET status='paid' WHERE id=?").bind(a.id).run();
  } else {
    await env.DB.prepare('UPDATE documents SET status=? WHERE id=?').bind(a.status, a.id).run();
  }
  await audit(env, actor, ctx, `document.mark_${a.status}`, 'document', a.id, { from: d.status });
  if (a.status === 'void' || a.status === 'canceled' || d.status === 'void') await reconcileDocumentStock(env, actor, a.id);
  return getDocument(env, actor, { id: a.id });
}
/** Estimate -> invoice: copies the lines (with price book links), tax, discount and pay method into a NEW draft invoice, links it back, and marks the estimate accepted. */
export async function convertDocument(env, actor, a, ctx) {
  if (actor.type === 'agent') throw err(DRAFT_ONLY, 403);
  const srcRow = await one(env, 'SELECT job_id, kind, status FROM documents WHERE id=?', a.id);
  if (!srcRow) throw err('Document not found', 404);
  if (!(actor.type === 'user' && actor.role === 'tech')) must(actor, 'admin');
  else {   // a tech may convert a SIGNED proposal on a job they are assigned to
    if (srcRow.status !== 'accepted') throw err('Techs can convert a proposal once it is signed', 403);
    if (!srcRow.job_id) throw err('Not allowed for your role', 403);
    const jb = await one(env, 'SELECT id, tech_id FROM jobs WHERE id=?', srcRow.job_id);
    if (!jb || !(await techOnJob(env, jb, actor.id))) throw err('Not your job', 403);
  }
  const src = await getDocument(env, { type: 'agent', scopes: ['read'] }, { id: a.id, internal: true });
  if (src.kind !== 'estimate') throw err('Only an estimate/proposal can be converted to an invoice', 409);
  if (!['final', 'sent', 'accepted'].includes(src.status)) throw err(`Cannot convert an estimate that is ${src.display_status}. Finalize it first.`, 409);
  if (!src.lines.length) throw err('The estimate has no line items', 409);
  const dup = await one(env, "SELECT id,number FROM documents WHERE source_document_id=? AND status!='void' ORDER BY id LIMIT 1", a.id);
  if (dup) throw err(`This estimate was already converted to ${dup.number}`, 409, { document_id: dup.id, number: dup.number });
  const r = await env.DB.prepare("INSERT INTO documents (kind,number,job_id,customer_id,tax_rate,tax_exempt,notes,created_by,pay_method,discount_type,discount_value,source_document_id,issue_date,payment_terms,due_date,visit_id) VALUES ('invoice','pending',?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id")
    .bind(src.job_id, src.customer_id, src.tax_rate, src.tax_exempt ? 1 : 0, src.notes ?? null, actorLabel(actor), src.pay_method ?? null, src.discount_type ?? null, src.discount_value ?? 0, src.id, src.issue_date ?? null, src.payment_terms ?? null, src.due_date ?? null, src.visit_id ?? null).first();
  const number = await assignDocumentNumber(env, { kind: 'invoice', job_id: src.job_id, customer_id: src.customer_id, id: r.id });
  await env.DB.prepare('UPDATE documents SET number=?, customer_po=? WHERE id=?').bind(number, src.customer_po ?? null, r.id).run();
  for (const l of src.lines)
    await env.DB.prepare('INSERT INTO line_items (document_id,description,qty,unit_price,taxable,price_book_id,price_tier,receipt_cost,name,unit_cost,cost_category,manual_price,use_markup) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(r.id, l.description, l.qty, l.unit_price, l.taxable, l.price_book_id ?? null, l.price_tier ?? null, l.receipt_cost ?? null, l.name ?? null, l.unit_cost ?? null, l.cost_category ?? null, l.manual_price ? 1 : 0, l.use_markup == null ? null : (l.use_markup ? 1 : 0)).run();
  if (src.status !== 'accepted') await env.DB.prepare("UPDATE documents SET status='accepted' WHERE id=?").bind(src.id).run();
  await audit(env, actor, ctx, 'estimate.convert', 'document', src.id, { to_document_id: r.id, to_number: number, lines: src.lines.length, status_from: src.status });
  await audit(env, actor, ctx, 'invoice.create', 'document', r.id, { number, from_estimate: src.number, lines: src.lines.length, job_id: src.job_id });
  await reconcileDocumentStock(env, actor, r.id);
  return getDocument(env, actor, { id: r.id });
}


/** Delete a draft or pending_approval proposal/invoice. Finalized, presented, or paid documents must be voided. Agents cannot delete. */
export async function deleteDocument(env, actor, a, ctx) {
  if (actor.type === 'agent') throw err('Assistants/agents cannot delete invoices or proposals', 403);
  const id = +a.id;
  const d = await one(env, 'SELECT * FROM documents WHERE id=?', id);
  if (!d) throw err('Document not found', 404);
  const noun = d.kind === 'estimate' ? 'proposal' : 'invoice';
  if (!['draft', 'pending_approval'].includes(d.status)) {
    throw err(`${d.kind === 'estimate' ? 'Proposals' : 'Invoices'} that have been finalized or sent cannot be deleted. Void it instead.`, 409);
  }
  const pays = await one(env, 'SELECT count(*) n FROM payments WHERE document_id=?', id);
  if (pays?.n) throw err(`This ${noun} has payments recorded, so it cannot be deleted`, 409);
  if (actor.type === 'user' && actor.role === 'tech') {
    if (d.status !== 'draft') throw err('Not allowed for your role', 403);
    if (d.created_by !== actorLabel(actor)) throw err('You can only delete a draft you created', 403);
    if (!d.job_id) throw err('Not allowed for your role', 403);
    const j = await one(env, 'SELECT id, tech_id FROM jobs WHERE id=?', d.job_id);
    if (!j || !(await techOnJob(env, j, actor.id))) throw err('Not your job', 403);
  } else {
    must(actor, 'admin');
  }
  try { await reserveDocumentNumber(env, { kind: d.kind, job_id: d.job_id, customer_id: d.customer_id, number: d.number }); }
  catch (e) { /* number_sequences always exists after 0010; still delete if reserve fails on a missing number */ if (!String(e?.message || e).includes('no such table')) throw e; }
  const at = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  let stockParts = [];
  try { stockParts = (await all(env, 'SELECT DISTINCT price_book_id id FROM line_items WHERE document_id=? AND price_book_id IS NOT NULL', id)).map(x => x.id); } catch { stockParts = []; }
  await env.DB.prepare('DELETE FROM line_items WHERE document_id=?').bind(id).run();
  const ignoreMissing = async (sql, ...args) => {
    try { await env.DB.prepare(sql).bind(...args).run(); }
    catch (e) { const m = String(e?.message || e); if (!/no such table|no such column/i.test(m)) throw e; }
  };
  await ignoreMissing('UPDATE invoice_view_tokens SET revoked_at=? WHERE document_id=? AND revoked_at IS NULL', at, id);
  await ignoreMissing('DELETE FROM invoice_view_tokens WHERE document_id=?', id);
  await env.DB.prepare('UPDATE documents SET source_document_id=NULL WHERE source_document_id=?').bind(id).run();
  await ignoreMissing('UPDATE notes SET document_id=NULL WHERE document_id=?', id);
  await ignoreMissing('UPDATE files SET document_id=NULL WHERE document_id=?', id);
  await ignoreMissing('UPDATE job_checklists SET document_id=NULL WHERE document_id=?', id);
  await ignoreMissing('DELETE FROM job_checklist_docs WHERE document_id=?', id);
  await ignoreMissing('UPDATE invoice_drafts SET document_id=NULL WHERE document_id=?', id);
  await ignoreMissing('DELETE FROM payment_sessions WHERE document_id=?', id);
  await env.DB.prepare('DELETE FROM documents WHERE id=?').bind(id).run();
  await audit(env, actor, ctx, 'document.delete', 'document', id, { number: d.number, kind: d.kind, status: d.status, job_id: d.job_id, customer_id: d.customer_id });
  if (d.kind === 'invoice' && d.job_id) await reconcileJobStock(env, actor, d.job_id, stockParts);
  return { deleted: true, id, number: d.number, kind: d.kind, job_id: d.job_id };
}
export async function listAgreements(env, actor, a = {}) {
  must(actor, 'read');
  const days = +a.due_within_days || 3650;
  const includeAll = a.include_all === true || a.include_all === '1';
  const rows = await all(env, `SELECT g.*, c.name customer, l.address,
      CAST(julianday(g.next_visit_due) - julianday(?) AS INTEGER) days_until_due,
      (SELECT id FROM jobs WHERE agreement_id=g.id AND status NOT IN ('complete','canceled') AND job_status='opened' LIMIT 1) open_job_id
    FROM agreements g JOIN customers c ON c.id=g.customer_id LEFT JOIN locations l ON l.id=g.location_id
    ${includeAll ? '' : `WHERE ${currentPlanSql('g')}`} ORDER BY g.next_visit_due`, azToday());
  const limit = new Date(Date.parse(azToday() + 'T00:00:00Z') + Math.trunc(days) * 86400000).toISOString().slice(0, 10);
  return (await withPlanNextVisits(env, rows))
    .filter(g => (includeAll && g.plan_status !== 'active') || (g.next_visit_due ? g.next_visit_due <= limit : days >= 3650))
    .sort((a, b) => (a.next_visit_due || '9999').localeCompare(b.next_visit_due || '9999'));
}
export async function createAgreement(env, actor, a, ctx) {
  must(actor, 'schedule');
  if (!a.customer_id || !a.plan_name) throw err('customer_id and plan_name are required');
  const r = await env.DB.prepare('INSERT INTO agreements (customer_id,location_id,plan_name,visits_per_year,price,start_date,next_visit_due) VALUES (?,?,?,?,?,?,?) RETURNING id')
    .bind(a.customer_id, a.location_id ?? null, a.plan_name, +a.visits_per_year || 2, num(a.price), a.start_date || azToday(), a.next_visit_due || azToday()).first();
  await audit(env, actor, ctx, 'agreement.create', 'agreement', r.id, a);
  return one(env, 'SELECT * FROM agreements WHERE id=?', r.id);
}
export async function scheduleAgreementVisit(env, actor, a, ctx) {
  must(actor, 'schedule');
  const g = await one(env, 'SELECT * FROM agreements WHERE id=?', a.id);
  if (!g) throw err('Agreement not found', 404);
  if (planStatus(g) === 'cancelled') throw err('This maintenance plan has been cancelled', 409);
  if (planStatus(g) === 'expired') throw err('This maintenance plan has expired', 409);
  const open = await one(env, "SELECT id, job_number FROM jobs WHERE agreement_id=? AND job_status='opened' AND status NOT IN ('complete','canceled')", g.id);
  if (open) throw err(`This agreement already has an open visit: ${jobNo(open)}. Schedule that one instead of creating a duplicate.`, 409);
  const job = await createJob(env, actor, { customer_id: g.customer_id, location_id: g.location_id, agreement_id: g.id, type: 'maintenance', label: 'MAINTENANCE',
    summary: `${g.plan_name} visit`, scheduled_start: a.scheduled_start, tech_id: a.tech_id, duration_min: 90 }, { ...ctx, allowDup: true });
  const serviceWindows = PW.readWindows(g);
  if (serviceWindows.length) {
    // Keep the due window until its visit is completed; creating the job does not complete it.
    const [effective] = await withPlanNextVisits(env, [g]);
    const o = effective?.next_service_window;
    await env.DB.prepare('UPDATE agreements SET next_visit_due=? WHERE id=?').bind(effective?.next_visit_due ?? null, g.id).run();
    return { ...job, maintenance_plan: { id: g.id, plan_name: g.plan_name, ...PW.windowForJob(g, job) } };
  } else if (g.summer_window && g.winter_window) { // v40.3 PPP: next due = the other window after this one
    const base = (g.next_visit_due || azToday()) > azToday() ? g.next_visit_due : azToday();
    await env.DB.prepare('UPDATE agreements SET next_visit_due=? WHERE id=?').bind(nextWindowDue(base, g.summer_window, g.winter_window, true), g.id).run();
  } else {
    const months = Math.round(12 / (g.visits_per_year || 2));
    await env.DB.prepare("UPDATE agreements SET next_visit_due=date(next_visit_due, '+' || ? || ' months') WHERE id=?").bind(months, g.id).run();
  }
  return job;
}


const INVOICE_PROMPT_PENDING = `j.invoice_prompt=1 AND NOT EXISTS (
  SELECT 1 FROM documents d WHERE d.job_id=j.id AND d.kind='invoice' AND d.status!='void'
    AND EXISTS (SELECT 1 FROM line_items li WHERE li.document_id=d.id))`;
const invoicePromptAssign = (uid, alias='j') => `(
  ${alias}.tech_id=${uid}
  OR EXISTS (SELECT 1 FROM job_techs jt WHERE jt.job_id=${alias}.id AND jt.user_id=${uid})
  OR EXISTS (SELECT 1 FROM job_visits v JOIN job_visit_techs vt ON vt.visit_id=v.id WHERE v.job_id=${alias}.id AND vt.user_id=${uid} AND v.deleted_at IS NULL)
)`;

/** Open "fill the invoice" reminders. Techs only see jobs they are assigned to. A draft (or any non-void invoice) with line items counts as done. */
export async function invoicePromptRows(env, actor) {
  const cols = `SELECT j.id,j.job_number job_no,j.summary,c.name customer,u.name tech
    FROM jobs j JOIN customers c ON c.id=j.customer_id LEFT JOIN users u ON u.id=j.tech_id
    WHERE ${INVOICE_PROMPT_PENDING}`;
  if (actor && actor.type === 'user' && actor.role === 'tech') {
    return all(env, `${cols} AND ${invoicePromptAssign('?')} ORDER BY j.actual_end DESC`, actor.id, actor.id, actor.id);
  }
  return all(env, `${cols} ORDER BY j.actual_end DESC`);
}
export async function listInvoicePrompts(env, actor) {
  must(actor, 'read');
  return { items: await invoicePromptRows(env, actor) };
}
export async function clearInvoicePrompt(env, jobId) {
  if (!jobId) return;
  await env.DB.prepare('UPDATE jobs SET invoice_prompt=0 WHERE id=? AND invoice_prompt=1').bind(jobId).run();
}

// ---------------- dashboard & suggestions ----------------

export async function dashboard(env, actor) {
  must(actor, 'read');
  const day = azToday();
  if (isTechActor(actor)) {
    const jobs = await listJobs(env, actor, { date: day });
    const counts = {
      total: jobs.length,
      idle: jobs.filter(j => j.status === 'idle').length,
      en_route: jobs.filter(j => j.status === 'en_route').length,
      at_job: jobs.filter(j => j.status === 'at_job').length,
      complete: jobs.filter(j => j.status === 'complete').length,
      unassigned: 0,
      queue: 0,
      upcoming_maintenance: 0,
    };
    return {
      date: day, counts, jobs, agenda: undefined,
      flags_due: await all(env, `SELECT f.*, u.name assignee, j.job_number job_no, c.name customer FROM flags f JOIN users u ON u.id=f.assignee_id JOIN jobs j ON j.id=f.job_id JOIN customers c ON c.id=j.customer_id
         WHERE f.complete=0 AND f.due_date <= ? AND f.assignee_id=? ORDER BY f.due_date LIMIT 30`, day, actor.id),
      invoice_prompts: await invoicePromptRows(env, actor),
      pending_jobs: [],
      pending_documents: [],
      suggestions: await all(env, `SELECT s.*, j.summary, c.name customer, u.name tech FROM job_suggestions s JOIN jobs j ON j.id=s.job_id JOIN customers c ON c.id=j.customer_id LEFT JOIN users u ON u.id=j.tech_id WHERE s.resolved IS NULL AND j.tech_id=?`, actor.id),
      agreements_due: [],
      open_invoices: { n: 0, amount: 0, overdue_n: 0, overdue_amount: 0 },
    };
  }
  const counts = await one(env, `SELECT count(*) total, sum(status='idle') idle, sum(status='en_route') en_route, sum(status='at_job') at_job,
     sum(status='complete') complete, sum(tech_id IS NULL AND status!='canceled') unassigned FROM jobs WHERE substr(scheduled_start,1,10)=?`, day);
  const queueJobs = await all(env, "SELECT * FROM jobs WHERE job_status='opened' AND status='idle' AND (scheduled_start IS NULL OR tech_id IS NULL)");
  const queueSplit = await splitQueue(env, queueJobs);
  const { queuedVisits } = await import('./visits.js');
  const qv = await queuedVisits(env);
  const visible = new Set(queueSplit.visible.map(j => j.id));
  const deferred = new Set(queueSplit.deferred.map(j => j.id));
  const extraJobIds = [...new Set(qv.map(v => v.job_id).filter(id => !visible.has(id) && !deferred.has(id)))];
  const held = await hasQueueHold(env);
  const extraJobs = extraJobIds.length ? await allIn(all, env, extraJobIds, (ph, chunk) =>
    [`SELECT id,${held ? 'queue_hold' : 'NULL AS queue_hold'} FROM jobs WHERE id IN (${ph})`, ...chunk]) : [];
  const heldIds = new Set(extraJobs.filter(isHeld).map(j => j.id));
  const extras = qv.filter(v => extraJobIds.includes(v.job_id));
  const additional = qv.filter(v => visible.has(v.job_id) && v.id !== qv.find(x => x.job_id === v.job_id).id &&
    (!v.sched_date || !v.start_time || String(v.visit_key || '').startsWith('wex-request:')));
  counts.queue = queueSplit.visible.length + extras.filter(v => !heldIds.has(v.job_id)).length + additional.length;
  counts.upcoming_maintenance = queueSplit.deferred.length + extras.filter(v => heldIds.has(v.job_id)).length;
  const jobs = await listJobs(env, actor, { date: day });
  // Match the board's unit of work. A job may span days or have several visits today.
  const agenda = actor.type==='user' && actor.role==='admin'
    ? visitBlocks(jobs,day).filter(v=>v.status!=='canceled').map(v=>({
        id:v.id, visit_id:v.visit_id, job_no:v.job_no, customer:v.customer, summary:v.summary,
        scheduled_start:v.scheduled_start, tech_id:v.tech_id, tech:v.tech, status:v.status
      }))
    : undefined;
  return { date: day, counts, jobs, agenda,
    flags_due: await all(env, `SELECT f.*, u.name assignee, j.job_number job_no, c.name customer FROM flags f JOIN users u ON u.id=f.assignee_id JOIN jobs j ON j.id=f.job_id JOIN customers c ON c.id=j.customer_id
       WHERE f.complete=0 AND f.due_date <= ? ORDER BY f.due_date LIMIT 30`, day),
    invoice_prompts: await invoicePromptRows(env, actor),
    pending_jobs: (await all(env, `${JOB_SELECT} WHERE j.approval='pending' ORDER BY ${LS.JOB_SORTS.work_desc}`)).map(decorate),
    pending_documents: await all(env, "SELECT d.id,d.kind,d.number,d.created_by,c.name customer FROM documents d JOIN customers c ON c.id=d.customer_id WHERE d.status='pending_approval'"),
    suggestions: await all(env, `SELECT s.*, j.summary, c.name customer, u.name tech FROM job_suggestions s JOIN jobs j ON j.id=s.job_id JOIN customers c ON c.id=j.customer_id LEFT JOIN users u ON u.id=j.tech_id WHERE s.resolved IS NULL`),
    agreements_due: await listAgreements(env, actor, { due_within_days: 30 }),
    open_invoices: await (async () => {
      const ids = (await all(env, "SELECT id FROM documents WHERE kind='invoice' AND status IN ('final','sent','partial')")).map(x => x.id);
      const money = await documentMoneyByIds(env, ids);
      let n = 0, amount = 0, odN = 0, odAmount = 0;
      const dueRows = ids.length ? await all(env, "SELECT id, kind, status, due_date FROM documents WHERE kind='invoice' AND status IN ('final','sent','partial')") : [];
      const dueBy = new Map(dueRows.map(x => [x.id, x]));
      for (const id of ids) { const b = money.get(id)?.balance || 0; n++; amount += b; if (isOverdue(dueBy.get(id), azToday(), b)) { odN++; odAmount += b; } }
      return { n, amount: Math.round(amount * 100) / 100, overdue_n: odN, overdue_amount: Math.round(odAmount * 100) / 100 };
    })() };
}
export async function resolveSuggestion(env, actor, a, ctx) {
  const s = await one(env, 'SELECT s.*, j.tech_id FROM job_suggestions s JOIN jobs j ON j.id=s.job_id WHERE s.id=?', a.id);
  if (!s) throw err('Suggestion not found', 404);
  if (!(actor.role === 'admin' || (actor.role === 'tech' && s.tech_id === actor.id))) throw err('Not allowed', 403);
  if (a.accept) await setJobStatus(env, actor, { id: s.job_id, status: 'complete', note: 'Confirmed after Verizon GPS suggestion' }, ctx);
  await env.DB.prepare('UPDATE job_suggestions SET resolved=? WHERE id=?').bind(a.accept ? 'accepted' : 'dismissed', a.id).run();
  await audit(env, actor, ctx, a.accept ? 'suggestion.accept' : 'suggestion.dismiss', 'job', s.job_id);
  return { ok: true };
}

// ---------------- agents (admin) ----------------
export async function listAgents(env, actor) {
  must(actor, 'admin');
  return { settings: await agentSettings(env),
    agents: await all(env, 'SELECT id,name,key_prefix,access_client_id,scopes,signature,active,created_by,created_at,last_used_at FROM agents ORDER BY id DESC') };
}
export async function createAgent(env, actor, a, ctx, sha256hex) {
  must(actor, 'admin');
  const scopes = (Array.isArray(a.scopes) ? a.scopes : String(a.scopes || 'read').split(',')).map(s => s.trim()).filter(s => ['read', 'schedule', 'invoice', 'chat', 'import', 'status'].includes(s));
  if (!a.name) throw err('name is required');
  if (!scopes.includes('read')) scopes.unshift('read');
  let key = null, hash = null, prefix = null;
  if (!a.access_client_id) {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    key = 'cpk_' + [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
    hash = await sha256hex(key); prefix = key.slice(0, 10);
  }
  const r = await env.DB.prepare('INSERT INTO agents (name,key_prefix,key_hash,access_client_id,scopes,created_by,signature) VALUES (?,?,?,?,?,?,?) RETURNING id')
    .bind(a.name, prefix, hash, a.access_client_id || null, scopes.join(','), actor.email, String(a.signature || DEFAULT_SIGNATURE).slice(0, 80)).first();
  await audit(env, actor, ctx, 'agent.create', 'agent', r.id, { name: a.name, scopes });
  return { id: r.id, name: a.name, scopes, api_key: key, note: key ? 'Copy this key now. It is stored hashed and cannot be shown again.' : 'Cloudflare Access service token registered.' };
}
export async function updateAgent(env, actor, a, ctx) {
  must(actor, 'admin');
  if (!a.signature || !String(a.signature).trim()) throw err('signature is required');
  await env.DB.prepare('UPDATE agents SET signature=? WHERE id=?').bind(String(a.signature).trim().slice(0, 80), a.id).run();
  await audit(env, actor, ctx, 'agent.signature', 'agent', a.id, { signature: a.signature });
  return one(env, 'SELECT id,name,signature,scopes FROM agents WHERE id=?', a.id);
}
export async function revokeAgent(env, actor, a, ctx) {
  must(actor, 'admin');
  await env.DB.prepare('UPDATE agents SET active=0 WHERE id=?').bind(a.id).run();
  await audit(env, actor, ctx, 'agent.revoke', 'agent', a.id);
  return { ok: true };
}
export async function updateAgentSettings(env, actor, a, ctx) {
  must(actor, 'admin');
  const s = { ...(await agentSettings(env)) };
  if (a.require_approval !== undefined) s.require_approval = !!a.require_approval;
  if (a.rate_limit_per_min !== undefined) s.rate_limit_per_min = Math.max(1, +a.rate_limit_per_min || 60);
  await env.DB.prepare("INSERT INTO settings (key,value) VALUES ('agents',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(s)).run();
  await audit(env, actor, ctx, 'agent.settings', 'settings', null, s);
  return s;
}
export { agentSettings };
