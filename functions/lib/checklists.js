// Checklists: named templates (e.g. "Fall Gas Split System Inspection") with typed items, attached to jobs (and optionally an invoice).
// Item types: checkbox | pass_fail | text | number (with a unit). Each answer records who completed it and when.
import { must, err, audit, one, all, actorLabel, techAssignedToJob } from './core.js';

export const ITEM_TYPES = ['checkbox', 'pass_fail', 'text', 'number', 'dropdown'];
const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const s = v => (v === undefined || v === null ? '' : String(v).trim());
export function normType(t) {
  const x = s(t).toLowerCase().replace(/[\s/_-]+/g, '');
  if (['passfail', 'pf', 'passfailna', 'passorfail', 'passfailnotapplicable'].includes(x)) return 'pass_fail';
  if (['number', 'numeric', 'reading', 'measurement', 'measure', 'decimal', 'integer', 'value'].includes(x)) return 'number';
  if (/dropdown|select|picklist/.test(x)) return 'dropdown';
  if (['dropdown', 'select', 'choice', 'picklist', 'pick', 'options', 'list'].includes(x)) return 'dropdown';
  if (['text', 'note', 'notes', 'string', 'comment', 'freetext', 'longtext', 'shorttext'].includes(x)) return 'text';
  return 'checkbox';
}
/** One item from a template payload: a string, or { label|text|name|title, type, unit, required, help, wex_id, position }. */
export function normItem(it, i) {
  if (typeof it === 'string') return s(it) ? { label: s(it).slice(0, 300), item_type: 'checkbox', unit: null, required: 0, help: null, wex_id: null, position: i } : null;
  if (!it || typeof it !== 'object') return null;
  const label = s(it.label ?? it.item ?? it.text ?? it.name ?? it.title ?? it.description).slice(0, 300);
  if (!label) return null;
  const type = normType(it.type ?? it.item_type ?? it.kind);
  let options = it.options ?? it.dropdown_options ?? it.choices ?? null;
  if (typeof options === 'string') options = options.split(/[|;\n]/);
  options = Array.isArray(options) ? options.map(x => s(typeof x === 'object' ? x?.label ?? x?.value : x)).filter(Boolean).slice(0, 60) : null;
  return { label, item_type: type === 'checkbox' && options?.length ? 'dropdown' : type, options: options?.length ? options : null, unit: type === 'number' && s(it.unit ?? it.units) ? s(it.unit ?? it.units).slice(0, 20) : null,
    required: it.required === true || it.required === 1 || it.required === '1' || it.required === 'true' ? 1 : 0, help: s(it.help ?? it.hint ?? it.instructions) || null,
    wex_id: s(it.wex_id ?? it.id) || null, position: Number.isFinite(+it.position) ? +it.position : i };
}

/**
 * Find the existing template item this payload row refers to.
 * Order: wex_id, then item id, then position, then the first unused matching label
 * (WEX allows two items to share a label).
 */
export function takeItem(have, raw, it, used = new Set()) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const wid = String(it?.wex_id || obj.wex_id || obj.template_item_wex_id || obj.item_wex_id || '').trim();
  if (wid) { const h = have.find(x => x.wex_id === wid); if (h) { used.add(h.id); return h; } }
  if (obj.id != null && obj.id !== '') { const h = have.find(x => x.id === +obj.id); if (h) { used.add(h.id); return h; } }
  const pos = obj.position ?? obj.index ?? obj.order;
  if (pos !== undefined && pos !== null && pos !== '') {
    const h = have.find(x => x.position === +pos); if (h) { used.add(h.id); return h; }
  }
  const label = String(it?.label || obj.label || obj.item || obj.name || obj.title || '').trim().toLowerCase();
  if (label) {
    const h = have.find(x => !used.has(x.id) && String(x.label || '').toLowerCase() === label);
    if (h) { used.add(h.id); return h; }
  }
  return null;
}

