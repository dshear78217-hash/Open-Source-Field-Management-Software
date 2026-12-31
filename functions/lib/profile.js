import { isOverdue } from './overdue.js';
import { azToday } from './trucks.js';
import { planStatus, isCurrentPlan, currentPlanSql, resolvePlanSql, hasPlanEndDate } from './plan-status.js';
import { withPlanNextVisits } from './plans.js';
import * as LS from './list-sort.js';
// Deep customer profiles: one read for the whole picture, a filterable timeline, and edit-in-place writes.
// Same permission model as the rest of the API: reads need `read`; writes need `schedule`; every write is audited. Techs never see money.
import { normEquipType, unitTypeFor } from './equipment.js';
import { listFiles } from './files.js';
import { must, err, audit, one, all, num, getDocument, decorate, actorLabel, aiSuffix, sigOf, CONTACT_ROLES, getWorkflow, geocode, entityHistory, documentMoneyByIds, attachVisitInvoiceCounts } from './core.js';
import { sqlDocTotal, sqlDocPaid } from './invoice-math.js';
import { jobNo } from './numbers.js';
import { notWexSql, redactWexNoteHistory } from './wex-notes.js';
import { splitUnit, cleanUnit } from './address-unit.js';
import { decorateServiceLocations, pickMainLocation } from './service-address.js';
import { syncMainLocationFromBilling, syncBillingFromMainLocation, markMainLocation } from './core.js';

const isTech = a => a.type === 'user' && a.role === 'tech';
export const CUSTOMER_TYPES = ['residential', 'commercial', 'property_manager'];
export const PAYMENTS = ['cash', 'check', 'card', 'ach', 'invoice'];
export const PREF_CONTACT = ['call', 'text', 'email'];
const LIFE = { 'heat pump': 15, 'split a/c': 15, 'air handler': 18, 'gas furnace': 18, 'furnace': 18, 'swamp cooler': 15, 'water heater': 10, 'mini-split': 15, 'packaged rooftop unit': 15 };
const parseJson = s => { try { return s ? JSON.parse(s) : {}; } catch { return {}; } };
const arizonaToday = () => new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10);

/** Age + replace-soon hint from install date and typical life of the unit type. */
export function unitHealth(e) {
  if (!e.install_date) return { age_years: null, hint: 'unknown', text: 'No install date on file' };
  const age = Math.floor((Date.parse(arizonaToday()) - Date.parse(e.install_date)) / (365.25 * 864e5) * 10) / 10;
  const life = LIFE[String(e.unit_type || '').toLowerCase()] || 15;
  const hint = age >= life ? 'past_life' : age >= life * 0.8 ? 'replace_soon' : 'ok';
  return { age_years: age, expected_life_years: life, hint, text: hint === 'past_life' ? `${age} yrs old, past its typical ${life}-year life` : hint === 'replace_soon' ? `${age} yrs old, replace soon (typical life ${life})` : `${age} yrs old, in good range` };
}
async function docTotal(env, id) { return (await getDocument(env, { type: 'agent', scopes: ['read'] }, { id })).totals.total; }
async function docBalance(env, id) { return (await getDocument(env, { type: 'agent', scopes: ['read'] }, { id })).totals.balance; }

async function equipmentFor(env, loc, tech) {
  const eq = await all(env, 'SELECT * FROM equipment WHERE location_id=? AND active=1 ORDER BY id', loc);
  for (const e of eq) {
    e.health = unitHealth(e);
    e.warranty_active = e.warranty_end ? e.warranty_end >= arizonaToday() : null;
    e.photos = (await listFiles(env, { type: 'agent', scopes: ['read'] }, { equipment_id: e.id })).items;
    e.history = (await all(env, `SELECT j.id,j.job_number,j.wex_id,j.label,j.type,j.summary,j.status,j.scheduled_start,j.actual_end,${LS.jobWorkDay('j')} AS work_date FROM job_equipment je JOIN jobs j ON j.id=je.job_id WHERE je.equipment_id=? ORDER BY ${LS.JOB_SORTS.work_desc}`, e.id))
      .map(j => ({ ...j, job_no: jobNo(j), date: j.work_date || '' }));
  }
  return eq;
}

