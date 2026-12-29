import * as LS from './list-sort.js';
// Equipment units (AC, furnace, heat pump, mini-split, package, other) per customer and service location.
import { must, err, audit, one, all } from './core.js';
import { jobNo } from './numbers.js';
import { listFiles } from './files.js';

export const EQUIP_TYPES = ['ac', 'furnace', 'heat_pump', 'mini_split', 'package', 'other'];
export const EQUIP_LABEL = { ac: 'Split A/C', furnace: 'Gas furnace', heat_pump: 'Heat pump', mini_split: 'Mini-split', package: 'Package unit', other: 'Other' };
export function normEquipType(raw) {
  const t = String(raw ?? '').trim().toLowerCase();
  if (!t) return null;
  if (EQUIP_TYPES.includes(t)) return t;
  if (/mini.?split|ductless/.test(t)) return 'mini_split';
  if (/heat.?pump/.test(t)) return 'heat_pump';
  if (/package|rooftop|\brtu\b|packaged|\bpkg\b/.test(t)) return 'package';
  if (/furnace|gas heat|\bheater\b|heating/.test(t) && !/water/.test(t)) return 'furnace';
  if (/(^|[^a-z])a\/?c([^a-z]|$)|air.?cond|split|condens|cooling|evap/.test(t)) return 'ac';
  return 'other';
}
/** The old free-text unit_type for a normalized type (kept because older screens and searches read it). */
export const unitTypeFor = (type, raw) => (type && type !== 'other' ? EQUIP_LABEL[type] : (String(raw || '').trim() || 'Other'));
const num = v => (v === undefined || v === null || v === '' || !Number.isFinite(+v) ? null : +v);
export const normDate = v => { const m = String(v ?? '').trim().match(/^(\d{4})-(\d{2})(?:-(\d{2}))?/); if (m) return m[3] ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}-01`; const u = String(v ?? '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return u ? `${u[3]}-${u[1].padStart(2, '0')}-${u[2].padStart(2, '0')}` : null; };

async function decorate(env, e, { files = true } = {}) {
  const loc = e.location_id ? await one(env, 'SELECT id,label,address,city,state,zip,customer_id FROM locations WHERE id=?', e.location_id) : null;
  const cid = e.customer_id || loc?.customer_id || null;
  const cust = cid ? await one(env, 'SELECT id,name FROM customers WHERE id=?', cid) : null;
  const out = { ...e, customer_id: cid, customer: cust?.name || null, location: loc ? { id: loc.id, label: loc.label, address: [loc.address, loc.city, loc.state, loc.zip].filter(Boolean).join(', ') } : null,
    type: e.equip_type || normEquipType(e.unit_type), make: e.brand, active: !!e.active };
  out.jobs = (await all(env, `SELECT j.id,j.job_number,j.wex_id,j.label,j.type,j.summary,j.status,j.scheduled_start,j.actual_end,${LS.jobWorkDay('j')} AS work_date FROM job_equipment je JOIN jobs j ON j.id=je.job_id WHERE je.equipment_id=? ORDER BY ${LS.JOB_SORTS.work_desc}`, e.id))
    .map(j => ({ ...j, job_no: jobNo(j), date: j.work_date || '' }));
  if (files) out.files = (await listFiles(env, { type: 'agent', scopes: ['read'] }, { equipment_id: e.id })).items;
  return out;
}

export async function listEquipment(env, actor, a = {}) {
  must(actor, 'read');
  const w = [], b = [];
  if (a.customer_id) { w.push('(e.customer_id=? OR l.customer_id=?)'); b.push(+a.customer_id, +a.customer_id); }
  if (a.location_id) { w.push('e.location_id=?'); b.push(+a.location_id); }
  if (a.job_id) { w.push('e.id IN (SELECT equipment_id FROM job_equipment WHERE job_id=?)'); b.push(+a.job_id); }
  if (a.type) { const t = normEquipType(a.type); w.push('coalesce(e.equip_type, \'\')=?'); b.push(t); }
  if (a.q) { w.push('(e.serial LIKE ?1 OR e.model LIKE ?1 OR e.brand LIKE ?1 OR e.label LIKE ?1 OR e.data_tag_notes LIKE ?1)'.replace(/\?1/g, '?')); const q = `%${a.q}%`; b.push(q, q, q, q, q); }
  if (!(a.include_inactive === '1' || a.include_inactive === true)) w.push('e.active=1');
  const rows = await all(env, `SELECT e.* FROM equipment e LEFT JOIN locations l ON l.id=e.location_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY e.location_id, e.id LIMIT 500`, ...b);
  return { count: rows.length, items: await Promise.all(rows.map(e => decorate(env, e, { files: a.files === '1' || a.files === true }))) };
}
export async function getEquipment(env, actor, { id }) {
  must(actor, 'read');
  const e = await one(env, 'SELECT * FROM equipment WHERE id=? OR wex_id=?', Number.isFinite(+id) ? +id : -1, String(id));
  if (!e) throw err('Equipment not found', 404);
  return decorate(env, e);
}
export async function linkJobEquipment(env, actor, a, ctx) {
  must(actor, 'schedule');
  const e = await one(env, 'SELECT id,customer_id,location_id FROM equipment WHERE id=?', a.equipment_id); if (!e) throw err('Equipment not found', 404);
  const j = await one(env, 'SELECT id,job_number,customer_id,location_id FROM jobs WHERE id=?', a.job_id); if (!j) throw err('Job not found', 404);
  const ownerCust = e.customer_id || (await one(env, 'SELECT customer_id FROM locations WHERE id=?', e.location_id))?.customer_id;
  if (ownerCust && ownerCust !== j.customer_id) throw err('That unit belongs to a different customer than the job', 409);
  const r = await env.DB.prepare('INSERT OR IGNORE INTO job_equipment (job_id,equipment_id,source) VALUES (?,?,?)').bind(j.id, e.id, 'manual').run();
  await audit(env, actor, ctx, 'equipment.link', 'equipment', e.id, { job_id: j.id, number: j.job_number, already: !r.meta?.changes });
  return getEquipment(env, actor, { id: e.id });
}
export { decorate as equipmentDetail };