/** Templates created before typed items only have the JSON list of strings; give them rows once. */
export async function ensureItems(env, checklistId) {
  const n = await one(env, 'SELECT count(*) n FROM checklist_items WHERE checklist_id=?', checklistId);
  if (n.n) return;
  const c = await one(env, 'SELECT items FROM checklists WHERE id=?', checklistId);
  let arr = []; try { arr = JSON.parse(c?.items || '[]'); } catch { arr = []; }
  let pos = 0;
  for (const label of arr) { const it = normItem(label, pos); if (it) await env.DB.prepare('INSERT OR IGNORE INTO checklist_items (checklist_id,position,label,item_type) VALUES (?,?,?,?)').bind(checklistId, pos++, it.label, 'checkbox').run(); }
}
/** Keep the old checklists.items JSON (labels only) in step for anything that still reads it. */
export async function syncLegacyItems(env, checklistId) {
  const rows = await all(env, 'SELECT label FROM checklist_items WHERE checklist_id=? AND active=1 ORDER BY position,id', checklistId);
  await env.DB.prepare('UPDATE checklists SET items=? WHERE id=?').bind(JSON.stringify(rows.map(r => r.label)), checklistId).run();
}
const parseOpts = v => { try { const a = JSON.parse(v || 'null'); return Array.isArray(a) ? a : null; } catch { return null; } };
const itemRow = r => ({ options: parseOpts(r.options), id: r.id, position: r.position, label: r.label, type: r.item_type, unit: r.unit, required: !!r.required, help: r.help, wex_id: r.wex_id, active: !!r.active });
export async function templateFull(env, c) {
  await ensureItems(env, c.id);
  const items = (await all(env, 'SELECT * FROM checklist_items WHERE checklist_id=? ORDER BY position,id', c.id)).map(itemRow);
  return { id: c.id, wex_id: c.wex_id || null, name: c.name, description: c.description || null, active: !!c.active, attach_to: c.attach_to || 'job', auto_add: !!c.auto_add, suggest_on_job_types: !!c.auto_add, expected_item_count: c.expected_item_count ?? null, items_pending: !items.some(i => i.active) && !!(c.expected_item_count > 0),
    applies_to_types: (c.applies_to_types || '').split(',').map(x => x.trim()).filter(Boolean), items, item_count: items.filter(i => i.active).length };
}
export async function listTemplates(env, actor, a = {}) {
  must(actor, 'read');
  const q = s(a.q).toLowerCase();
  const rows = (await all(env, `SELECT * FROM checklists ${a.all === '1' || a.all === true ? '' : 'WHERE active=1'} ORDER BY name`)).filter(c => !q || `${c.name} ${c.applies_to_types || ''} ${c.description || ''}`.toLowerCase().includes(q));
  return Promise.all(rows.map(c => templateFull(env, c)));
}
export async function getTemplate(env, actor, { id }) {
  must(actor, 'read');
  const c = await one(env, 'SELECT * FROM checklists WHERE id=? OR wex_id=?', Number.isFinite(+id) ? +id : -1, String(id));
  if (!c) throw err('Checklist template not found', 404);
  return templateFull(env, c);
}

