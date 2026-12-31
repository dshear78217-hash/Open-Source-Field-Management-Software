import * as WXN from './wex-notes.js';
import { planDetails, hasDetailInput, requirePlanWindows, readWindows, nextPlanWindow, lastCompletedVisits, PLAN_DETAIL_COLUMNS, planWexDetails, hasPlanWexInput, hasPlanWexColumns, PLAN_WEX_COLUMNS } from './plan-windows.js';
import { allIn as planAllIn } from './sql-in.js';
import { planStatus, isCurrentPlan, currentPlanSql, resolvePlanSql, hasPlanEndDate, isInactivePlan } from './plan-status.js';
import { splitUpdateOnly, isPaymentOnlyInvoice, updateExistingPayments, paymentColumns, previousReferences } from './import-payment-updates.js';
// Idempotent WEX/Payzerware upsert. Match on wex_id. J-numbers assigned once on first insert.
import { must, err, audit, one, all, durationFromArgs, endFromStart } from './core.js';
import { createChecklistMatcher } from './import-checklist-instances.js';
import { allocJobNumber, assignDocumentNumber } from './numbers.js';
import { computeTotals, lineCents } from './invoice-math.js';
import { geocodeThrottled } from './geocode.js';
import { splitUnit, cleanUnit } from './address-unit.js';
import { findItemDuplicates, findCustomerDuplicates, buildCustomerDuplicateIndex } from './dedupe.js';
import { normEquipType, unitTypeFor, normDate } from './equipment.js';
import { FLAG_TYPES } from './wex.js';
import { dueFromTerms } from './core.js';
import { normItem, normType, ensureItems, attachTemplate, upsertTemplate, refreshStatus, syncLegacyItems, takeItem } from './checklists.js';
import { withImportTx, constraintError } from './import-tx.js';
import { planEnrollmentValues, findPlanTemplate, checkWindows, nextWindowDue } from './plans.js';
import { isIsoDay } from './validate.js';
import { azToday } from './trucks.js';
import { hasQueueHold } from './queue-rules.js';
import { visitWindow, normVisitStatus, endFor, VISIT_STATUSES } from './visits.js';
import { normVisitType, defaultNewVisitType, jobTypeKeyFrom } from './types.js';
import { addFile, decodeBase64, checkType, limitsFor, maxFor, resolveLinks, sha256 } from './files.js';

export const WEX_STATUS = {
  scheduled: 'idle', confirmed: 'idle', assigned: 'idle', open: 'idle', idle: 'idle', 'not started': 'idle',
  dispatched: 'en_route', 'en route': 'en_route', en_route: 'en_route', traveling: 'en_route', travel: 'en_route',
  'on site': 'at_job', onsite: 'at_job', arrived: 'at_job', 'at job': 'at_job', at_job: 'at_job', working: 'at_job', 'in progress': 'at_job',
  complete: 'complete', completed: 'complete', done: 'complete', finished: 'complete', closed: 'complete',
  canceled: 'canceled', cancelled: 'canceled', void: 'canceled'
};
export const WEX_TYPE = {
  'service call': { type: 'repair', label: 'SERVICE CALL' }, repair: { type: 'repair', label: 'SERVICE CALL' }, service: { type: 'repair', label: 'SERVICE CALL' },
  maintenance: { type: 'maintenance', label: 'MAINTENANCE' }, pm: { type: 'maintenance', label: 'MAINTENANCE' }, 'tune-up': { type: 'maintenance', label: 'MAINTENANCE' }, 'tune up': { type: 'maintenance', label: 'MAINTENANCE' },
  install: { type: 'install', label: 'INSTALL' }, installation: { type: 'install', label: 'INSTALL' }, replacement: { type: 'install', label: 'INSTALL' },
  emergency: { type: 'emergency', label: 'EMERGENCY SERVICE CALL' },
  'swamp cooler': { type: 'swamp_cooler', label: 'SWAMP COOLER' }, swamp_cooler: { type: 'swamp_cooler', label: 'SWAMP COOLER' },
  'water heater': { type: 'water_heater', label: 'WATER HEATER' }, water_heater: { type: 'water_heater', label: 'WATER HEATER' },
  proposal: { type: 'repair', label: 'PROPOSAL' }, estimate: { type: 'repair', label: 'PROPOSAL' },
  warranty: { type: 'repair', label: 'WARRANTY' }, 'follow up': { type: 'repair', label: 'FOLLOW UP' }, followup: { type: 'repair', label: 'FOLLOW UP' },
  'overtime call': { type: 'repair', label: 'OVERTIME CALL' }, overtime: { type: 'repair', label: 'OVERTIME CALL' },
  callback: { type: 'repair', label: 'CALLBACK' }, 'call back': { type: 'repair', label: 'CALLBACK' }, 'on call': { type: 'repair', label: 'ON CALL' }, oncall: { type: 'repair', label: 'ON CALL' }, 'system checkup': { type: 'maintenance', label: 'SYSTEM CHECKUP' }, checkup: { type: 'maintenance', label: 'SYSTEM CHECKUP' },
  'system switchover': { type: 'maintenance', label: 'SYSTEM SWITCHOVER' }, switchover: { type: 'maintenance', label: 'SYSTEM SWITCHOVER' },
  'service call extensive': { type: 'repair', label: 'SERVICE CALL EXTENSIVE' }, inspection: { type: 'maintenance', label: 'INSPECTION' },
  'measure duct': { type: 'repair', label: 'MEASURE DUCT' }, 'duct measure': { type: 'repair', label: 'MEASURE DUCT' },
  'disconnect/reconnect': { type: 'install', label: 'DISCONNECT/RECONNECT' }, 'portable delivery': { type: 'repair', label: 'PORTABLE DELIVERY' },
  // v40.30.2: WEX job types kept as their own labels (previously stored as SERVICE CALL).
  cancelled: { type: 'repair', label: 'CANCELLED' }, canceled: { type: 'repair', label: 'CANCELLED' }, 'no charge': { type: 'repair', label: 'NO CHARGE' },
  'low priority': { type: 'repair', label: 'LOW PRIORITY' }, 'portable pickup': { type: 'repair', label: 'PORTABLE PICKUP' }, 'portable pick up': { type: 'repair', label: 'PORTABLE PICKUP' }
};

const norm = s => String(s || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
export function mapWexStatus(s) { return WEX_STATUS[norm(s)] || null; }
export function mapWexType(s) { return WEX_TYPE[norm(s)] || null; }
const NATIVE_WEX_LABELS = new Set(['OVERTIME CALL', 'CALLBACK', 'MEASURE DUCT', 'CANCELLED', 'NO CHARGE', 'LOW PRIORITY', 'PORTABLE PICKUP']);

const iactor = { type: 'wex-import', name: 'wex-import', auth: 'wex-import' };
const ictx = { via: 'import', source: 'wex-import' };

// ---------- small helpers ----------
const CODE_FIELDS = new Set(['access_code', 'gate_code']);      // never echoed in reports or the activity log
const str = v => (v === undefined || v === null) ? undefined : (String(v).trim() === '' ? undefined : String(v).trim());
const digits = v => String(v ?? '').replace(/\D/g, '');
const lc = v => String(v ?? '').trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
const numOrU = v => (v === undefined || v === null || v === '' || isNaN(+v)) ? undefined : +v;
const boolOrU = v => v === undefined || v === null || v === '' ? undefined : !(v === false || v === 0 || v === '0' || /^(false|no|n|inactive)$/i.test(String(v)));
const isNewId = id => typeof id === 'string';
const trunc = v => typeof v === 'string' && v.length > 120 ? v.slice(0, 117) + '...' : v;
const show = (field, v) => CODE_FIELDS.has(field) ? (v == null || v === '' ? null : '(set)') : trunc(v ?? null);
const azLocalToUtc = t => new Date(Date.parse(t + 'Z') + 7 * 3600e3).toISOString().slice(0, 19) + 'Z';
function normUtc(v) {   // actual_start/actual_end: ISO with Z/offset, or Arizona local with no zone
  const t = str(v); if (!t) return undefined;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(t)) return azLocalToUtc(t.length === 16 ? t + ':00' : t);
  const w = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})\s*(am|pm)?\s*(?:MST|MDT|AZ|PST)?)?$/i);   // WEX display format: 11/30/2026 11:22 am MST (Arizona time, no DST)
  if (w) { let h = +(w[4] ?? 0); if (w[6]) { h = h % 12 + (/pm/i.test(w[6]) ? 12 : 0); } return azLocalToUtc(`${w[3]}-${w[1].padStart(2, '0')}-${w[2].padStart(2, '0')}T${String(h).padStart(2, '0')}:${w[5] ?? '00'}:00`); }
  const ms = Date.parse(t); if (isNaN(ms)) return null;
  return new Date(ms).toISOString().slice(0, 19) + 'Z';
}
/** WEX job creation date -> stored UTC whole seconds. Date-only and timezone-free values are Arizona time. */
function jobCreatedAt(v, now = Date.now()) {
  const fail = message => { throw new Error(message); };
  const invalid = () => fail('created_at must be a valid ISO datetime or YYYY-MM-DD date (received ' + String(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 60) + ')');
  if (typeof v !== 'string') return invalid();
  const s = v.trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i);
  if (!m) return invalid();
  const [, ys, ms, ds, hh, mm, ss, frac, zone] = m;
  const y = +ys, mo = +ms, d = +ds;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y < 1000 || mo < 1 || mo > 12 || d < 1 || d > days[mo - 1]) return invalid();
  const day = ys + '-' + ms + '-' + ds;
  let instant;
  if (hh === undefined) {
    instant = day + 'T00:00:00-07:00';
  } else {
    if (+hh > 23 || +mm > 59 || +(ss || 0) > 59) return invalid();
    let z = zone || '-07:00';
    if (zone && zone.toUpperCase() !== 'Z') {
      const digits = zone.slice(1).replace(':', '');
      if (+digits.slice(0, 2) > 23 || +digits.slice(2) > 59) return invalid();
      z = zone[0] + digits.slice(0, 2) + ':' + digits.slice(2);
    } else if (zone) z = 'Z';
    instant = day + 'T' + hh + ':' + mm + ':' + (ss || '00') + (frac ? '.' + frac.slice(0, 3).padEnd(3, '0') : '') + z;
  }
  const time = Date.parse(instant);
  if (!Number.isFinite(time)) return invalid();
  const today = new Date(now - 7 * 3600e3).toISOString().slice(0, 10);
  if (hh === undefined ? day > today : time > now) fail('created_at cannot be in the future (received ' + s + ')');
  return new Date(time).toISOString().slice(0, 19) + 'Z';
}
function normLocal(v) { const t = str(v); if (!t) return undefined; return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t) ? t : (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(t) ? t.slice(0, 16) : null); }
/** A calendar day (Arizona) from YYYY-MM-DD, M/D/YYYY or an ISO timestamp. null = invalid, undefined = not sent. */
function normDay(v) {
  const t = str(v); if (!t) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(t)) return normDate(t);
  const u = normUtc(t); return u ? new Date(Date.parse(u) - 7 * 3600e3).toISOString().slice(0, 10) : null;
}
const mergeText = (existing, incoming) => {   // append, never overwrite; skip if already contained
  const inc = str(incoming); if (!inc) return undefined;
  const ex = str(existing); if (!ex) return inc;
  return ex.includes(inc) ? ex : ex + '\n' + inc;
};
const mergeTags = (existing, incoming) => {
  const inc = (Array.isArray(incoming) ? incoming : String(incoming ?? '').split(',')).map(x => String(x).trim()).filter(Boolean);
  if (!inc.length) return undefined;
  const ex = String(existing ?? '').split(',').map(x => x.trim()).filter(Boolean);
  const have = new Set(ex.map(x => x.toLowerCase()));
  for (const t of inc) if (!have.has(t.toLowerCase())) { ex.push(t); have.add(t.toLowerCase()); }
  return ex.join(', ');
};
function parsePhones(v) {   // -> [{label, number}] from strings or {label, number|phone}
  const arr = Array.isArray(v) ? v : (v == null || v === '' ? [] : [v]);
  return arr.map(x => typeof x === 'object' && x ? { label: str(x.label || x.type) || null, number: str(x.number || x.phone || x.value) } : { label: null, number: str(x) }).filter(x => x.number);
}
const parseJson = v => { try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch { return []; } };
function mergePhones(existingJson, incoming, primary) {
  const inc = parsePhones(incoming); if (!inc.length) return undefined;
  const ex = parseJson(existingJson), seen = new Set(ex.map(p => digits(p.number)));
  if (primary) seen.add(digits(primary));
  for (const p of inc) { const d = digits(p.number); if (d && !seen.has(d)) { ex.push(p); seen.add(d); } }
  return JSON.stringify(ex);
}
const CUSTOMER_TYPES = ['residential', 'commercial', 'property_manager'];
function normCustomerType(v) {
  const t = lc(v).replace(/[ -]/g, '_'); if (!t) return undefined;
  if (CUSTOMER_TYPES.includes(t)) return t;
  if (/^(res|residence|home|homeowner|house)/.test(t)) return 'residential';
  if (/^(com|business|corporate|company)/.test(t)) return 'commercial';
  if (/^(property_?manage|pm$|pmc|landlord|hoa)/.test(t)) return 'property_manager';
  return null;
}
const PM_WORDS = /\b(property management|properties|realty|real estate|apartments?|apts?|hoa|homeowners association|management co|mgmt|rentals?)\b/i;
const BIZ_WORDS = /\b(llc|l\.l\.c|inc|incorporated|corp|corporation|co\.?|company|ltd|llp|lp|pllc|church|school|academy|university|hospital|clinic|dental|medical|hotel|motel|inn|restaurant|cafe|grill|bar|pizza|plaza|center|centre|office|offices|store|shop|supply|services|service|construction|builders|industries|association|bank|market|storage|warehouse|salon|gym|fitness|church|ministries|department|dept)\b/i;
export function inferCustomerType(name) { const n = String(name || ''); return PM_WORDS.test(n) ? 'property_manager' : BIZ_WORDS.test(n) ? 'commercial' : 'residential'; }
const PROPERTY_TYPES = ['house', 'apartment', 'office', 'retail', 'other'];
function normPropertyType(v) {
  const t = lc(v); if (!t) return undefined;
  if (PROPERTY_TYPES.includes(t)) return t;
  if (/(single|house|home|residen|sfr|townhome|townhouse|mobile)/.test(t)) return 'house';
  if (/(apart|multi|condo|duplex|triplex|fourplex|unit)/.test(t)) return 'apartment';
  if (/(office|commercial|medical|industrial|warehouse)/.test(t)) return 'office';
  if (/(retail|store|shop|restaurant|mall)/.test(t)) return 'retail';
  return 'other';
}
const CONTACT_ROLE = r => { const t = lc(r); if (!t) return 'other';
  if (/^(customer|owner|homeowner|primary|resident owner)/.test(t)) return 'customer';
  if (/spouse|partner|wife|husband/.test(t)) return 'spouse';
  if (/tenant|resident|renter/.test(t)) return 'tenant';
  if (/property manager|manager|pm$|landlord/.test(t)) return 'property_manager';
  if (/on.?site|site contact|gate|maintenance|onsite/.test(t)) return 'on_site';
  if (/bill|account|payable|ap$|finance/.test(t)) return 'billing';
  return 'other'; };

const DOC_STATUS_INV = { draft: 'draft', 'open draft': 'draft', 'open-draft': 'draft', 'open draft unpaid': 'draft', open: 'final', unpaid: 'final', final: 'final', finalized: 'final', issued: 'final', 'final unpaid': 'final',
  sent: 'sent', presented: 'sent', emailed: 'sent', 'sent unpaid': 'sent', partial: 'partial', 'partially paid': 'partial', 'part paid': 'partial', paid: 'paid', collected: 'paid', closed: 'paid', void: 'void', voided: 'void', canceled: 'void', cancelled: 'void' };
const DOC_STATUS_EST = { draft: 'draft', open: 'final', final: 'final', finalized: 'final', sent: 'sent', presented: 'sent', emailed: 'sent', accepted: 'accepted', approved: 'accepted', won: 'accepted', declined: 'declined', rejected: 'declined', lost: 'declined', void: 'void', voided: 'void', canceled: 'void', cancelled: 'void' };
const RANK = { draft: 0, pending_approval: 0, final: 1, sent: 2, partial: 3, paid: 4, accepted: 3, declined: 3, void: 5 };

async function findByWex(env, table, wex_id) {
  if (wex_id === undefined || wex_id === null || wex_id === '') return null;
  return env.importTx?.findWex(table, wex_id) || one(env, `SELECT * FROM ${table} WHERE wex_id=?`, String(wex_id));
}

