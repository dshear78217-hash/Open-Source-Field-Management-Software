import * as LS from './list-sort.js';
import { BRAND_TITLE } from '../../public/brand.js';
// Time clock, internal chat (bot-safe compose) and webhook admin. From docs/workflow-brief.md.
import { must, can, err, audit, one, all, num, actorLabel } from './core.js';
import { deliver, emit, EVENTS, retryFailed } from './webhooks.js';
import { getSettings as loadSettings, distanceM } from './engine.js';

const azDay = iso => new Date(Date.parse(iso) - 7 * 3600e3).toISOString().slice(0, 10);
const isUser = a => a.type === 'user';
const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

// ======================= TIME CLOCK =======================
// Punches live in their own table. Job status changes NEVER create, edit or delete a punch.
export async function clock(env, actor, a, ctx) {
  if (!isUser(actor)) throw err('Only people punch the clock (agents cannot)', 403);
  const action = a.action;
  if (!['in', 'out'].includes(action)) throw err('action must be in or out');
  let uid = actor.id, source = 'app', reason = null;
  if (a.user_id && +a.user_id !== actor.id) {   // office entering a punch for someone: needs admin + a reason, flagged as office-entered
    must(actor, 'admin');
    if (!a.reason) throw err('reason is required when entering a punch for someone else');
    uid = +a.user_id; source = 'office'; reason = String(a.reason).slice(0, 300);
    if (!(await one(env, 'SELECT id FROM users WHERE id=? AND active=1', uid))) throw err('User not found', 404);
  }
  const last = await one(env, 'SELECT * FROM time_punches WHERE user_id=? ORDER BY at DESC, id DESC LIMIT 1', uid);
  if (last && last.type === action) throw err(`Already clocked ${action} since ${last.at}`, 409);
  if (!last && action === 'out') throw err('Not clocked in', 409);
  const lat = num(a.lat), lng = num(a.lng);
  const tc = await timeclockSettings(env);
  const s = await loadSettings(env);
  let atShop = null;
  if (lat != null && lng != null && s.shop?.lat != null) atShop = distanceM({ lat, lng }, s.shop) <= (s.shop.radius_m || 200) ? 1 : 0;
  if (tc.require_shop_geofence && source === 'app') {
    if (atShop == null) throw err('Location is required to clock in/out (shop geofence is on). Allow location access and try again.', 409);
    if (atShop === 0) throw err(`You are outside the shop geofence (${s.shop.radius_m || 200} m). Clock ${action} at the shop, or ask the office to enter the punch.`, 409);
  }
  const r = await env.DB.prepare('INSERT INTO time_punches (user_id,type,at,lat,lng,accuracy_m,at_shop,source,reason,entered_by) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING *')
    .bind(uid, action, nowIso(), lat, lng, num(a.accuracy), atShop, source, reason, source === 'office' ? actor.email : null).first();
  await audit(env, actor, ctx, `time.clock_${action}`, 'user', uid, { punch_id: r.id, at_shop: atShop, source, reason });
  return clockStatus(env, actor, { user_id: uid });
}
async function timeclockSettings(env) {
  const r = await one(env, "SELECT value FROM settings WHERE key='timeclock'");
  return { require_shop_geofence: false, ...(r ? JSON.parse(r.value) : {}) };
}
export async function saveTimeclockSettings(env, actor, a, ctx) {
  must(actor, 'admin');
  const s = { ...(await timeclockSettings(env)), require_shop_geofence: !!a.require_shop_geofence };
  await env.DB.prepare("INSERT INTO settings (key,value) VALUES ('timeclock',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(s)).run();
  await audit(env, actor, ctx, 'time.settings', 'settings', null, s);
  return s;
}
function worked(punches, upto) {   // minutes between in/out pairs (an open "in" counts until `upto`)
  let open = null, min = 0;
  for (const p of punches) {
    if (p.type === 'in' && !open) open = p.at;
    else if (p.type === 'out' && open) { min += (Date.parse(p.at) - Date.parse(open)) / 60000; open = null; }
  }
  if (open && upto) min += Math.max(0, (Date.parse(upto) - Date.parse(open)) / 60000);
  return Math.round(min);
}
export async function clockStatus(env, actor, a = {}) {
  const uid = a.user_id ? +a.user_id : actor.id;
  if (!isUser(actor)) throw err('Only people have a time clock', 403);
  if (uid !== actor.id) must(actor, 'admin');
  const today = azDay(nowIso());
  const punches = (await all(env, 'SELECT * FROM time_punches WHERE user_id=? ORDER BY at, id', uid)).filter(p => azDay(p.at) === today);
  const last = punches[punches.length - 1];
  const tc = await timeclockSettings(env);
  return { user_id: uid, clocked_in: !!last && last.type === 'in', since: last?.type === 'in' ? last.at : null, today_minutes: worked(punches, nowIso()), punches, require_shop_geofence: tc.require_shop_geofence };
}
/** Hours (punches) and job time (Actual start/end) side by side, per person, for one Arizona day. */
export async function timeSummary(env, actor, a = {}) {
  must(actor, 'admin');
  const range = LS.dateRange(a);
  if (range.active) {
    const users = await all(env, "SELECT id,name,role FROM users WHERE active=1 AND (role='tech' OR on_schedule=1) ORDER BY name");
    const today = azDay(nowIso());
    const out = [];
    for (const u of users) {
      const punches = (await all(env, 'SELECT * FROM time_punches WHERE user_id=? ORDER BY at, id', u.id)).filter(p => LS.inRange(p.at, range));
      const jobs = (await all(env, "SELECT id,actual_start,actual_end FROM jobs WHERE tech_id=? AND actual_start IS NOT NULL", u.id)).filter(j => LS.inRange(j.actual_start, range));
      const days = new Map();
      for (const p of punches) { const d = azDay(p.at); if (!days.has(d)) days.set(d, []); days.get(d).push(p); }
      let clocked = 0;
      for (const [d, ps] of days) clocked += worked(ps, d === today ? nowIso() : null);
      const jobMin = jobs.reduce((t, j) => t + (j.actual_end ? Math.round((Date.parse(j.actual_end) - Date.parse(j.actual_start)) / 60000) : 0), 0);
      out.push({ user_id: u.id, name: u.name, clocked_in: punches.length > 0 && punches[punches.length - 1].type === 'in', worked_min: clocked, job_min: jobMin, jobs: jobs.length, other_min: Math.max(0, clocked - jobMin), punches });
    }
    return { date: a.date || today, date_range: range, techs: out };
  }
  const day = a.date || azDay(nowIso());
  const users = await all(env, "SELECT id,name,role FROM users WHERE active=1 AND (role='tech' OR on_schedule=1) ORDER BY name");
  const out = [];
  for (const u of users) {
    const punches = (await all(env, 'SELECT * FROM time_punches WHERE user_id=? ORDER BY at, id', u.id)).filter(p => azDay(p.at) === day);
    const jobs = await all(env, "SELECT id,actual_start,actual_end FROM jobs WHERE tech_id=? AND actual_start IS NOT NULL", u.id);
    const mine = jobs.filter(j => azDay(j.actual_start) === day);
    const jobMin = mine.reduce((t, j) => t + (j.actual_end ? Math.round((Date.parse(j.actual_end) - Date.parse(j.actual_start)) / 60000) : 0), 0);
    const clockedMin = worked(punches, day === azDay(nowIso()) ? nowIso() : null);
    out.push({ user_id: u.id, name: u.name, clocked_in: punches.length > 0 && punches[punches.length - 1].type === 'in', worked_min: clockedMin, job_min: jobMin, jobs: mine.length, other_min: Math.max(0, clockedMin - jobMin), punches });
  }
  return { date: day, techs: out };
}

// ======================= WEBHOOK ADMIN =======================
function okUrl(env, url) {
  let u; try { u = new URL(url); } catch { throw err('url is not valid'); }
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && env.DEV_AUTH)) throw err('Webhook URLs must be https:// (http://localhost is allowed in local dev only)');
  return u.toString();
}
export async function listWebhooks(env, actor) {
  must(actor, 'admin');
  const subs = await all(env, 'SELECT id,name,url,events,active,created_by,created_at FROM webhook_subscriptions ORDER BY id DESC');
  for (const s of subs) s.recent = await all(env, 'SELECT id,event,status,response_code,error,attempts,at FROM webhook_deliveries WHERE subscription_id=? ORDER BY id DESC LIMIT 8', s.id);
  return { events: EVENTS, subscriptions: subs, signing: 'X-FSM-Signature: sha256=hex(HMAC_SHA256(secret, `${X-FSM-Timestamp}.${rawBody}`))' };
}
export async function createWebhook(env, actor, a, ctx) {
  must(actor, 'admin');
  if (!a.name) throw err('name is required');
  const url = okUrl(env, a.url);
  const events = !a.events || a.events === '*' ? '*' : (Array.isArray(a.events) ? a.events : String(a.events).split(',')).map(s => s.trim()).filter(Boolean);
  if (events !== '*') for (const e of events) if (!EVENTS.includes(e)) throw err(`unknown event "${e}". Events: ${EVENTS.join(', ')}`);
  const secret = 'whsec_' + [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
  const r = await env.DB.prepare('INSERT INTO webhook_subscriptions (name,url,secret,events,created_by) VALUES (?,?,?,?,?) RETURNING id')
    .bind(a.name, url, secret, events === '*' ? '*' : events.join(','), actorLabel(actor)).first();
  await audit(env, actor, ctx, 'webhook.create', 'webhook', r.id, { name: a.name, url, events });
  return { id: r.id, name: a.name, url, events, secret, note: 'Copy the signing secret now; it is not shown again.' };
}
export async function revokeWebhook(env, actor, a, ctx) {
  must(actor, 'admin');
  await env.DB.prepare('UPDATE webhook_subscriptions SET active=0 WHERE id=?').bind(a.id).run();
  await audit(env, actor, ctx, 'webhook.revoke', 'webhook', a.id);
  return { ok: true };
}
export async function testWebhook(env, actor, a, ctx) {
  must(actor, 'admin');
  const sub = await one(env, 'SELECT * FROM webhook_subscriptions WHERE id=?', a.id);
  if (!sub) throw err('Webhook not found', 404);
  const d = await env.DB.prepare('INSERT INTO webhook_deliveries (subscription_id,event,payload) VALUES (?,?,?) RETURNING id,event,payload')
    .bind(sub.id, 'ping', JSON.stringify({ event: 'ping', at: new Date().toISOString(), data: { hello: 'from ' + BRAND_TITLE } })).first();
  const ok = await deliver(env, sub, d);
  await audit(env, actor, ctx, 'webhook.test', 'webhook', a.id, { ok });
  return { delivered: ok, delivery: await one(env, 'SELECT id,status,response_code,error FROM webhook_deliveries WHERE id=?', d.id) };
}
export async function retryWebhooks(env, actor) { must(actor, 'admin'); return { retried: await retryFailed(env) }; }

// ======================= INTERNAL CHAT (bot-safe compose) =======================
// Rules: nothing posts by accident. A message is a DRAFT until someone presses Send. An integration (AI agent) always posts as itself
// ("<agent> (assistant)"), never as a tech, and can only send a draft that a person approved word-for-word. Sent messages are permanent.
function chatActor(actor) { if (actor.type === 'agent') must(actor, 'chat'); }
async function threadFor(env, actor, id) {
  const t = await one(env, 'SELECT * FROM chat_threads WHERE id=?', id);
  if (!t) throw err('Thread not found', 404);
  if (isUser(actor) && actor.role !== 'admin' && !(await one(env, 'SELECT 1 x FROM chat_members WHERE thread_id=? AND user_id=?', id, actor.id))) throw err('Not your thread', 403);
  return t;
}
export async function listThreads(env, actor) {
  chatActor(actor);
  const rows = isUser(actor) && actor.role !== 'admin'
    ? await all(env, 'SELECT t.* FROM chat_threads t JOIN chat_members m ON m.thread_id=t.id WHERE m.user_id=? ORDER BY t.id', actor.id)
    : await all(env, 'SELECT * FROM chat_threads ORDER BY id');
  for (const t of rows) {
    t.members = await all(env, 'SELECT u.id,u.name FROM chat_members m JOIN users u ON u.id=m.user_id WHERE m.thread_id=?', t.id);
    t.last = await one(env, "SELECT id,sender_name,body,sent_at FROM chat_messages WHERE thread_id=? AND status='sent' ORDER BY id DESC LIMIT 1", t.id);
    t.drafts = (await one(env, "SELECT count(*) n FROM chat_messages WHERE thread_id=? AND status='draft'", t.id)).n;
  }
  return rows;
}
export async function getThread(env, actor, a) {
  chatActor(actor);
  const t = await threadFor(env, actor, a.id);
  // sent messages for everyone; drafts are visible so a person can approve/retract them
  t.messages = await all(env, "SELECT * FROM chat_messages WHERE thread_id=? AND status IN ('sent','draft') ORDER BY id LIMIT 300", t.id);
  t.members = await all(env, 'SELECT u.id,u.name FROM chat_members m JOIN users u ON u.id=m.user_id WHERE m.thread_id=?', t.id);
  return t;
}
export async function composeMessage(env, actor, a, ctx) {
  chatActor(actor);
  const t = await threadFor(env, actor, a.thread_id);
  const body = String(a.body || '').trim();
  if (!body) throw err('body is required');
  const integ = actor.type === 'agent';
  const r = await env.DB.prepare('INSERT INTO chat_messages (thread_id,sender_type,sender_user_id,sender_name,body) VALUES (?,?,?,?,?) RETURNING id')
    .bind(t.id, integ ? 'integration' : 'user', integ ? null : actor.id, integ ? `${actor.name} (assistant)` : actor.name, body).first();
  await audit(env, actor, ctx, 'chat.draft', 'thread', t.id, { message_id: r.id });
  if (a.send && !integ) return sendMessage(env, actor, { id: r.id }, ctx);   // a person's explicit Send button
  return one(env, 'SELECT * FROM chat_messages WHERE id=?', r.id);
}
async function ownDraft(env, actor, id) {
  const m = await one(env, 'SELECT * FROM chat_messages WHERE id=?', id);
  if (!m) throw err('Message not found', 404);
  await threadFor(env, actor, m.thread_id);
  return m;
}
export async function editDraft(env, actor, a, ctx) {
  chatActor(actor);
  const m = await ownDraft(env, actor, a.id);
  if (m.status !== 'draft') throw err('Sent messages cannot be edited', 409);
  if (actor.type === 'agent' ? m.sender_name !== `${actor.name} (assistant)` : m.sender_user_id !== actor.id && actor.role !== 'admin') throw err('Not your draft', 403);
  if (!String(a.body || '').trim()) throw err('body is required');
  await env.DB.prepare('UPDATE chat_messages SET body=?, approved_by=NULL WHERE id=?').bind(String(a.body).trim(), a.id).run();   // editing clears approval
  await audit(env, actor, ctx, 'chat.edit_draft', 'thread', m.thread_id, { message_id: a.id });
  return one(env, 'SELECT * FROM chat_messages WHERE id=?', a.id);
}
export async function approveMessage(env, actor, a, ctx) {
  if (!isUser(actor)) throw err('Only a person can approve wording', 403);
  const m = await ownDraft(env, actor, a.id);
  if (m.status !== 'draft') throw err('Not a draft', 409);
  await env.DB.prepare('UPDATE chat_messages SET approved_by=? WHERE id=?').bind(actor.email, a.id).run();
  await audit(env, actor, ctx, 'chat.approve', 'thread', m.thread_id, { message_id: a.id });
  return one(env, 'SELECT * FROM chat_messages WHERE id=?', a.id);
}
export async function sendMessage(env, actor, a, ctx) {
  chatActor(actor);
  const m = await ownDraft(env, actor, a.id);
  if (m.status !== 'draft') throw err(`Message is already ${m.status}`, 409);
  if (actor.type === 'agent') {
    if (m.sender_name !== `${actor.name} (assistant)`) throw err('Not your draft', 403);
    if (!m.approved_by) throw err('A person must approve this exact wording before an assistant can send it. Ask the tech/office to approve the draft.', 403);
    if (a.expected_body !== undefined && String(a.expected_body).trim() !== m.body) throw err('Draft text changed since approval', 409);
  } else if (m.sender_type === 'user' && m.sender_user_id !== actor.id) throw err('You can only send your own drafts', 403);
  const at = nowIso();
  await env.DB.prepare("UPDATE chat_messages SET status='sent', sent_at=?, approved_by=coalesce(approved_by,?) WHERE id=?").bind(at, isUser(actor) ? actor.email : null, a.id).run();
  await audit(env, actor, ctx, 'chat.send', 'thread', m.thread_id, { message_id: a.id, posted_as: m.sender_name });
  await emit(env, 'message.created', { message_id: a.id, thread_id: m.thread_id, sender_type: m.sender_type, sender_name: m.sender_name, body: m.body, sent_at: at });
  return one(env, 'SELECT * FROM chat_messages WHERE id=?', a.id);
}
export async function retractDraft(env, actor, a, ctx) {
  chatActor(actor);
  const m = await ownDraft(env, actor, a.id);
  if (m.status !== 'draft') throw err('Only drafts can be retracted; sent messages are permanent', 409);
  await env.DB.prepare("UPDATE chat_messages SET status='retracted' WHERE id=?").bind(a.id).run();
  await audit(env, actor, ctx, 'chat.retract', 'thread', m.thread_id, { message_id: a.id });
  return one(env, 'SELECT * FROM chat_messages WHERE id=?', a.id);
}
