// On-call schedule (v30). On call is a schedule INDICATOR, not a job or visit type: nothing here touches jobs or visits.
// Table on_call_assignments (migration 0027). Kinds: range (a day or a date range), rotation (weekly roster), swap
// (one-off replacement). Who is on call on date D = the swap covering D, else the range covering D, else the rotation
// covering D. Same-kind overlaps are refused with 409 so there is never more than one candidate per level. If old data
// ever has two at one level anyway, the earliest created (lowest id) wins.
import { err, must, audit, all, one } from './core.js';
import { azToday } from './trucks.js';

export const ON_CALL_KINDS = ['range', 'rotation', 'swap'];
const PRECEDENCE = { swap: 3, range: 2, rotation: 1 };
const OPEN_END = '9999-12-31';
const MAX_WINDOW_DAYS = 120;
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
const dnum = s => Math.round(Date.parse(s + 'T00:00:00Z') / 86400000);
const fromNum = n => new Date(n * 86400000).toISOString().slice(0, 10);
export const addDays = (s, n) => fromNum(dnum(s) + n);
const dow = s => new Date(s + 'T00:00:00Z').getUTCDay();          // 0 = Sunday
const weekStart = s => addDays(s, -((dow(s) + 6) % 7));            // Monday of that week
const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

async function tableReady(env) {
  try { await env.DB.prepare('SELECT 1 FROM on_call_assignments LIMIT 1').all(); return true; } catch { return false; }
}
function parseRotation(r) {
  if (!r) return null;
  if (typeof r === 'object') return r;
  try { return JSON.parse(r); } catch { return null; }
}
/** For a rotation row, the tech on date d (or null when d is not one of its days). */
function rotationTech(row, d) {
  const rot = parseRotation(row.rotation) || {};
  const roster = Array.isArray(rot.roster) && rot.roster.length ? rot.roster.map(Number) : [row.tech_id];
  const days = Array.isArray(rot.days) && rot.days.length ? rot.days.map(Number) : [0, 1, 2, 3, 4, 5, 6];
  if (!days.includes(dow(d))) return null;
  const per = Math.max(1, Math.min(8, +rot.weeks_per_tech || 1));
  const anchor = weekStart(isDate(rot.anchor) ? rot.anchor : row.start_date);
  const weeks = Math.floor((dnum(weekStart(d)) - dnum(anchor)) / 7);
  const idx = ((Math.floor(weeks / per) % roster.length) + roster.length) % roster.length;
  return roster[idx];
}
function techOn(row, d) {
  if (d < row.start_date || d > row.end_date) return null;
  return row.kind === 'rotation' ? rotationTech(row, d) : row.tech_id;
}
async function techMap(env) {
  const rows = await all(env, 'SELECT id, name, nickname, color, active FROM users');
  return Object.fromEntries(rows.map(u => [u.id, u]));
}
const shortName = u => u ? (u.nickname || String(u.name || '').split(/\s+/)[0] || u.name) : null;

/** Effective on-call tech per day in [from, to]. */
async function effective(env, from, to) {
  if (!(await tableReady(env))) return { rows: [], days: [] };
  const rows = await all(env, 'SELECT * FROM on_call_assignments WHERE start_date<=? AND end_date>=? ORDER BY id', to, from);
  const users = await techMap(env);
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    let win = null;
    for (const r of rows) {
      const t = techOn(r, d); if (!t) continue;
      if (!win || PRECEDENCE[r.kind] > PRECEDENCE[win.r.kind]) win = { r, t };   // ties: lowest id (earliest) stays
    }
    const u = win ? users[win.t] : null;
    days.push(win ? { date: d, tech_id: win.t, tech: u?.name || null, nickname: u?.nickname || null, short: shortName(u), color: u?.color || null,
      kind: win.r.kind, assignment_id: win.r.id, note: win.r.note || null } : { date: d, tech_id: null });
  }
  return { rows, days, users };
}
function decorate(r, users) {
  const rot = parseRotation(r.rotation);
  const u = users[r.tech_id];
  return { ...r, rotation: rot, open_ended: r.end_date === OPEN_END, tech: u?.name || null, nickname: u?.nickname || null, short: shortName(u),
    roster: rot?.roster ? rot.roster.map(id => ({ id: +id, name: users[id]?.name || null, short: shortName(users[id]) })) : undefined };
}

/** GET /on-call?from=&to= — assignments touching the window + the effective tech for every day. Any signed-in user. */
export async function listOnCall(env, actor, a = {}) {
  must(actor, 'read');
  const from = a.from || azToday(), to = a.to || addDays(from, 13);
  if (!isDate(from) || !isDate(to)) throw err('from/to must be YYYY-MM-DD');
  if (to < from) throw err('to must be on or after from');
  if (dnum(to) - dnum(from) > MAX_WINDOW_DAYS) throw err(`window is limited to ${MAX_WINDOW_DAYS} days`);
  const { rows, days, users } = await effective(env, from, to);
  return { from, to, timezone: 'America/Phoenix', precedence: ['swap', 'range', 'rotation'],
    assignments: rows.map(r => decorate(r, users || {})), days, ready: !!users };
}
/** Effective on-call for one date (Arizona). */
export async function onCallFor(env, date) {
  const { days } = await effective(env, date, date);
  const d = days[0];
  return d && d.tech_id ? d : null;
}
/** GET /on-call/today */
export async function onCallToday(env, actor, a = {}) {
  must(actor, 'read');
  const date = a.date && isDate(a.date) ? a.date : azToday();
  return { date, timezone: 'America/Phoenix', on_call: await onCallFor(env, date) };
}