export async function importWex(env, actor, payload = {}, ctx = {}) {
  must(actor, 'import');
  payload = payload && typeof payload === 'object' ? payload : {};
  const dry = payload.dry_run === true || payload.dry_run === '1' || payload.dry_run === 1 || payload.dry_run === 'true';
  // Live imports are all-or-nothing: validate first (writes nothing); any error returns 400 and applies nothing.
  // Writes then run in one D1 batch() transaction. D1 rejects BEGIN/COMMIT.
  if (!dry && !payload.__applying) {
    const plan = await importWex(env, actor, { ...payload, dry_run: true, __applying: true }, ctx);
    if (plan.errors?.length) {
      const { __applying, ...rest } = plan;
      return { ...rest, dry_run: false, applied: false, __http_status: 400, note: `Import was not applied: ${plan.errors.length} validation error(s). Fix them and resend the whole batch. Nothing was written.` };
    }
    const { env: qenv, tx } = withImportTx(env);
    try {
      const out = await importWex(qenv, actor, { ...payload, dry_run: false, __applying: true }, ctx);
      if (out.errors?.length) {
        const { __applying, ...rest } = out;
        return { ...rest, applied: false, __http_status: 400, note: `Import was not applied: ${out.errors.length} validation error(s). Fix them and resend the whole batch. Nothing was written.` };
      }
      await tx.commit();
      for (const p of (tx.pendingRefresh || [])) await refreshStatus(env, p.id, p.by).catch(() => {});
      const { __applying, ...rest } = out;
      return { ...rest, applied: true };
    } catch (e) { throw constraintError(e); }
  }
  const errors = [], warnings = [];
  const unmapped = { statuses: [], types: [], document_statuses: [], customer_types: [] };
  const mkc = () => ({ created: 0, updated: 0, changed: 0, unchanged: 0 });
  const counts = { techs: mkc(), price_book: mkc(), customers: mkc(), contacts: mkc(), locations: mkc(), jobs: mkc(), job_techs: { created: 0, existing: 0 }, notes: { created: 0, skipped_duplicate: 0 },
    invoices: mkc(), estimates: mkc(), line_items: mkc(), payments: { created: 0, existing: 0 }, attachments: { created: 0, updated: 0, skipped: 0, duplicates: 0 },
    equipment: mkc(), job_equipment: { created: 0, existing: 0 }, flags: mkc(), checklist_templates: mkc(), checklists: mkc(), checklist_results: { created: 0, updated: 0, unchanged: 0 },
    job_tech_times: { set: 0, unchanged: 0 }, visits: { created: 0, updated: 0, changed: 0, unchanged: 0, skipped_removed: 0 }, files: { created: 0, duplicates: 0, metadata_only: 0, bytes: 0 } };
  const fieldAgg = {};            // record type -> field -> { created, updated }
  const records = [];             // detailed per-record changes (capped)
  const RECORD_CAP = 400;
  let truncated = false;
  const custMap = {}, locMap = {}, jobMap = {};
  const noteUnmapped = (bag, raw) => { const k = String(raw || '').trim(); if (k && !bag.includes(k)) bag.push(k); };

  /** Count + describe one record. changes = [{field, from, to}] (codes redacted). Returns true when it would change/create. */
  function track(bag, kind, wex_id, existing, changes, extra) {
    const c = counts[bag];
    if (!existing) c.created++; else { c.updated++; changes.length ? c.changed++ : c.unchanged++; }
    const agg = (fieldAgg[bag] ||= {});
    for (const ch of changes) { const a = (agg[ch.field] ||= { created: 0, updated: 0 }); existing ? a.updated++ : a.created++; }
    if (!existing || changes.length) {
      if (records.length < RECORD_CAP) records.push({ record: kind, wex_id: wex_id == null ? null : String(wex_id), action: existing ? 'update' : 'create', ...(extra || {}), fields: changes.map(ch => ({ field: ch.field, from: show(ch.field, ch.from), to: show(ch.field, ch.to) })) });
      else truncated = true;
    }
  }
  const diff = (existing, desired) => {
    const out = [];
    for (const [k, v] of Object.entries(desired)) {
      if (v === undefined) continue;
      const o = existing ? existing[k] : null;
      if (String(o ?? '') !== String(v ?? '')) out.push({ field: k, from: o ?? null, to: v });
    }
    return out;
  };
  const safe = changes => changes.map(ch => ({ field: ch.field, from: show(ch.field, ch.from), to: show(ch.field, ch.to) }));
  async function writeUpdate(table, id, changes, allowed) {
    const cols = changes.filter(ch => allowed.includes(ch.field)); if (!cols.length) return;
    await env.DB.prepare(`UPDATE ${table} SET ${cols.map(c => `${c.field}=?`).join(', ')} WHERE id=?`).bind(...cols.map(c => c.to ?? null), id).run();
  }
  async function writeInsert(table, row) {
    const ks = Object.keys(row).filter(k => row[k] !== undefined);
    return env.DB.prepare(`INSERT INTO ${table} (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')}) RETURNING id`).bind(...ks.map(k => row[k] ?? null)).first();
  }
  const createdRow = changes => Object.fromEntries(changes.map(ch => [ch.field, ch.to]));

  // ---------- staff matching ----------
  const users = await all(env, 'SELECT id,name,nickname,email,username,wex_id,active,role,phone FROM users');
  const unmatched = new Map();       // key -> {wex_id, name, nickname, reason, jobs:[]}
  const staffCache = new Map();
  const staffForms = u => {
    const f = new Set(); const full = lc(u.name), nick = lc(u.nickname), parts = full.split(' ').filter(Boolean);
    if (full) f.add(full); if (nick) f.add(nick); if (u.username) f.add(lc(u.username));
    if (parts.length > 1) { f.add(parts[0] + ' ' + parts[parts.length - 1][0]); if (nick) f.add(nick + ' ' + parts[parts.length - 1][0]); }
    return f;
  };
  function matchStaff(ref) {
    const wid = str(ref.wex_id);
    if (wid) { const u = users.find(x => x.wex_id === wid); if (u) return { user: u, via: 'wex_id' }; }
    const name = lc(ref.name), nick = lc(ref.nickname), email = lc(ref.email);
    const uname = lc(ref.username ?? ref.fsm_username), uid = ref.user_id ?? ref.fsm_user_id;
    if (uname || uid) {
      const u = users.find(x => (uid && +x.id === +uid) || (uname && (lc(x.username) === uname || lc(x.email) === uname)));
      if (u) { if (wid && u.wex_id && u.wex_id !== wid) return { user: null, reason: `${u.name} already has a different wex_id` }; return { user: u, via: 'mapping' }; }
    }
    const stages = [
      ['name', u => name && lc(u.name) === name],
      ['nickname', u => (nick && (lc(u.nickname) === nick || lc(u.name) === nick)) || (name && lc(u.nickname) === name)],
      ['email', u => email && lc(u.email) === email],
      ['name_form', u => { const f = staffForms(u); return (name && f.has(name)) || (nick && f.has(nick)); }]
    ];
    for (const [via, pred] of stages) {
      let m = users.filter(pred); if (!m.length) continue;
      const act = m.filter(x => x.active); if (act.length) m = act;
      if (m.length > 1) return { user: null, reason: `ambiguous: matches ${m.map(x => x.name).join(', ')}` };
      const u = m[0];
      if (wid && u.wex_id && u.wex_id !== wid) return { user: null, reason: `name matches ${u.name}, who already has a different wex_id` };
      return { user: u, via };
    }
    return { user: null, reason: 'no user with that wex_id, name or nickname' };
  }
  async function resolveStaff(ref, usedBy) {
    const key = str(ref.wex_id) ? 'w:' + str(ref.wex_id) : 'n:' + lc(ref.name || ref.nickname || ref.email);
    if (key === 'n:') return null;
    if (staffCache.has(key)) { const hit = staffCache.get(key); if (!hit && usedBy) { const u = unmatched.get(key); if (u && !u.jobs.includes(usedBy) && u.jobs.length < 20) u.jobs.push(usedBy); } return hit; }
    const m = matchStaff(ref);
    if (m.user) {
      const u = m.user, wid = str(ref.wex_id);
      const desired = { wex_id: wid && !u.wex_id ? wid : undefined, phone: !u.phone ? str(ref.phone) : undefined };
      const changes = diff(u, desired);
      track('techs', 'tech', wid || u.id, u, changes, { matched_user: u.name, matched_by: m.via });
      if (changes.length && !dry) {
        await writeUpdate('users', u.id, changes, ['wex_id', 'phone']);
        await audit(env, iactor, ictx, 'user.update', 'user', u.id, { wex_id: wid, matched_by: m.via, changes: safe(changes) });
      }
      for (const ch of changes) u[ch.field] = ch.to;
      staffCache.set(key, u); return u;
    }
    const wid = str(ref.wex_id);
    if ((ref.create === true || payload.create_missing_techs === true) && (wid || str(ref.name))) {
      const email = str(ref.email) || `wex-tech-${wid || lc(ref.name).replace(/\W+/g, '-')}@example.invalid`;
      const row = { email, name: str(ref.name) || 'Tech', phone: str(ref.phone), role: 'tech', wex_id: wid, active: boolOrU(ref.active) === false ? 0 : 1, on_schedule: 1 };
      track('techs', 'tech', wid, null, Object.entries(row).filter(([, v]) => v !== undefined && v !== null).map(([field, to]) => ({ field, from: null, to })));
      let nu = { id: 'new:' + key, name: row.name, nickname: null, email, wex_id: wid, active: row.active, role: 'tech' };
      if (!dry) {
        const r = await writeInsert('users', row);
        await audit(env, iactor, ictx, 'user.create', 'user', r.id, { wex_id: wid, name: row.name });
        nu = { ...nu, id: r.id };
      }
      users.push(nu); staffCache.set(key, nu); return nu;
    }
    unmatched.set(key, { wex_id: wid || null, name: str(ref.name) || str(ref.nickname) || null, nickname: str(ref.nickname) || null, reason: m.reason, jobs: usedBy ? [usedBy] : [] });
    staffCache.set(key, null); return null;
  }

  // ---------- techs / staff ----------
  const staffList = [...(payload.techs || payload.users || []), ...(payload.staff || [])];
  if (payload.staff_map && typeof payload.staff_map === 'object' && !Array.isArray(payload.staff_map))
    for (const [w, who] of Object.entries(payload.staff_map)) staffList.push(typeof who === 'object' ? { wex_id: w, ...who } : { wex_id: w, username: String(who) });
  for (const [i, t] of staffList.entries()) {
    if (!t || typeof t !== 'object') { errors.push({ record: 'tech', index: i, error: 'each tech must be an object' }); continue; }
    const wex_id = str(t.wex_id ?? t.id);
    if (!wex_id && !str(t.name) && !str(t.nickname)) { errors.push({ record: 'tech', index: i, error: 'wex_id or name is required' }); continue; }
    await resolveStaff({ ...t, wex_id }, null);
  }

  // ---------- price book ----------
  const bookByWex = new Map(), bookBySku = new Map(), bookByName = new Map();
  const loadBook = async () => { for (const b of await all(env, 'SELECT * FROM price_book')) { if (b.wex_id) bookByWex.set(b.wex_id, b); if (b.sku) bookBySku.set(lc(b.sku), b); bookByName.set(lc(b.name), b); } };
  await loadBook();
  const bookKind = (k, category) => { const t = lc(k); if (['service', 'part', 'checklist'].includes(t)) return t; return /(part|material|equipment|supply|supplies)/.test(lc(category)) ? 'part' : (k ? null : 'service'); };
  for (const [i, it] of (payload.price_book || payload.price_book_items || payload.pricebook || []).entries()) {
    const wex_id = str(it?.wex_id ?? it?.id);
    if (!wex_id) { errors.push({ record: 'price_book', index: i, error: 'wex_id is required' }); continue; }
    const name = str(it.name || it.title);
    const sku = str(it.sku ?? it.code);
    const existing = bookByWex.get(wex_id) || (sku && bookBySku.get(lc(sku))) || (name && bookByName.get(lc(name))) || null;
    if (!existing && !name) { errors.push({ record: 'price_book', wex_id, error: 'name is required for a new item' }); continue; }
    const kind = it.kind !== undefined ? bookKind(it.kind, it.category) : (existing ? undefined : bookKind(undefined, it.category));
    if (kind === null) { errors.push({ record: 'price_book', wex_id, error: `kind must be service, part or checklist (got ${it.kind})` }); continue; }
    const price = numOrU(it.unit_price ?? it.price ?? it.regular_price);
    const lowerGiven = numOrU(it.lower_price);
    const desired = { wex_id, name, sku, description: str(it.description), category: str(it.category), unit: str(it.unit), kind: existing ? kind : (kind || 'service'),
      regular_price: price, cost: numOrU(it.cost), lower_price: lowerGiven,
      taxable: boolOrU(it.taxable) === undefined ? undefined : (boolOrU(it.taxable) ? 1 : 0), aliases: str(it.aliases), note: str(it.note),
      active: boolOrU(it.active) === undefined ? undefined : (boolOrU(it.active) ? 1 : 0),
      vendor: str(it.vendor ?? it.supplier), supplier_sku: str(it.supplier_sku ?? it.vendor_sku), cost_category: str(it.cost_category), internal_note: typeof it.internal_note === 'string' ? mergeText(existing?.internal_note, it.internal_note) : undefined,
      price_locked: boolOrU(it.price_locked) === undefined ? undefined : (boolOrU(it.price_locked) ? 1 : 0) };
    if (desired.cost !== undefined && String(desired.cost) !== String(existing?.cost ?? '')) { desired.cost_updated_at = new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10); desired.cost_source = 'wex-import'; }
    if (existing && existing.wex_id === wex_id) delete desired.wex_id;   // unchanged
    if (price !== undefined && lowerGiven === undefined && (!existing || existing.lower_price == null || Math.abs(existing.lower_price - Math.round(existing.regular_price * 0.95 * 100) / 100) < 0.005)) desired.lower_price = Math.round(price * 0.95 * 100) / 100;
    if (desired.name && existing && lc(desired.name) !== lc(existing.name) && bookByName.get(lc(desired.name)) && bookByName.get(lc(desired.name)).id !== existing.id) { errors.push({ record: 'price_book', wex_id, error: `another price book item is already named "${desired.name}"` }); continue; }
    if (desired.name && !existing && bookByName.get(lc(desired.name))) { errors.push({ record: 'price_book', wex_id, error: `another price book item is already named "${desired.name}"` }); continue; }
    if (desired.sku && bookBySku.get(lc(desired.sku)) && (!existing || bookBySku.get(lc(desired.sku)).id !== existing.id)) { errors.push({ record: 'price_book', wex_id, error: `SKU ${desired.sku} belongs to another price book item` }); continue; }
    if (existing && existing.wex_id && existing.wex_id !== wex_id) { errors.push({ record: 'price_book', wex_id, error: `matched "${existing.name}" which already has wex_id ${existing.wex_id}` }); continue; }
    const changes = diff(existing, desired);
    // same thing written differently? Flag it; never merge silently. on_duplicate: "skip" leaves the new item out, default keeps both.
    let dupHits = [];
    if (!existing) {
      dupHits = await findItemDuplicates(env, iactor, { name: desired.name, sku: desired.sku, description: desired.description }, { rows: [...bookByName.values()], limit: 3 });
      if (dupHits.length) {
        warnings.push({ record: 'price_book', wex_id, warning: `possible duplicate of existing item "${dupHits[0].name}" (#${dupHits[0].id}, ${Math.round(dupHits[0].score * 100)}%: ${dupHits[0].reasons.join('; ')})${payload.on_duplicate === 'skip' ? '; skipped' : '; created anyway (on_duplicate=skip leaves such items out)'}`, possible_duplicates: dupHits.map(d => ({ id: d.id, name: d.name, score: d.score })) });
        if (payload.on_duplicate === 'skip') { counts.price_book.skipped_duplicate = (counts.price_book.skipped_duplicate || 0) + 1; continue; }
      }
    }
    track('price_book', 'price_book', wex_id, existing, changes, { name: desired.name || existing?.name, adopted_existing: !!existing && !existing.wex_id, ...(dupHits.length ? { possible_duplicates: dupHits.map(d => ({ id: d.id, name: d.name, score: d.score })) } : {}) });
    if (dry) continue;
    let bid = existing?.id;
    if (existing) {
      if (changes.length) { await writeUpdate('price_book', existing.id, changes, ['wex_id', 'name', 'sku', 'description', 'category', 'unit', 'kind', 'regular_price', 'cost', 'lower_price', 'taxable', 'aliases', 'note', 'active', 'vendor', 'supplier_sku', 'cost_category', 'internal_note', 'price_locked', 'cost_updated_at', 'cost_source']);
        await audit(env, iactor, ictx, 'price_book.update', 'price_book', existing.id, { wex_id, name: existing.name, changes: safe(changes) }); }
    } else {
      const r = await writeInsert('price_book', createdRow(changes));
      await audit(env, iactor, ictx, 'price_book.create', 'price_book', r.id, { wex_id, name: desired.name });
      bid = r.id;
    }
    if (existing) { bookByName.delete(lc(existing.name)); if (existing.sku) bookBySku.delete(lc(existing.sku)); if (existing.wex_id) bookByWex.delete(existing.wex_id); }
    const fresh = await one(env, 'SELECT * FROM price_book WHERE id=?', bid);
    if (fresh.wex_id) bookByWex.set(fresh.wex_id, fresh); if (fresh.sku) bookBySku.set(lc(fresh.sku), fresh); bookByName.set(lc(fresh.name), fresh);
  }
  const findBook = line => {
    const w = str(line.price_book_wex_id ?? line.price_book_id_wex ?? line.item_wex_id);
    if (w && bookByWex.get(w)) return bookByWex.get(w);
    const sku = str(line.sku ?? line.code);
    if (sku && bookBySku.get(lc(sku))) return bookBySku.get(lc(sku));
    const nm = str(line.name);
    if (nm && bookByName.get(lc(nm))) return bookByName.get(lc(nm));
    return null;
  };

  // ---------- notes (append only) ----------
  // v40.29.1: customer notes are unique per customer and whitespace-normalized body.
  // Cache also covers notes created earlier in the same dry run or queued live import.
  const customerNoteCache = new Map();
  const customerNoteIds = new Map();
  let aliasTable = null;
  const normCustomerNote = v => String(v ?? '').replace(/\s+/g, ' ').trim();
  const oldestCustomerNote = (a, b) => {
    const ac = String(a.created_at || ''), bc = String(b.created_at || '');
    if (a.created_at && b.created_at && ac !== bc) return ac < bc ? -1 : 1;
    return Number(a.id ?? Number.MAX_SAFE_INTEGER) - Number(b.id ?? Number.MAX_SAFE_INTEGER);
  };
  async function hasCustomerAliases() {
    if (aliasTable === null) {
      const r = await one(env, "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='wex_customer_note_aliases'");
      aliasTable = Number(r?.n || 0) > 0;
    }
    return aliasTable;
  }
  async function customerNotesFor(cid) {
    const k = String(cid);
    if (!customerNoteCache.has(k)) {
      const list = isNewId(cid) ? [] : (await all(env, "SELECT * FROM notes WHERE customer_id=? AND type='customer' AND deleted_at IS NULL", cid)).map(n => ({ ...n }));
      customerNoteCache.set(k, list);
    }
    return customerNoteCache.get(k);
  }
  async function saveCustomerAlias(wid, keeper, cid) {
    if (!wid) return;
    customerNoteIds.set(String(wid), keeper);
    if (!dry && await hasCustomerAliases()) {
      await env.DB.prepare('INSERT OR IGNORE INTO wex_customer_note_aliases (wex_id,customer_id,keeper_id) VALUES (?,?,?)').bind(wid, cid, keeper.id).run();
    }
  }

  const NOTE_TYPES = ['initial_call', 'call', 'job', 'customer', 'invoice'];
  async function importNotes(list, scope) {   // scope: { customer_id, location_id, job_id, defaultType, owner }
    if (!Array.isArray(list)) return;
    for (const [i, n] of list.entries()) {
      const o = typeof n === 'string' ? { body: n } : (n || {});
      const body0 = str(o.body ?? o.text ?? o.note);
      if (!body0) continue;
      const wid = str(o.wex_id ?? o.id), atRaw = str(o.created_at ?? o.created ?? o.at ?? o.timestamp), atN = atRaw ? normUtc(atRaw) : undefined, at = atN || undefined;
      if (atRaw && !atN) warnings.push({ record: 'note', warning: `note timestamp "${atRaw.slice(0, 30)}" is not a valid date; stored with the import time` });
      const ty = lc(o.type).replace(/[\s-]+/g, '_');
      let type = NOTE_TYPES.includes(ty) ? ty : scope.defaultType;
      // Job notes sent as proposal or appointment keep that type in notes.type (never in the body).
      const prefixType = body0.match(/^\[(proposal|appointment)\][ \t]*/i);
      const inferredType = ty === 'proposal' || ty === 'appointment' ? ty
        : (!ty || ty === 'job') && prefixType && body0.slice(prefixType[0].length).trim() ? prefixType[1].toLowerCase() : null;
      if (inferredType && type === 'job' && await WXN.hasOfficeOnlyColumn(env)) type = inferredType;
      // v40.29.0: store the note text as sent; never prepend a type label to the body.
      const rawBody = body0;
      // v40.29.0: drop import-added bracket prefixes ("[proposal] ") and "Appt. M/D/YYYY ... MST:" headers.
      const body = WXN.cleanImportedNoteBody(rawBody, { type, wex_id: wid, wex_type: ty }) || rawBody;
      // v40.29.0: notes[].source "wex_intake" (or visibility "office") files WEX-generated intake info in the office-only WEX Notes.
      const flag = WXN.importNoteOfficeFlag(o, wid, body0);
      if (flag.error) { errors.push({ record: 'note', wex_id: wid || null, owner: scope.owner, field: 'source', error: flag.error }); continue; }
      const officeOnly = flag.office ? 1 : 0;
      if (type === 'customer') {
        const cidNote = scope.customer_id;
        const list = await customerNotesFor(cidNote);
        const normalized = normCustomerNote(body);
        let known = null, alias = null;
        if (wid) {
          if (customerNoteIds.has(String(wid))) {
            known = customerNoteIds.get(String(wid));
          } else {
            known = await one(env, 'SELECT * FROM notes WHERE wex_id=?', wid);
            if (await hasCustomerAliases()) {
              alias = await one(env, 'SELECT * FROM wex_customer_note_aliases WHERE wex_id=?', wid);
              if (alias) known = list.find(n => Number(n.id) === Number(alias.keeper_id))
                || await one(env, 'SELECT * FROM notes WHERE id=?', alias.keeper_id)
                || { id: alias.keeper_id, customer_id: alias.customer_id, type: 'customer', deleted_at: 'deleted' };
            }
          }
        }
        if (known && known.type === 'customer' && String(known.customer_id) === String(cidNote)) {
          const cached = known.id != null ? list.find(n => Number(n.id) === Number(known.id)) : null;
          if (cached) known = cached;
        }
        const sameVisibility = n => Number(n.office_only || 0) === officeOnly && n.deleted_at == null;
        const contentMatch = list.filter(n => sameVisibility(n) && normCustomerNote(n.body) === normalized).sort(oldestCustomerNote)[0] || null;
        let existingNote = known;
        // Never let a known deleted id recreate or restore a deleted note.
        if (!existingNote) existingNote = contentMatch;
        if (existingNote) {
          counts.notes.skipped_duplicate++;
          const sameCustomer = String(existingNote.customer_id) === String(cidNote) && existingNote.type === 'customer';
          if (sameCustomer && existingNote.deleted_at == null) {
            const marker = o.source ?? o.note_source ?? o.visibility;
            const humanEdited = existingNote.edited_at != null || existingNote.edited_by != null;
            // Preserve explicit visibility changes only when re-sending this note's own identifier.
            if (known && !alias && marker != null && marker !== '' && !humanEdited
                && existingNote.id != null && existingNote.created_by === 'wex-import'
                && Number(existingNote.office_only || 0) !== officeOnly && await WXN.hasOfficeOnlyColumn(env)) {
              counts.notes.updated = (counts.notes.updated || 0) + 1;
              if (records.length < RECORD_CAP) records.push({ record: 'note', wex_id: wid || null, id: existingNote.id, action: 'update', owner: scope.owner, fields: [{ field: 'office_only', from: Number(existingNote.office_only || 0), to: officeOnly }] }); else truncated = true;
              if (!dry) await env.DB.prepare('UPDATE notes SET office_only=? WHERE id=?').bind(officeOnly, existingNote.id).run();
              existingNote.office_only = officeOnly;
            } else if (records.length < RECORD_CAP) {
              records.push({ record: 'note', wex_id: wid || null, id: existingNote.id ?? null, existing_wex_id: existingNote.wex_id ?? null, action: 'skip', owner: scope.owner, fields: [] });
            } else truncated = true;
            if (!known && wid) await saveCustomerAlias(wid, existingNote, cidNote);
          }
          continue;
        }

        counts.notes.created++;
        (fieldAgg.notes ||= { body: { created: 0, updated: 0 } }).body.created++;
        if (records.length < RECORD_CAP) records.push({ record: 'note', wex_id: wid || null, action: 'create', owner: scope.owner, fields: [{ field: 'body', from: null, to: trunc(body) }, { field: 'type', from: null, to: type }] }); else truncated = true;
        const by = str(o.created_by ?? o.author);
        // A note sent directly for a location, without a job, remains specific to that location.
        const locationOnly = !scope.job_id && scope.location_id ? scope.location_id : null;
        const row = { customer_id: cidNote, location_id: locationOnly, job_id: null, type, body,
          flagged: (boolOrU(o.flagged) ?? boolOrU(o.is_flag)) ? 1 : 0,
          created_by: by ? (by.concat(' (WEX import)')) : 'wex-import', wex_id: wid, created_at: at || undefined };
        if (officeOnly && await WXN.hasOfficeOnlyColumn(env)) row.office_only = 1;
        let created = { ...row, id: null, deleted_at: null };
        if (!dry) {
          const r = await writeInsert('notes', row);
          created.id = r.id;
          await audit(env, iactor, ictx, 'note.create', 'job', null, { note_id: r.id, customer_id: cidNote, wex_id: wid, type });
        }
        list.push(created);
        if (wid) customerNoteIds.set(String(wid), created);
        continue;
      }
      // A wex_id recorded as an alias of a customer note still identifies that existing note.
      if (wid && (customerNoteIds.has(String(wid)) || ((await hasCustomerAliases()) && await one(env, 'SELECT wex_id FROM wex_customer_note_aliases WHERE wex_id=?', wid)))) {
        counts.notes.skipped_duplicate++;
        continue;
      }
      let dup = null;
      const dupType = type === 'proposal' || type === 'appointment' ? scope.defaultType : type;
      if (!isNewId(scope.customer_id) && !(scope.job_id && isNewId(scope.job_id))) {
        if (wid) dup = await one(env, 'SELECT id FROM notes WHERE wex_id=?', wid);
        if (!dup) dup = at
          ? await one(env, 'SELECT id FROM notes WHERE customer_id=? AND job_id IS ? AND type IN (?, ?) AND trim(body)=? AND created_at=?', scope.customer_id, scope.job_id ?? null, type, dupType, body, at)
          : await one(env, 'SELECT id FROM notes WHERE customer_id=? AND job_id IS ? AND type IN (?, ?) AND trim(body)=?', scope.customer_id, scope.job_id ?? null, type, dupType, body);
      }
      if (!dup && body !== rawBody && !isNewId(scope.customer_id) && !(scope.job_id && isNewId(scope.job_id))) {
        // A note stored earlier with the uncleaned text (before v40.29.0) is still the same note.
        dup = at
          ? await one(env, 'SELECT id FROM notes WHERE customer_id=? AND job_id IS ? AND type IN (?, ?) AND trim(body)=? AND created_at=?', scope.customer_id, scope.job_id ?? null, type, dupType, rawBody, at)
          : await one(env, 'SELECT id FROM notes WHERE customer_id=? AND job_id IS ? AND type IN (?, ?) AND trim(body)=?', scope.customer_id, scope.job_id ?? null, type, dupType, rawBody);
      }
      if (!dup && ty && !NOTE_TYPES.includes(ty) && !isNewId(scope.customer_id) && !(scope.job_id && isNewId(scope.job_id))) {
        // Before v40.29.0 the server prepended "[<type>] " to these notes.
        const legacyBody = '[' + str(o.type) + '] ' + body0;
        dup = at
          ? await one(env, 'SELECT id FROM notes WHERE customer_id=? AND job_id IS ? AND type IN (?, ?) AND trim(body)=? AND created_at=?', scope.customer_id, scope.job_id ?? null, type, dupType, legacyBody, at)
          : await one(env, 'SELECT id FROM notes WHERE customer_id=? AND job_id IS ? AND type IN (?, ?) AND trim(body)=?', scope.customer_id, scope.job_id ?? null, type, dupType, legacyBody);
      }
      if (dup) {
        counts.notes.skipped_duplicate++;
        // Re-sending a note with the WEX Notes marker moves the stored copy into (or out of) the office-only WEX Notes.
        if ((o.source ?? o.note_source ?? o.visibility) != null && (o.source ?? o.note_source ?? o.visibility) !== '' && await WXN.hasOfficeOnlyColumn(env)) {
          const cur = await one(env, 'SELECT office_only FROM notes WHERE id=?', dup.id);
          if (cur && Number(cur.office_only || 0) !== officeOnly) {
            counts.notes.updated = (counts.notes.updated || 0) + 1;
            if (records.length < RECORD_CAP) records.push({ record: 'note', wex_id: wid || null, action: 'update', owner: scope.owner, fields: [{ field: 'office_only', from: Number(cur.office_only || 0), to: officeOnly }] }); else truncated = true;
            if (!dry) await env.DB.prepare('UPDATE notes SET office_only=? WHERE id=?').bind(officeOnly, dup.id).run();
          }
        }
        continue;
      }
      counts.notes.created++;
      (fieldAgg.notes ||= { body: { created: 0, updated: 0 } }).body.created++;
      if (records.length < RECORD_CAP) records.push({ record: 'note', wex_id: wid || null, action: 'create', owner: scope.owner, fields: [{ field: 'body', from: null, to: trunc(body) }, { field: 'type', from: null, to: type }] }); else truncated = true;
      if (dry) continue;
      const by = str(o.created_by ?? o.author);
      const row = { customer_id: scope.customer_id, location_id: scope.location_id ?? null, job_id: scope.job_id ?? null, type, body, flagged: (boolOrU(o.flagged) ?? boolOrU(o.is_flag)) ? 1 : 0, created_by: by ? `${by} (WEX import)` : 'wex-import', wex_id: wid, created_at: at || undefined };
      if (officeOnly && await WXN.hasOfficeOnlyColumn(env)) row.office_only = 1;
      const r = await writeInsert('notes', row);
      await audit(env, iactor, ictx, 'note.create', 'job', scope.job_id ?? null, { note_id: r.id, customer_id: scope.customer_id, wex_id: wid, type });
    }
  }

  // ---------- customers, contacts, locations ----------
  let custDupIndex = null;
  for (const [i, c] of (payload.customers || []).entries()) {
    if (!c || typeof c !== 'object') { errors.push({ record: 'customer', index: i, error: 'each customer must be an object' }); continue; }
    const wex_id = str(c.wex_id ?? c.id);
    if (!wex_id) { errors.push({ record: 'customer', index: i, error: 'wex_id is required' }); continue; }
    const existing = await findByWex(env, 'customers', wex_id);
    const bill = c.billing_address && typeof c.billing_address === 'object' ? c.billing_address : null;
    let ctype = c.customer_type !== undefined ? normCustomerType(c.customer_type) : undefined;
    if (ctype === null) { noteUnmapped(unmapped.customer_types, c.customer_type); errors.push({ record: 'customer', wex_id, field: 'customer_type', error: `customer_type must be residential, commercial or property_manager (got ${c.customer_type})` }); ctype = undefined; }
    let typeSource;
    if (ctype) typeSource = 'wex';
    else if (!existing) { ctype = inferCustomerType(c.name); typeSource = 'inferred'; }
    const primaryPhone = str(c.phone);
    const desired = {
      name: str(c.name) || (existing ? undefined : 'Customer'), phone: primaryPhone, email: str(c.email),
      notes: typeof c.notes === 'string' ? mergeText(existing?.notes, c.notes) : undefined,
      customer_type: ctype, customer_type_source: ctype ? typeSource : undefined,
      tags: mergeTags(existing?.tags, c.tags),
      billing_address: str(bill?.address ?? bill?.street ?? (typeof c.billing_address === 'string' ? c.billing_address : c.billing_street)), billing_city: str(bill?.city ?? c.billing_city), billing_state: str(bill?.state ?? c.billing_state), billing_zip: str(bill?.zip ?? c.billing_zip),
      extra_phones: mergePhones(existing?.extra_phones, c.extra_phones ?? c.phones, primaryPhone || existing?.phone),
      alert_note: mergeText(existing?.alert_note, c.alert_note ?? c.alert)
    };
    // v34: billing Unit# separate from the billing street.
    if (desired.billing_address) {
      const sp = splitUnit(desired.billing_address);
      if (sp.unit) { desired.billing_address = sp.street; if (!(existing && existing.billing_unit)) desired.billing_unit = sp.unit; }
    }
    // customer_type_source follows customer_type: only record it when the type itself changes or is new
    if (existing && desired.customer_type && existing.customer_type === desired.customer_type && existing.customer_type_source === desired.customer_type_source) { delete desired.customer_type; delete desired.customer_type_source; }
    else if (existing && desired.customer_type && existing.customer_type === desired.customer_type) { delete desired.customer_type; }
    const profileSlots = {};
    for (const key of ['main_contact','tenant','maintenance_contact','property_manager']) {
      if (c[key] == null) continue;
      const v = c[key];
      if (typeof v !== 'object' || Array.isArray(v)) { errors.push({ record: 'customer', wex_id, field: key, error: key + ' must be an object with name and phone' }); continue; }
      profileSlots[key] = v;
      for (const f of ['name','phone']) if (v[f] != null && typeof v[f] !== 'string') errors.push({ record: 'customer', wex_id, field: key + '.' + f, error: key + '.' + f + ' must be a string' });
    }
    const safeStr = v => typeof v === 'string' ? str(v) : undefined;
    if (profileSlots.main_contact || profileSlots.maintenance_contact) {
      const { hasProfileContacts } = await import('./profile-contacts.js');
      if (!(await hasProfileContacts(env))) errors.push({ record: 'customer', wex_id, field: 'maintenance_contact', error: 'profile contacts require database migration 0046_customer_profile_contacts.sql' });
      else {
        const main = profileSlots.main_contact, maint = profileSlots.maintenance_contact;
        if (main) {
          desired.main_contact_name = safeStr(main.name);
          if (safeStr(main.phone)) desired.phone = safeStr(main.phone);
          if (main.role !== undefined) {
            const aliases = { homeowner:'homeowner', owner:'homeowner', tenant:'tenant', maintenance:'maintenance', manager:'manager', property_manager:'manager', none:'none', auto:null, '':'none' };
            const role = main.role == null ? null : String(main.role).trim().toLowerCase();
            if (role === null) desired.main_contact_role = null;
            else if (Object.prototype.hasOwnProperty.call(aliases, role)) desired.main_contact_role = aliases[role];
            else errors.push({ record:'customer', wex_id, field:'main_contact.role', error:'main_contact.role must be homeowner, tenant, maintenance, manager or none' });
          }
        }
        if (maint) {
          desired.maintenance_contact_name = safeStr(maint.name);
          desired.maintenance_contact_phone = safeStr(maint.phone);
        }
      }
    }
    const changes = diff(existing, desired);
    let custDups = [];
    if (!existing) {
      // Load + index the customer table once per import call, not once per incoming customer (was O(customers x table) CPU).
      if (!custDupIndex) custDupIndex = await buildCustomerDuplicateIndex(env);
      custDups = await findCustomerDuplicates(env, { name: desired.name, phone: desired.phone, email: desired.email, address: c.locations?.[0]?.address ?? c.address }, { index: custDupIndex });
      if (custDups.length) {
        warnings.push({ record: 'customer', wex_id, warning: `possible duplicate of customer #${custDups[0].id} "${custDups[0].name}" (${custDups[0].reasons.join(', ')})${payload.on_duplicate === 'skip' ? '; skipped' : '; created anyway (on_duplicate=skip leaves such customers out)'}`, possible_duplicates: custDups.map(d => ({ id: d.id, name: d.name, reasons: d.reasons })) });
        if (payload.on_duplicate === 'skip') { counts.customers.skipped_duplicate = (counts.customers.skipped_duplicate || 0) + 1; continue; }
      }
    }
    const typeChange = changes.find(x => x.field === 'customer_type');
    track('customers', 'customer', wex_id, existing, changes, { name: desired.name || existing?.name, ...(custDups.length ? { possible_duplicates: custDups.map(d => ({ id: d.id, name: d.name, reasons: d.reasons })) } : {}), ...(typeChange && existing ? { customer_type_corrected: true } : {}), ...(typeSource === 'inferred' ? { customer_type_inferred_from_name: true } : {}) });
    let cid = existing?.id;
    if (dry) cid = existing?.id || ('new:' + wex_id);
    else if (existing) {
      if (changes.length) {
        await writeUpdate('customers', existing.id, changes, ['main_contact_name', 'main_contact_role', 'maintenance_contact_name', 'maintenance_contact_phone', 'name', 'phone', 'email', 'notes', 'customer_type', 'customer_type_source', 'tags', 'billing_address', 'billing_unit', 'billing_city', 'billing_state', 'billing_zip', 'extra_phones', 'alert_note']);
        await audit(env, iactor, ictx, 'customer.update', 'customer', existing.id, { wex_id, changes: safe(changes) });
      }
    } else {
      const r = await writeInsert('customers', { ...createdRow(changes), wex_id });
      await audit(env, iactor, ictx, 'customer.create', 'customer', r.id, { wex_id, name: desired.name, customer_type: desired.customer_type });
      cid = r.id;
    }
    custMap[wex_id] = cid;

    // locations first so contacts can point at them
    for (const [li, loc] of (c.locations || []).entries()) {
      const lw = str(loc?.wex_id ?? loc?.id);
      if (!lw) { errors.push({ record: 'location', index: li, customer_wex_id: wex_id, error: 'wex_id is required' }); continue; }
      const lex = await findByWex(env, 'locations', lw);
      const ld = {
        label: str(loc.label), address: str(loc.address) ?? (lex ? undefined : ''), city: str(loc.city) ?? (lex ? undefined : 'Tucson'), state: str(loc.state) ?? (lex ? undefined : 'AZ'), zip: str(loc.zip),
        lat: numOrU(loc.lat), lng: numOrU(loc.lng),
        access_code: str(loc.access_code), gate_code: str(loc.gate_code), access_notes: typeof loc.access_notes === 'string' ? mergeText(lex?.access_notes, loc.access_notes) : undefined,
        property_type: normPropertyType(loc.property_type ?? loc.type),
        notes: typeof loc.notes === 'string' ? mergeText(lex?.notes, loc.notes) : undefined
      };
      if (ld.address === undefined) delete ld.address;
      // v34: Unit# is its own column. A unit inside the imported street ("…, Unit 2202") moves to locations.unit; an explicit loc.unit wins.
      {
        const explicit = cleanUnit(str(loc.unit ?? loc.unit_number));
        const sp = ld.address ? splitUnit(ld.address) : { street: ld.address, unit: null };
        if (sp.unit) ld.address = sp.street;
        const u = explicit || sp.unit;
        if (u && !(lex && lex.unit && !explicit)) ld.unit = u;   // never overwrite a Unit# already stored unless the import sends one
      }
      const lchanges = diff(lex, ld);
      const needGeo = !(ld.lat ?? lex?.lat) || !(ld.lng ?? lex?.lng);
      if (needGeo && (ld.address || lex?.address)) lchanges.push({ field: 'lat_lng', from: null, to: dry ? '(will be looked up on a real run)' : null });
      track('locations', 'location', lw, lex, lchanges.filter(x => x.field !== 'lat_lng' || dry), { customer_wex_id: wex_id });
      let lid = lex?.id;
      if (dry) { locMap[lw] = lex?.id || ('new:' + lw); }
      else {
        let lat = ld.lat ?? lex?.lat, lng = ld.lng ?? lex?.lng;
        const addr = ld.address || lex?.address;
        if (addr && (lat == null || lng == null)) {
          const g = await geocodeThrottled(env, addr, ld.city || lex?.city, ld.zip || lex?.zip, ld.state || lex?.state || 'AZ');
          if (g) { lat = g.lat; lng = g.lng; }
        }
        const real = lchanges.filter(x => x.field !== 'lat_lng');
        if (lat != null && lat !== lex?.lat && ld.lat === undefined) real.push({ field: 'lat', from: lex?.lat ?? null, to: lat });
        if (lng != null && lng !== lex?.lng && ld.lng === undefined) real.push({ field: 'lng', from: lex?.lng ?? null, to: lng });
        if (lex) {
          if (real.length) { await writeUpdate('locations', lex.id, real, ['label', 'address', 'unit', 'city', 'state', 'zip', 'lat', 'lng', 'access_code', 'gate_code', 'access_notes', 'property_type', 'notes']);
            await audit(env, iactor, ictx, 'location.update', 'location', lex.id, { wex_id: lw, customer_id: cid, address: lex.address, changes: safe(real) }); }
          lid = lex.id;
        } else {
          const r = await writeInsert('locations', { ...createdRow(real), customer_id: cid, wex_id: lw });
          await audit(env, iactor, ictx, 'location.create', 'location', r.id, { wex_id: lw, customer_id: cid, address: ld.address, geocoded: lat != null });
          lid = r.id;
        }
        locMap[lw] = lid;
      }
      await importNotes(loc.notes_list ?? (Array.isArray(loc.notes) ? loc.notes : undefined), { customer_id: cid, location_id: lid, job_id: null, defaultType: 'customer', owner: `location ${lw}` });
    }

    // contacts[]
    const importedContacts = [...(c.contacts || [])];
    for (const [key, role, fallback] of [['tenant','tenant','Tenant'],['property_manager','property_manager','Property manager']]) {
      const v = profileSlots[key];
      if (!v) continue;
      const name = safeStr(v.name), phone = safeStr(v.phone);
      if (!name && !phone) continue;
      const rows = isNewId(cid) ? [] : await all(env, 'SELECT * FROM contacts WHERE customer_id=? AND job_id IS NULL AND location_id IS NULL AND role=? ORDER BY id', cid, role);
      const old = rows.find(x => String(x.phone || '').trim()) || rows[0];
      const lwid = safeStr(v.location_wex_id);
      if (lwid) {
        importedContacts.push({ wex_id: v.wex_id || ('fsm-profile:' + wex_id + ':' + key + ':' + lwid), role, name: name || fallback, phone, location_wex_id: lwid });
      } else if (old && !dry) {
        const cd = { name: name || old.name, phone: phone || old.phone };
        const chg = diff(old, cd);
        track('contacts','contact',old.wex_id || cd.name,old,chg,{customer_wex_id:wex_id});
        if (chg.length) await writeUpdate('contacts',old.id,chg,['name','phone']);
      } else if (old && dry) {
        track('contacts','contact',old.wex_id || old.name,old,diff(old,{name:name || old.name,phone:phone || old.phone}),{customer_wex_id:wex_id});
      } else {
        importedContacts.push({ wex_id:'fsm-profile:' + wex_id + ':' + key, role, name:name || fallback, phone });
      }
    }
    for (const [ci, ct] of importedContacts.entries()) {
      const name = str(ct?.name);
      if (!name) { errors.push({ record: 'contact', index: ci, customer_wex_id: wex_id, error: 'name is required' }); continue; }
      const cw = str(ct.wex_id ?? ct.id);
      const phones = parsePhones(ct.phones ?? ct.phone);
      const primary = phones[0]?.number;
      const lwid = str(ct.location_wex_id);
      const locId = lwid ? (locMap[lwid] || (await findByWex(env, 'locations', lwid))?.id || null) : null;
      let cex = null;
      if (cw) cex = await one(env, 'SELECT * FROM contacts WHERE wex_id=?', cw);
      if (!cex && !isNewId(cid)) {
        const rows = await all(env, 'SELECT * FROM contacts WHERE customer_id=? AND job_id IS NULL AND wex_id IS NULL', cid);
        cex = rows.find(r => lc(r.name) === lc(name) && (!primary || !r.phone || digits(r.phone) === digits(primary))) || null;
      }
      const cd = { role: CONTACT_ROLE(ct.role), role_label: str(ct.role), name, phone: primary, email: str(ct.email), notes: typeof ct.notes === 'string' ? mergeText(cex?.notes, ct.notes) : undefined,
        extra_phones: phones.length > 1 ? mergePhones(cex?.extra_phones, phones.slice(1), primary || cex?.phone) : undefined, location_id: locId ?? undefined, wex_id: cw };
      if (cex && cex.wex_id) delete cd.wex_id;
      if (cex && cd.role === 'other' && cex.role !== 'other') delete cd.role;     // a vaguer WEX role never downgrades what the shop set
      const chg = diff(cex, cd);
      track('contacts', 'contact', cw || name, cex, chg, { customer_wex_id: wex_id });
      if (dry) continue;
      if (cex) { if (chg.length) { await writeUpdate('contacts', cex.id, chg, ['role', 'role_label', 'name', 'phone', 'email', 'notes', 'extra_phones', 'location_id', 'wex_id']);
        await audit(env, iactor, ictx, 'customer.update', 'customer', cid, { wex_id, contact: name, changes: safe(chg) }); } }
      else {
        const r = await writeInsert('contacts', { ...createdRow(chg), customer_id: cid });
        await audit(env, iactor, ictx, 'customer.update', 'customer', cid, { wex_id, contact_added: name, contact_id: r.id });
      }
    }
    await importNotes(Array.isArray(c.notes) ? c.notes : c.notes_list, { customer_id: cid, location_id: null, job_id: null, defaultType: 'customer', owner: `customer ${wex_id}` });
  }

  // ---------- equipment ----------
  const eqMap = {}, eqJobLinks = [];
  for (const [i, e] of (payload.equipment || []).entries()) {
    if (!e || typeof e !== 'object') { errors.push({ record: 'equipment', index: i, error: 'each equipment unit must be an object' }); continue; }
    const wex_id = str(e.wex_id ?? e.id);
    if (!wex_id) { errors.push({ record: 'equipment', index: i, error: 'wex_id is required' }); continue; }
    let existing = await findByWex(env, 'equipment', wex_id);
    const lwid = str(e.location_wex_id), cwid = str(e.customer_wex_id);
    let lid = lwid ? (locMap[lwid] || (await findByWex(env, 'locations', lwid))?.id || null) : null;
    let cid = cwid ? (custMap[cwid] || (await findByWex(env, 'customers', cwid))?.id || null) : null;
    if (!lid && existing) lid = existing.location_id;
    if (!lid && cid && !isNewId(cid)) { const ls = await all(env, 'SELECT id FROM locations WHERE customer_id=? ORDER BY id', cid); if (ls.length === 1) lid = ls[0].id; else if (ls.length > 1) { errors.push({ record: 'equipment', wex_id, error: 'the customer has several locations; send location_wex_id' }); continue; } }
    if (!lid && !(dry && (lwid || cwid))) { errors.push({ record: 'equipment', wex_id, error: lwid ? `location_wex_id ${lwid} did not match a location` : 'location_wex_id (or a customer with exactly one location) is required' }); continue; }
    if (lid && !isNewId(lid) && !cid) cid = (await one(env, 'SELECT customer_id FROM locations WHERE id=?', lid))?.customer_id || null;
    const serial = str(e.serial ?? e.serial_number);
    if (!existing && serial && lid && !isNewId(lid)) {
      // v40.30.4: the same serial identifies the same unit only if the models match or either model is blank.
      const incomingModel = lc(str(e.model ?? e.model_number) || '');
      const candidates = await all(env, 'SELECT * FROM equipment WHERE location_id=? AND lower(serial)=? AND wex_id IS NULL ORDER BY id', lid, lc(serial));
      existing = candidates.find(c => lc(c.model) === incomingModel && incomingModel !== '')
        || candidates.find(c => !lc(c.model) || !incomingModel) || null;
    }
    // v40.30.2: equipment belongs to the location, not the job. A unit re-sent under a different (e.g. per-job) wex_id
    // matches the active unit already on that location by serial, else by model (+ label when the model is blank).
    // A wex_id that belongs to a merged (inactive) duplicate resolves to the kept active unit on the same location.
    const eqModel = str(e.model ?? e.model_number), eqLabel = str(e.label ?? e.name ?? e.nickname ?? (e.type_or_name !== undefined ? e.type_or_name : undefined));
    const sameUnitOnLocation = async (loc, ref) => {
      const ser = lc(serial || ref?.serial || ''), mod = lc(eqModel || ref?.model || ''), lab = lc(eqLabel || ref?.label || '');
      if (ser) {
        // v40.30.4: different models with the same serial (e.g. an indoor and an outdoor unit) are separate units.
        const candidates = await all(env, 'SELECT * FROM equipment WHERE location_id=? AND active=1 AND lower(trim(serial))=? ORDER BY id', loc, ser);
        const hit = candidates.find(c => mod && lc(c.model) === mod)
          || candidates.find(c => !mod || !lc(c.model)) || null;
        if (hit) return hit;
      }
      if (mod) return one(env, `SELECT * FROM equipment WHERE location_id=? AND active=1 AND lower(trim(model))=? AND (?='' OR serial IS NULL OR trim(serial)='' OR lower(trim(serial))=?) ORDER BY id LIMIT 1`, loc, mod, ser, ser);
      if (lab) return one(env, `SELECT * FROM equipment WHERE location_id=? AND active=1 AND lower(trim(label))=? AND (model IS NULL OR trim(model)='') AND (serial IS NULL OR trim(serial)='') ORDER BY id LIMIT 1`, loc, lab);
      return null;
    };
    if (existing && Number(existing.active) === 0 && existing.location_id) {
      const keeper = await sameUnitOnLocation(existing.location_id, existing);
      if (keeper && keeper.id !== existing.id) existing = keeper;
    }
    if (!existing && lid && !isNewId(lid)) existing = await sameUnitOnLocation(lid, null);
    const rawType = str(e.type ?? e.equipment_type ?? e.unit_type ?? e.category ?? e.type_or_name);
    const etype = rawType ? normEquipType(rawType) : undefined;
    const ndate = (v, f) => { const x = v === undefined ? undefined : normDate(v); if (v !== undefined && v !== null && v !== '' && !x) { warnings.push({ record: 'equipment', wex_id, warning: `${f} "${String(v).slice(0, 30)}" is not a valid date; ignored` }); return undefined; } return x || undefined; };
    let ton = numOrU(e.tonnage ?? e.tons), capNote;
    if (ton === undefined && typeof (e.tonnage_btu ?? e.tonnage) === 'string') {   // "5 Ton (from name)", "100,000 BTU"
      const tt = String(e.tonnage_btu ?? e.tonnage), m1 = tt.match(/([\d.]+)\s*ton/i), m2 = tt.match(/([\d,]+)\s*btu/i);
      if (m1) ton = +m1[1]; else if (m2) capNote = `Capacity: ${m2[1]} BTU`;
    }
    const stIn = str(e.status), activeFromStatus = stIn ? (/^(active|in service|installed)$/i.test(stIn) ? 1 : 0) : undefined;
    const confIn = e.confined_space === undefined ? undefined : (/^(y|yes|true|1)$/i.test(String(e.confined_space).trim()) ? 1 : 0);
    const desired = {
      wex_id: existing && existing.wex_id ? undefined : wex_id,
      customer_id: cid && !isNewId(cid) && !existing?.customer_id ? cid : undefined, location_id: lid && !isNewId(lid) && !existing ? lid : undefined,
      equip_type: etype, unit_type: etype ? unitTypeFor(etype, rawType) : (existing ? undefined : 'Other'),
      brand: str(e.make ?? e.brand ?? e.manufacturer), model: str(e.model ?? e.model_number), serial,
      install_date: ndate(e.install_date ?? e.installed ?? e.installed_at, 'install_date'), warranty_end: ndate(e.warranty_end ?? e.warranty_expires, 'warranty_end'),
      tonnage: ton, filter_size: str(e.filter_size), refrigerant: str(e.refrigerant), label: str(e.label ?? e.name ?? e.nickname ?? (e.type_or_name !== undefined && e.type ? e.type_or_name : undefined) ?? (e.type_or_name !== undefined ? e.type_or_name : undefined)),
      location_in_building: (v => v && !/^\(?blank\)?$/i.test(v) ? v : undefined)(str(e.location_in_building)), warranty_text: str(e.warranty), confined_space: confIn, status_label: stIn,
      data_tag_notes: typeof (e.data_tag_notes ?? e.data_tag ?? e.data_tag_text) === 'string' || capNote ? mergeText(existing?.data_tag_notes, [e.data_tag_notes ?? e.data_tag ?? e.data_tag_text, capNote].filter(Boolean).join('\n')) : undefined,
      notes: typeof (e.notes ?? e.notes_description) === 'string' && !/^\(?blank\)?$/i.test(String(e.notes ?? e.notes_description).trim()) ? mergeText(existing?.notes, e.notes ?? e.notes_description) : undefined,
      active: boolOrU(e.active) === undefined ? activeFromStatus : (boolOrU(e.active) ? 1 : 0)
    };
    if (!existing) { desired.equip_type ??= 'other'; desired.source = 'wex-import'; desired.created_at = new Date().toISOString().replace(/\.\d+Z$/, 'Z'); }
    const chg = diff(existing, desired);
    track('equipment', 'equipment', wex_id, existing, chg, { customer_wex_id: cwid || null, location_wex_id: lwid || null });
    for (const jw of [...(Array.isArray(e.job_wex_ids) ? e.job_wex_ids : []), ...(e.job_wex_id ? [e.job_wex_id] : [])]) eqJobLinks.push({ eq: wex_id, job: str(jw) });
    if (dry) { eqMap[wex_id] = existing?.id || ('new:' + wex_id); continue; }
    if (existing) {
      if (chg.length) { await writeUpdate('equipment', existing.id, chg, ['wex_id', 'customer_id', 'equip_type', 'unit_type', 'brand', 'model', 'serial', 'install_date', 'warranty_end', 'tonnage', 'filter_size', 'refrigerant', 'label', 'data_tag_notes', 'notes', 'active', 'location_in_building', 'warranty_text', 'confined_space', 'status_label']);
        await audit(env, iactor, ictx, 'equipment.update', 'equipment', existing.id, { wex_id, changes: safe(chg) }); }
      eqMap[wex_id] = existing.id;
    } else {
      const r = await writeInsert('equipment', { ...createdRow(chg), customer_id: cid && !isNewId(cid) ? cid : undefined, location_id: lid });
      await audit(env, iactor, ictx, 'equipment.create', 'equipment', r.id, { wex_id, type: desired.equip_type });
      eqMap[wex_id] = r.id;
    }
  }

  // ---------- maintenance plans (before jobs, so jobs can link to plans in the same batch) ----------
  let planCache = null;
  const planNameKey = n => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const loadPlans = async () => (planCache ||= (await all(env, 'SELECT * FROM agreements')).map(p => ({ ...p })));
  counts.plans = mkc();
  unmapped.plan_names = [];
  if (payload.plans !== undefined && payload.agreements !== undefined) errors.push({ record: 'plan', error: 'send either plans or agreements, not both' });
  const planInput = payload.plans !== undefined ? payload.plans : payload.agreements;
  if (planInput !== undefined && planInput !== null && !Array.isArray(planInput)) errors.push({ record: 'plan', error: 'plans must be an array' });
  let planWexAvailable;
  const planCustomers = new Map();
  const rankPlan = x => ({ active: 0, upcoming: 1, expired: 2, cancelled: 2 })[planStatus(x)];
  const preferredPlans = list => list.slice().sort((a, b) =>
    rankPlan(a) - rankPlan(b) || String(b.start_date || b.end_date || '').localeCompare(String(a.start_date || a.end_date || '')));
  for (const [i, p] of (Array.isArray(planInput) ? planInput : []).entries()) {
    const wid = p && typeof p === 'object' ? str(p.wex_id) : undefined;
    try {
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw err('each plan must be an object');
      const plans = await loadPlans();
      if (p.wex_id != null && !['string', 'number'].includes(typeof p.wex_id)) throw err('wex_id must be a string or number');
      if (p.plan_name != null && (typeof p.plan_name !== 'string' || !p.plan_name.trim())) throw err('plan_name must be a non-empty string');
      if (p.plan_name && p.plan_name.trim().length > 60) throw err('plan_name must be 60 characters or fewer');
      const sent = k => p[k] !== undefined && p[k] !== null && p[k] !== '';
      let existing = wid ? plans.find(x => str(x.wex_id) === wid) || null : null;
      const cwid = str(p.customer_wex_id);
      let cid = cwid ? (custMap[cwid] || (await findByWex(env, 'customers', cwid))?.id || null) : (existing?.customer_id ?? null);
      if (!cid) throw err('customer_wex_id did not match a customer in this payload or the database');
      if (existing && String(existing.customer_id) !== String(cid)) throw err('this plan belongs to a different customer');
      const name = str(p.plan_name) || existing?.plan_name;
      if (!name) throw err('plan_name is required');
      if (!existing) {
        const same = preferredPlans(plans.filter(x => String(x.customer_id) === String(cid) && planNameKey(x.plan_name) === planNameKey(name)));
        if (wid) {
          // Distinct WEX ids are separate plans (renewals). Only attach a new id to a
          // previously untagged plan, and never overwrite one with a different term.
          const incomingDetails = hasDetailInput(p) ? planDetails(p) : {};
          const incomingStatus = planStatus({ ...incomingDetails, active: incomingDetails.active ?? (p.active === false || p.active === 0 ? 0 : 1),
            start_date: sent('start_date') ? normDay(p.start_date) : null,
            end_date: sent('end_date') ? normDay(p.end_date) : null });
          existing = same.find(x => !x.wex_id && planStatus(x) === incomingStatus &&
            (!sent('start_date') || !x.start_date || x.start_date === normDay(p.start_date))) || null;
        } else {
          const dated = sent('start_date') ? same.find(x => x.start_date === normDay(p.start_date)) : null;
          existing = dated || same[0] || null;
        }
      }
      if (wid) {
        if (planWexAvailable === undefined) {
          try { await env.DB.prepare('SELECT wex_id FROM agreements LIMIT 0').first(); planWexAvailable = true; }
          catch (e) { if (/no such column/i.test(String(e?.message || e))) planWexAvailable = false; else throw e; }
        }
        if (!planWexAvailable) throw err('plan wex_id requires database migration 0041_agreement_wex_id.sql');
      }
      let price;
      if (sent('price')) {
        if (!['number', 'string'].includes(typeof p.price) || !Number.isFinite(+p.price) || +p.price < 0) throw err('price must be a non-negative number');
        price = +p.price;
      }
      let start;
      if (sent('start_date')) {
        start = typeof p.start_date === 'string' ? normDay(p.start_date) : null;
        if (!start || !isIsoDay(start)) throw err('start_date must be a valid date (YYYY-MM-DD)');
      }
      let end;
      if (sent('end_date')) {
        end = typeof p.end_date === 'string' ? normDay(p.end_date) : null;
        if (!end || !isIsoDay(end)) throw err('end_date must be a valid date (YYYY-MM-DD)');
        if (!(await hasPlanEndDate(env))) throw err('plan end_date requires database migration 0042_agreement_end_date.sql');
      }
      const finalStart = start || existing?.start_date || null;
      const finalEnd = end || existing?.end_date || null;
      if (finalStart && finalEnd && finalEnd < finalStart) throw err('end_date must be on or after start_date');
      let visitsPerYear;
      if (sent('visits_per_year')) {
        if (!['number','string'].includes(typeof p.visits_per_year) || !/^[0-9]+$/.test(String(p.visits_per_year).trim()) ||
            +p.visits_per_year < 1 || +p.visits_per_year > 365) throw err('visits_per_year must be a whole number from 1 to 365');
        visitsPerYear = +p.visits_per_year;
      }
      let active;
      if (sent('active')) {
        if (![true, false, 0, 1].includes(p.active)) throw err('active must be true or false');
        active = p.active ? 1 : 0;
      }
      let location;
      if (sent('location_id')) throw err('use location_wex_id to choose a location');
      if (sent('location_wex_id')) {
        const lw = str(p.location_wex_id);
        location = locMap[lw] || (await findByWex(env, 'locations', lw))?.id || null;
        if (!location) throw err('location_wex_id did not match a location');
        if (isNewId(location)) {
          const owner = (payload.customers || []).find(c => Array.isArray(c?.locations) && c.locations.some(l => l && str(l.wex_id ?? l.id) === lw));
          if (!owner || str(owner.wex_id ?? owner.id) !== cwid) throw err('location belongs to a different customer');
        } else {
          const l = await one(env, 'SELECT customer_id FROM locations WHERE id=?', location);
          if (!l || String(l.customer_id) !== String(cid)) throw err('location belongs to a different customer');
        }
      }
      const summer = sent('summer_window') ? p.summer_window : existing?.summer_window;
      const winter = sent('winter_window') ? p.winter_window : existing?.winter_window;
      const template = await findPlanTemplate(env, name);
      if (!template) {
        noteUnmapped(unmapped.plan_names, name);
        warnings.push({ record: 'plan', wex_id: wid || null, field: 'plan_name', warning: 'no matching plan template; the name was kept as sent and standard plan defaults apply' });
      }
      let details = {};
      // v40.31.0: WEX plan notes, contract terms, visit counts and balances.
      if (hasPlanWexInput(p)) {
        if (!(await hasPlanWexColumns(env))) throw err('plan_notes, contract_terms, visit_count, visits_remaining, payments_applied and remaining_balance need database migration 0050_wex_checklist_plan_gaps.sql');
        Object.assign(details, planWexDetails(p));
      }
      if (hasDetailInput(p)) {
        await requirePlanWindows(env);
        Object.assign(details, planDetails(p, existing));
        // Template defaults must not replace an existing plan's billing terms.
        if (!sent('billing_terms') && !sent('billing_frequency') && existing?.billing_terms) delete details.billing_terms;
        if (details.windows && visitsPerYear === undefined) visitsPerYear = JSON.parse(details.windows).length;
      }
      const willActive = details.active ?? active ?? (existing ? +existing.active : 1);
      const completed = existing && !isNewId(existing.id) && (details.windows || readWindows(existing).length)
        ? (await lastCompletedVisits(env, [+existing.id], all, planAllIn)).get(+existing.id) || null
        : null;
      const windowDue = plan => {
        if (isInactivePlan(planStatus(plan))) return null;
        const o = nextPlanWindow(plan, { lastCompleted: completed });
        if (!o) return null;
        return plan.start_date && plan.start_date > o.start ? String(plan.start_date).slice(0, 10) : o.start;
      };
      let row, changes;
      if (!existing) {
        let loc = location ?? null;
        if (!loc) {
          if (!isNewId(cid)) loc = (await one(env, 'SELECT id FROM locations WHERE customer_id=? ORDER BY id LIMIT 1', cid))?.id ?? null;
          else {
            const c = (payload.customers || []).find(c => c && str(c.wex_id ?? c.id) === cwid);
            const l = Array.isArray(c?.locations) ? c.locations.find(l => l && locMap[str(l.wex_id ?? l.id)]) : null;
            loc = l ? locMap[str(l.wex_id ?? l.id)] : null;
          }
        }
        const defaults = {};
        if (template) {
          if (template.price != null) defaults.price = template.price;
          if (template.alert_days != null) defaults.alert_days = template.alert_days;
        }
        row = planEnrollmentValues({ type: 'agent', name: 'wex-import' }, {
          plan_name: template && planNameKey(template.name) === planNameKey(name) ? template.name : name,
          price: price ?? details.annual_price ?? defaults.price, start_date: start || null, visits_per_year: visitsPerYear, summer_window: summer, winter_window: winter, alert_days: defaults.alert_days,
          ...(details.windows ? { windows: details.windows } : {})
        }, cid, loc, { allowUnknownWindows: true, allowMissingStart: true });
        Object.assign(row, details);
        row.active = willActive;
        if (end) row.end_date = end;
        if (readWindows(row).length) row.next_visit_due = windowDue(row);
        if (isInactivePlan(planStatus(row)) || (row.end_date && row.next_visit_due && row.next_visit_due > row.end_date)) row.next_visit_due = null;
        if (wid) row.wex_id = wid;
        if (!row.summer_window && !row.winter_window && !readWindows(row).length)
          warnings.push({ record: 'plan', wex_id: wid || null, warning: 'summer_window and winter_window were not sent; the plan was saved without seasonal months' });
        changes = diff(null, row);
      } else {
        const desired = {
          plan_name: sent('plan_name') ? (planNameKey(existing.plan_name) === planNameKey(name) ? existing.plan_name : name) : undefined,
          price, start_date: start, end_date: end, visits_per_year: visitsPerYear, active, location_id: location, wex_id: wid
        };
        Object.assign(desired, details);
        const existingWindows = readWindows(existing).length > 0;
        if (!details.windows && existingWindows && (sent('summer_window') || sent('winter_window'))) {
          const sameLegacy = ['summer_window','winter_window'].every(k => !sent(k) || String(p[k]).padStart(2, '0') === String(existing[k] ?? ''));
          if (!sameLegacy) {
            // Changing both legacy windows explicitly switches back to the two-season model.
            const { s, w } = checkWindows(sent('summer_window') ? p.summer_window : null, sent('winter_window') ? p.winter_window : null);
            Object.assign(desired, { windows: null, summer_window: s, winter_window: w, next_visit_due: nextWindowDue(azToday(), s, w) });
          }
        } else if (!details.windows && (sent('summer_window') || sent('winter_window'))) {
          const { s, w } = checkWindows(summer, winter);
          desired.summer_window = s; desired.winter_window = w;
          if (s !== existing.summer_window || w !== existing.winter_window) {
            const open = isNewId(existing.id) ? null : await one(env, "SELECT id FROM jobs WHERE agreement_id=? AND job_status='opened' AND status NOT IN ('complete','canceled')", existing.id);
            desired.next_visit_due = open && existing.next_visit_due ? existing.next_visit_due : nextWindowDue(azToday(), s, w);
          }
        }
        const merged = { ...existing };
        for (const [k, v] of Object.entries(desired)) if (v !== undefined) merged[k] = v;
        const status = planStatus(merged);
        if (isInactivePlan(status)) {
          desired.next_visit_due = null;
        } else if (readWindows(merged).length) {
          desired.next_visit_due = windowDue(merged);
        } else if ((start && start !== existing.start_date) || isInactivePlan(planStatus(existing)) ||
                   (end && end !== existing.end_date && !existing.next_visit_due)) {
          const today = azToday();
          const from = merged.start_date && merged.start_date > today ? merged.start_date : today;
          desired.next_visit_due = nextWindowDue(from, merged.summer_window, merged.winter_window);
        }
        const due = desired.next_visit_due !== undefined ? desired.next_visit_due : existing.next_visit_due;
        if (merged.end_date && due && due > merged.end_date) desired.next_visit_due = null;
        changes = diff(existing, desired);
      }
      track('plans', 'plan', wid || null, existing, changes, { customer_wex_id: cwid || null, plan_name: name });
      if (existing) {
        if (changes.length && !dry) {
          await writeUpdate('agreements', existing.id, changes, ['plan_name','price','start_date','end_date','visits_per_year','active','location_id','wex_id','summer_window','winter_window','next_visit_due',...PLAN_DETAIL_COLUMNS,...PLAN_WEX_COLUMNS]);
          await audit(env, iactor, ictx, 'plan.update', 'agreement', existing.id, { wex_id: wid || null, changes: safe(changes) });
        }
        Object.assign(existing, createdRow(changes));
      } else {
        let id = 'new:plan:' + i;
        row.enrolled_by = 'wex-import';
        if (!dry) {
          const r = await writeInsert('agreements', row);
          id = r.id;
          await audit(env, iactor, ictx, 'plan.enroll', 'agreement', id, { customer_id: cid, summer_window: row.summer_window, winter_window: row.winter_window, wex_id: wid || null });
        }
        plans.push({ ...row, id });
      }
      planCustomers.set(String(cid), { index: i, wex_id: wid || null });
    } catch (e) {
      if (!e?.status) throw e;
      errors.push({ record: 'plan', index: i, wex_id: wid || null, error: e.message });
    }
  }

  // Check the final state so a renewal can end one plan and start another in either order.
  for (const [cid, info] of planCustomers) {
    const current = (await loadPlans()).filter(x => String(x.customer_id) === cid && isCurrentPlan(x));
    if (current.length > 1) errors.push({ record: 'plan', ...info, error: 'This customer already has an active plan. Change its windows instead.' });
  }

  async function importedJobPlan(j, cid) {
    const hasWex = j.plan_wex_id !== undefined && j.plan_wex_id !== null && j.plan_wex_id !== '';
    const hasPlan = j.plan !== undefined && j.plan !== null && j.plan !== '';
    if (!hasWex && !hasPlan) return undefined;
    if (hasWex && hasPlan) throw err('send either plan_wex_id or plan, not both');
    const plans = await loadPlans();
    let wid, name;
    if (hasWex) {
      if (!['string','number'].includes(typeof j.plan_wex_id)) throw err('plan_wex_id must be a string or number');
      wid = str(j.plan_wex_id);
    } else if (typeof j.plan === 'string') name = str(j.plan);
    else if (j.plan && typeof j.plan === 'object' && !Array.isArray(j.plan)) {
      wid = str(j.plan.wex_id); name = str(j.plan.plan_name);
    }
    if (!wid && !name) throw err('plan must be a plan name or an object with wex_id or plan_name');
    const matches = wid ? plans.filter(p => str(p.wex_id) === wid) : plans.filter(p => String(p.customer_id) === String(cid) && planNameKey(p.plan_name) === planNameKey(name));
    const found = preferredPlans(matches)[0];
    if (!found) throw err('plan did not match a plan in this payload or the database');
    if (String(found.customer_id) !== String(cid)) throw err('plan belongs to a different customer');
    return found;
  }

  // ---------- jobs ----------
  const jobTechRefs = j => {   // -> [{ref, primary}]
    const refs = [];
    const push = (r, primary) => { if (r && (str(r.wex_id) || str(r.name) || str(r.nickname) || str(r.email))) refs.push({ ref: r, primary: !!primary }); };
    if (str(j.tech_wex_id)) push({ wex_id: j.tech_wex_id, name: j.tech_name }, true);
    else if (str(j.tech_name) && !Array.isArray(j.techs)) push({ name: j.tech_name, nickname: j.tech_nickname }, true);
    for (const w of j.tech_wex_ids || []) push({ wex_id: typeof w === 'object' ? w.wex_id : w }, false);
    for (const n of j.tech_names || []) push({ name: n }, false);
    for (const t of Array.isArray(j.techs) ? j.techs : []) push(typeof t === 'object' ? t : { wex_id: t }, t && t.primary === true);
    // first listed is the primary unless one is flagged
    if (refs.length && !refs.some(r => r.primary)) refs[0].primary = true;
    return refs;
  };
  // ---------- visits (multi-visit jobs) ----------
  // jobs[].visits[]: matched by visit_key, else by date+start; matched ones are updated (fields sent only),
  // new ones are added. Visits not in the payload are never touched or removed. Legacy single-schedule jobs
  // (scheduled_start, no visits[]) update the visit at that date+start, else visit #1, else create visit #1.
  let visitWexAvailable;
  async function hasVisitWex() {
    if (visitWexAvailable === undefined) {
      visitWexAvailable = !!(await env.DB.prepare("SELECT name FROM pragma_table_info('job_visits') WHERE name='wex_id'").first());
    }
    return visitWexAvailable;
  }
  async function planVisits(j, wex_id, legacy) {
    const out = [];
    const list = Array.isArray(j.visits) ? j.visits : (j.visits !== undefined && j.visits !== null ? null : []);
    if (list === null) { errors.push({ record: 'job', wex_id, field: 'visits', error: 'visits must be an array' }); return out; }
    for (const [vi, v] of list.entries()) {
      const where = { record: 'visit', job_wex_id: wex_id, index: vi };
      if (!v || typeof v !== 'object') { errors.push({ ...where, error: 'each visit must be an object' }); continue; }
      try {
        let visitWex;
        if (v.wex_id !== undefined && v.wex_id !== null && !(typeof v.wex_id === 'string' && !v.wex_id.trim())) {
          if (!['string', 'number'].includes(typeof v.wex_id) || (typeof v.wex_id === 'number' && !Number.isSafeInteger(v.wex_id)))
            throw err('visit wex_id must be a string or an integer');
          visitWex = str(v.wex_id);
          if (visitWex.length > 200) throw err('visit wex_id is too long');
          if (out.some(x => x.wex_id === visitWex)) throw err('duplicate visit wex_id in this job; send a distinct WEX appointment id for each visit');
          if (!(await hasVisitWex())) throw err('visits[].wex_id requires database migration 0047_job_visit_wex_id.sql');
        }
        const requestState = String(v.status ?? v.tech_status ?? '').trim().toLowerCase();
        const requested = requestState === 'requested' || requestState === 'pending';
        const requestId = str(v.wex_request_id);
        if (v.wex_request_id != null && (!['string','number'].includes(typeof v.wex_request_id) || !requestId)) throw err('wex_request_id must be a non-empty string or number');
        if (requested) {
          for (const k of ['date','sched_date','start','start_time','end','end_time','scheduled_start','scheduled_end'])
            if (v[k] !== undefined && v[k] !== null && v[k] !== '') throw err('a requested/pending service request must not have a date or time');
          if (jobTechRefs(v).length) throw err('a requested/pending service request must not have a technician');
          const note = typeof v.notes === 'string' ? v.notes : typeof v.note === 'string' ? v.note : undefined;
          let key;
          if (requestId) key = 'wex-request:' + requestId;
          else if (str(v.visit_key ?? v.key ?? v.wex_visit_id)) {
            const k = str(v.visit_key ?? v.key ?? v.wex_visit_id);
            key = k.startsWith('wex-request:') ? k : 'wex-request:' + k;
          } else if (note && note.trim()) {
            const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(note.trim()));
            key = 'wex-request:note-' + [...new Uint8Array(hash)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
          } else key = 'wex-request:default';
          if (key.length > 200) throw err('service request identifier is too long');
          if (out.some(x => x.key === key && !(visitWex && x.wex_id && x.wex_id !== visitWex))) throw err('duplicate pending service request in this job; send distinct wex_request_id values');
          const dur = durationFromArgs(v);
          const vtype = (v.visit_type !== undefined || v.type !== undefined) && String(v.visit_type ?? v.type ?? '').trim() ? normVisitType(v.visit_type ?? v.type) : undefined;
          out.push({ key, keyGiven: true, request: true, ...(visitWex ? { wex_id: visitWex } : {}), date: undefined, start: undefined, end: undefined, dur, status: 'idle',
            notes: note === undefined ? undefined : note.slice(0, 2000), techIds: [], visit_type: vtype });
          continue;
        }
        const w = visitWindow(v);
        const dur = durationFromArgs(v);
        const st = normVisitStatus(v.status ?? v.tech_status);
        const t = (f, raw) => { if (raw === undefined || raw === null || raw === '') return undefined; const x = normUtc(raw); if (!x) throw err(`${f} is not a valid date/time (${String(raw).slice(0, 40)})`); return x; };
        const key = requestId ? 'wex-request:' + requestId : str(v.visit_key ?? v.key ?? v.wex_visit_id) || (w.date && w.start ? `${w.date}T${w.start}` : (visitWex ? 'wex-appointment:' + visitWex : undefined));
        if (!key) throw err('visit_key or date + start is required');
        if (w.end && w.start && w.end <= w.start) throw err('visit end must be after start');
        const techIds = [];
        for (const { ref } of jobTechRefs(v)) { const u = await resolveStaff(ref, wex_id); if (u && !isNewId(u.id)) techIds.push(u.id); else if (u) techIds.push(u.id); }
        const vtype = (v.visit_type !== undefined || v.type !== undefined) ? (String(v.visit_type ?? v.type ?? '').trim() ? normVisitType(v.visit_type ?? v.type) : undefined) : undefined;
        out.push({ key, keyGiven: !!str(v.visit_key ?? v.key ?? v.wex_visit_id), ...(visitWex ? { wex_id: visitWex } : {}), date: w.date, start: w.start, end: w.end, dur, status: st,
          status_at: t('status_at', v.status_at), en_route_at: t('en_route_at', v.en_route_at), actual_start: t('actual_start', v.actual_start), actual_end: t('actual_end', v.actual_end),
          notes: typeof v.notes === 'string' ? v.notes.slice(0, 2000) : undefined, techIds, visit_type: vtype });
      } catch (e) { errors.push({ ...where, error: e.message || String(e) }); }
    }
    if (!list.length && legacy && !legacy.start && (legacy.status || legacy.actual_start || legacy.actual_end))   // status/actuals only: follow onto the job's only visit
      out.push({ legacy: true, statusOnly: true, key: null, status: legacy.status, actual_start: legacy.actual_start, actual_end: legacy.actual_end, techIds: [] });
    if (!list.length && legacy && legacy.start) out.push({ legacy: true, key: `${legacy.start.slice(0, 10)}T${legacy.start.slice(11, 16)}`, date: legacy.start.slice(0, 10), start: legacy.start.slice(11, 16),
      end: legacy.end ? legacy.end.slice(11, 16) : undefined, dur: legacy.dur, status: legacy.status, actual_start: legacy.actual_start, actual_end: legacy.actual_end, techIds: legacy.techIds });
    return out;
  }
  async function applyVisits(jobId, wex_id, plan, jobRow) {
    if (!plan.length) return;
    const rows = isNewId(jobId) ? [] : (await all(env, 'SELECT * FROM job_visits WHERE job_id=?', jobId)).filter(r => r.job_id === jobId || r.job_id === +jobId);
    let maxSeq = rows.reduce((m, r) => Math.max(m, r.seq || 0), 0);
    const identifiedPlan = plan.some(p => p.wex_id);
    if (identifiedPlan) rows.splice(0, rows.length, ...rows.map(r => ({ ...r })));
    const adopted = [];
    const activeNow = () => rows.filter(r => !r.deleted_at);
    for (const p of plan) {
      if (p.statusOnly) { if (activeNow().length !== 1) continue; }
      let row;
      if (p.wex_id) {
        row = rows.find(r => r.wex_id != null && String(r.wex_id) === p.wex_id) || null;
        if (!row) {
          const untagged = r => r.wex_id == null || r.wex_id === '';
          if (p.request) {
            row = rows.find(r => untagged(r) && r.visit_key === p.key) || null;
          } else {
            // v40.29.0: a canceled WEX appointment never takes over an untagged visit that was worked (Complete / En Route / At Job).
            const candidates = p.date && p.start ? rows.filter(r => untagged(r) && r.sched_date === p.date && r.start_time === p.start && !r.deleted_at && !(p.status === 'canceled' && r.status !== 'idle' && r.status !== 'canceled')) : [];
            row = (p.keyGiven ? candidates.find(r => r.visit_key === p.key) : null) || candidates[0] || null;
            // A pending WEX request that is now scheduled keeps its existing visit.
            if (!row && String(p.key || '').startsWith('wex-request:'))
              row = rows.find(r => untagged(r) && r.visit_key === p.key && !r.sched_date && !r.start_time) || null;
            // Respect a legacy visit that was removed in FSM, as the old visit_key match did.
            if (!row && p.keyGiven)
              row = rows.find(r => untagged(r) && r.deleted_at && r.visit_key === p.key) || null;
          }
          if (row && !row.deleted_at) adopted.push({ p, row, date: row.sched_date, start: row.start_time, techs: null });
        }
      } else {
        row = p.statusOnly ? activeNow()[0] : rows.find(r => r.visit_key === p.key) || (p.date && p.start ? rows.find(r => r.sched_date === p.date && r.start_time === p.start && !r.deleted_at) : null);
      }
      if (!row && p.legacy) row = activeNow().find(r => r.seq === 1) || (activeNow().length === 1 ? activeNow()[0] : null);
      if (p.legacy && row && String(row.visit_key || '').startsWith('wex-request:') && !row.sched_date) continue;
      if (p.request && row && !row.deleted_at && (row.sched_date || row.start_time || row.status !== 'idle')) {
        counts.visits.updated++; counts.visits.unchanged++;
        warnings.push({ record: 'visit', job_wex_id: wex_id, visit_key: p.key, warning: 'this service request was already scheduled or started in FSM; left unchanged' });
        continue;
      }
      if (row && row.deleted_at) { counts.visits.skipped_removed++; warnings.push({ record: 'visit', job_wex_id: wex_id, visit_key: p.key, warning: 'this visit was removed in the app; left removed (import never restores or deletes)' }); continue; }
      // Legacy job-level status/actuals only flow onto a visit when it is the job's only visit.
      const legacyOk = !p.legacy || activeNow().length <= 1;
      const desired = {
        sched_date: p.date, start_time: p.start,
        end_time: p.end ?? (p.start && (p.dur != null || !row) ? endFor(p.start, p.dur ?? jobRow?.duration_min ?? 90) : undefined),
        duration_min: p.dur,
        status: legacyOk && p.status && VISIT_STATUSES.includes(p.status) ? p.status : undefined,
        status_at: p.status_at, en_route_at: p.en_route_at ?? (!row?.en_route_at && legacyOk && p.status && p.status !== 'idle' && p.legacy ? p.actual_start : undefined),
        actual_start: legacyOk ? p.actual_start : undefined, actual_end: legacyOk ? p.actual_end : undefined, notes: p.notes,
        visit_type: p.visit_type,   // omitted/blank never overwrites an existing type
        wex_id: p.wex_id
      };
      if (!row && !p.request && (!p.date || !p.start)) { errors.push({ record: 'visit', job_wex_id: wex_id, visit_key: p.key, error: 'no visit with this visit_key yet; date and start are required to add it' }); continue; }
      const ch = diff(row, desired);
      // When a previously merged visit is first split into separate WEX appointments, move only the
      // technicians that now belong exclusively to a sibling appointment in the same window.
      const moveT = [];
      let splitFrom = null;
      if (!row && p.wex_id && p.date && p.start) {
        splitFrom = adopted.find(a => a.date === p.date && a.start === p.start) || null;
        if (splitFrom && splitFrom.p.techIds?.length && p.techIds?.length && !isNewId(splitFrom.row.id)) {
          if (!splitFrom.techs) {
            splitFrom.techs = (await all(env, 'SELECT user_id FROM job_visit_techs WHERE visit_id=?', splitFrom.row.id)).map(r => r.user_id);
          }
          for (const id of [...splitFrom.techs]) {
            if (p.techIds.includes(id) && !splitFrom.p.techIds.includes(id)) {
              moveT.push(id);
              splitFrom.techs = splitFrom.techs.filter(t => t !== id);
            }
          }
        }
      }
      if (row && p.status && ch.some(c => c.field === 'status') && !p.status_at) ch.push({ field: 'status_at', from: row.status_at, to: new Date().toISOString().replace(/\.\d+Z$/, 'Z') });
      const haveT = row && !isNewId(row.id) ? (await all(env, 'SELECT user_id FROM job_visit_techs WHERE visit_id=?', row.id)).map(r => r.user_id) : [];
      const addT = [...new Set(p.techIds || [])].filter(id => !haveT.includes(id));
      if (!row) counts.visits.created++; else { counts.visits.updated++; (ch.length || addT.length) ? counts.visits.changed++ : counts.visits.unchanged++; }
      if ((!row || ch.length || addT.length) && records.length < RECORD_CAP) records.push({ record: 'visit', wex_id: p.wex_id || null, job_wex_id: wex_id, visit_key: row ? row.visit_key : p.key, action: row ? 'update' : 'create',
        fields: [...ch.map(c => ({ field: c.field, from: c.from ?? null, to: c.to ?? null })), ...(addT.length ? [{ field: 'techs_added', from: null, to: addT.length }] : []), ...(moveT.length ? [{ field: 'techs_moved', from: moveT, to: moveT, from_visit_id: splitFrom.row.id }] : [])] });
      if (dry) {
        if (identifiedPlan) {
          if (!row) {
            let key = p.key; if (rows.some(r => r.visit_key === key)) key = `${key}#${maxSeq + 1}`;
            const simulated = { job_id: jobId, visit_key: key, seq: ++maxSeq, ...createdRow(diff(null, desired)), id: 'dry:' + rows.length, deleted_at: null };
            simulated.status ||= 'idle';
            simulated.visit_type ||= p.visit_type || defaultNewVisitType(jobRow || {}, rows);
            rows.push(simulated);
          } else {
            for (const c of ch) row[c.field] = c.to;
          }
        }
        continue;
      }
      let vid = row?.id;
      if (!row) {
        const at = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
        let key = p.key; if (rows.some(r => r.visit_key === key)) key = `${key}#${maxSeq + 1}`;
        const ins = { job_id: jobId, visit_key: key, seq: ++maxSeq, ...createdRow(diff(null, desired)), created_at: at, updated_at: at };
        ins.status ||= 'idle'; ins.status_at ||= at;
        ins.visit_type ||= p.visit_type || defaultNewVisitType(jobRow || {}, rows);   // v34: Callback only after a real prior visit with on-site time
        const r = await writeInsert('job_visits', ins);
        vid = r.id; rows.push({ ...ins, id: vid, deleted_at: null });
      } else if (ch.length) {
        await writeUpdate('job_visits', row.id, ch, ['sched_date', 'start_time', 'end_time', 'duration_min', 'status', 'status_at', 'en_route_at', 'actual_start', 'actual_end', 'notes', 'visit_type', 'wex_id']);
        await env.DB.prepare("UPDATE job_visits SET updated_at=? WHERE id=?").bind(new Date().toISOString().replace(/\.\d+Z$/, 'Z'), row.id).run();
        for (const c of ch) row[c.field] = c.to;
      }
      for (const uid of moveT) {
        await env.DB.prepare('DELETE FROM job_visit_techs WHERE visit_id=? AND user_id=?').bind(splitFrom.row.id, uid).run();
        await audit(env, iactor, ictx, 'visit.update', 'job', jobId, { wex_id, visit_id: splitFrom.row.id, tech_moved: uid, to_visit_id: vid });
      }
      for (const uid of addT) await env.DB.prepare('INSERT OR IGNORE INTO job_visit_techs (visit_id,user_id) VALUES (?,?)').bind(vid, uid).run();
      if (!row || ch.length) await audit(env, iactor, ictx, row ? 'visit.update' : 'visit.create', 'job', jobId, { wex_id, visit_id: vid, visit_key: row?.visit_key || p.key });
    }
    // Job-level window mirrors the earliest active visit when the job had none (work queue job getting its first visit).
    if (!dry && jobRow && !jobRow.scheduled_start && !plan.every(p => p.request)) {
      const first = rows.filter(r => !r.deleted_at && r.sched_date && r.start_time).sort((a, b) => (a.sched_date + a.start_time).localeCompare(b.sched_date + b.start_time))[0];
      if (first) await env.DB.prepare('UPDATE jobs SET scheduled_start=?, scheduled_end=? WHERE id=?').bind(`${first.sched_date}T${first.start_time}`, `${first.sched_date}T${first.end_time || endFor(first.start_time, first.duration_min ?? 90)}`, jobId).run();
    }
  }

  let queueHoldAvailable;
  for (const [i, j] of (payload.jobs || []).entries()) {
    if (!j || typeof j !== 'object') { errors.push({ record: 'job', index: i, error: 'each job must be an object' }); continue; }
    const wex_id = str(j.wex_id ?? j.id);
    if (!wex_id) { errors.push({ record: 'job', index: i, error: 'wex_id is required' }); continue; }
    const existing = await findByWex(env, 'jobs', wex_id);
    let importedCreatedAt;
    try {
      for (const flag of [payload.update_only, j.update_only])
        if (flag !== undefined && typeof flag !== 'boolean') throw new Error('update_only must be true or false');
      if ((payload.update_only === true || j.update_only === true) && !existing)
        throw new Error('update_only: no existing job matches wex_id ' + wex_id + '; no job was created');
      if (j.created_at !== undefined) importedCreatedAt = jobCreatedAt(j.created_at);
    } catch (e) {
      errors.push({ record: 'job', wex_id, field: /update_only/.test(e.message) ? 'update_only' : 'created_at', error: e.message });
      continue;
    }
    const stRaw = j.status ?? j.tech_status, typRaw = j.type ?? j.job_type ?? j.label;
    const status = stRaw !== undefined ? mapWexStatus(stRaw) : (existing ? undefined : 'idle');
    let typ = typRaw !== undefined ? mapWexType(typRaw) : (existing ? undefined : WEX_TYPE['service call']);
    // An explicit native label selects the displayed job type, even when type carries the coarse stored value.
    if (typ && (j.type ?? j.job_type) !== undefined && str(j.label)) {
      const explicit = mapWexType(j.label);
      if (explicit && NATIVE_WEX_LABELS.has(explicit.label)) {
        const coarse = ['repair','maintenance','install','swamp_cooler','water_heater','emergency'].includes(norm(j.type ?? j.job_type));
        typ = { type: coarse ? typ.type : explicit.type, label: explicit.label };
      }
    }
    let bad = false;
    // v30: Callback is a visit type and On call is a schedule indicator. Never CREATE a job with either, and never newly
    // assign one to a job that did not already have it. A job that already has that label keeps it on re-import.
    if (typ && /^ON CALL$/.test(typ.label)) {
      const what = 'On call is a schedule indicator, not a job type';
      if (!existing) { noteUnmapped(unmapped.types, typRaw); errors.push({ record: 'job', wex_id, field: 'type', error: `${what}; new job skipped (${typRaw})` }); bad = true; }
      else if (String(existing.label || '').toUpperCase() !== typ.label) typ = { ...typ, label: undefined };
    }
    if (stRaw !== undefined && !status) { noteUnmapped(unmapped.statuses, stRaw); errors.push({ record: 'job', wex_id, error: `Unmapped WEX status: ${stRaw}` }); bad = true; }
    if (typRaw !== undefined && !typ) { noteUnmapped(unmapped.types, typRaw); errors.push({ record: 'job', wex_id, error: `Unmapped WEX job type: ${typRaw}` }); bad = true; }
    const cid = custMap[str(j.customer_wex_id) || ''] || (j.customer_wex_id ? (await findByWex(env, 'customers', j.customer_wex_id))?.id : null) || (existing?.customer_id ?? null);
    if (!cid && !dry) { errors.push({ record: 'job', wex_id, error: 'customer_wex_id did not match a customer in this payload or the database' }); continue; }
    const lid = locMap[str(j.location_wex_id) || ''] || (j.location_wex_id ? (await findByWex(env, 'locations', j.location_wex_id))?.id : null);
    const sStart = j.scheduled_start !== undefined || j.scheduled_time !== undefined ? normLocal(j.scheduled_start ?? j.scheduled_time) : undefined;
    const sEnd = j.scheduled_end !== undefined ? normLocal(j.scheduled_end) : undefined;
    const aStart = j.actual_start !== undefined ? normUtc(j.actual_start) : undefined, aEnd = j.actual_end !== undefined ? normUtc(j.actual_end) : undefined;
    for (const [k, v, raw] of [['scheduled_start', sStart, j.scheduled_start ?? j.scheduled_time], ['scheduled_end', sEnd, j.scheduled_end], ['actual_start', aStart, j.actual_start], ['actual_end', aEnd, j.actual_end]])
      if (v === null) { errors.push({ record: 'job', wex_id, field: k, error: `${k} is not a valid date/time (${String(raw).slice(0, 40)})` }); bad = true; }
    let importDur;
    const durRaw = j.duration_min ?? j.duration_minutes ?? j.duration;
    if (durRaw !== undefined && durRaw !== null && durRaw !== '') {
      try { importDur = durationFromArgs({ duration_min: j.duration_min, duration_minutes: j.duration_minutes, duration: j.duration }); }
      catch (e) { errors.push({ record: 'job', wex_id, field: 'duration', error: e.message || 'invalid duration' }); bad = true; }
    }
    if (bad && !dry) continue;
    // techs
    const refs = jobTechRefs(j); const matched = [];
    for (const { ref, primary } of refs) {
      const u = await resolveStaff(ref, wex_id); if (!u) continue;
      const tt = f => { if (ref[f] === undefined || ref[f] === null || ref[f] === '') return undefined; const v = normUtc(ref[f]); if (!v) { errors.push({ record: 'job', wex_id, field: `techs.${f}`, error: `${f} for ${u.name} is not a valid date/time` }); return undefined; } return v; };
      matched.push({ u, primary, ts: tt('actual_start'), te: tt('actual_end') });
    }
    const tStarts = matched.map(m => m.ts).filter(Boolean).sort(), tEnds = matched.map(m => m.te).filter(Boolean).sort();
    const primaryUser = matched.find(m => m.primary)?.u || null;
    const summaryIn = str(j.summary);
    const desired = {
      customer_id: cid && !isNewId(cid) ? cid : undefined, location_id: lid && !isNewId(lid) ? lid : undefined, type: typ?.type, label: typ?.label, status,
      summary: summaryIn ?? (existing ? undefined : (str(j.notes) || str(typRaw) || 'WEX job')),
      notes: typeof j.notes === 'string' ? mergeText(existing?.notes, j.notes) : undefined,
      scheduled_start: sStart ?? undefined, scheduled_end: (sEnd ?? (sStart && importDur != null ? endFromStart(sStart, importDur) : undefined)),
      duration_min: importDur,
      actual_start: aStart ?? (!existing?.actual_start && tStarts.length ? tStarts[0] : undefined), actual_end: aEnd ?? (!existing?.actual_end && tEnds.length && tEnds.length === matched.filter(m => m.ts).length ? tEnds[tEnds.length - 1] : undefined),
      tech_id: primaryUser && !isNewId(primaryUser.id) ? primaryUser.id : undefined,
      tenant_name: str(j.tenant_name), tenant_phone: str(j.tenant_phone),
      access_code: str(j.access_code), access_notes: typeof j.access_notes === 'string' ? mergeText(existing?.access_notes, j.access_notes) : undefined
    };
    if (!existing) { desired.priority = typ?.type === 'emergency' ? 'emergency' : 'normal'; }
    if (importedCreatedAt !== undefined) desired.created_at = importedCreatedAt;
    const importedJobStatus = typeof j.job_status === 'string' ? j.job_status.trim().toLowerCase() : '';
    if (importedJobStatus === 'opened' || importedJobStatus === 'closed') desired.job_status = importedJobStatus;
    if (j.queue_hold !== undefined && j.queue_hold !== null) {
      if (typeof j.queue_hold !== 'boolean') errors.push({ record: 'job', wex_id, field: 'queue_hold', error: 'queue_hold must be true or false' });
      else {
        if (queueHoldAvailable === undefined) queueHoldAvailable = await hasQueueHold(env);
        if (queueHoldAvailable) desired.queue_hold = j.queue_hold ? 1 : 0;
        else errors.push({ record: 'job', wex_id, field: 'queue_hold', error: 'queue_hold requires database migration 0040_job_queue_hold.sql' });
      }
    }
    try {
      const linked = await importedJobPlan(j, cid);
      if (linked) {
        if (dry || !isNewId(linked.id)) desired.agreement_id = linked.id;
      }
    } catch (e) {
      if (!e?.status) throw e;
      errors.push({ record: 'job', wex_id, field: j.plan_wex_id != null ? 'plan_wex_id' : 'plan', error: e.message });
    }
    const changes = diff(existing, desired);
    const techNames = matched.map(m => m.u.name);
    track('jobs', 'job', wex_id, existing, changes, { job_number: existing?.job_number || '(assigned on first real import)', techs: techNames });
    // job_techs
    let jobId = existing?.id;
    const jtRows = existing ? await all(env, 'SELECT user_id,is_primary,actual_start,actual_end FROM job_techs WHERE job_id=?', existing.id) : [];
    const want = matched.filter(m => !isNewId(m.u.id));
    for (const m of matched) {
      const row = existing && jtRows.find(r => r.user_id === m.u.id); row ? counts.job_techs.existing++ : counts.job_techs.created++;
      for (const [f, v] of [['actual_start', m.ts], ['actual_end', m.te]]) {
        if (v === undefined) continue;
        if (row && row[f] === v) { counts.job_tech_times.unchanged++; continue; }
        counts.job_tech_times.set++; const a = ((fieldAgg.job_techs ||= {})[f] ||= { created: 0, updated: 0 }); row ? a.updated++ : a.created++;
      }
    }
    const vStart = desired.scheduled_start, vEnd = desired.scheduled_end;
    const visitPlan = await planVisits(j, wex_id, vStart || existing ? { start: vStart, end: vEnd, dur: importDur, status, actual_start: aStart ?? undefined, actual_end: aEnd ?? undefined,
      techIds: matched.map(m => m.u.id) } : null);
    const extraOnJob = jtRows.filter(r => !matched.some(m => m.u.id === r.user_id));
    if (extraOnJob.length && matched.length) warnings.push({ record: 'job', wex_id, warning: `${extraOnJob.length} tech(s) already on this job are not in this payload; they were left in place (import never removes)` });
    if (dry) {
      jobMap[wex_id] = existing?.id || ('new:' + wex_id);
      await applyVisits(existing?.id || ('new:' + wex_id), wex_id, visitPlan, existing);
      await importNotes(Array.isArray(j.notes) ? j.notes : j.notes_list, { customer_id: cid, location_id: lid ?? existing?.location_id ?? null, job_id: existing?.id ?? ('new:' + wex_id), defaultType: 'job', owner: `job ${wex_id}` });
      continue;
    }
    if (!status || !typ) { if (!existing) continue; }
    if (existing) {
      if (changes.length) {
        await writeUpdate('jobs', existing.id, changes, ['created_at', 'agreement_id', 'queue_hold', 'job_status', 'customer_id', 'location_id', 'type', 'label', 'status', 'summary', 'notes', 'scheduled_start', 'scheduled_end', 'actual_start', 'actual_end', 'tech_id', 'access_code', 'access_notes', 'duration_min', 'tenant_name', 'tenant_phone']);
        await env.DB.prepare("UPDATE jobs SET updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?").bind(existing.id).run();
        await audit(env, iactor, ictx, 'job.update', 'job', existing.id, { wex_id, number: existing.job_number, changes: safe(changes) });
      }
    } else {
      const job_number = await allocJobNumber(env);
      const row = { ...createdRow(changes), job_number, wex_id, created_by: 'wex-import' };
      const r = await writeInsert('jobs', row);
      await audit(env, iactor, ictx, 'job.create', 'job', r.id, { wex_id, number: job_number, job_no: job_number });
      jobId = r.id;
    }
    jobMap[wex_id] = jobId;
    if (primaryUser && !isNewId(primaryUser.id)) await env.DB.prepare('UPDATE job_techs SET is_primary=0 WHERE job_id=? AND user_id!=?').bind(jobId, primaryUser.id).run();
    for (const m of want) {
      await env.DB.prepare('INSERT INTO job_techs (job_id,user_id,is_primary,source,actual_start,actual_end) VALUES (?,?,?,?,?,?) ON CONFLICT(job_id,user_id) DO UPDATE SET is_primary=excluded.is_primary, actual_start=coalesce(excluded.actual_start, job_techs.actual_start), actual_end=coalesce(excluded.actual_end, job_techs.actual_end)')
        .bind(jobId, m.u.id, m.primary ? 1 : 0, 'wex-import', m.ts ?? null, m.te ?? null).run();
    }
    if (want.length && !jtRows.length) await audit(env, iactor, ictx, 'job.update', 'job', jobId, { wex_id, techs_added: want.map(m => m.u.name) });
    await applyVisits(jobId, wex_id, visitPlan, existing ? { ...existing, ...createdRow(changes) } : { ...createdRow(changes) });
    await importNotes(Array.isArray(j.notes) ? j.notes : j.notes_list, { customer_id: cid, location_id: lid ?? existing?.location_id ?? null, job_id: jobId, defaultType: 'job', owner: `job ${wex_id}` });
  }

  // ---------- invoices / estimates ----------
  const paymentUpdateInput = splitUpdateOnly(payload, errors);
  let paymentUpdateReport = null;
  let linkedPayments = null;
  async function findUpdatedPayment(docId, p, amt, at, ref) {
    if (!linkedPayments) {
      const cols = await paymentColumns(env);
      linkedPayments = [];
      if (cols.has('wex_id') || cols.has('wex_previous_references')) {
        const conditions = [];
        if (cols.has('wex_id')) conditions.push('wex_id IS NOT NULL');
        if (cols.has('wex_previous_references')) conditions.push('wex_previous_references IS NOT NULL');
        linkedPayments = await all(env, 'SELECT * FROM payments WHERE ' + conditions.join(' OR '));
      }
    }
    const wid = str(p.wex_id);
    return linkedPayments.find(x => {
      if (+x.document_id !== +docId || Math.round(Number(x.amount) * 100) !== Math.round(amt * 100) || x.paid_at !== at) return false;
      if (wid && str(x.wex_id)) return str(x.wex_id) === wid;
      return previousReferences(x).includes(ref || '');
    }) || null;
  }
  const docs = [...(paymentUpdateInput.invoices || []).map(d => ({ ...d, kind: 'invoice' })), ...(payload.estimates || []).map(d => ({ ...d, kind: 'estimate' }))];
  for (const [i, d] of docs.entries()) {
    if (!d || typeof d !== 'object') { errors.push({ record: 'document', index: i, error: 'each invoice/estimate must be an object' }); continue; }
    if (isPaymentOnlyInvoice(d)) continue;
    const kind = d.kind === 'estimate' || d.kind === 'proposal' ? 'estimate' : 'invoice';
    const bag = kind === 'invoice' ? 'invoices' : 'estimates';
    const wexNumber = str(d.wex_number ?? d.number ?? d.invoice_number ?? d.estimate_number);
    const wex_id = str(d.wex_id ?? d.id) || wexNumber;
    if (!wex_id) { errors.push({ record: kind, index: i, error: 'wex_id is required' }); continue; }
    const jid = jobMap[str(d.job_wex_id) || ''] || (d.job_wex_id ? (await findByWex(env, 'jobs', d.job_wex_id))?.id : null);
    if (d.job_wex_id && !jid) warnings.push({ record: kind, wex_id, warning: `job_wex_id ${d.job_wex_id} did not match a job; the document is not linked to a job` });
    const jobCust = jid && !isNewId(jid) ? (await one(env, 'SELECT customer_id FROM jobs WHERE id=?', jid))?.customer_id : null;
    const cid = custMap[str(d.customer_wex_id) || ''] || (d.customer_wex_id ? (await findByWex(env, 'customers', d.customer_wex_id))?.id : null) || jobCust;
    const existing = await findByWex(env, 'documents', wex_id);
    if (!cid && !existing && !dry) { errors.push({ record: kind, wex_id, error: 'Could not resolve customer or job for this document' }); continue; }
    const map = kind === 'invoice' ? DOC_STATUS_INV : DOC_STATUS_EST;
    let status = d.status !== undefined ? map[lc(d.status).replace(/-/g, ' ')] : undefined;
    if (d.status !== undefined && !status) { noteUnmapped(unmapped.document_statuses, d.status); warnings.push({ record: kind, wex_id, warning: `Unmapped document status "${d.status}"; status left as is (new documents start as draft)` }); }
    const wexTotal = numOrU(d.total), wexBal = numOrU(d.balance);
    if (kind === 'invoice' && d.status === undefined && wexTotal !== undefined && wexBal !== undefined && wexTotal > 0) status = wexBal <= 0.004 ? 'paid' : (wexBal < wexTotal - 0.004 ? 'partial' : undefined);
    if (existing && status && (RANK[status] ?? 0) < (RANK[existing.status] ?? 0)) { warnings.push({ record: kind, wex_id, warning: `WEX status "${status}" is behind the FSM status "${existing.status}"; kept ${existing.status}` }); status = undefined; }
    if (!existing && !status) status = 'draft';
    // lines
    const rawLines = d.line_items ?? d.lines ?? d.items;
    const lines = Array.isArray(rawLines) ? rawLines.map((l, li) => ({ ...l, _i: li })) : [];
    const existLines = existing ? await all(env, 'SELECT * FROM line_items WHERE document_id=? ORDER BY id', existing.id) : [];
    const claimed = new Set();
    const key = l => `${lc(l.name || l.description)}|${+l.qty}|${+l.unit_price}`;
    const lineOps = [];
    for (const l of lines) {
      const name = str(l.name ?? l.item), description = str(l.description) || name;
      if (!description) { errors.push({ record: 'line_item', wex_id, index: l._i, error: 'a line needs a name or description' }); continue; }
      const qty = numOrU(l.qty ?? l.quantity) ?? 1, price = numOrU(l.unit_price ?? l.price ?? l.rate);
      if (price === undefined) { errors.push({ record: 'line_item', wex_id, index: l._i, error: 'unit_price is required' }); continue; }
      const total = numOrU(l.total ?? l.amount);
      if (total !== undefined && Math.abs(total - lineCents({ qty, unit_price: price }) / 100) > 0.01) warnings.push({ record: 'line_item', wex_id, warning: `line "${(name || description).slice(0, 40)}": qty x price = ${(lineCents({ qty, unit_price: price }) / 100).toFixed(2)} but WEX total is ${total.toFixed(2)}` });
      const lw = str(l.wex_id ?? l.id);
      const book = findBook(l);
      const probe = { name, description, qty, unit_price: price };
      let ex = lw ? existLines.find(x => x.wex_line_id === lw && !claimed.has(x.id)) : null;
      if (!ex) ex = existLines.find(x => !claimed.has(x.id) && (lw ? !x.wex_line_id : true) && key({ name: x.name || x.description, qty: x.qty, unit_price: x.unit_price }) === key(probe)) || null;
      if (ex) claimed.add(ex.id);
      const desired = { name, description, qty: ex && !lw ? undefined : qty, unit_price: ex && !lw ? undefined : price, taxable: boolOrU(l.taxable) === undefined ? undefined : (boolOrU(l.taxable) ? 1 : 0), wex_line_id: ex?.wex_line_id ? undefined : lw, wex_line_total: total,
        price_book_id: book && !(ex && ex.price_book_id) ? book.id : undefined, price_tier: book && !(ex && ex.price_book_id) ? 'custom' : undefined,
        unit_cost: book && book.cost != null && !(ex && ex.unit_cost != null) ? book.cost : undefined, cost_category: book && book.cost_category && !(ex && ex.cost_category) ? book.cost_category : undefined };
      if (!ex && desired.taxable === undefined) desired.taxable = book && book.taxable === 0 ? 0 : 1;
      lineOps.push({ ex, desired, changes: diff(ex, desired), name: name || description, linked: book?.name });
    }
    const nd = (v, field) => { const x = normDay(v); if (x === null) { warnings.push({ record: kind, wex_id, warning: `${field} "${String(v).slice(0, 30)}" is not a valid date; ignored` }); return undefined; } return x; };
    const docDesired = {
      wex_number: wexNumber, wex_subtotal: numOrU(d.subtotal), wex_tax: numOrU(d.tax), wex_total: wexTotal, wex_balance: wexBal,
      notes: typeof d.notes === 'string' ? mergeText(existing?.notes, WXN.cleanImportedDocumentNotes(d.notes)) : undefined, pay_method: ['check', 'cash', 'card', 'plan'].includes(lc(d.pay_method)) ? lc(d.pay_method) : undefined,
      discount_type: ['percent', 'amount'].includes(lc(d.discount_type)) ? lc(d.discount_type) : undefined, discount_value: numOrU(d.discount_value),
      job_id: jid && !isNewId(jid) ? jid : undefined,
      issue_date: nd(d.issue_date ?? d.issued_at ?? d.invoice_date ?? d.date, 'issue_date'), payment_terms: str(d.payment_terms ?? d.terms), due_date: nd(d.due_date ?? d.due, 'due_date')
    };
    if (docDesired.due_date === undefined && !existing?.due_date) {
      const dv = dueFromTerms(docDesired.issue_date ?? existing?.issue_date, docDesired.payment_terms ?? existing?.payment_terms);
      if (dv) docDesired.due_date = dv;
    }
    let taxRate = numOrU(d.tax_rate);
    if (taxRate === undefined && numOrU(d.tax) !== undefined && lineOps.length) {
      const txb = lineOps.filter(o => (o.desired.taxable ?? o.ex?.taxable ?? 1)).reduce((sum, o) => sum + lineCents({ qty: o.desired.qty ?? o.ex?.qty ?? 1, unit_price: o.desired.unit_price ?? o.ex?.unit_price ?? 0 }), 0) / 100;
      const disc = docDesired.discount_type ? 0 : 0;
      if (txb > 0 && numOrU(d.tax) > 0) taxRate = Math.round((numOrU(d.tax) / (txb - disc)) * 100 * 10000) / 10000;
    }
    if (taxRate !== undefined) docDesired.tax_rate = taxRate;
    if (status) docDesired.status = status;
    const dchanges = diff(existing, docDesired);
    const lineChangeCount = lineOps.reduce((n, o) => n + (o.ex ? o.changes.length : 1), 0);
    const allChanges = [...dchanges, ...(lineOps.some(o => !o.ex) ? [{ field: 'line_items', from: null, to: `${lineOps.filter(o => !o.ex).length} new line(s)` }] : []),
      ...(lineOps.some(o => o.ex && o.changes.length) ? [{ field: 'line_items_updated', from: null, to: `${lineOps.filter(o => o.ex && o.changes.length).length} line(s) changed` }] : [])];
    track(bag, kind, wex_id, existing, allChanges, { wex_number: wexNumber || existing?.wex_number || null, job_wex_id: str(d.job_wex_id) || null });
    for (const o of lineOps) {
      track('line_items', 'line_item', o.ex?.wex_line_id || o.desired.wex_line_id || o.name, o.ex, o.changes, { document_wex_id: wex_id, name: o.name, ...(o.linked ? { price_book_item: o.linked } : {}) });
    }
    // payments supplied or implied by WEX balance
    const payIn = Array.isArray(d.payments) ? d.payments : [];
    // v40.29.0: an explicit payments array (including []) means infer nothing; infer a placeholder only when payments is omitted.
    // Void invoices never get an inferred placeholder. An empty array does not remove existing payments.
    const explicitPayments = Array.isArray(d.payments);
    const invoiceVoid = status === 'void' || existing?.status === 'void' || map[lc(d.status).replace(/-/g, ' ')] === 'void';
    const inferPayment = !explicitPayments && !invoiceVoid && !d.__updateOnlyPayments && wexTotal !== undefined && wexBal !== undefined && wexTotal > 0;
    if (dry) {   // report the payments a real run would record (same rules as below, nothing written)
      if (kind === 'invoice') {
        let paidNow = existing ? (await one(env, 'SELECT coalesce(sum(amount - coalesce(refunded_amount,0)),0) s FROM payments WHERE document_id=?', existing.id)).s : 0;
        for (const p of payIn) {
          const amt = numOrU(p?.amount); if (!(amt > 0)) continue;
          const at = str(p.paid_at ?? p.date)?.slice(0, 10) || new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10), ref = str(p.reference ?? p.wex_id);
          let dup = existing ? await one(env, 'SELECT id FROM payments WHERE document_id=? AND round(amount*100)=round(?*100) AND paid_at=? AND coalesce(reference,\'\')=?', existing.id, amt, at, ref || '') : null;
          if (!dup && existing) dup = await findUpdatedPayment(existing.id, p, amt, at, ref);
          if (dup) counts.payments.existing++; else { counts.payments.created++; paidNow += amt; }
        }
        if (inferPayment) {
          const target = Math.round((wexTotal - wexBal) * 100) / 100;
          if (target > 0 && paidNow < target - 0.004) counts.payments.created++;
        }
      }
      continue;
    }
    let docId = existing?.id;
    if (!existing) {
      const row = { ...createdRow(dchanges), kind, number: 'pending', customer_id: cid, created_by: 'wex-import', wex_id, status: docDesired.status || 'draft' };
      delete row.job_id; if (docDesired.job_id) row.job_id = docDesired.job_id;
      const r = await writeInsert('documents', row);
      const number = await assignDocumentNumber(env, { kind, job_id: docDesired.job_id ?? null, customer_id: cid, id: r.id });
      await env.DB.prepare('UPDATE documents SET number=? WHERE id=?').bind(number, r.id).run();
      await audit(env, iactor, ictx, `${kind}.create`, 'document', r.id, { wex_id, number, wex_number: wexNumber || null, job_id: docDesired.job_id ?? null, customer_id: cid });
      docId = r.id;
    } else if (dchanges.length) {
      await writeUpdate('documents', existing.id, dchanges, ['wex_number', 'wex_subtotal', 'wex_tax', 'wex_total', 'wex_balance', 'notes', 'pay_method', 'discount_type', 'discount_value', 'issue_date', 'payment_terms', 'due_date', 'job_id', 'tax_rate', 'status']);
      await audit(env, iactor, ictx, `${kind}.update`, 'document', existing.id, { wex_id, number: existing.number, wex_number: wexNumber || existing.wex_number, changes: safe(dchanges) });
    }
    for (const o of lineOps) {
      if (o.ex) {
        if (o.changes.length) await writeUpdate('line_items', o.ex.id, o.changes, ['name', 'description', 'qty', 'unit_price', 'taxable', 'wex_line_id', 'wex_line_total', 'price_book_id', 'price_tier', 'unit_cost', 'cost_category']);
      } else await writeInsert('line_items', { ...createdRow(o.changes), document_id: docId });
    }
    if (lineChangeCount) await audit(env, iactor, ictx, `${kind}.update`, 'document', docId, { wex_id, lines_new: lineOps.filter(o => !o.ex).length, lines_changed: lineOps.filter(o => o.ex && o.changes.length).length });
    if (kind === 'invoice') {
      let paidNow = (await one(env, 'SELECT coalesce(sum(amount - coalesce(refunded_amount,0)),0) s FROM payments WHERE document_id=?', docId)).s;
      for (const p of payIn) {
        const amt = numOrU(p?.amount); if (!(amt > 0)) continue;
        const at = str(p.paid_at ?? p.date)?.slice(0, 10) || new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10), ref = str(p.reference ?? p.wex_id);
        let dup = await one(env, 'SELECT id FROM payments WHERE document_id=? AND round(amount*100)=round(?*100) AND paid_at=? AND coalesce(reference,\'\')=?', docId, amt, at, ref || '');
        if (!dup) dup = await findUpdatedPayment(docId, p, amt, at, ref);
        if (dup) { counts.payments.existing++; continue; }
        const method = ['check', 'cash', 'card', 'plan', 'other'].includes(lc(p.method)) ? lc(p.method) : 'other';
        const r = await writeInsert('payments', { document_id: docId, customer_id: cid || existing.customer_id, amount: Math.round(amt * 100) / 100, method, reference: ref ?? null, paid_at: at, recorded_by: 'wex-import' });
        await audit(env, iactor, ictx, 'payment.record', 'document', docId, { payment_id: r.id, amount: amt, method, wex_id });
        counts.payments.created++; paidNow += amt;
      }
      if (inferPayment) {   // WEX says part/all was paid: record the difference once
        const target = Math.round((wexTotal - wexBal) * 100) / 100;
        if (target > 0 && paidNow < target - 0.004) {
          const amt = Math.round((target - paidNow) * 100) / 100;
          const r = await writeInsert('payments', { document_id: docId, customer_id: cid || existing.customer_id, amount: amt, method: 'other', reference: 'WEX import: paid in WEX (date unknown)', paid_at: new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10), recorded_by: 'wex-import' });
          await audit(env, iactor, ictx, 'payment.record', 'document', docId, { payment_id: r.id, amount: amt, method: 'other', wex_id, from_wex_balance: true });
          counts.payments.created++;
        }
      }
    }
    if (wexTotal !== undefined && lineOps.length) {
      const dd = await one(env, 'SELECT tax_rate,discount_type,discount_value,pay_method FROM documents WHERE id=?', docId);
      const ls = await all(env, 'SELECT qty,unit_price,taxable FROM line_items WHERE document_id=?', docId);
      const ours = computeTotals(ls, dd, 0).total;
      if (Math.abs(ours - wexTotal) > 0.011) warnings.push({ record: kind, wex_id, warning: `FSM total ${ours.toFixed(2)} differs from WEX total ${wexTotal.toFixed(2)}; both are shown on the document` });
    }
  }

  // ---------- update-only existing payments ----------
  if (paymentUpdateInput.enabled) {
    paymentUpdateReport = await updateExistingPayments(env, paymentUpdateInput.items, {
      dry, errors, warnings, records, recordCap: RECORD_CAP, fieldAgg,
      onTruncate: () => { truncated = true; }, actor: iactor, ctx: ictx
    });
    counts.payment_updates = paymentUpdateReport.counts;
  }

  // ---------- equipment <-> job links ----------
  for (const [ji, j] of (payload.jobs || []).entries()) for (const ew of [...(Array.isArray(j?.equipment_wex_ids) ? j.equipment_wex_ids : []), ...(j?.equipment_wex_id ? [j.equipment_wex_id] : [])]) eqJobLinks.push({ eq: str(ew), job: str(j.wex_id ?? j.id) });
  for (const l of eqJobLinks) {
    const eid = eqMap[l.eq] || (await findByWex(env, 'equipment', l.eq))?.id, jid = jobMap[l.job || ''] || (await findByWex(env, 'jobs', l.job))?.id;
    if (!eid || !jid) { errors.push({ record: 'job_equipment', error: `could not link equipment ${l.eq} to job ${l.job}: ${!eid ? 'unit' : 'job'} not found` }); continue; }
    const has = !isNewId(eid) && !isNewId(jid) ? await one(env, 'SELECT 1 x FROM job_equipment WHERE job_id=? AND equipment_id=?', jid, eid) : null;
    if (has) { counts.job_equipment.existing++; continue; }
    counts.job_equipment.created++;
    if (!dry) await env.DB.prepare('INSERT OR IGNORE INTO job_equipment (job_id,equipment_id,source) VALUES (?,?,?)').bind(jid, eid, 'wex-import').run();
  }

  // ---------- top-level notes (author + time) ----------
  for (const [i, n] of (payload.notes || []).entries()) {
    if (!n || typeof n !== 'object') { errors.push({ record: 'note', index: i, error: 'each note must be an object' }); continue; }
    const jid = n.job_wex_id ? (jobMap[str(n.job_wex_id)] || (await findByWex(env, 'jobs', n.job_wex_id))?.id) : null;
    const lidn = n.location_wex_id ? (locMap[str(n.location_wex_id)] || (await findByWex(env, 'locations', n.location_wex_id))?.id) : null;
    let cidn = n.customer_wex_id ? (custMap[str(n.customer_wex_id)] || (await findByWex(env, 'customers', n.customer_wex_id))?.id) : null;
    if (!cidn && jid && !isNewId(jid)) cidn = (await one(env, 'SELECT customer_id FROM jobs WHERE id=?', jid))?.customer_id;
    if (!cidn && lidn && !isNewId(lidn)) cidn = (await one(env, 'SELECT customer_id FROM locations WHERE id=?', lidn))?.customer_id;
    if (!cidn && dry && (isNewId(jid) || isNewId(lidn))) cidn = 'new:' + (str(n.customer_wex_id) || 'note');
    if (!cidn || (n.job_wex_id && !jid)) { errors.push({ record: 'note', wex_id: str(n.wex_id), error: 'customer_wex_id / job_wex_id / location_wex_id did not match a record' }); continue; }
    await importNotes([n], { customer_id: cidn, location_id: lidn ?? null, job_id: jid ?? null, defaultType: jid ? 'job' : 'customer', owner: `note ${str(n.wex_id) || i}` });
  }

  // ---------- follow-up flags ----------
  const FLAG_DONE = new Set(['done', 'complete', 'completed', 'resolved', 'closed', 'finished']), FLAG_CANCEL = new Set(['canceled', 'cancelled', 'void', 'dismissed']);
  const flagTypeOf = raw => { const t = lc(raw); return FLAG_TYPES.find(x => lc(x) === t) || null; };
  let fallbackAdmin;
  for (const [i, f] of (payload.flags || payload.follow_ups || []).entries()) {
    if (!f || typeof f !== 'object') { errors.push({ record: 'flag', index: i, error: 'each flag must be an object' }); continue; }
    const wex_id = str(f.wex_id ?? f.id);
    if (!wex_id) { errors.push({ record: 'flag', index: i, error: 'wex_id is required' }); continue; }
    const existing = await findByWex(env, 'flags', wex_id);
    const jid = f.job_wex_id ? (jobMap[str(f.job_wex_id)] || (await findByWex(env, 'jobs', f.job_wex_id))?.id) : (existing?.job_id ?? null);
    if (!jid) { errors.push({ record: 'flag', wex_id, error: 'job_wex_id did not match a job (every flag belongs to a job)' }); continue; }
    const rawType = str(f.type ?? f.flag_type ?? f.category);
    let ftype = rawType ? flagTypeOf(rawType) : undefined, typeLabel;
    if (rawType && !ftype) { ftype = 'General'; typeLabel = rawType; warnings.push({ record: 'flag', wex_id, warning: `type "${rawType}" is not one of our flag types; stored as General (the WEX text is kept as type_label)` }); }
    else if (rawType) typeLabel = rawType;
    if (!existing && !ftype) ftype = 'General';
    // assignee
    const aref = f.assignee && typeof f.assignee === 'object' ? f.assignee : { wex_id: f.assignee_wex_id, name: f.assignee_name ?? (typeof f.assignee === 'string' ? f.assignee : undefined) };
    let assignee = null;
    if (str(aref.wex_id) || str(aref.name) || str(aref.nickname) || str(aref.email)) assignee = await resolveStaff(aref, `flag ${wex_id}`);
    const assigneeLabel = str(aref.name) || str(aref.nickname) || str(aref.wex_id);
    let assigneeId = assignee && !isNewId(assignee.id) ? assignee.id : undefined;
    if (!assigneeId && !existing) {
      const jt = !isNewId(jid) ? (await one(env, 'SELECT tech_id FROM jobs WHERE id=?', jid))?.tech_id : null;
      fallbackAdmin ??= (await one(env, "SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1"))?.id;
      assigneeId = jt || fallbackAdmin;
      if (assigneeLabel) warnings.push({ record: 'flag', wex_id, warning: `assignee "${assigneeLabel}" did not match a user; assigned to the job's tech or an office admin (WEX name kept as assignee_label)` });
    }
    const due = f.due_date !== undefined || f.due !== undefined ? normDay(f.due_date ?? f.due) : undefined;
    if (due === null) warnings.push({ record: 'flag', wex_id, warning: `due_date "${String(f.due_date ?? f.due).slice(0, 30)}" is not a valid date; ignored` });
    const stRaw = lc(f.status ?? (boolOrU(f.complete) ? 'done' : undefined));
    let status = stRaw ? (FLAG_DONE.has(stRaw) ? 'done' : FLAG_CANCEL.has(stRaw) ? 'canceled' : 'open') : undefined;
    if (existing && status === 'open' && (existing.status === 'done' || existing.complete)) { warnings.push({ record: 'flag', wex_id, warning: 'WEX says open but the flag is already done here; kept done' }); status = undefined; }
    const doneAt = f.completed_at !== undefined ? normUtc(f.completed_at) : undefined;
    const createdAt = (f.created_at ?? f.created) !== undefined ? normUtc(f.created_at ?? f.created) : undefined;
    const desired = {
      wex_id: existing ? undefined : wex_id, job_id: existing ? undefined : (isNewId(jid) ? undefined : jid), type: ftype, type_label: typeLabel, assignee_id: assigneeId, assignee_label: assigneeLabel,
      due_date: due ?? (existing ? undefined : (createdAt ? createdAt.slice(0, 10) : new Date(Date.now() - 7 * 3600e3).toISOString().slice(0, 10))),
      note: typeof (f.note ?? f.body ?? f.text) === 'string' ? mergeText(existing?.note, f.note ?? f.body ?? f.text) : undefined,
      status: status ?? (existing ? undefined : 'open'), complete: status ? (status === 'open' ? 0 : 1) : (existing ? undefined : 0),
      completed_at: status && status !== 'open' ? (doneAt || existing?.completed_at || new Date().toISOString().replace(/\.\d+Z$/, 'Z')) : undefined,
      completed_by: status && status !== 'open' ? (str(f.completed_by) ? `${str(f.completed_by)} (WEX import)` : (existing?.completed_by || 'wex-import')) : undefined,
      created_by: existing ? undefined : (str(f.created_by) ? `${str(f.created_by)} (WEX import)` : 'wex-import'), created_at: existing ? undefined : createdAt
    };
    const chg = diff(existing, desired);
    track('flags', 'flag', wex_id, existing, chg, { job_wex_id: str(f.job_wex_id) || null });
    if (dry) continue;
    if (existing) {
      if (chg.length) { await writeUpdate('flags', existing.id, chg, ['type', 'type_label', 'assignee_id', 'assignee_label', 'due_date', 'note', 'status', 'complete', 'completed_at', 'completed_by']);
        await audit(env, iactor, ictx, 'flag.update', 'job', existing.job_id, { wex_id, changes: safe(chg) }); }
    } else {
      const r = await writeInsert('flags', createdRow(chg));
      await audit(env, iactor, ictx, 'flag.create', 'job', jid, { wex_id, flag_id: r.id, type: ftype });
    }
  }

  // ---------- checklist templates ----------
  const tplByKey = new Map();    // wex_id / lower name -> {id}|{id:'new:..'}
  async function findTpl(wid, name) { return (wid && await one(env, 'SELECT * FROM checklists WHERE wex_id=?', wid)) || (name && await one(env, 'SELECT * FROM checklists WHERE name=? COLLATE NOCASE', name)) || null; }
  async function importTemplate(t, owner) {
    const wex_id = str(t.wex_id ?? t.id), name = str(t.name ?? t.title);
    if (!name && !wex_id) { errors.push({ record: 'checklist_template', owner, error: 'name is required' }); return null; }
    const ex = await findTpl(wex_id, name);
    const items = (Array.isArray(t.items) ? t.items : (Array.isArray(t.items_in_order) ? t.items_in_order : [])).map((it, i) => ({ raw: it, n: normItem(it, i) })).filter(x => x.n);
    const have = ex ? await all(env, 'SELECT * FROM checklist_items WHERE checklist_id=?', ex.id) : [];
    if (ex && !have.length) { /* legacy template: compare against its JSON labels */ try { for (const l of JSON.parse(ex.items || '[]')) have.push({ label: l, item_type: 'checkbox', unit: null, required: 0, help: null, wex_id: null }); } catch { /* ignore */ } }
    const find = n => (n.wex_id && have.find(h => h.wex_id === n.wex_id)) || have.find(h => lc(h.label) === lc(n.label));
    const newItems = items.filter(x => !find(x.n)), changedItems = items.filter(x => { const h = find(x.n); return h && typeof x.raw === 'object' && ((x.n.item_type !== h.item_type) || (x.n.unit && x.n.unit !== h.unit) || (x.n.help && x.n.help !== h.help) || (x.raw.required !== undefined && +x.n.required !== +h.required)); });
    const typesIn = t.applies_to_types ?? t.associated_job_types ?? t.job_types;
    const types = Array.isArray(typesIn) ? typesIn.map(str).filter(Boolean).join(',') : (typeof typesIn === 'string' ? typesIn : undefined);
    const expected = numOrU(t.expected_item_count ?? t.picker_item_count ?? t.item_count);
    const desired = { name: ex ? undefined : name, wex_id: ex && ex.wex_id ? undefined : wex_id, description: str(t.description), applies_to_types: types || undefined, expected_item_count: expected,
      attach_to: ['job', 'invoice', 'both'].includes(lc(t.attach_to)) ? lc(t.attach_to) : undefined, auto_add: boolOrU(t.auto_add) === undefined ? undefined : (boolOrU(t.auto_add) ? 1 : 0), active: boolOrU(t.active) === undefined ? undefined : (boolOrU(t.active) ? 1 : 0) };
    const chg = diff(ex, desired);
    if (newItems.length) chg.push({ field: 'items', from: null, to: `${newItems.length} new item(s): ${newItems.slice(0, 5).map(x => x.n.label).join('; ')}${newItems.length > 5 ? '…' : ''}` });
    if (changedItems.length) chg.push({ field: 'items_updated', from: null, to: `${changedItems.length} item(s) changed` });
    track('checklist_templates', 'checklist_template', wex_id || name, ex, chg, { name });
    if (dry) return ex ? { id: ex.id } : { id: 'new:' + (wex_id || lc(name)) };
    const out = await upsertTemplate(env, iactor, { id: ex?.id, name, wex_id, description: t.description, applies_to_types: types || undefined, expected_item_count: expected, attach_to: desired.attach_to, auto_add: boolOrU(t.auto_add), active: boolOrU(t.active), items: items.map(x => x.raw) }, ictx);
    if (chg.length) await audit(env, iactor, ictx, ex ? 'checklist.template.update' : 'checklist.template.create', 'checklist', out.id, { wex_id, name, changes: safe(chg) });
    return { id: out.id };
  }
  for (const [i, t] of (payload.checklist_templates || payload.checklist_template_list || []).entries()) {
    if (!t || typeof t !== 'object') { errors.push({ record: 'checklist_template', index: i, error: 'each template must be an object' }); continue; }
    const r = await importTemplate(t, `template ${i}`); if (r) { if (str(t.wex_id ?? t.id)) tplByKey.set('w:' + str(t.wex_id ?? t.id), r); if (str(t.name ?? t.title)) tplByKey.set('n:' + lc(t.name ?? t.title), r); }
  }

  // ---------- checklists on jobs / invoices (with answers) ----------
  const ckMatcher = createChecklistMatcher(env, { dry, errors, warnings });
  const checklistInput = await ckMatcher.prepare(payload);
  for (const [i, c] of checklistInput.entries()) {
    if (!c || typeof c !== 'object') { errors.push({ record: 'checklist', index: i, error: 'each checklist must be an object' }); continue; }
    if (c.__skipChecklist) continue;
    const wex_id = str(c.wex_id ?? c.id);
    const tw = str(c.template_wex_id ?? c.template?.wex_id), tn = str(c.template_name ?? c.template?.name ?? c.name ?? c.title);
    const jnum = str(c.job_number);
    const jwx = str(c.job_wex_id) || (jnum ? ((await findByWex(env, 'jobs', 'JOB-' + jnum)) ? 'JOB-' + jnum : ((await findByWex(env, 'jobs', jnum)) ? jnum : (jobMap['JOB-' + jnum] ? 'JOB-' + jnum : jnum))) : undefined);
    c.completed_by = str(c.completed_by)?.replace(/\s*\(selected in completed by\)\s*$/i, '');
    const dwx = str(c.invoice_wex_id ?? c.document_wex_id);
    const dwxList = (Array.isArray(c.invoice_wex_ids) ? c.invoice_wex_ids : []).map(str).filter(Boolean);
    const stIn = lc(c.status ?? c.wex_status), complIn = stIn === 'complete' || stIn === 'completed' || stIn === 'done';
    // v40.31.0: remember the WEX completion status of this imported checklist instance.
    const importedStatus = complIn ? 'complete' : (['incomplete', 'open', 'not complete', 'in progress'].includes(stIn) ? 'incomplete' : null);
    let docRow = dwx ? await findByWex(env, 'documents', dwx) : null;
    const jid = jwx ? (jobMap[jwx] || (await findByWex(env, 'jobs', jwx))?.id) : (c.__existingJobId ?? docRow?.job_id ?? null);
    if (!jid) { errors.push({ record: 'checklist', wex_id, error: 'job_wex_id (or an invoice_wex_id on a job) did not match a job' }); continue; }
    let tpl = (tw && tplByKey.get('w:' + tw)) || (tn && tplByKey.get('n:' + lc(tn))) || null;
    if (!tpl && c.__existingTemplateId) tpl = { id: c.__existingTemplateId };
    if (!tpl) { const ex = await findTpl(tw, tn); if (ex) tpl = { id: ex.id }; }
    if (!tpl && Array.isArray(c.items) && (tn || tw)) { tpl = await importTemplate({ wex_id: tw, name: tn, items: c.items.map(x => (typeof x === 'object' ? { label: x.label ?? x.item ?? x.text ?? x.name, options: x.options ?? x.dropdown_options, type: x.type, unit: x.unit, required: x.required, help: x.help, wex_id: x.template_item_wex_id } : x)), applies_to_types: c.applies_to_types, attach_to: c.attach_to }, `checklist ${wex_id || i}`); }
    else if (tpl && !dry && !isNewId(tpl.id) && Array.isArray(c.items) && c.items.some(x => typeof x === 'object' && (x.label ?? x.item ?? x.text ?? x.name)))
      await upsertTemplate(env, iactor, { id: tpl.id, items: c.items.map(x => (typeof x === 'object' ? { label: x.label ?? x.item ?? x.text ?? x.name, options: x.options ?? x.dropdown_options, type: x.type, unit: x.unit, required: x.required, help: x.help } : x)) }, ictx);   // add-only: new items are appended quietly
    if (!tpl) { errors.push({ record: 'checklist', wex_id, error: 'template_wex_id / template_name did not match a template (send items to create it)' }); continue; }
    if (tn) tplByKey.set('n:' + lc(tn), tpl);
    const byInstance = !!str(c.wex_id);
    let inst, adoptChecklist = false;
    if (byInstance) {
      const match = await ckMatcher.resolve(str(c.wex_id), jid, tpl.id);
      if (match.error) continue;
      inst = match.inst; adoptChecklist = match.adopt;
    } else {
      inst = (await ckMatcher.rows()).find(r => String(r.job_id) === String(jid) && String(r.checklist_id) === String(tpl.id)) || null;
    }
    const instChg = [];
    if (!inst) instChg.push({ field: 'attached', from: null, to: 'yes' });
    else {
      if (adoptChecklist) instChg.push({ field: 'wex_id', from: null, to: str(c.wex_id) });
      if (dwx && docRow && !inst.document_id) instChg.push({ field: 'document_id', from: null, to: docRow.id });
    }
    // answers
    const answers = [];
    const dbItems = tpl && !isNewId(tpl.id) ? (await ensureItems(env, tpl.id), await all(env, 'SELECT * FROM checklist_items WHERE checklist_id=?', tpl.id)) : [];
    const usedItems = new Set();
    const extraResults = (c.__extraResults || []).map(r => r.item_id !== undefined && r.id === undefined ? { ...r, id: r.item_id } : r);
    const answerInput = [...(Array.isArray(c.items) ? c.items : []), ...extraResults];
    for (const [ii, raw] of answerInput.entries()) {
      if (!raw || typeof raw !== 'object') continue;
      const hasLabelField = !!(str(raw.label ?? raw.item ?? raw.name ?? raw.title));
      const label = str(raw.label ?? raw.item ?? raw.name ?? raw.title) || (!hasLabelField ? str(raw.text) : '');
      if (!label && !str(raw.template_item_wex_id ?? raw.wex_id)) {
        if (!extraResults.includes(raw)) continue;
        if (raw.id == null && raw.position == null && raw.index == null) {
          errors.push({ record: 'checklist_result', wex_id, error: 'checklist result needs an item, item_id, template_item_wex_id or position' });
          continue;
        }
      }
      const item = takeItem(dbItems, raw, { label, wex_id: str(raw.template_item_wex_id ?? raw.wex_id) || null }, usedItems) || null;
      if (!item && extraResults.includes(raw) && !isNewId(tpl.id)) {
        errors.push({ record: 'checklist_result', wex_id, error: 'checklist result did not match an item in this template', item: label || str(raw.item_id ?? raw.template_item_wex_id ?? raw.wex_id) || null });
        continue;
      }
      const type = item?.item_type || normType(raw.type);
      const val = raw.value ?? raw.value_text ?? raw.reading ?? raw.answer ?? raw.data ?? raw.data_input;
      const texts = [];
      const pushT = v => { const t = str(v); if (t && !texts.includes(t)) texts.push(t); };
      pushT(raw.value_text); pushT(raw.value); pushT(raw.reading); pushT(raw.answer); pushT(raw.data); pushT(raw.data_input);
      if (hasLabelField) pushT(raw.text);   // `text` is data input when a real label field is present (AGENTS.md example)
      const dataText = (type === 'text' || type === 'checkbox' || type === 'dropdown') && texts.length ? texts.join(' · ') : undefined;
      const ans = { label, item, type, checked: boolOrU(raw.checked ?? raw.done ?? raw.complete), result: lc(raw.result ?? (type === 'pass_fail' && typeof val === 'string' ? val : undefined)).replace(/^passed$/, 'pass').replace(/^failed$/, 'fail').replace(/^n\/a$/, 'na'),
        num: type === 'number' && val !== undefined && val !== null && val !== '' ? numOrU(val) : undefined, text: dataText, skipped: boolOrU(raw.skipped) === true, note: str(raw.note), by: str(raw.completed_by ?? c.completed_by), at: raw.completed_at !== undefined ? normUtc(raw.completed_at) : undefined };
      if (type === 'number' && val !== undefined && val !== null && val !== '' && ans.num === undefined) { errors.push({ record: 'checklist', wex_id, field: label, error: `value "${String(val).slice(0, 20)}" is not a number` }); continue; }
      if (ans.result && !['pass', 'fail', 'na'].includes(ans.result)) { errors.push({ record: 'checklist', wex_id, field: label, error: `result must be pass, fail or na (got ${ans.result})` }); continue; }
      const has = ans.skipped ? true : type === 'dropdown' ? (!!ans.text || ans.checked === true) : type === 'checkbox' ? (ans.checked === true || ans.checked === false || !!ans.text) : type === 'pass_fail' ? !!ans.result || ans.checked === true : type === 'number' ? ans.num !== undefined : !!ans.text;
      if (has) answers.push(ans);
    }
    let rUpd = 0, rNew = 0, rSame = 0;
    for (const a of answers) {
      const prev = inst && a.item ? await one(env, 'SELECT * FROM checklist_results WHERE job_checklist_id=? AND item_id=?', inst.id, a.item.id) : null;
      const same = prev && !!prev.skipped === !!a.skipped && (a.skipped || (a.type === 'checkbox' ? (!!prev.checked === (a.checked === true) && (prev.value_text || '') === (a.text || '')) : (a.type === 'pass_fail' ? (!a.result || prev.result === a.result) && !!prev.checked === !!(a.result || a.checked) : a.type === 'number' ? prev.value_number === a.num : (prev.value_text || '') === (a.text || ''))));
      if (same) rSame++; else if (prev && (prev.checked || prev.skipped)) rUpd++; else rNew++;
      a.write = !same;
    }
    counts.checklist_results.created += rNew; counts.checklist_results.updated += rUpd; counts.checklist_results.unchanged += rSame;
    if (rNew + rUpd) instChg.push({ field: 'answers', from: null, to: `${rNew} new, ${rUpd} changed` });
    if (importedStatus && (inst?.imported_status ?? null) !== importedStatus) instChg.push({ field: 'imported_status', from: inst?.imported_status ?? null, to: importedStatus });
    track('checklists', 'checklist', wex_id || `${jwx}:${tn || tw}`, inst, instChg, { job_wex_id: jwx || null, template: tn || tw || null });
    const cachedChecklist = await ckMatcher.remember(c, inst, jid, tpl.id, wex_id);
    if (dry) continue;
    const at = await attachTemplate(env, jid, tpl.id, { document_id: docRow?.id ?? null, by: 'wex-import', wex_id: wex_id || null,
      ...(byInstance ? { byInstance: true, instanceId: inst?.id ?? null } : {}) });
    if (at.created) await audit(env, iactor, ictx, 'checklist.attach', 'job', jid, { checklist_id: tpl.id, wex_id, from_wex_import: true });
    const jc = await one(env, 'SELECT * FROM job_checklists WHERE id=?', at.id);
    cachedChecklist.id = at.id;
    const dbItems2 = await all(env, 'SELECT * FROM checklist_items WHERE checklist_id=?', tpl.id);
    for (const a of answers) {
      if (!a.write) continue;
      const item = a.item || dbItems2.find(x => lc(x.label) === lc(a.label)); if (!item) continue;
      const checked = a.skipped ? 0 : (item.item_type === 'checkbox' ? (a.checked === true ? 1 : 0) : 1), by = a.by ? `${a.by} (WEX import)` : 'wex-import', when = a.at || new Date().toISOString().replace(/\.\d+Z$/, 'Z');
      const res = item.item_type === 'pass_fail' ? (a.result || 'pass') : null;
      await env.DB.prepare(`INSERT INTO checklist_results (job_checklist_id,item_id,checked,result,value_text,value_number,note,completed_by,completed_at,skipped) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(job_checklist_id,item_id) DO UPDATE SET skipped=excluded.skipped, checked=excluded.checked, result=excluded.result, value_text=excluded.value_text, value_number=excluded.value_number, note=coalesce(excluded.note, checklist_results.note), completed_by=excluded.completed_by, completed_at=excluded.completed_at`)
        .bind(jc.id, item.id, checked, res, ['text', 'checkbox', 'dropdown'].includes(item.item_type) && !a.skipped ? (a.text ?? null) : null, item.item_type === 'number' ? a.num : null, a.note ?? null, by, when, a.skipped ? 1 : 0).run();
    }
    const sets = [], sb = [];
    if (typeof c.comment === 'string' && c.comment.trim()) { sets.push('comment=?'); sb.push(c.comment.trim().slice(0, 4000)); }
    if (str(c.completed_by)) { sets.push('completed_by=?'); sb.push(`${str(c.completed_by)}`); }
    if (importedStatus && jc.imported_status !== importedStatus) { sets.push('imported_status=?'); sb.push(importedStatus); jc.imported_status = importedStatus; }
    if (sets.length) await env.DB.prepare(`UPDATE job_checklists SET ${sets.join(',')} WHERE id=?`).bind(...sb, jc.id).run();
    for (const dw of dwxList) { const dd = (await findByWex(env, 'documents', dw)) || (await one(env, 'SELECT id,job_id FROM documents WHERE wex_number=?', dw)); if (dd && dd.job_id === jid) await env.DB.prepare('INSERT OR IGNORE INTO job_checklist_docs (job_checklist_id,document_id) VALUES (?,?)').bind(jc.id, dd.id).run(); else warnings.push({ record: 'checklist', wex_id, warning: `invoice ${dw} is not on this job here; the checklist stays on the job only` }); }
    const refreshBy = str(c.completed_by) ? `${str(c.completed_by)} (WEX import)` : 'wex-import';
    const done = env.importTx ? (env.importTx.pendingRefresh.push({ id: jc.id, by: refreshBy }), { status: 'pending' }) : await refreshStatus(env, jc.id, refreshBy);
    if (answers.some(a => a.write)) await audit(env, iactor, ictx, 'checklist.item', 'job', jid, { checklist_id: tpl.id, wex_id, imported_answers: answers.filter(a => a.write).length, status: done.status });
  }

  // ---------- attachments / files ----------
  // Without data: a metadata row (idempotent). With data_base64: the file itself (photos and PDFs), linked to a job, customer, location, equipment unit and/or invoice.
  const FLIM = limitsFor(env);
  let fileBytesThisCall = 0;
  for (const [i, a] of [...(payload.attachments || []), ...(payload.files || [])].entries()) {
    if (!a || typeof a !== 'object') { errors.push({ record: 'attachment', index: i, error: 'each attachment must be an object' }); continue; }
    const fwid = str(a.wex_id ?? a.file_id ?? a.id);
    const jid = a.job_wex_id ? (jobMap[str(a.job_wex_id)] || (await findByWex(env, 'jobs', a.job_wex_id))?.id || null) : null;
    const cidA = a.customer_wex_id ? (custMap[str(a.customer_wex_id)] || (await findByWex(env, 'customers', a.customer_wex_id))?.id || null) : null;
    const lidA = a.location_wex_id ? (locMap[str(a.location_wex_id)] || (await findByWex(env, 'locations', a.location_wex_id))?.id || null) : null;
    const eidA = a.equipment_wex_id ? (eqMap[str(a.equipment_wex_id)] || (await findByWex(env, 'equipment', a.equipment_wex_id))?.id || null) : null;
    const didA = (a.invoice_wex_id || a.document_wex_id) ? (await findByWex(env, 'documents', a.invoice_wex_id ?? a.document_wex_id))?.id || null : null;
    for (const [k, wv, rv] of [['job', a.job_wex_id, jid], ['customer', a.customer_wex_id, cidA], ['location', a.location_wex_id, lidA], ['equipment', a.equipment_wex_id, eidA]]) if (wv && !rv) { errors.push({ record: 'attachment', index: i, wex_id: fwid, error: `${k}_wex_id ${wv} did not match a ${k}` }); continue; }
    if (!jid && !cidA && !lidA && !eidA && !didA) { errors.push({ record: 'attachment', index: i, wex_id: fwid, error: 'a file needs job_wex_id, customer_wex_id, location_wex_id, equipment_wex_id or invoice_wex_id' }); continue; }
    if ((a.job_wex_id && !jid) || (a.customer_wex_id && !cidA) || (a.location_wex_id && !lidA) || (a.equipment_wex_id && !eidA)) continue;
    const filename = String(a.filename || a.saved_filename || a.name || a.wex_name || 'attachment').slice(0, 80);
    if (a.note === undefined && typeof a.caption === 'string' && a.caption.trim()) a.note = a.caption.trim();
    if (a.uploaded_by === undefined && a.uploader) a.uploaded_by = a.uploader;
    const atUp = a.uploaded_at ?? a.uploaded; const upAt = atUp ? normUtc(atUp) : undefined;
    const b64 = a.data_base64 ?? a.content_base64;
    const by = str(a.uploaded_by ?? a.created_by);
    if (b64) {
      let bytes; try { bytes = decodeBase64(b64); } catch (e) { errors.push({ record: 'attachment', index: i, wex_id: fwid, error: e.message }); continue; }
      let ctype; try { ctype = checkType(a.content_type ?? a.type, filename, true); } catch (e) { errors.push({ record: 'attachment', index: i, wex_id: fwid, filename, error: e.message }); continue; }
      const cap = maxFor(env, ctype);
      if (bytes.byteLength > cap) { errors.push({ record: 'attachment', index: i, wex_id: fwid, filename, error: `file is ${Math.round(bytes.byteLength / 1024)} KB; the limit is ${Math.round(cap / 1024)} KB while files are stored in the database (photos: shrink to about 300 KB)` }); continue; }
      if (fileBytesThisCall + bytes.byteLength > FLIM.import_call_bytes) { errors.push({ record: 'attachment', index: i, wex_id: fwid, filename, error: `this call already carries ${Math.round(fileBytesThisCall / 1024)} KB of files (limit ${Math.round(FLIM.import_call_bytes / 1024)} KB per call); send this file in the next call` }); continue; }
      fileBytesThisCall += bytes.byteLength;
      const links = { customer_id: isNewId(cidA) ? null : cidA, location_id: isNewId(lidA) ? null : lidA, job_id: isNewId(jid) ? null : jid, equipment_id: isNewId(eidA) ? null : eidA, document_id: didA };
      if (dry) {
        let dup = null;
        if (fwid) dup = await one(env, 'SELECT id FROM files WHERE wex_id=?', fwid);
        if (!dup && (links.customer_id || links.job_id)) dup = await one(env, 'SELECT id FROM files WHERE sha256=? AND filename=? AND coalesce(customer_id,0)=? AND coalesce(job_id,0)=?', await sha256(bytes), filename, links.customer_id || 0, links.job_id || 0);
        if (dup) counts.files.duplicates++; else { counts.files.created++; counts.files.bytes += bytes.byteLength; }
        continue;
      }
      try {
        const r = await addFile(env, iactor, { ...links, filename, content_type: ctype, bytes, kind: a.kind, note: a.note, wex_id: fwid, uploaded_by: by ? `${by} (WEX import)` : 'wex-import', at: upAt || undefined }, ictx, { strict: true, source: 'wex-import' });
        if (r.duplicate) counts.files.duplicates++; else { counts.files.created++; counts.files.bytes += bytes.byteLength; }
      } catch (e) { errors.push({ record: 'attachment', index: i, wex_id: fwid, filename, error: e.message }); }
      continue;
    }
    // metadata only
    const note = [fwid ? `wex:${fwid}` : '', a.url ? `source: ${a.url}` : '', a.note || ''].filter(Boolean).join(' · ').slice(0, 500) || null;
    if (jid && !cidA && !lidA && !eidA && !didA) {   // original job-only behaviour
      const dup = !isNewId(jid) ? await one(env, "SELECT id FROM job_photos WHERE job_id=? AND kind='attachment' AND filename=? AND coalesce(note,'')=? AND uploaded_by='wex-import'", jid, filename, note || '') : null;
      if (dup) { counts.attachments.duplicates++; continue; }
      counts.attachments.created++;
      if (a.url) counts.attachments.skipped++;
      if (dry) continue;
      const r = await env.DB.prepare('INSERT INTO job_photos (job_id,r2_key,filename,content_type,size,kind,note,uploaded_by) VALUES (?,?,?,?,?,?,?,?) RETURNING id')
        .bind(jid, null, filename, a.content_type || a.type || 'application/octet-stream', a.size ?? null, 'attachment', note, 'wex-import').first();
      await audit(env, iactor, ictx, 'attachment.create', 'job', jid, { attachment_id: r.id, filename, metadata_only: true });
      continue;
    }
    const dup = fwid ? await one(env, 'SELECT id FROM files WHERE wex_id=?', fwid) : (!isNewId(cidA) && cidA ? await one(env, "SELECT id FROM files WHERE customer_id=? AND filename=? AND coalesce(note,'')=? AND chunks=0 AND r2_key IS NULL", cidA, filename, note || '') : null);
    if (dup) { counts.files.duplicates++; continue; }
    counts.files.metadata_only++;
    if (dry) continue;
    const { L, job } = await resolveLinks(env, { customer_id: isNewId(cidA) ? null : cidA, location_id: isNewId(lidA) ? null : lidA, job_id: isNewId(jid) ? null : jid, equipment_id: isNewId(eidA) ? null : eidA, document_id: didA });
    const r = await env.DB.prepare('INSERT INTO files (wex_id,customer_id,location_id,job_id,equipment_id,document_id,filename,content_type,size,kind,note,job_number,uploaded_by,source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id')
      .bind(fwid, L.customer_id, L.location_id, L.job_id, L.equipment_id, L.document_id, filename, a.content_type || a.type || 'application/octet-stream', a.size ?? null, 'attachment', note, job?.job_number ?? null, 'wex-import', 'wex-import').first();
    await audit(env, iactor, ictx, 'attachment.create', job ? 'job' : 'customer', job ? job.id : L.customer_id, { number: job?.job_number, file_id: r.id, filename, metadata_only: true });
  }

  return {
    dry_run: dry, counts,
    ...(paymentUpdateReport ? { payment_updates: paymentUpdateReport.results } : {}),
    report: { fields: fieldAgg, records, truncated, record_cap: RECORD_CAP },
    unmatched_staff: [...unmatched.values()],
    unmapped, warnings, errors,
    note: dry ? 'No records were written. report.records lists every create/update with per-field from/to (access and gate codes are shown only as "(set)").' : undefined
  };
}