async function pricingHint(env, c, member) {
  const why = [c.preferred_payment === 'cash' ? 'cash payer' : null, member ? 'plan member' : null].filter(Boolean);
  if (why.length) return `Lower price tier: ${why.join(', ')}`;
  if (c.preferred_payment === 'card') return `Card: +${(await getWorkflow(env)).card_surcharge_pct}% surcharge at checkout`;
  return `Regular prices${c.preferred_payment ? ' (' + c.preferred_payment + ')' : ''}`;
}
export async function getProfile(env, actor, { id }) {
  must(actor, 'read');
  if (actor.type === 'user' && actor.role === 'tech') throw err('Customer-wide records are office only; open the assigned job for site details', 403);
  const c = await one(env, 'SELECT * FROM customers WHERE id=?', id);
  if (!c) throw err('Customer not found', 404);
  const { promoteProfileNotes } = await import('./notes-hub.js');
  await promoteProfileNotes(env, actor, id);
  if (c.notes) c.notes = (await one(env, 'SELECT notes FROM customers WHERE id=?', id))?.notes ?? null;
  const tech = isTech(actor);
  const customFields = parseJson(c.custom_fields);
  const locations = decorateServiceLocations(c, await all(env, 'SELECT * FROM locations WHERE customer_id=? ORDER BY id', id));
  const contactsAll = await all(env, 'SELECT * FROM contacts WHERE customer_id=? AND job_id IS NULL ORDER BY id', id);
  for (const l of locations) {
    l.access_code = l.access_code || l.gate_code;
    l.contacts = contactsAll.filter(x => x.location_id === l.id);
    l.equipment = await equipmentFor(env, l.id, tech);
    l.open_jobs = (await all(env, `SELECT j.id,j.job_number,j.label,j.type,j.summary,j.status,j.scheduled_start FROM jobs j WHERE location_id=? AND job_status='opened' AND status NOT IN ('complete','canceled') ORDER BY ${LS.JOB_SORTS.work_desc}`, l.id)).map(j => ({ ...j, job_no: jobNo(j) }));
  }
  const open_requests = await attachVisitInvoiceCounts(env, (await all(env, `SELECT j.id,j.job_number,j.type,j.label,j.summary,j.status,j.job_status,j.scheduled_start,j.scheduled_end,j.priority,j.location_id,j.created_at,j.wex_id,${LS.jobWorkDay('j')} AS work_date FROM jobs j WHERE customer_id=? AND job_status='opened' AND status NOT IN ('complete','canceled') ORDER BY ${LS.JOB_SORTS.work_desc}`, id)).map(decorate));
  const agreements = await withPlanNextVisits(env, await all(env, 'SELECT a.*, l.address FROM agreements a LEFT JOIN locations l ON l.id=a.location_id WHERE a.customer_id=? ORDER BY a.active DESC, a.id', id));
  const manager = c.managed_by ? await one(env, 'SELECT id,name,phone,email FROM customers WHERE id=?', c.managed_by) : null;
  const managedRows = await all(env, 'SELECT id,name,phone,customer_type,bill_to_managed FROM customers WHERE managed_by=? ORDER BY name', id);
  const managed = [];
  for (const m of managedRows) {
    const ml = await all(env, 'SELECT id,label,address,unit,city FROM locations WHERE customer_id=?', m.id);
    const tenants = await all(env, "SELECT name,phone,role,location_id FROM contacts WHERE customer_id=? AND role IN ('tenant','on_site') AND job_id IS NULL", m.id);
    const open = await one(env, "SELECT count(*) n FROM jobs WHERE customer_id=? AND job_status='opened' AND status NOT IN ('complete','canceled')", m.id);
    managed.push({ ...m, locations: ml, tenants, open_jobs: open.n });
  }
  const ownProps = locations.map(l => ({ location_id: l.id, label: l.label, address: l.address, unit: l.unit, tenants: l.contacts.filter(x => ['tenant', 'on_site'].includes(x.role)), open_jobs: l.open_jobs.length, units: l.equipment.length }));
  const out = { ...c, custom_fields: customFields, tags: (c.tags || '').split(',').map(x => x.trim()).filter(Boolean), customer_since: c.customer_since || c.created_at.slice(0, 10),
    member: agreements.find(a => isCurrentPlan(a)) ? (g => ({ id: g.id, plan_name: g.plan_name, start_date: g.start_date ?? null, end_date: g.end_date ?? null, plan_status: g.plan_status, next_visit_due: g.next_visit_due, ...(g.next_visit_job ? { next_visit_job: g.next_visit_job } : {}), summer_window: g.summer_window, winter_window: g.winter_window, ...(g.windows ? { windows: g.windows, next_service_window: g.next_service_window } : {}) }))(agreements.find(a => isCurrentPlan(a))) : null,
    pricing_hint: await pricingHint(env, c, agreements.some(a => isCurrentPlan(a))),
    locations, contacts: contactsAll.filter(x => !x.location_id || true), open_requests, agreements, manager, managed_customers: managed, properties: ownProps };
  delete out.qb_exported_at; delete out.qb_export_batch;
  if (!tech) {
    const docs = await all(env, "SELECT id,number,kind,status,due_date FROM documents WHERE customer_id=? AND kind='invoice' AND status IN ('final','sent','partial')", id);
    const managedOpen = [];
    for (const m of managedRows.filter(x => x.bill_to_managed)) managedOpen.push(...(await all(env, "SELECT id FROM documents WHERE customer_id=? AND kind='invoice' AND status IN ('final','sent','partial')", m.id)));
    const money = await documentMoneyByIds(env, [...docs.map(d => d.id), ...managedOpen.map(d => d.id)]);
    let bal = 0; for (const d of docs) bal += money.get(d.id)?.balance || 0;
    const pay = await one(env, 'SELECT coalesce(sum(amount - coalesce(refunded_amount,0)),0) s, count(*) n FROM payments WHERE customer_id=?', id);
    let managedBal = 0;
    for (const d of managedOpen) managedBal += money.get(d.id)?.balance || 0;
    let odN = 0, odBal = 0;
    for (const d of docs) { const b = money.get(d.id)?.balance || 0; if (isOverdue(d, azToday(), b)) { odN++; odBal += b; } }
    Object.assign(out, { overdue_invoices: odN, overdue_balance: Math.round(odBal * 100) / 100, balance_owed: Math.round(bal * 100) / 100, billed_through_pm_balance: Math.round(managedBal * 100) / 100, lifetime_value: Math.round(pay.s * 100) / 100, payments_count: pay.n, unpaid_invoices: docs.map(d => d.number) });
  }
  // Same set the Files & photos panel shows (files table + older job_photos), so profile counts match.
  out.attachments = (await listFiles(env, actor, { customer_id: id }).catch(() => ({ items: [] }))).items || [];
  out.history = await redactWexNoteHistory(env, actor, await entityHistory(env, 'customer', id));
  return out;
}