/** Create or update a template. Matches id, wex_id, then name. Items match on wex_id, then id, then position, then the first unused matching label (duplicate labels are allowed); new ones are appended; nothing is ever deleted (set active:false). */
export async function saveTemplate(env, actor, a, ctx) { must(actor, 'admin'); return upsertTemplate(env, actor, a, ctx); }
/** Same without the role check (the WEX importer has its own `import` scope check). */
export async function upsertTemplate(env, actor, a, ctx) {
  let c = a.id ? await one(env, 'SELECT * FROM checklists WHERE id=?', +a.id) : null;
  if (!c && s(a.wex_id)) c = await one(env, 'SELECT * FROM checklists WHERE wex_id=?', s(a.wex_id));
  if (!c && s(a.name)) c = await one(env, 'SELECT * FROM checklists WHERE name=? COLLATE NOCASE', s(a.name));
  if (!c && !s(a.name)) throw err('name is required');
  const types = a.applies_to_types === undefined ? undefined : (Array.isArray(a.applies_to_types) ? a.applies_to_types : String(a.applies_to_types).split(',')).map(x => s(x)).filter(Boolean).join(',');
  if (a.attach_to !== undefined && !['job', 'invoice', 'both'].includes(a.attach_to)) throw err('attach_to must be job, invoice or both');
  if (!c) {
    const r = await env.DB.prepare('INSERT INTO checklists (name,applies_to_types,items,wex_id,description,active,attach_to,auto_add,expected_item_count) VALUES (?,?,?,?,?,?,?,?,?) RETURNING id')
      .bind(s(a.name), types ?? null, '[]', s(a.wex_id) || null, s(a.description) || null, a.active === false ? 0 : 1, a.attach_to || 'job', a.auto_add === false ? 0 : 1, Number.isFinite(+a.expected_item_count) && a.expected_item_count !== null ? Math.max(0, Math.round(+a.expected_item_count)) : null).first();
    c = await one(env, 'SELECT * FROM checklists WHERE id=?', r.id);
    await audit(env, actor, ctx, 'checklist.template.create', 'checklist', c.id, { name: c.name });
  } else {
    const set = [], b = [];
    const put = (col, v) => { if (v !== undefined) { set.push(`${col}=?`); b.push(v); } };
    put('name', s(a.name) || undefined); put('description', a.description === undefined ? undefined : (s(a.description) || null)); put('applies_to_types', types);
    put('active', a.active === undefined ? undefined : (a.active ? 1 : 0)); put('attach_to', a.attach_to); put('auto_add', a.auto_add === undefined ? undefined : (a.auto_add ? 1 : 0));
    if (s(a.wex_id) && !c.wex_id) put('wex_id', s(a.wex_id));
    put('expected_item_count', a.expected_item_count === undefined || a.expected_item_count === null || !Number.isFinite(+a.expected_item_count) ? undefined : Math.max(0, Math.round(+a.expected_item_count)));
    if (set.length) { await env.DB.prepare(`UPDATE checklists SET ${set.join(',')} WHERE id=?`).bind(...b, c.id).run(); await audit(env, actor, ctx, 'checklist.template.update', 'checklist', c.id, a); }
  }
  if (Array.isArray(a.items)) {
    await ensureItems(env, c.id);
    const have = await all(env, 'SELECT * FROM checklist_items WHERE checklist_id=?', c.id);
    let pos = have.reduce((m, r) => Math.max(m, r.position), -1) + 1;
    const used = new Set();
    for (const [i, raw] of a.items.entries()) {
      const it = normItem(raw, i); if (!it) continue;
      const ex = takeItem(have, raw, it, used);
      if (ex) {
        const set = [], b = [];
        const chg = (col, v, cur) => { if (v !== undefined && v !== null && String(v) !== String(cur ?? '')) { set.push(`${col}=?`); b.push(v); } };
        if (typeof raw === 'object') { if (raw.type !== undefined || raw.item_type !== undefined || raw.kind !== undefined || it.options) chg('item_type', it.item_type, ex.item_type); if (it.options && JSON.stringify(it.options) !== (ex.options || '')) { set.push('options=?'); b.push(JSON.stringify(it.options)); } chg('unit', it.unit, ex.unit); chg('help', it.help, ex.help); chg('required', typeof raw.required !== 'undefined' ? it.required : undefined, ex.required); if (it.wex_id && !ex.wex_id) chg('wex_id', it.wex_id, ''); if (raw.active === false) chg('active', 0, ex.active); if (raw.active === true) chg('active', 1, ex.active); }
        if (set.length) await env.DB.prepare(`UPDATE checklist_items SET ${set.join(',')} WHERE id=?`).bind(...b, ex.id).run();
      } else {
        await env.DB.prepare('INSERT INTO checklist_items (checklist_id,position,label,item_type,unit,required,help,wex_id,options) VALUES (?,?,?,?,?,?,?,?,?)').bind(c.id, pos++, it.label, it.item_type, it.unit, it.required, it.help, it.wex_id, it.options ? JSON.stringify(it.options) : null).run();
      }
    }
    await syncLegacyItems(env, c.id);
  }
  return templateFull(env, await one(env, 'SELECT * FROM checklists WHERE id=?', c.id));
}

