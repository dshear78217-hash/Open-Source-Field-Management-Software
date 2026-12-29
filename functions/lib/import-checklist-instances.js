import { all, one } from './core.js';

const text = v => v === undefined || v === null ? undefined : (String(v).trim() || undefined);
const obj = v => v && typeof v === 'object' && !Array.isArray(v);

export function checklistAlias(w) {
  const t = text(w);
  if (!t) return undefined;
  if (/^\d+$/.test(t)) return 'CK-' + t;
  if (/^CK-\d+$/.test(t)) return t.slice(3);
  return undefined;
}

export function createChecklistMatcher(env, { dry, errors, warnings }) {
  let cache = null, migrated = null, seq = 0;
  async function rows() {
    if (!cache) cache = (await all(env, 'SELECT * FROM job_checklists ORDER BY id')).map(r => ({ ...r }));
    return cache;
  }
  async function canStoreMultiple() {
    if (migrated !== null) return migrated;
    const r = await one(env, "SELECT name FROM sqlite_master WHERE type='index' AND name='job_checklists_job_template'");
    migrated = !!r;
    return migrated;
  }

  async function findWex(w) {
    const list = await rows(), id = text(w);
    if (!id) return null;
    const exact = list.find(r => text(r.wex_id) === id);
    if (exact) return exact;
    const alias = checklistAlias(id);
    return alias ? (list.find(r => text(r.wex_id) === alias) || null) : null;
  }

  async function prepare(payload) {
    if (payload.checklists !== undefined && payload.checklists !== null && !Array.isArray(payload.checklists)) {
      errors.push({ record: 'checklist', error: 'checklists must be an array' });
      return [];
    }
    const out = (payload.checklists || []).map(c => obj(c) ? { ...c } : c);
    for (const [i, c] of out.entries()) {
      if (!obj(c)) continue;
      if (c.wex_id !== undefined && c.wex_id !== null && typeof c.wex_id !== 'string' && !(typeof c.wex_id === 'number' && Number.isFinite(c.wex_id))) {
        errors.push({ record: 'checklist', index: i, error: 'checklist wex_id must be text or a number' });
        c.__skipChecklist = true;
      }
      if (c.checklist_results !== undefined) {
        if (!Array.isArray(c.checklist_results) || c.checklist_results.some(r => !obj(r))) {
          errors.push({ record: 'checklist', index: i, error: 'checklists[].checklist_results must be an array of answer objects' });
          c.__skipChecklist = true;
        } else c.__extraResults = [...c.checklist_results];
      }
      const wid = text(c.wex_id);
      if (wid && !c.__skipChecklist) {
        const existing = await findWex(wid);
        if (existing) {
          if (!text(c.job_wex_id) && !text(c.job_number) && !text(c.invoice_wex_id) && !text(c.document_wex_id)) c.__existingJobId = existing.job_id;
          if (!text(c.template_wex_id) && !text(c.template?.wex_id) && !text(c.template_name) && !text(c.template?.name) && !text(c.name) && !text(c.title))
            c.__existingTemplateId = existing.checklist_id;
        }
      }
    }

    const top = payload.checklist_results;
    if (top === undefined) return out;
    const groups = [];
    if (Array.isArray(top)) {
      for (const [index, r] of top.entries()) {
        if (!obj(r)) { errors.push({ record: 'checklist_result', index, error: 'each checklist result must be an object' }); continue; }
        const key = text(r.checklist_wex_id);
        if (!key) { errors.push({ record: 'checklist_result', index, error: 'checklist_wex_id is required' }); continue; }
        const answer = { ...r };
        delete answer.checklist_wex_id;
        groups.push({ key, index, answer });
      }
    } else if (obj(top)) {
      for (const [key, answers] of Object.entries(top)) {
        if (!text(key) || !Array.isArray(answers) || answers.some(r => !obj(r))) {
          errors.push({ record: 'checklist_result', error: 'checklist_results keyed by checklist wex_id must contain arrays of answer objects' });
          continue;
        }
        for (const answer of answers) groups.push({ key: text(key), index: 0, answer: { ...answer } });
      }
    } else {
      errors.push({ record: 'checklist_result', error: 'checklist_results must be an array or an object keyed by checklist wex_id' });
      return out;
    }

    for (const { key, index, answer } of groups) {
      if (answer.item_id !== undefined && answer.id === undefined) answer.id = answer.item_id;
      let target = out.findLast(c => obj(c) && !c.__skipChecklist && text(c.wex_id) === key);
      if (!target) {
        const alias = checklistAlias(key);
        if (alias) target = out.findLast(c => obj(c) && !c.__skipChecklist && text(c.wex_id) === alias);
      }
      if (!target) {
        const existing = await findWex(key);
        if (!existing) {
          errors.push({ record: 'checklist_result', index, checklist_wex_id: key, error: 'checklist_wex_id did not match a checklist' });
          continue;
        }
        target = { wex_id: key, __existingJobId: existing.job_id, __existingTemplateId: existing.checklist_id, __extraResults: [] };
        out.push(target);
      }
      (target.__extraResults ||= []).push(answer);
    }
    return out;
  }

  async function resolve(wid, jid, tid) {
    const list = await rows();
    const exact = await findWex(wid);
    if (exact) {
      if (String(exact.job_id) !== String(jid) || String(exact.checklist_id) !== String(tid)) {
        errors.push({ record: 'checklist', wex_id: wid, error: 'this checklist wex_id already belongs to a different job or template' });
        return { error: true };
      }
      return { inst: exact, adopt: false };
    }
    const same = list.filter(r => String(r.job_id) === String(jid) && String(r.checklist_id) === String(tid));
    if (same.length === 1 && !text(same[0].wex_id)) return { inst: same[0], adopt: true };
    if (same.length && !(await canStoreMultiple())) {
      errors.push({ record: 'checklist', wex_id: wid, error: 'multiple checklist instances require database migration 0044_checklist_instances.sql' });
      return { error: true };
    }
    const legacy = same.filter(r => /^CK-\d+-/.test(text(r.wex_id) || ''));
    if (legacy.length && /^CK-\d+$|^\d+$/.test(wid)) {
      warnings.push({ record: 'checklist', wex_id: wid, code: 'legacy_checklist_exists',
        warning: 'Creating another checklist instance beside an existing checklist with a legacy job/template identifier. To update the original checklist, send its existing wex_id.',
        existing_wex_ids: legacy.map(r => r.wex_id) });
    }
    return { inst: null, adopt: false };
  }

  async function remember(c, inst, jid, tid, wid) {
    const list = await rows();
    if (inst) {
      if (wid && !text(inst.wex_id) && text(c.wex_id)) inst.wex_id = wid;
      return inst;
    }
    const r = { id: 'dry-checklist:' + (++seq), job_id: jid, checklist_id: tid, wex_id: wid || null, document_id: null };
    list.push(r);
    return r;
  }

  return { prepare, resolve, remember, rows };
}