const KINDS = ['job', 'call', 'note', 'invoice', 'payment', 'flag', 'message', 'photo'];
export async function timeline(env, actor, { id, types, q, limit }) {
  must(actor, 'read');
  if (actor.type === 'user' && actor.role === 'tech') throw err('Customer-wide records are office only; open the assigned job for site details', 403);
  const want = new Set((types ? String(types).split(',') : KINDS).filter(k => KINDS.includes(k)));
  const tech = isTech(actor), ev = [];
  const push = (at, type, title, body, extra = {}) => ev.push({ at, type, title, body, ...extra });
  if (want.has('job')) for (const j of await all(env, 'SELECT id,job_number,label,summary,status,created_at,created_by,actual_end FROM jobs WHERE customer_id=?', id)) {
    push(j.created_at, 'job', `${jobNo(j)} ${j.label || 'Job'} created`, j.summary, { job_id: j.id, job_no: jobNo(j), by: j.created_by });
    if (j.actual_end) push(j.actual_end, 'job', `${jobNo(j)} completed`, j.summary, { job_id: j.id, job_no: jobNo(j) });
  }
  if (want.has('call') || want.has('note')) for (const n of await all(env, 'SELECT n.*, j.job_number FROM notes n LEFT JOIN jobs j ON j.id=n.job_id WHERE n.customer_id=? AND n.deleted_at IS NULL' + await notWexSql(env), id)) {
    const t = n.type === 'initial_call' || n.type === 'call' ? 'call' : 'note';
    if (want.has(t)) push(n.created_at, t, ({ initial_call: 'Initial call', call: 'Call note', job: 'Job note', customer: 'Customer note', invoice: 'Invoice note', proposal: 'Proposal note', appointment: 'Appointment note' })[n.type], n.body, { job_id: n.job_id, job_no: jobNo(n), by: n.created_by, flagged: !!n.flagged });
  }
  if (want.has('invoice') && !tech) {
    const invs = await all(env, 'SELECT d.id,d.kind,d.number,d.status,d.created_at,d.job_id,j.job_number FROM documents d LEFT JOIN jobs j ON j.id=d.job_id WHERE d.customer_id=?', id);
    const money = await documentMoneyByIds(env, invs.map(d => d.id));
    for (const d of invs) push(d.created_at, 'invoice', `${d.kind === 'estimate' ? 'Proposal' : 'Invoice'} ${d.number} (${d.status})`, `$${(money.get(d.id)?.total || 0).toFixed(2)}`, { document_id: d.id, job_id: d.job_id, job_no: jobNo(d) });
  }
  if (want.has('payment') && !tech) for (const p of await all(env, 'SELECT p.*, d.number FROM payments p JOIN documents d ON d.id=p.document_id WHERE p.customer_id=?', id))
    push(p.paid_at + 'T12:00:00Z', 'payment', `Payment $${p.amount.toFixed(2)} (${p.method || 'other'})`, `Invoice ${p.number}${p.reference ? ', ref ' + p.reference : ''}`, { document_id: p.document_id, by: p.recorded_by });
  if (want.has('flag')) for (const f of await all(env, 'SELECT f.*, j.id jid, j.job_number FROM flags f JOIN jobs j ON j.id=f.job_id WHERE j.customer_id=?', id))
    push(f.created_at, 'flag', `Flag: ${f.type}${f.complete ? ' (done)' : ' (open, due ' + f.due_date + ')'}`, f.note, { job_id: f.jid, job_no: jobNo(f), by: f.created_by });
  if (want.has('message')) for (const m of await all(env, 'SELECT m.*, j.job_number FROM customer_messages m LEFT JOIN jobs j ON j.id=m.job_id WHERE m.customer_id=?', id))
    push(m.at, 'message', `${m.direction === 'in' ? 'From customer' : 'To customer'} (${m.channel})`, m.body, { job_id: m.job_id, job_no: jobNo(m), by: m.created_by });
  if (want.has('photo')) for (const p of await all(env, 'SELECT p.*, j.customer_id, j.job_number FROM job_photos p JOIN jobs j ON j.id=p.job_id WHERE j.customer_id=?', id))
    push(p.at, 'photo', `Photo: ${p.kind}`, `${p.filename || ''}${p.note ? ' — ' + p.note : ''}`, { job_id: p.job_id, job_no: jobNo(p) });
  const ql = String(q || '').toLowerCase();
  return ev.filter(e => !ql || `${e.title} ${e.body || ''}`.toLowerCase().includes(ql)).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, Math.min(+limit || 200, 500));
}