// ---------- instances on jobs ----------
export async function instanceFull(env, jc) {
  const tpl = await one(env, 'SELECT * FROM checklists WHERE id=?', jc.checklist_id);
  await ensureItems(env, jc.checklist_id);
  const items = await all(env, 'SELECT i.*, r.id rid, r.checked, r.result, r.value_text, r.value_number, r.note, r.completed_by, r.completed_by_user_id, r.completed_at, r.skipped FROM checklist_items i LEFT JOIN checklist_results r ON r.item_id=i.id AND r.job_checklist_id=? WHERE i.checklist_id=? AND (i.active=1 OR r.id IS NOT NULL) ORDER BY i.position,i.id', jc.id, jc.checklist_id);
  const out = items.map(r => ({ ...itemRow(r), checked: !!r.checked, result: r.result || null, value_text: r.value_text ?? null, value_number: r.value_number ?? null, note: r.note || null, skipped: !!r.skipped,
    completed_by: r.completed_by || null, completed_at: r.completed_at || null, answered: answered(r) }));
  const act = out.filter(i => i.active);
  const legacyState = {}; act.forEach((i, idx) => { if (i.answered) legacyState[idx] = true; });
  const siblings = await all(env, 'SELECT id FROM job_checklists WHERE job_id=? AND checklist_id=? ORDER BY id', jc.job_id, jc.checklist_id);
  const instanceNumber = siblings.findIndex(r => +r.id === +jc.id) + 1;
  // v40.31.0: copies of one template on a job are labeled #1, #2, ...
  const displayName = siblings.length > 1 ? tpl?.name + ' #' + instanceNumber : tpl?.name;
  return { id: jc.id, wex_id: jc.wex_id || null, checklist_id: jc.checklist_id, name: tpl?.name, display_name: displayName, instance_number: instanceNumber, instance_count: siblings.length, description: tpl?.description || null, job_id: jc.job_id, document_id: jc.document_id || null,
    imported_status: jc.imported_status || null,
    comment: jc.comment || null, document_ids: [...new Set([jc.document_id, ...(await all(env, 'SELECT document_id FROM job_checklist_docs WHERE job_checklist_id=?', jc.id)).map(x => x.document_id)].filter(Boolean))], status: jc.imported_status === 'complete' ? 'complete' : (jc.status || 'open'), completed_by: jc.completed_by || null, completed_at: jc.completed_at || null, created_at: jc.created_at || null,
    items: out, labels: act.map(i => i.label), state: legacyState,
    done: act.filter(i => i.answered && !i.skipped).length, skipped: act.filter(i => i.skipped).length, total: act.length, required_open: act.filter(i => i.required && !i.answered).length };
}
function answered(r) {
  if (r.skipped) return true;
  if (r.item_type === 'dropdown') return !!s(r.value_text) || !!r.checked;
  if (r.item_type === 'number') return r.value_number !== null && r.value_number !== undefined;
  if (r.item_type === 'text') return !!s(r.value_text);
  if (r.item_type === 'pass_fail') return !!r.result;
  if (r.item_type === 'checkbox') return !!r.checked;   // text/data input alone does not complete it
  return !!r.checked;
}
export async function jobChecklists(env, job_id) {
  const rows = await all(env, 'SELECT * FROM job_checklists WHERE job_id=? ORDER BY id', job_id);
  return Promise.all(rows.map(r => instanceFull(env, r)));
}
async function jobAccess(env, actor, job_id, scope = 'read') {
  const j = await one(env, 'SELECT id,tech_id,job_number,type,customer_id FROM jobs WHERE id=?', job_id);
  if (!j) throw err('Job not found', 404);
  if (actor.type === 'user' && actor.role === 'tech') {
    // v40.29.0: a tech assigned only to one of the job's visits can see the job; let that tech read its checklists too.
    if (j.tech_id !== actor.id && !(await one(env, 'SELECT 1 x FROM job_techs WHERE job_id=? AND user_id=?', job_id, actor.id))
        && !(scope === 'read' && await techAssignedToJob(env, actor, j.id))) throw err('Not your job', 403);
  } else must(actor, scope);
  return j;
}

