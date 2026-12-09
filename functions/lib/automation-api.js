// Admin endpoints for GPS automation + the Reveal poller used by the cron Worker.
import { must, audit } from './core.js';
import { getSettings, simulateTruck, ingest, parseRevealEvents, markIntegration } from './engine.js';
import { revealToken } from './trucks.js';

export async function getAutomation(env, actor) {
  must(actor, 'admin');
  const status = Object.fromEntries(((await env.DB.prepare('SELECT * FROM integration_status').all()).results || []).map(r => [r.key, { value: r.value, at: r.at }]));
  const trucks = (await env.DB.prepare(`SELECT t.id,t.name,t.vehicle_no,u.id tech_id,u.name tech,g.zone,g.zone_since,g.last_at,p.lat,p.lng,p.speed_mph,p.at,p.source
     FROM trucks t LEFT JOIN users u ON u.truck_id=t.id AND (u.role='tech' OR u.on_schedule=1) LEFT JOIN truck_geo_state g ON g.truck_id=t.id LEFT JOIN truck_positions p ON p.truck_id=t.id ORDER BY t.id`).all()).results;
  return {
    settings: await getSettings(env),
    reveal: {
      provider: env.TRUCK_PROVIDER || 'sample',
      credentials_present: !!(env.REVEAL_CLIENT_ID && env.REVEAL_CLIENT_SECRET),
      webhook_secret_set: !!env.REVEAL_WEBHOOK_SECRET,
      location_url_set: !!env.REVEAL_LOCATION_URL,
      last_webhook: status.last_webhook || null, last_poll: status.last_poll || null, last_token: status.last_token || null,
    },
    trucks,
  };
}
export async function saveAutomation(env, actor, body, ctx) {
  must(actor, 'admin');
  const cur = await getSettings(env);
  const { workflow: wfBody, ...rest } = body;
  if (wfBody) {   // workflow switches live under their own settings key (read by status.js)
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='workflow'").first();
    const w = { ...(row ? JSON.parse(row.value) : {}), ...wfBody };
    await env.DB.prepare("INSERT INTO settings (key,value) VALUES ('workflow',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(w)).run();
    cur.workflow = w;
  }
  body = rest;
  const s = { ...cur, ...body, shop: { ...cur.shop, ...(body.shop || {}) },
    rules: Object.fromEntries(Object.entries(cur.rules).map(([k, v]) => [k, { ...v, ...((body.rules || {})[k] || {}) }])) };
  s.default_radius_m = Math.max(30, Math.min(2000, +s.default_radius_m || 75));
  const { workflow: _w, ...toStore } = s;
  await env.DB.prepare("INSERT INTO settings (key,value) VALUES ('automation',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(toStore)).run();
  await audit(env, actor, ctx, 'automation.settings', 'settings', null, s);
  return s;
}
export async function simulate(env, actor, body = {}, ctx) {
  must(actor, 'admin');
  if (body.reset) {
    await env.DB.batch([env.DB.prepare("DELETE FROM truck_positions WHERE source='simulator'"), env.DB.prepare('DELETE FROM truck_geo_state')]);
  }
  const ids = body.all ? (await env.DB.prepare("SELECT DISTINCT truck_id FROM users WHERE active=1 AND (role='tech' OR on_schedule=1) AND truck_id IS NOT NULL").all()).results.map(r => r.truck_id) : [+body.truck_id];
  const out = [];
  for (const id of ids) if (id) out.push(await simulateTruck(env, id, body));
  await audit(env, actor, ctx, 'automation.simulate', 'truck', body.truck_id ?? null, { trucks: ids, results: out.map(o => ({ truck: o.truck_id, actions: o.actions?.length })) });
  return { simulated: true, note: 'SAMPLE track — not real Verizon data. Status changes are logged with source=verizon and tagged [SIMULATED TRACK].', results: out };
}
export async function revealTest(env, actor) {
  must(actor, 'admin');
  try { await revealToken(env); await markIntegration(env, 'last_token', 'ok'); return { ok: true, message: 'Got an OAuth token from Verizon Connect.' }; }
  catch (e) { await markIntegration(env, 'last_token', `error: ${e.message}`); return { ok: false, message: e.message }; }
}
export async function gpsLog(env, actor) {
  must(actor, 'admin');
  return (await env.DB.prepare('SELECT id,truck_id,source,kind,lat,lng,speed_mph,at FROM gps_log ORDER BY id DESC LIMIT 100').all()).results;
}

/** Polling fallback (cron Worker). Pulls each truck's latest location from the Vehicle Update API. */
export async function pollReveal(env) {
  if (!env.REVEAL_CLIENT_ID || !env.REVEAL_LOCATION_URL) { await markIntegration(env, 'last_poll', 'skipped: credentials or REVEAL_LOCATION_URL not set'); return { skipped: true }; }
  const token = await revealToken(env);
  const trucks = (await env.DB.prepare("SELECT id,vehicle_no FROM trucks WHERE active=1 AND vehicle_no IS NOT NULL AND vehicle_no NOT LIKE 'DEMO-%'").all()).results;
  const events = [];
  for (const t of trucks) {
    const r = await fetch(env.REVEAL_LOCATION_URL.replace('{vehicle}', encodeURIComponent(t.vehicle_no)), { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    if (!r.ok) continue;
    const parsed = parseRevealEvents({ ...(await r.json()), VehicleNumber: t.vehicle_no });
    events.push(...parsed);
  }
  const res = await ingest(env, events, 'verizon');
  await markIntegration(env, 'last_poll', `ok: ${events.length} positions`);
  return res;
}
