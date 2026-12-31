// v40.30.0 Contact picker: every phone number on file for one job (or one customer), plus tenant
// numbers written in the notes of THAT job and its visits. Read-only: SELECT statements only.
import { must, err, one, all, techCanReadJob, techAssignedToJob } from './core.js';
import { wexNoteSql } from './wex-notes.js';

// North American numbers: 555-555-1234, (555) 555-1234, 5555551234, 555.555.1234, +1 555 555 1234.
const PHONE = /(?<![\d$])(?<!\d[ .-])(?:\+?1[ .-]?)?(?:\((\d{3})\)[ ]?|(\d{3})([ .-]?))(\d{3})([ .-]?)(\d{4})(?!\d)(?![ .-]?\d)/g;

export function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return d.length >= 7 ? d : '';
}
export function fmtPhone(d, raw) {
  const r = String(raw || '').trim();
  if (r && normPhone(r) === d && /\D/.test(r)) return r;
  return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : (r || d);
}

/** Phones in text, skipping dates, serial-like runs, and mixed separators such as 555-555.1234 is fine but 12.24.2026 is not a phone. */
export function phonesIn(text) {
  const s = String(text || '');
  const out = [];
  for (const m of s.matchAll(PHONE)) {
    const area = m[1] || m[2];
    if (area[0] === '0' || area[0] === '1') continue;
    const seps = [m[3], m[5]].filter(x => x !== undefined);
    // "12/24/2026" style cannot match; guard against a number glued to a date with slashes on both sides.
    const before = s.slice(Math.max(0, m.index - 1), m.index), after = s.slice(m.index + m[0].length, m.index + m[0].length + 1);
    if (before === '/' || after === '/') continue;
    if (before === '$') continue;
    // Serial numbers, model numbers and part numbers are 10 digits too.
    if (/(?:\b(?:s\/?n|serial|ser|model|mdl|part|invoice|inv|job|acct|account|po)\b\.?\s*[:#-]?\s*|#\s*)$/i.test(s.slice(Math.max(0, m.index - 16), m.index))) continue;
    out.push({ raw: m[0].trim(), digits: normPhone(m[0]), index: m.index, end: m.index + m[0].length });
  }
  return out.filter(p => p.digits.length === 10);
}

const ROLE_WORDS = [
  ['maintenance', /\b(maint|maintenence|maintenance|maintence)\b/i],
  ['manager', /\b(pm|p\.m\.|property\s*manag\w*|prop\s*mgr|manager|mgmt)\b/i],
  ['owner', /\b(owner|homeowner|home\s*owner|landlord)\b/i],
];
const TENANT_WORD = /\b(tenants?|tennant|renter|residents?)\b/i;
const REQ_BY = /\b(req(uested)?|requested|approved|authorized|called\s*in)\s*(by)?\b/i;

function lineOf(text, i) {
  const ls = Math.max(text.lastIndexOf('\n', i - 1), text.lastIndexOf('|', i - 1)) + 1;
  let le = text.length;
  for (const ch of ['\n', '|']) { const k = text.indexOf(ch, i); if (k >= 0 && k < le) le = k; }
  return { line: text.slice(ls, le), start: ls };
}

function nameBefore(pre) {
  // Take the trailing name-like words right before the number.
  const cleaned = pre.replace(/[\(\)\[\]:;,\-–\/]+\s*$/, ' ').replace(/\b(mobile|cell|phone|tel|telephone|ph|number|home|work|direct)\b\.?\s*$/i, ' ');
  const words = cleaned.trim().split(/\s+/).filter(Boolean);
  const name = [];
  for (let k = words.length - 1; k >= 0 && name.length < 3; k--) {
    const w = words[k].replace(/[^\p{L}'’.-]/gu, '');
    if (!w || !/^\p{Lu}/u.test(w) && name.length === 0 && !/^\p{L}+$/u.test(w)) break;
    if (/^(tenant|tenants|resident|renter|pm|maint|maintenance|by|req|call|contact|or|and|the|is|at|for|to|notify|until|today|tomorrow|home|be|will|she|he|her|him|if|number|name|mobile|cell|phone|tel|with|from|on|in|a|she|answers|doesnt|please|text)$/i.test(w)) break;
    if (!/^\p{L}[\p{L}'’.-]*$/u.test(w)) break;
    name.unshift(w);
  }
  return name.join(' ');
}

/** Classify one phone occurrence inside a note. Returns {kind, name}. kind: tenant | maintenance | manager | owner | requester | other */
export function classifyPhone(text, p) {
  const { line, start } = lineOf(text, p.index);
  const li = p.index - start;
  const pre = line.slice(0, li);
  const post = line.slice(li + (p.end - p.index));
  const near = pre.slice(-45);
  const name = nameBefore(pre);
  // Words right after the number, e.g. "555-555-0101 ( owner)", "555-555-0102 (maint)".
  const postNear = post.slice(0, 22);
  if (/^\s*\(\s*(tenant|resident|renter)/i.test(postNear)) return { kind: 'tenant', name };
  for (const [k, re] of ROLE_WORDS) if (re.test(postNear) && !TENANT_WORD.test(postNear)) return { kind: k, name };
  // Explicit tenant label before the number on the same line/segment.
  const tw = [...near.matchAll(new RegExp(TENANT_WORD.source, 'gi'))].pop();
  if (tw) {
    const between = near.slice(tw.index + tw[0].length);
    const otherRole = ROLE_WORDS.some(([, re]) => re.test(between));
    const prevWord = near.slice(0, tw.index);
    const betweenWords = between.replace(/\([^)]*\)/g, ' ').replace(/[#:,\-–]/g, ' ').trim().split(/\s+/).filter(Boolean);
    const FILLER = /^(phone|number|tel|name|is|will|be|home|until|at|new|cell|mobile|contact|info|the|s)$/i;
    const nameLike = betweenWords.length <= 8 && betweenWords.every(w => FILLER.test(w) || /^\p{Lu}[\p{L}'’.-]*$/u.test(w) || /^\d{1,2}p$/i.test(w) || /^(today|tomorrow|until|am|pm)$/i.test(w));
    if (!otherRole && nameLike && !/\b(if|not|no|previous|old|former|ex|contact|call|text|notify)\s*(the\s+)?$/i.test(prevWord) && !REQ_BY.test(between)) return { kind: 'tenant', name };
  }
  for (const [k, re] of ROLE_WORDS) if (re.test(near)) return { kind: k, name };
  if (/\breq(uested)?\s*by\b|\brequested\s*by\b/i.test(near)) return { kind: 'requester', name };
  return { kind: 'other', name, bare: /^\s*[\p{L}][\p{L}'’.-]*(\s+[\p{L}][\p{L}'’.-]*){0,2}\s*[:\-]?\s*$/u.test(pre) };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function azShortDate(iso) {
  if (!iso) return '';
  let t = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(iso) ? iso : String(iso).replace(' ', 'T') + 'Z');
  if (!Number.isFinite(t)) return '';
  const d = new Date(t - 7 * 3600e3);
  return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate();
}

/**
 * Scan notes (newest first) of one job. Returns note-derived contacts.
 * A bare "Name phone" line counts as the tenant when the note talks about a tenant/resident and the
 * customer is a property manager or commercial account; otherwise it is just "from job note".
 */
export function noteContacts(notes, { rental = false } = {}) {
  const found = [];
  const texts = notes.map(n => String(n.body || ''));
  const allText = texts.join('\n');
  // Names the job's own notes tie to the tenant, e.g. "Tenant: Paula".
  const tenantNames = new Set();
  for (const m of allText.matchAll(/\b(?:tenants?|residents?)(?:\s*name)?\s*[:\-]\s*([\p{L}][\p{L}'’.-]*(?:\s+[\p{L}][\p{L}'’.-]*)?)/giu)) {
    for (const part of m[1].split(/\s*(?:\/|&|\band\b)\s*/i)) tenantNames.add(part.trim().toLowerCase());
  }
  // Names the job's own notes tie to the property manager or maintenance, e.g. "Call PM Dee".
  const staffNames = new Map();
  for (const m of allText.matchAll(/\b(pm|property\s*manager|manager|maint|maintenance)\s*[:\-]?\s*([\p{L}][\p{L}'’.-]*)/giu)) {
    const nm = m[2].toLowerCase();
    if (!/^(not|is|the|and|or|prior|for|to|said|says)$/.test(nm)) staffNames.set(nm, /maint/i.test(m[1]) ? 'maintenance' : 'manager');
  }
  notes.forEach((n, ni) => {
    const text = texts[ni];
    const mentionsTenant = TENANT_WORD.test(text);
    for (const p of phonesIn(text)) {
      const c = classifyPhone(text, p);
      let kind = c.kind;
      const first = String(c.name || '').split(/\s+/)[0].toLowerCase();
      const full = String(c.name || '').toLowerCase();
      if (kind === 'other' && (tenantNames.has(full) || (first && tenantNames.has(first)))) kind = 'tenant';
      else if (kind === 'other' && first && staffNames.has(first)) kind = staffNames.get(first);
      else if (kind === 'other' && c.bare && mentionsTenant && rental && tenantNames.size === 0) kind = 'tenant';
      found.push({ digits: p.digits, raw: p.raw, kind, name: c.name || '', note_date: azShortDate(n.created_at), note_id: n.id, visit: !!n.visit });
    }
  });
  return found;
}

const ORDER = { tenant: 0, maintenance: 1, manager: 2, main: 3, other: 4 };
const LABEL = { tenant: 'Tenant', maintenance: 'Maintenance', manager: 'Property manager', main: 'Main contact', owner: 'Owner', requester: 'Requested by', other: 'Contact' };

function parseExtra(x) { try { const v = typeof x === 'string' ? JSON.parse(x || '[]') : (x || []); return Array.isArray(v) ? v : []; } catch { return []; } }

function addListed(list, { phone, role, label, name, scope }) {
  const digits = normPhone(phone);
  if (!digits) return;
  list.push({ digits, raw: String(phone).trim(), role, label, name: String(name || '').trim(), scope: scope || '', source: 'listed' });
}

function contactRole(c) {
  const rl = String(c.role_label || '').trim().toLowerCase();
  if (c.role === 'tenant') return 'tenant';
  if (/maintenance/.test(rl)) return 'maintenance';
  if (c.role === 'property_manager' || /property\s*manag|manager/.test(rl)) return 'manager';
  if (c.role === 'customer' && /owner/.test(rl)) return 'main';
  return 'other';
}
function scopeOf(c, jobId) {
  if (jobId && c.job_id === jobId) return 'job';
  if (c.location_id != null) return 'location';
  return 'customer';
}

function mainRole(cust) {
  const r = cust.main_contact_role;
  if (r === 'tenant') return 'tenant';
  if (r === 'maintenance') return 'maintenance';
  if (r === 'manager') return 'manager';
  return 'main';
}
function mainLabel(cust) {
  const r = mainRole(cust);
  if (r !== 'main') return LABEL[r];
  if (cust.main_contact_role === 'homeowner') return 'Main contact / homeowner';
  if (cust.customer_type === 'residential' && cust.customer_type_source !== 'inferred') return 'Main contact / homeowner';
  return 'Main contact';
}

async function customerRow(env, id) {
  return one(env, 'SELECT c.*, m.name AS manager_name, m.phone AS manager_phone FROM customers c LEFT JOIN customers m ON m.id=c.managed_by WHERE c.id=?', id);
}

function customerListed(cust, contacts, { jobId = null, locationId = null, allLocations = false } = {}) {
  const out = [];
  if (cust.tenant_phone) addListed(out, { phone: cust.tenant_phone, role: 'tenant', label: 'Tenant', name: cust.tenant_name, scope: 'job' });
  for (const c of contacts) {
    const role = contactRole(c);
    const scope = scopeOf(c, jobId);
    const base = c.role_label && role === 'other' ? String(c.role_label).trim() : LABEL[role];
    const label = role === 'tenant' && scope === 'location' ? 'Tenant (location)' : role === 'tenant' && scope === 'job' ? 'Tenant (job)' : base;
    addListed(out, { phone: c.phone, role, label, name: c.name, scope });
    for (const x of parseExtra(c.extra_phones)) addListed(out, { phone: x.number || x.phone, role, label: label + (x.label ? ' · ' + x.label : ' · other'), name: c.name, scope });
  }
  addListed(out, { phone: cust.maintenance_contact_phone, role: 'maintenance', label: 'Maintenance', name: cust.maintenance_contact_name, scope: 'customer' });
  addListed(out, { phone: cust.manager_phone, role: 'manager', label: 'Property manager', name: cust.manager_name, scope: 'customer' });
  const mr = mainRole(cust);
  addListed(out, { phone: cust.phone, role: mr, label: mainLabel(cust), name: cust.main_contact_name || cust.name, scope: 'customer' });
  for (const x of parseExtra(cust.extra_phones)) addListed(out, { phone: x.number || x.phone, role: 'other', label: 'Other phone' + (x.label && !/^primary$/i.test(x.label) ? ' · ' + x.label : ''), name: '', scope: 'customer' });
  return out;
}

function merge(listed, fromNotes) {
  const byNum = new Map();
  const put = e => {
    const cur = byNum.get(e.digits);
    if (!cur) { byNum.set(e.digits, { ...e, labels: [e.label], names: e.name ? [e.name] : [] }); return; }
    // Same note-derived role found in several notes: keep one label, with the newest note's date.
    const base = l => l.replace(/, [A-Z][a-z]{2} \d+\)$/, ')');
    if (!cur.labels.includes(e.label) && !(e.source === 'note' && cur.labels.some(l => base(l) === base(e.label)))) cur.labels.push(e.label);
    if (e.name && !cur.names.some(n => n.toLowerCase() === e.name.toLowerCase())) cur.names.push(e.name);
    if (ORDER[e.role] < ORDER[cur.role]) cur.role = e.role;
    if (cur.source === 'note' && e.source === 'listed') { cur.source = 'listed'; cur.raw = e.raw; }
  };
  listed.forEach(put);
  const listedNums = new Set(listed.map(e => e.digits));
  for (const n of fromNotes) {
    if (listedNums.has(n.digits)) {
      // Already on file: keep the listed label, but remember nothing extra.
      continue;
    }
    const role = n.kind === 'tenant' ? 'tenant' : n.kind === 'maintenance' ? 'maintenance' : n.kind === 'manager' ? 'manager' : 'other';
    const who = n.kind === 'tenant' ? 'Tenant' : n.kind === 'maintenance' ? 'Maintenance' : n.kind === 'manager' ? 'Property manager' : n.kind === 'owner' ? 'Owner' : n.kind === 'requester' ? 'Requested by' : 'Contact';
    const label = who + ' (from ' + (n.visit ? 'visit' : 'job') + ' note' + (n.note_date ? ', ' + n.note_date : '') + ')';
    put({ digits: n.digits, raw: n.raw, role, label, name: n.name, source: 'note', note_date: n.note_date, note_kind: n.kind });
  }
  const items = [...byNum.values()].map(e => ({
    phone: fmtPhone(e.digits, e.raw), tel: e.digits, role: e.role, labels: e.labels, name: e.names.join(' / '),
    source: e.source, note_date: e.source === 'note' ? e.note_date : undefined,
  }));
  items.sort((a, b) => (ORDER[a.role] - ORDER[b.role]) || ((a.source === 'note') - (b.source === 'note')));
  return items;
}

async function jobNotes(env, jobId) {
  const wex = await wexNoteSql(env, 'n');
  // Only notes on THIS job (never other jobs, even at the same location), and never office-only WEX Notes.
  const rows = await all(env, 'SELECT n.id, n.body, n.created_at, n.type FROM notes n WHERE n.job_id=? AND n.deleted_at IS NULL AND NOT ' + wex + ' ORDER BY n.created_at DESC, n.id DESC', jobId);
  const visits = await all(env, "SELECT id, notes AS body, coalesce(updated_at, created_at) AS created_at FROM job_visits WHERE job_id=? AND deleted_at IS NULL AND trim(coalesce(notes,''))<>'' ORDER BY created_at DESC, id DESC", jobId);
  return [...rows, ...visits.map(v => ({ ...v, visit: true }))].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

export async function jobContactPicker(env, actor, { id }) {
  must(actor, 'read');
  const j = await one(env, 'SELECT id, customer_id, location_id, tech_id, tenant_name, tenant_phone, job_number FROM jobs WHERE id=?', id);
  if (!j) throw err('Job not found', 404);
  if(actor.type==='user'&&actor.role==='tech'&&!(await techCanReadJob(env,actor,id)))throw err('Not your job',403);
  const cust = await customerRow(env, j.customer_id);
  const contacts = await all(env, 'SELECT * FROM contacts WHERE job_id=? OR (job_id IS NULL AND customer_id=? AND (location_id IS NULL OR location_id IS ?)) ORDER BY id', id, j.customer_id, j.location_id);
  const listed = customerListed({ ...cust, tenant_phone: j.tenant_phone, tenant_name: j.tenant_name }, contacts, { jobId: id, locationId: j.location_id });
  const notes = await jobNotes(env, id);
  const rental = cust.customer_type === 'property_manager' || cust.customer_type === 'commercial';
  const fromNotes = noteContacts(notes, { rental });
  let items=merge(listed,fromNotes);
  if(actor.type==='user'&&actor.role==='tech'){
    const r=await one(env,"SELECT value FROM settings WHERE key='access_fields'");
    if(r){let fields;try{fields=JSON.parse(r.value).fields;}catch{fields=[];}
      if(Array.isArray(fields)){
        const field=fields.find(f=>f.key==='tenant_phone');
        const allowed=field?.visibility==='team'||field?.visibility==='assigned'&&await techAssignedToJob(env,actor,id);
        if(!allowed)items=items.filter(x=>x.role!=='tenant');
      }
    }
  }
  return { job_id: id, items };
}

export async function customerContactPicker(env, actor, { id, location_id = null }) {
  must(actor, 'read');
  if (actor.type === 'user' && actor.role === 'tech') throw err('Customer-wide records are office only; open the assigned job for site details', 403);
  const cust = await customerRow(env, id);
  if (!cust) throw err('Customer not found', 404);
  // Customer page: contacts on file only (customer-level and location-level). No job notes.
  const contacts = location_id
    ? await all(env, 'SELECT * FROM contacts WHERE job_id IS NULL AND customer_id=? AND (location_id IS NULL OR location_id=?) ORDER BY id', id, location_id)
    : await all(env, 'SELECT * FROM contacts WHERE job_id IS NULL AND customer_id=? ORDER BY id', id);
  const listed = customerListed(cust, contacts, { allLocations: !location_id });
  return { customer_id: id, items: merge(listed, []) };
}