export async function attachTemplate(env, jobId, checklistId, { document_id = null, by = null, wex_id = null, byInstance = false, instanceId = null, anotherCopy = false } = {}) {
  const ex = byInstance
    ? (instanceId != null ? await one(env, 'SELECT * FROM job_checklists WHERE id=? AND job_id=? AND checklist_id=?', instanceId, jobId, checklistId) : null)
    : await one(env, 'SELECT * FROM job_checklists WHERE job_id=? AND checklist_id=? ORDER BY id', jobId, checklistId);
  if (byInstance && instanceId != null && !ex) throw err('That checklist is not on this job', 404);
  // v40.31.0: "Add another copy" always creates a new instance. Copies added by hand get their own
  // FSM-COPY-... identifier so the one-untagged-copy rule (unique index job_checklists_untagged) still holds.
  if (anotherCopy && !byInstance) {
    const n = (await one(env, 'SELECT count(*) n FROM job_checklists WHERE job_id=? AND checklist_id=?', jobId, checklistId)).n;
    if (n > 0) {
      const copyId = 'FSM-COPY-' + crypto.randomUUID();
      const r = await env.DB.prepare('INSERT INTO job_checklists (job_id,checklist_id,document_id,wex_id,created_at,created_by) VALUES (?,?,?,?,?,?) RETURNING id').bind(jobId, checklistId, document_id, copyId, nowIso(), by).first();
      return { id: r.id, created: true, copy: true };
    }
  }
  if (ex) {
    const set = [], b = [];
    if (document_id && !ex.document_id) { set.push('document_id=?'); b.push(document_id); }
    if (wex_id && !ex.wex_id) { set.push('wex_id=?'); b.push(wex_id); }
    if (set.length) await env.DB.prepare(`UPDATE job_checklists SET ${set.join(',')} WHERE id=?`).bind(...b, ex.id).run();
    return { id: ex.id, created: false };
  }
  const r = await env.DB.prepare('INSERT INTO job_checklists (job_id,checklist_id,document_id,wex_id,created_at,created_by) VALUES (?,?,?,?,?,?) RETURNING id').bind(jobId, checklistId, document_id, wex_id, nowIso(), by).first();
  return { id: r.id, created: true };
}
/** Checklists are never attached silently. Templates carry job-type rules (applies_to_types, active while auto_add=1) and a job gets SUGGESTIONS only when its type
 *  (app type or its label, e.g. SYSTEM CHECKUP) clearly matches a rule; a person accepts them (one, several, all) or adds one from the searchable picker. */
