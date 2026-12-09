// v40.3 Maintenance plans (PPP): two visits a year in customer-picked summer and winter windows.
// Office (admin) enrolls from the plan page or the customer profile. Office-only upcoming list + alert.
import { must, err, audit, one, all, actorLabel } from './core.js';
import { azToday } from './trucks.js';

export const SUMMER_MONTHS = ['04', '05', '06', '07', '08', '09'];
export const WINTER_MONTHS = ['10', '11', '12', '01', '02', '03'];
export const UPCOMING_DAYS = 30;
const mm = v => (v == null || v === '') ? null : String(v).padStart(2, '0');
const isAdmin = actor => actor && actor.type === 'user' && actor.role === 'admin';
function mustOffice(actor) { if (!isAdmin(actor)) throw err('Office only', 403); }

export function checkWindows(summer, winter) {
  const s = mm(summer), w = mm(winter);
  if (!SUMMER_MONTHS.includes(s)) throw err('Pick a summer window (April to September)');
  if (!WINTER_MONTHS.includes(w)) throw err('Pick a winter window (October to March)');
  return { s, w };
}

/** First day of the next window month on or after `from` (strict: after from's month). */
export function nextWindowDue(from, summer, winter, strict = false) {
  const y = +from.slice(0, 4), cur = from.slice(0, 7);
  const c = [];
  for (const yy of [y, y + 1, y + 2]) for (const m of [mm(summer), mm(winter)]) if (m) c.push(`${yy}-${m}`);
  const pick = c.sort().find(x => strict ? x > cur : x >= cur);
  return pick ? `${pick}-01` : null;
}

export async function enrollPlan(env, actor, a, ctx) {
  mustOffice(actor);
  const cid = +a.customer_id;
  if (!cid) throw err('customer_id is required');
  const c = await one(env, 'SELECT id, name FROM customers WHERE id=?', cid);
  if (!c) throw err('Customer not found', 404);
  const { s, w } = checkWindows(a.summer_window, a.winter_window);
  const dup = await one(env, 'SELECT id FROM agreements WHERE customer_id=? AND active=1', cid);
  if (dup) throw err('This customer already has an active plan. Change its windows instead.', 409, { agreement_id: dup.id });
  let loc = a.location_id ? +a.location_id : null;
  if (!loc) loc = (await one(env, 'SELECT id FROM locations WHERE customer_id=? ORDER BY id LIMIT 1', cid))?.id ?? null;
  const today = azToday();
  const due = nextWindowDue(today, s, w);
  const r = await env.DB.prepare(`INSERT INTO agreements (customer_id,location_id,plan_name,visits_per_year,price,start_date,next_visit_due,summer_window,winter_window,alert_days,enrolled_by,enrolled_at)
      VALUES (?,?,?,2,?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(cid, loc, (a.plan_name || 'PPP').slice(0, 60), a.price == null || a.price === '' ? null : +a.price, today, due, s, w,
      Math.min(60, Math.max(1, +a.alert_days || 14)), actorLabel(actor), new Date().toISOString()).first();
  await audit(env, actor, ctx, 'plan.enroll', 'agreement', r.id, { customer_id: cid, summer_window: s, winter_window: w });
  return one(env, 'SELECT * FROM agreements WHERE id=?', r.id);
}

export async function updatePlan(env, actor, a, ctx) {
  mustOffice(actor);
  const g = await one(env, 'SELECT * FROM agreements WHERE id=?', +a.id);
  if (!g) throw err('Plan not found', 404);
  if (a.active === false || a.active === 0) {
    await env.DB.prepare('UPDATE agreements SET active=0 WHERE id=?').bind(g.id).run();
    await audit(env, actor, ctx, 'plan.end', 'agreement', g.id, {});
    return one(env, 'SELECT * FROM agreements WHERE id=?', g.id);
  }
  const { s, w } = checkWindows(a.summer_window ?? g.summer_window, a.winter_window ?? g.winter_window);
  const open = await one(env, "SELECT id FROM jobs WHERE agreement_id=? AND job_status='opened' AND status NOT IN ('complete','canceled')", g.id);
  const due = open ? g.next_visit_due : nextWindowDue(azToday(), s, w);
  await env.DB.prepare('UPDATE agreements SET summer_window=?, winter_window=?, next_visit_due=?, alert_days=? WHERE id=?')
    .bind(s, w, due, Math.min(60, Math.max(1, +a.alert_days || g.alert_days || 14)), g.id).run();
  await audit(env, actor, ctx, 'plan.update', 'agreement', g.id, { summer_window: s, winter_window: w });
  return one(env, 'SELECT * FROM agreements WHERE id=?', g.id);
}

/** Office-only: active plans whose next visit is within `days` and not booked yet. alert=true inside alert_days, until acknowledged. */
export async function upcomingPlanVisits(env, actor, a = {}) {
  mustOffice(actor);
  const days = Math.min(365, Math.max(1, +a.days || UPCOMING_DAYS));
  const today = azToday();
  const rows = await all(env, `SELECT g.id, g.customer_id, g.plan_name, g.next_visit_due, g.summer_window, g.winter_window, g.alert_days, g.alert_ack_for,
      c.name customer, l.address, CAST(julianday(g.next_visit_due) - julianday(?) AS INTEGER) days_until
    FROM agreements g JOIN customers c ON c.id=g.customer_id LEFT JOIN locations l ON l.id=g.location_id
    WHERE g.active=1 AND g.next_visit_due IS NOT NULL AND g.next_visit_due <= date(?, '+' || ? || ' days')
      AND NOT EXISTS (SELECT 1 FROM jobs WHERE agreement_id=g.id AND status NOT IN ('complete','canceled') AND job_status='opened')
    ORDER BY g.next_visit_due, g.id LIMIT 200`, today, today, days);
  for (const r of rows) r.alert = r.days_until <= (r.alert_days || 14) && r.alert_ack_for !== r.next_visit_due;
  return { today, days, count: rows.length, alerts: rows.filter(r => r.alert).length, items: rows };
}

export async function ackPlanAlert(env, actor, a, ctx) {
  mustOffice(actor);
  const g = await one(env, 'SELECT id, next_visit_due FROM agreements WHERE id=?', +a.id);
  if (!g) throw err('Plan not found', 404);
  await env.DB.prepare('UPDATE agreements SET alert_ack_for=? WHERE id=?').bind(g.next_visit_due, g.id).run();
  await audit(env, actor, ctx, 'plan.alert_ack', 'agreement', g.id, { for: g.next_visit_due });
  return { ok: true, id: g.id, alert_ack_for: g.next_visit_due };
}