// ---------------- writes (edit in place) ----------------
export async function updateProfile(env, actor, a, ctx) {
  must(actor, 'schedule');
  const c = await one(env, 'SELECT * FROM customers WHERE id=?', a.id);
  if (!c) throw err('Customer not found', 404);
  if (a.customer_type && !CUSTOMER_TYPES.includes(a.customer_type)) throw err(`customer_type must be one of ${CUSTOMER_TYPES.join(', ')}`);
  if (a.preferred_payment && !PAYMENTS.includes(a.preferred_payment)) throw err(`preferred_payment must be one of ${PAYMENTS.join(', ')}`);
  if (a.preferred_contact && !PREF_CONTACT.includes(a.preferred_contact)) throw err(`preferred_contact must be one of ${PREF_CONTACT.join(', ')}`);
  if (a.managed_by != null && a.managed_by !== '') {
    if (+a.managed_by === +a.id) throw err('A customer cannot manage itself');
    const m = await one(env, 'SELECT customer_type FROM customers WHERE id=?', +a.managed_by);
    if (!m) throw err('managed_by customer not found', 404);
    for (let cur = +a.managed_by, hops = 0; cur && hops < 20; hops++) {   // walk up the chain: A manages B manages A is refused
      if (cur === +a.id) throw err('That would make a loop (this customer already manages the one you picked, directly or through others)', 409);
      cur = (await one(env, 'SELECT managed_by FROM customers WHERE id=?', cur))?.managed_by;
    }
  }
  if (a.do_not_service != null && actor.type === 'agent' && !!a.do_not_service !== !!c.do_not_service) throw err('Only the office can change Do Not Service', 403);
  if (a.tax_exempt != null && !!a.tax_exempt !== !!c.tax_exempt && !(actor.type === 'user' && actor.role === 'admin')) throw err('Only the office can change tax exempt', 403);
  // v34: billing Unit# separate from the billing street.
  if (a.billing_address !== undefined && a.billing_address !== null) {
    const split = splitUnit(a.billing_address);
    if (split.unit) {
      a = { ...a, billing_address: split.street };
      if (a.billing_unit === undefined || a.billing_unit === null || String(a.billing_unit).trim() === '') a.billing_unit = split.unit;
    }
  }
  if (a.billing_unit !== undefined) a.billing_unit = cleanUnit(a.billing_unit);
  let cf = parseJson(c.custom_fields);
  if (a.custom_fields && typeof a.custom_fields === 'object') { cf = { ...cf, ...a.custom_fields }; for (const k of Object.keys(cf)) if (cf[k] === null || cf[k] === '') delete cf[k]; }
  const tags = Array.isArray(a.tags) ? a.tags.join(',') : a.tags;
  let notesPromoted = false;
  if (a.notes !== undefined) {
    // v35: the old profile text box is no longer used. A non-empty value becomes a regular customer note.
    if (String(a.notes || '').trim()) {
      a = { ...a, notes: String(a.notes).trim() };
      await env.DB.prepare('UPDATE customers SET notes=? WHERE id=?').bind(a.notes, a.id).run();
      const { promoteProfileNotes } = await import('./notes-hub.js');
      await promoteProfileNotes(env, actor, a.id, ctx);
    } else {
      await env.DB.prepare('UPDATE customers SET notes=NULL WHERE id=?').bind(a.id).run();
    }
    a = { ...a, notes: undefined };
    notesPromoted = true;
  }
  const set = { name: a.name, phone: a.phone, email: a.email, notes: a.notes, customer_type: a.customer_type, tags, preferred_payment: a.preferred_payment, preferred_contact: a.preferred_contact,
    alert_note: a.alert_note, customer_since: a.customer_since, billing_address: a.billing_address, billing_unit: a.billing_unit, billing_city: a.billing_city, billing_state: a.billing_state, billing_zip: a.billing_zip,
    customer_type_source: a.customer_type ? 'staff' : undefined };
  const sets = [], b = [];
  for (const [k, v] of Object.entries(set)) if (v !== undefined) { sets.push(`${k}=?`); b.push(v === '' ? null : v); }
  if (a.do_not_service != null) { sets.push('do_not_service=?'); b.push(a.do_not_service ? 1 : 0); }
  if (a.managed_by !== undefined) { sets.push('managed_by=?'); b.push(a.managed_by === '' || a.managed_by === null ? null : +a.managed_by); }
  if (a.bill_to_managed != null) { sets.push('bill_to_managed=?'); b.push(a.bill_to_managed ? 1 : 0); }
  if (a.tax_exempt != null) { sets.push('tax_exempt=?'); b.push(a.tax_exempt ? 1 : 0); }
  if (a.custom_fields) { sets.push('custom_fields=?'); b.push(JSON.stringify(cf)); }
  if (!sets.length) {
    if (notesPromoted) return getProfile(env, actor, { id: a.id });
    throw err('Nothing to update');
  }
  await env.DB.prepare(`UPDATE customers SET ${sets.join(',')} WHERE id=?`).bind(...b, a.id).run();
  await audit(env, actor, ctx, 'customer.update', 'customer', a.id, a);
  // Main address = billing address: keep the main location in lockstep. Sub-locations are left alone.
  if (['billing_address', 'billing_unit', 'billing_city', 'billing_state', 'billing_zip'].some(k => a[k] !== undefined)) {
    await syncMainLocationFromBilling(env, actor, a.id, ctx);
  }
  return getProfile(env, actor, { id: a.id });
}
export async function updateLocation(env, actor, a, ctx) {
  must(actor, 'schedule');
  const l = await one(env, 'SELECT * FROM locations WHERE id=?', a.id);
  if (!l) throw err('Location not found', 404);
  // v34: Unit# is its own field; a unit typed into the street line is moved into it when no Unit# was sent.
  if (a.address !== undefined && a.address !== null) {
    const split = splitUnit(a.address);
    if (split.unit) {
      a = { ...a, address: split.street };
      if (a.unit === undefined || a.unit === null || String(a.unit).trim() === '') a.unit = split.unit;
    }
  }
  if (a.unit !== undefined) a.unit = cleanUnit(a.unit);
  const f = ['label', 'address', 'unit', 'city', 'state', 'zip', 'access_code', 'gate_code', 'access_notes', 'notes', 'property_type', 'lat', 'lng', 'geofence_radius_m'].filter(k => a[k] !== undefined);
  if (!f.length) throw err('Nothing to update');
  await env.DB.prepare(`UPDATE locations SET ${f.map(k => `${k}=?`).join(',')} WHERE id=?`).bind(...f.map(k => (k === 'lat' || k === 'lng' || k === 'geofence_radius_m') ? num(a[k]) : a[k] === '' ? null : a[k]), a.id).run();
  if (['address', 'city', 'zip'].some(k => a[k] !== undefined) && a.lat === undefined && a.lng === undefined) {   // address changed and no pin given: look it up again
    const cur = await one(env, 'SELECT * FROM locations WHERE id=?', a.id), g = await geocode(env, cur.address, cur.city, cur.zip);
    if (g) await env.DB.prepare('UPDATE locations SET lat=?,lng=? WHERE id=?').bind(g.lat, g.lng, a.id).run();
    else {
      const out = await one(env, 'SELECT * FROM locations WHERE id=?', a.id);
      await audit(env, actor, ctx, 'location.update', 'location', a.id, a);
      await maybeSyncBillingFromMain(env, actor, out, a, ctx);
      return { ...out, geocode_warning: 'Nothing was found for that address. Check the street, city, and ZIP, or drop a pin by hand.' };
    }
  }
  const after = await one(env, 'SELECT * FROM locations WHERE id=?', a.id);
  await audit(env, actor, ctx, 'location.update', 'location', a.id, { address: after.address, changes: f.map(k => ({ field: k, from: l[k], to: after[k] })).filter(ch => String(ch.from ?? '') !== String(ch.to ?? '')).map(ch => ['access_code', 'gate_code'].includes(ch.field) ? { field: ch.field, from: ch.from ? '(set)' : null, to: ch.to ? '(set)' : null } : ch) });
  await maybeSyncBillingFromMain(env, actor, after, a, ctx);
  return after;
}