const normKey = v => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export async function suggestFor(env, job) {
  const keys = new Set([normKey(job.type), normKey(job.label)].filter(Boolean));
  if (!keys.size) return [];
  const have = new Set((await all(env, 'SELECT checklist_id FROM job_checklists WHERE job_id=?', job.id)).map(r => r.checklist_id));
  const dismissed = new Set((await all(env, 'SELECT checklist_id FROM checklist_dismissals WHERE job_id=?', job.id)).map(r => r.checklist_id));
  const out = [];
  for (const c of await all(env, "SELECT * FROM checklists WHERE active=1 AND auto_add=1 AND attach_to IN ('job','both') ORDER BY name")) {
    if (have.has(c.id) || dismissed.has(c.id)) continue;
    const rules = (c.applies_to_types || '').split(',').map(normKey).filter(Boolean);
    const hit = rules.find(r => keys.has(r)); if (!hit) continue;
    const n = (await one(env, 'SELECT count(*) n FROM checklist_items WHERE checklist_id=? AND active=1', c.id)).n;
    out.push({ checklist_id: c.id, name: c.name, item_count: n || c.expected_item_count || 0, items_pending: !n && c.expected_item_count > 0, because: `job type "${hit}" is on this template's rule list` });
  }
  return out;
}
export async function suggestions(env, actor, { job_id }) {
  const j = await jobAccess(env, actor, job_id, 'read');
  const job = await one(env, 'SELECT id,type,label FROM jobs WHERE id=?', j.id);
  return { job_id: j.id, items: await suggestFor(env, job) };
}
/** Accept suggested checklists: body { checklist_ids: [...] } or { all: true }. Returns the job's checklists. */
export async function acceptSuggestions(env, actor, a, ctx) {
  const j = await jobAccess(env, actor, a.job_id, 'schedule');
  const job = await one(env, 'SELECT id,type,label FROM jobs WHERE id=?', j.id);
  const sug = await suggestFor(env, job);
  const want = a.all ? sug : sug.filter(x => (a.checklist_ids || []).map(Number).includes(x.checklist_id));
  if (!want.length) throw err('Nothing to accept: those checklists are not suggested for this job', 409);
  for (const w of want) { await attachTemplate(env, j.id, w.checklist_id, { by: actorLabel(actor) }); await audit(env, actor, ctx, 'checklist.attach', 'job', j.id, { number: j.job_number, checklist_id: w.checklist_id, name: w.name, via: 'accepted suggestion' }); }
  return jobChecklists(env, j.id);
}
/** "Not for this job": stop suggesting these (checklist_ids) or all of them. */
export async function dismissSuggestions(env, actor, a, ctx) {
  const j = await jobAccess(env, actor, a.job_id, 'schedule');
  const job = await one(env, 'SELECT id,type,label FROM jobs WHERE id=?', j.id);
  const sug = await suggestFor(env, job);
  const ids = a.all ? sug.map(x => x.checklist_id) : (a.checklist_ids || []).map(Number);
  for (const id of ids) await env.DB.prepare('INSERT OR IGNORE INTO checklist_dismissals (job_id,checklist_id) VALUES (?,?)').bind(j.id, id).run();
  await audit(env, actor, ctx, 'checklist.suggestion_dismissed', 'job', j.id, { number: j.job_number, checklist_ids: ids });
  return { job_id: j.id, items: await suggestFor(env, job) };
}
async function editableChecklist(env, j, a) {
  if (a.job_checklist_id !== undefined && a.job_checklist_id !== null) {
    const jc = await one(env, 'SELECT * FROM job_checklists WHERE id=? AND job_id=?', a.job_checklist_id, j.id);
    if (!jc || (a.checklist_id != null && +a.checklist_id !== +jc.checklist_id)) throw err('That checklist is not on this job', 404);
    return jc;
  }
  const rows = await all(env, 'SELECT * FROM job_checklists WHERE job_id=? AND checklist_id=? ORDER BY id', j.id, a.checklist_id);
  if (rows.length > 1) throw err('This job has several instances of this checklist. Send job_checklist_id to choose one.', 409);
  return rows[0] || null;
}

/** Checklist-level fields: comment, completed_by (a staff name) and which invoices / proposals it is attached to. */
export async function updateJobChecklist(env, actor, a, ctx) {
  const j = await jobAccess(env, actor, a.job_id, 'schedule');
  const jc = await editableChecklist(env, j, a);
  if (!jc) throw err('That checklist is not on this job', 404);
  const set = [], b = [];
  if (a.comment !== undefined) { set.push('comment=?'); b.push(s(a.comment).slice(0, 4000) || null); }
  if (a.completed_by !== undefined) { set.push('completed_by=?'); b.push(s(a.completed_by).slice(0, 80) || null); }
  if (set.length) await env.DB.prepare(`UPDATE job_checklists SET ${set.join(',')} WHERE id=?`).bind(...b, jc.id).run();
  if (Array.isArray(a.document_ids)) for (const d of a.document_ids) {
    const doc = await one(env, 'SELECT id,job_id FROM documents WHERE id=?', +d); if (!doc || doc.job_id !== j.id) throw err(`Document ${d} is not on this job`, 409);
    await env.DB.prepare('INSERT OR IGNORE INTO job_checklist_docs (job_checklist_id,document_id) VALUES (?,?)').bind(jc.id, doc.id).run();
  }
  await audit(env, actor, ctx, 'checklist.update', 'job', j.id, { number: j.job_number, checklist_id: jc.checklist_id, job_checklist_id: jc.id, comment: a.comment !== undefined, completed_by: a.completed_by, document_ids: a.document_ids });
  return instanceFull(env, await one(env, 'SELECT * FROM job_checklists WHERE id=?', jc.id));
}
/** Retired: invoices no longer pull checklists in silently. */
export async function autoAttachToJob() { /* intentionally does nothing: see suggestions() */ }
export async function autoAttachToDocument() { /* intentionally does nothing */ }