async function assertTech(env, id) {
  const t = await one(env, "SELECT id FROM users WHERE id=? AND active=1 AND (role='tech' OR on_schedule=1)", +id);
  if (!t) throw err(`tech ${id} is not an active technician (or is not on the schedule)`, 400);
}
function overlaps(a, b) { return a.start_date <= b.end_date && b.start_date <= a.end_date; }

/** PUT /on-call — create (no id) or update (id) a range, rotation or swap. Admin. */
export async function setOnCall(env, actor, a = {}, ctx) {
  must(actor, 'admin');
  if (!(await tableReady(env))) throw err('On-call schedule needs database update 0027 (wrangler d1 migrations apply)', 409);
  const id = a.id != null ? +a.id : null;
  const prev = id ? await one(env, 'SELECT * FROM on_call_assignments WHERE id=?', id) : null;
  if (id && !prev) throw err('On-call assignment not found', 404);
  const kind = String(a.kind ?? prev?.kind ?? 'range').trim().toLowerCase();
  if (!ON_CALL_KINDS.includes(kind)) throw err(`kind must be one of ${ON_CALL_KINDS.join(', ')}`);
  const start = a.start_date ?? a.date ?? prev?.start_date;
  let end = a.end_date !== undefined ? a.end_date : (a.date && !a.start_date ? a.date : prev?.end_date);
  if (!isDate(start)) throw err('start_date (or date) must be YYYY-MM-DD');
  if (kind === 'rotation' && (end === undefined || end === null || end === '')) end = OPEN_END;
  if (end === undefined || end === null || end === '') end = start;
  if (!isDate(end)) throw err('end_date must be YYYY-MM-DD');
  if (end < start) throw err('end_date must be on or after start_date');
  if (kind === 'swap' && dnum(end) - dnum(start) > 30) throw err('a swap covers at most 31 days; use a range for longer');
  let rotation = null, techId = a.tech_id != null ? +a.tech_id : prev?.tech_id;
  if (kind === 'rotation') {
    const raw = parseRotation(a.rotation !== undefined ? a.rotation : prev?.rotation) || {};
    const roster = (Array.isArray(raw.roster) && raw.roster.length ? raw.roster : (techId ? [techId] : [])).map(Number).filter(Boolean);
    if (!roster.length) throw err('rotation.roster (tech ids in order) is required');
    if (roster.length > 20) throw err('rotation.roster is limited to 20 techs');
    for (const t of new Set(roster)) await assertTech(env, t);
    const days = Array.isArray(raw.days) && raw.days.length ? [...new Set(raw.days.map(Number))].filter(n => n >= 0 && n <= 6).sort() : [0, 1, 2, 3, 4, 5, 6];
    if (!days.length) throw err('rotation.days must be day numbers 0 (Sun) to 6 (Sat)');
    const per = Math.max(1, Math.min(8, +raw.weeks_per_tech || 1));
    const anchor = isDate(raw.anchor) ? raw.anchor : start;
    rotation = JSON.stringify({ roster, days, weeks_per_tech: per, anchor });
    techId = roster[0];
  } else {
    if (!techId) throw err('tech_id is required');
    await assertTech(env, techId);
  }
  const clash = (await all(env, 'SELECT * FROM on_call_assignments WHERE kind=? AND start_date<=? AND end_date>=? AND id!=? ORDER BY id', kind, end, start, id || 0))[0];
  if (clash) throw err(`That overlaps another ${kind} (#${clash.id}, ${clash.start_date} to ${clash.end_date === OPEN_END ? 'open-ended' : clash.end_date}). Edit or delete it first${kind === 'range' ? ', or add a swap to change a single day' : ''}.`, 409, { conflict_id: clash.id });
  const note = a.note !== undefined ? (a.note ? String(a.note).slice(0, 500) : null) : (prev?.note ?? null);
  const at = nowIso();
  let row;
  if (prev) {
    row = await env.DB.prepare('UPDATE on_call_assignments SET tech_id=?, start_date=?, end_date=?, kind=?, rotation=?, note=?, updated_at=? WHERE id=? RETURNING *')
      .bind(techId, start, end, kind, rotation, note, at, id).first();
  } else {
    row = await env.DB.prepare('INSERT INTO on_call_assignments (tech_id, start_date, end_date, kind, rotation, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?) RETURNING *')
      .bind(techId, start, end, kind, rotation, note, actor.type === 'user' ? actor.id : null, at).first();
  }
  await audit(env, actor, ctx, prev ? 'on_call.update' : 'on_call.create', 'on_call', row.id, { kind, tech_id: techId, start_date: start, end_date: end, rotation: rotation ? JSON.parse(rotation) : undefined, before: prev || undefined });
  return { assignment: decorate(row, await techMap(env)) };
}

/** DELETE /on-call/{id}. Deleting a swap falls back to the range/rotation underneath. Admin. */
export async function deleteOnCall(env, actor, a = {}, ctx) {
  must(actor, 'admin');
  if (!(await tableReady(env))) throw err('On-call assignment not found', 404);
  const prev = await one(env, 'SELECT * FROM on_call_assignments WHERE id=?', +a.id);
  if (!prev) throw err('On-call assignment not found', 404);
  await env.DB.prepare('DELETE FROM on_call_assignments WHERE id=?').bind(prev.id).run();
  await audit(env, actor, ctx, 'on_call.delete', 'on_call', prev.id, prev);
  return { deleted: prev.id };
}