/** Editing the main location updates billing (they are one address). Editing a sub-location must not. */
async function maybeSyncBillingFromMain(env, actor, loc, patch, ctx) {
  if (!['address', 'unit', 'city', 'state', 'zip'].some(k => patch[k] !== undefined)) return;
  const cust = await one(env, 'SELECT * FROM customers WHERE id=?', loc.customer_id);
  const siblings = await all(env, 'SELECT * FROM locations WHERE customer_id=? ORDER BY id', loc.customer_id);
  const main = pickMainLocation(cust, siblings);
  if (main && main.id === loc.id) await syncBillingFromMainLocation(env, actor, loc, ctx);
}
export async function updateEquipment(env, actor, a, ctx) {
  must(actor, 'schedule');
  const e = await one(env, 'SELECT id FROM equipment WHERE id=?', a.id);
  if (!e) throw err('Equipment not found', 404);
  if (a.make !== undefined && a.brand === undefined) a = { ...a, brand: a.make };
  if (a.type !== undefined && a.equip_type === undefined) a = { ...a, equip_type: a.type };
  if (a.equip_type !== undefined && a.equip_type !== '') { const t = normEquipType(a.equip_type); a = { ...a, equip_type: t, ...(a.unit_type === undefined ? { unit_type: unitTypeFor(t, a.equip_type) } : {}) }; }
  const f = ['unit_type', 'equip_type', 'label', 'data_tag_notes', 'brand', 'model', 'serial', 'install_date', 'warranty_end', 'filter_size', 'refrigerant', 'tonnage', 'notes', 'active'].filter(k => a[k] !== undefined);
  if (!f.length) throw err('Nothing to update');
  if (a.wex_id && !(await one(env, 'SELECT wex_id FROM equipment WHERE id=?', a.id)).wex_id) f.push('wex_id');
  await env.DB.prepare(`UPDATE equipment SET ${f.map(k => `${k}=?`).join(',')} WHERE id=?`).bind(...f.map(k => k === 'tonnage' ? num(a[k]) : k === 'active' ? (a[k] ? 1 : 0) : a[k] === '' ? null : a[k]), a.id).run();
  await audit(env, actor, ctx, 'equipment.update', 'equipment', a.id, a);
  const r = await one(env, 'SELECT * FROM equipment WHERE id=?', a.id); r.health = unitHealth(r); return r;
}
/** Link an existing job photo (e.g. a nameplate shot) to a unit; or record a job as service history for the unit. */
export async function linkEquipment(env, actor, a, ctx) {
  must(actor, 'schedule');
  const e = await one(env, 'SELECT id FROM equipment WHERE id=?', a.equipment_id);
  if (!e) throw err('Equipment not found', 404);
  if (a.photo_id) { const p = await one(env, 'SELECT id FROM job_photos WHERE id=?', a.photo_id); if (!p) throw err('Photo not found', 404); await env.DB.prepare('UPDATE job_photos SET equipment_id=? WHERE id=?').bind(a.equipment_id, a.photo_id).run(); }
  if (a.job_id) { const j = await one(env, 'SELECT id FROM jobs WHERE id=?', a.job_id); if (!j) throw err('Job not found', 404); await env.DB.prepare('INSERT OR IGNORE INTO job_equipment (job_id,equipment_id) VALUES (?,?)').bind(a.job_id, a.equipment_id).run(); }
  if (!a.photo_id && !a.job_id) throw err('Pass photo_id and/or job_id');
  await audit(env, actor, ctx, 'equipment.link', 'equipment', a.equipment_id, a);
  const r = await one(env, 'SELECT * FROM equipment WHERE id=?', a.equipment_id);
  return { ...r, health: unitHealth(r), history: (await equipmentFor(env, (await one(env, 'SELECT location_id FROM equipment WHERE id=?', a.equipment_id)).location_id)).find(x => x.id === +a.equipment_id).history };
}
export async function addCustomerContact(env, actor, a, ctx) {
  must(actor, 'schedule');
  const c = await one(env, 'SELECT id FROM customers WHERE id=?', a.customer_id);
  if (!c) throw err('Customer not found', 404);
  if (!CONTACT_ROLES.includes(a.role || 'other')) throw err(`contact role must be one of ${CONTACT_ROLES.join(', ')}`);
  if (!a.name) throw err('name is required');
  if (a.preferred_contact && !PREF_CONTACT.includes(a.preferred_contact)) throw err(`preferred_contact must be one of ${PREF_CONTACT.join(', ')}`);
  if (a.location_id) { const l = await one(env, 'SELECT id FROM locations WHERE id=? AND customer_id=?', a.location_id, a.customer_id); if (!l) throw err('location_id does not belong to this customer', 404); }
  const r = await env.DB.prepare('INSERT INTO contacts (customer_id,location_id,job_id,role,name,phone,email,notes,preferred_contact) VALUES (?,?,NULL,?,?,?,?,?,?) RETURNING *')
    .bind(a.customer_id, a.location_id ?? null, a.role || 'other', a.name, a.phone ?? null, a.email ?? null, a.notes ?? null, a.preferred_contact ?? null).first();
  await audit(env, actor, ctx, 'contact.add', 'customer', a.customer_id, { role: r.role, name: r.name });
  return r;
}
export async function addCustomerNote(env, actor, a, ctx) {
  must(actor, 'schedule');
  const c = await one(env, 'SELECT id FROM customers WHERE id=?', a.customer_id);
  if (!c) throw err('Customer not found', 404);
  if (!String(a.body || '').trim()) throw err('body is required');
  const type = a.type === 'call' ? 'call' : 'customer';
  const body = actor.type === 'agent' ? aiSuffix(a.body, sigOf(actor)) : String(a.body).trim();   // agent notes end with the agent signature
  const r = await env.DB.prepare('INSERT INTO notes (customer_id,location_id,job_id,type,body,created_by) VALUES (?,?,NULL,?,?,?) RETURNING *').bind(a.customer_id, a.location_id ?? null, type, body, actorLabel(actor)).first();
  await audit(env, actor, ctx, 'note.add', 'customer', a.customer_id, { type, note_id: r.id });
  return r;
}
/** Customer search across name, phone, email, address, equipment serial/model, contact name/phone, custom fields and tags.
 *  Legacy callers (no limit/offset/page/letter/paged) still get a plain array of the first 100 matches, sorted by name.
 *  Paging: limit (1-500, or "all"), offset or page (1-based), letter (A-Z, or "#" for names not starting with a letter).
 *  paged=1 returns { items, total, limit, offset, page, pageSize, pages, hasMore, letter, q } instead of an array. */