export async function attachChecklist(env, actor, a, ctx) {
  const j = await jobAccess(env, actor, a.job_id, 'schedule');
  const c = await one(env, 'SELECT id,name FROM checklists WHERE id=? OR name=? COLLATE NOCASE OR wex_id=?', a.checklist_id ?? -1, a.name ?? '', a.wex_id ?? '\u0000');
  if (!c) throw err('Checklist not found', 404);
  let doc = null;
  if (a.document_id) { doc = await one(env, 'SELECT id,job_id FROM documents WHERE id=?', a.document_id); if (!doc || doc.job_id !== j.id) throw err('That document is not on this job', 409); }
  const another = a.another_copy === true || a.another_copy === 'true' || a.another_copy === 1;
  const r = await attachTemplate(env, j.id, c.id, { document_id: doc?.id || null, by: actorLabel(actor), anotherCopy: another });
  await audit(env, actor, ctx, 'checklist.attach', 'job', j.id, { number: j.job_number, checklist_id: c.id, name: c.name, document_id: doc?.id || null, already: !r.created, another_copy: !!r.copy, job_checklist_id: r.id });
  return jobChecklists(env, j.id);
}

/** Answer one item. Body: item_id (or index), and per type: checked | result (pass|fail|na) | value / value_number / value_text, note. checked:false with no value clears the answer. */
export async function setChecklistItem(env, actor, a, ctx) {
  const j = await jobAccess(env, actor, a.job_id, 'schedule');
  const jc = await editableChecklist(env, j, a);
  if (!jc) throw err('That checklist is not on this job', 404);
  await ensureItems(env, jc.checklist_id);
  let item = null;
  if (a.item_id) item = await one(env, 'SELECT * FROM checklist_items WHERE id=? AND checklist_id=?', a.item_id, jc.checklist_id);
  else if (a.index !== undefined) item = (await all(env, 'SELECT * FROM checklist_items WHERE checklist_id=? AND active=1 ORDER BY position,id', jc.checklist_id))[+a.index] || null;
  if (!item) throw err('item_id (or a valid index) is required', 400);
  const done = a.done === undefined ? a.checked : a.done;
  const by = actor.type === 'user' ? (actor.name || actor.email) : actorLabel(actor);
  const row = { checked: 0, result: null, value_text: null, value_number: null, skipped: 0 };
  if (a.skipped === true) row.skipped = 1;
  else if (item.item_type === 'checkbox') { row.checked = done === true || a.checked === true ? 1 : 0; const dv = s(a.value_text ?? a.value ?? a.text ?? a.data ?? a.data_input); if (dv) row.value_text = dv.slice(0, 2000); }  // data input is stored even when unchecked; only checked counts as done
  else if (item.item_type === 'dropdown') {
    const v = s(a.value_text ?? a.value);
    const opts = parseOpts(item.options);
    if (v) { if (opts?.length && !opts.some(o => o.toLowerCase() === v.toLowerCase())) throw err(`${item.label}: choose one of ${opts.join(', ')}`); row.value_text = (opts?.find(o => o.toLowerCase() === v.toLowerCase()) || v).slice(0, 500); row.checked = 1; }
  }
  if (row.skipped || item.item_type === 'checkbox' || item.item_type === 'dropdown') { /* handled above */ }
  else if (item.item_type === 'pass_fail') {
    const r = s(a.result ?? (done === true ? 'pass' : undefined)).toLowerCase();
    if (r && !['pass', 'fail', 'na'].includes(r)) throw err('result must be pass, fail or na');
    if (r) { row.result = r; row.checked = 1; }
  } else if (item.item_type === 'number') {
    const v = a.value_number ?? a.value;
    if (v !== undefined && v !== null && v !== '') { if (!Number.isFinite(+v)) throw err(`${item.label}: value must be a number${item.unit ? ' (' + item.unit + ')' : ''}`); row.value_number = +v; row.checked = 1; }
  } else if (item.item_type === 'text') {
    const v = s(a.value_text ?? a.value);
    if (v) { row.value_text = v.slice(0, 2000); row.checked = 1; }
  }
  const cleared = !row.checked && !row.skipped;
  const note = a.note === undefined ? undefined : (s(a.note).slice(0, 1000) || null);
  const ex = await one(env, 'SELECT id,note FROM checklist_results WHERE job_checklist_id=? AND item_id=?', jc.id, item.id);
  const at = nowIso(), uid = actor.type === 'user' ? actor.id : null;
  if (ex) await env.DB.prepare('UPDATE checklist_results SET skipped=?,checked=?,result=?,value_text=?,value_number=?,note=?,completed_by=?,completed_by_user_id=?,completed_at=? WHERE id=?')
    .bind(row.skipped, row.checked, row.result, row.value_text, row.value_number, note === undefined ? ex.note : note, cleared ? null : by, cleared ? null : uid, cleared ? null : at, ex.id).run();
  else await env.DB.prepare('INSERT INTO checklist_results (job_checklist_id,item_id,skipped,checked,result,value_text,value_number,note,completed_by,completed_by_user_id,completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(jc.id, item.id, row.skipped, row.checked, row.result, row.value_text, row.value_number, note ?? null, cleared ? null : by, cleared ? null : uid, cleared ? null : at).run();
  const inst = await refreshStatus(env, jc.id, by);
  await audit(env, actor, ctx, 'checklist.item', 'job', j.id, { number: j.job_number, checklist_id: jc.checklist_id, job_checklist_id: jc.id, item: item.label, type: item.item_type, done: !cleared, skipped: !!row.skipped, result: row.result, value: row.value_number ?? row.value_text });
  return inst;
}
/** complete when every required item is answered (or, when nothing is required, every item) */
export async function refreshStatus(env, jobChecklistId, by) {
  const jc = await one(env, 'SELECT * FROM job_checklists WHERE id=?', jobChecklistId);
  const inst = await instanceFull(env, jc);
  const act = inst.items.filter(i => i.active);
  const need = act.some(i => i.required) ? act.filter(i => i.required) : act;
  // v40.31.0: an imported checklist that WEX marked complete is complete, even when the FSM template
  // has extra items WEX never answered. Checklists filled out in FSM keep the item rule.
  const complete = jc.imported_status === 'complete' || (need.length > 0 && need.every(i => i.answered));
  const st = complete ? 'complete' : 'open';
  if (st !== jc.status) {
    await env.DB.prepare('UPDATE job_checklists SET status=?, completed_by=?, completed_at=? WHERE id=?').bind(st, complete ? (jc.completed_by || by) : jc.completed_by, complete ? nowIso() : null, jc.id).run();
    inst.status = st; inst.completed_by = complete ? by : null; inst.completed_at = complete ? nowIso() : null;
  }
  // keep the legacy {"idx":true} state in step
  await env.DB.prepare('UPDATE job_checklists SET state=? WHERE id=?').bind(JSON.stringify(inst.state), jc.id).run();
  return inst;
}
/** old endpoint: tick by index */
export const toggleChecklistItem = (env, actor, a, ctx) => setChecklistItem(env, actor, { ...a, done: a.done !== false }, ctx);

export async function listJobChecklists(env, actor, { job_id }) { await jobAccess(env, actor, job_id, 'read'); return { job_id: +job_id, items: await jobChecklists(env, job_id) }; }
export async function listDocumentChecklists(env, actor, { id }) {
  must(actor, 'read');
  const d = await one(env, 'SELECT id,job_id FROM documents WHERE id=?', id); if (!d) throw err('Document not found', 404);
  const rows = await all(env, 'SELECT * FROM job_checklists WHERE document_id=? OR id IN (SELECT job_checklist_id FROM job_checklist_docs WHERE document_id=?) ORDER BY id', id, id);
  return { document_id: d.id, items: await Promise.all(rows.map(r => instanceFull(env, r))) };
}
export async function listCustomerChecklists(env, actor, { customer_id }) {
  must(actor, 'read');
  const rows = await all(env, 'SELECT jc.*, j.job_number FROM job_checklists jc JOIN jobs j ON j.id=jc.job_id WHERE j.customer_id=? ORDER BY jc.id DESC LIMIT 200', +customer_id);
  const items = []; for (const r of rows) items.push({ ...(await instanceFull(env, r)), job_no: r.job_number });
  return { customer_id: +customer_id, items };
}