export async function searchCustomers(env, actor, a = {}) {
  must(actor, 'read');
  if (isTech(actor)) throw err('Not allowed for your role', 403);
  const q = `%${String(a.q || '').trim()}%`, d = String(a.q || '').replace(/\D/g, '');
  const wf = await getWorkflow(env);
  const tot = sqlDocTotal('d', wf.card_surcharge_pct), paid = sqlDocPaid('d'), bal = `(${tot} - ${paid})`;
  // Unpaid invoices: finalized / sent / partial always; drafts and pending_approval only when they have a remaining balance. Void and paid are excluded.
  const unpaidWhere = `d.customer_id=c.id AND d.kind='invoice' AND d.status NOT IN ('paid','void') AND (d.status IN ('final','sent','partial') OR (d.status IN ('draft','pending_approval') AND ${bal} > 0.004))`;
  const given = k => a[k] !== undefined && a[k] !== null && String(a[k]).trim() !== '';
  const paged = ['1', 'true', 'yes'].includes(String(a.paged ?? '').toLowerCase());
  const letterRaw = String(a.letter ?? '').trim().toUpperCase();
  const letter = /^[A-Z]$/.test(letterRaw) || letterRaw === '#' ? letterRaw : '';
  const allRows = String(a.limit ?? '').trim().toLowerCase() === 'all';
  let limit = paged ? 50 : 100;
  if (given('limit') && !allRows) { const n = Math.floor(Number(a.limit)); if (Number.isFinite(n) && n > 0) limit = Math.min(n, 500); }
  let offset = 0;
  if (given('offset')) { const n = Math.floor(Number(a.offset)); if (Number.isFinite(n) && n > 0) offset = n; }
  else if (given('page')) { const n = Math.floor(Number(a.page)); if (Number.isFinite(n) && n > 1) offset = (n - 1) * limit; }
  if (allRows) offset = 0;
  const binds = [q];
  let letterWhere = '';
  if (letter === '#') letterWhere = " AND upper(substr(trim(c.name),1,1)) NOT BETWEEN 'A' AND 'Z'";
  else if (letter) { binds.push(letter); letterWhere = ' AND upper(substr(trim(c.name),1,1)) = ?2'; }
  const where = `(` + ` c.name LIKE ?1 OR c.phone LIKE ?1 OR c.email LIKE ?1 OR c.tags LIKE ?1 OR c.custom_fields LIKE ?1 OR c.notes LIKE ?1
      OR coalesce(c.billing_address,'') LIKE ?1 OR coalesce(c.billing_unit,'') LIKE ?1
      OR c.id IN (SELECT customer_id FROM locations WHERE address LIKE ?1 OR city LIKE ?1 OR coalesce(unit,'') LIKE ?1)
      OR c.id IN (SELECT l.customer_id FROM equipment e JOIN locations l ON l.id=e.location_id WHERE e.serial LIKE ?1 OR e.model LIKE ?1 OR e.brand LIKE ?1)
      OR c.id IN (SELECT customer_id FROM contacts WHERE name LIKE ?1 OR phone LIKE ?1 OR email LIKE ?1${d.length >= 4 ? " OR replace(replace(replace(replace(phone,'-',''),' ',''),'(',''),')','') LIKE '%" + d + "%'" : ''})
      ${d.length >= 4 ? "OR replace(replace(replace(replace(c.phone,'-',''),' ',''),'(',''),')','') LIKE '%" + d + "%'" : ''}` + `)${letterWhere}`;
  const range = LS.dateRange(a);
  let dateWhere = '';
  for (const [op, val] of [['>=', range.from], ['<=', range.to]]) {
    if (val) { binds.push(val); dateWhere += ' AND ' + LS.sqlDay('c.created_at') + ' ' + op + ' ?' + binds.length; }
  }
  const customerSorts = {
    name: 'c.name, c.id',
    name_desc: 'c.name COLLATE NOCASE DESC, c.id DESC',
    newest: LS.sqlTime('c.created_at') + ' DESC, c.id DESC',
    oldest: LS.sqlTime('c.created_at') + ' ASC, c.id ASC',
    balance_desc: 'unpaid_balance DESC, c.name, c.id',
    balance_asc: 'unpaid_balance ASC, c.name, c.id',
    billed_desc: 'total_billed DESC, c.name, c.id',
    billed_asc: 'total_billed ASC, c.name, c.id',
    jobs_desc: 'open_jobs DESC, c.name, c.id',
    city: LS.sqlText('city') + ', c.name, c.id',
    type: LS.sqlText('c.customer_type') + ', c.name, c.id'
  };
  const customerOrder = LS.own(customerSorts, a.sort) ? customerSorts[a.sort] : 'c.name, c.id';
  const rows = await all(env, `SELECT c.id,c.name,c.phone,c.email,c.customer_type,c.tags,c.do_not_service,c.preferred_payment,
      coalesce(nullif(c.billing_address,''), (SELECT l.address FROM locations l WHERE l.customer_id=c.id ORDER BY l.is_main DESC, l.id LIMIT 1)) address,
      coalesce(c.billing_unit, (SELECT l.unit FROM locations l WHERE l.customer_id=c.id ORDER BY l.is_main DESC, l.id LIMIT 1)) unit,
      coalesce(nullif(c.billing_city,''), (SELECT l.city FROM locations l WHERE l.customer_id=c.id ORDER BY l.is_main DESC, l.id LIMIT 1)) city,
      (SELECT count(*) FROM locations WHERE customer_id=c.id) locations,
      (SELECT count(*) FROM jobs WHERE customer_id=c.id AND job_status='opened' AND status NOT IN ('complete','canceled')) open_jobs,
      (SELECT count(*) FROM documents d WHERE d.customer_id=c.id AND d.kind='estimate' AND d.status NOT IN ('accepted','declined','void') AND NOT EXISTS (SELECT 1 FROM documents x WHERE x.source_document_id=d.id AND x.status!='void')) open_proposals,
      (SELECT count(*) FROM documents d WHERE ${unpaidWhere}) unpaid_invoices,
      (SELECT coalesce(sum(CASE WHEN ${bal} > 0 THEN ${bal} ELSE 0 END),0) FROM documents d WHERE ${unpaidWhere}) unpaid_balance,
      (SELECT count(*) FROM jobs WHERE customer_id=c.id AND status!='canceled') total_jobs,
      (SELECT count(*) FROM documents d WHERE d.customer_id=c.id AND d.kind='invoice' AND d.status!='void') total_invoices,
      (SELECT coalesce(sum(${tot}),0) FROM documents d WHERE d.customer_id=c.id AND d.kind='invoice' AND d.status!='void') total_billed,
      (SELECT 1 FROM agreements WHERE customer_id=c.id AND ${currentPlanSql()} LIMIT 1) member
    FROM customers c WHERE ${where}${dateWhere}
    ORDER BY ${customerOrder}` + (allRows ? '' : ` LIMIT ${limit} OFFSET ${offset}`), ...binds);
  const items = rows.map(r => ({ ...r, tags: (r.tags || '').split(',').map(x => x.trim()).filter(Boolean) }));
  if (!paged) return items;
  const total = Number((await one(env, `SELECT count(*) n FROM customers c WHERE ${where}${dateWhere}`, ...binds))?.n || 0);
  const size = allRows ? total : limit;
  const pages = allRows ? 1 : Math.max(1, Math.ceil(total / limit));
  return { items, total, limit: size, offset, page: allRows ? 1 : Math.floor(offset / limit) + 1, pageSize: size, pages, hasMore: !allRows && offset + items.length < total, letter, q: String(a.q || '').trim(), ...(range.active ? { date_range: range } : {}) };
}
