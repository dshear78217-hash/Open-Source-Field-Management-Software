// Rules engine: turns truck GPS points into TECH status changes (idle / en_route / at_job / complete).
// Respects the one-active-job-per-tech rule (see status.js): GPS never starts a second active job; when a job
// goes At Job, the tech's other active jobs get a Done suggestion; Complete chains the next job to En Route.
//   en_route : truck moving (>= min speed) outside the shop and every job geofence for dwell_s,
//              while the tech has no job on site  -> next scheduled job today becomes En route
//   on_site  : truck inside a job's geofence (slow) for dwell_s -> that job becomes On site
//   exit_done: truck outside an On-site job's geofence for dwell_s -> "looks done" suggestion
//              (or Done automatically if auto_complete is on)
// Manual override always wins: the engine only moves a job forward, and skips any job whose
// auto_status = 0 (set when the office/tech moves a job backward/cancels it, or pauses automation).
import { azToday } from './trucks.js';
import { applyTechStatus, ORDER, ACTIVE } from './status.js';

export const DEFAULT_SETTINGS = {
  enabled: true, default_radius_m: 75,
  shop: { label: 'Shop', lat: 32.254, lng: -110.944, radius_m: 200 },
  workflow: { next_job_en_route: true, prompt_invoice_dictation: true },
  rules: { en_route: { on: true, dwell_s: 60, min_speed_mph: 5 },
           on_site: { on: true, dwell_s: 120, max_speed_mph: 3 },
           exit_done: { on: true, dwell_s: 180, auto_complete: false } },
};

export async function getSettings(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key='automation'").first();
  const s = row ? JSON.parse(row.value) : {};
  const wfRow = await env.DB.prepare("SELECT value FROM settings WHERE key='workflow'").first();
  return { ...DEFAULT_SETTINGS, ...s, workflow: { ...DEFAULT_SETTINGS.workflow, ...(wfRow ? JSON.parse(wfRow.value) : {}) }, shop: { ...DEFAULT_SETTINGS.shop, ...s.shop },
    rules: Object.fromEntries(Object.entries(DEFAULT_SETTINGS.rules).map(([k, v]) => [k, { ...v, ...(s.rules || {})[k] }])) };
}

export function distanceM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const secs = (a, b) => (Date.parse(b) - Date.parse(a)) / 1000;

async function setStatus(env, job, status, pt, note) {
  const sim = pt.source === 'simulator' ? ' [SIMULATED TRACK]' : '';
  try {
    const r = await applyTechStatus(env, job, status, { source: 'verizon', lat: pt.lat, lng: pt.lng, at: pt.at, note: note + sim });
    if (r.next_job) { const nj = (pt.jobs || []).find(x => x.id === r.next_job.id); if (nj) nj.status = 'en_route'; }
    return { job_id: job.id, status, note, next_job: r.next_job?.id, suggested_done_for: r.suggestions };
  } catch (e) {   // e.g. one-active-job guard: never fight the rules, just record why GPS did nothing
    return { job_id: job.id, skipped: e.message };
  }
}

/** Process one GPS point. pt = {truck_id, lat, lng, speed_mph, heading, at, source, kind, raw} */
export async function processPoint(env, pt, settings) {
  settings = settings || await getSettings(env);
  const stamp = Date.parse(pt.at || '');
  if (!Number.isFinite(stamp) || !Number.isFinite(pt.lat) || !Number.isFinite(pt.lng) || Math.abs(pt.lat)>90 || Math.abs(pt.lng)>180)
    return [{ skipped: 'Invalid or missing GPS timestamp/coordinates' }];
  pt.at = new Date(stamp).toISOString();
  const prev = await env.DB.prepare('SELECT at FROM truck_positions WHERE truck_id=?').bind(pt.truck_id).first();
  if (pt.source !== 'simulator' && (stamp < Date.now()-5*60e3 || stamp > Date.now()+60e3 || (prev && stamp <= Date.parse(prev.at))))
    return [{ skipped: 'Stale, duplicate or out-of-order GPS sample' }];
  pt.speed_mph = Number(pt.speed_mph || 0);
  const actions = [];
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO truck_positions (truck_id,lat,lng,heading,speed_mph,at,source) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(truck_id) DO UPDATE SET lat=excluded.lat,lng=excluded.lng,heading=excluded.heading,speed_mph=excluded.speed_mph,at=excluded.at,source=excluded.source`)
      .bind(pt.truck_id, pt.lat, pt.lng, pt.heading ?? null, pt.speed_mph, pt.at, pt.source || 'verizon'),
    env.DB.prepare('INSERT INTO gps_log (truck_id,source,kind,lat,lng,speed_mph,at,raw) VALUES (?,?,?,?,?,?,?,?)')
      .bind(pt.truck_id, pt.source || 'verizon', pt.kind || 'gps', pt.lat, pt.lng, pt.speed_mph, pt.at, pt.raw ? JSON.stringify(pt.raw).slice(0, 2000) : null),
    env.DB.prepare('DELETE FROM gps_log WHERE id < (SELECT MAX(id) - 2000 FROM gps_log)'),
  ]);
  if (!settings.enabled) return actions;

  // Truck -> tech -> today's jobs (assigned to that truck or that tech).
  const tech = await env.DB.prepare("SELECT id,name FROM users WHERE truck_id=? AND active=1 AND (role='tech' OR on_schedule=1)").bind(pt.truck_id).first();
  const day = new Date(Date.parse(pt.at) - 7 * 3600_000).toISOString().slice(0, 10);
  const jobs = (await env.DB.prepare(`SELECT j.id,j.status,j.tech_id,j.approval,j.auto_status,j.geofence_radius_m,j.scheduled_start,l.lat,l.lng,l.geofence_radius_m location_radius_m
      FROM jobs j LEFT JOIN locations l ON l.id=j.location_id
      WHERE substr(j.scheduled_start,1,10)=? AND (j.truck_id=? OR j.tech_id=?) AND j.status!='canceled' AND j.job_status='opened' AND j.approval IS NULL
      ORDER BY j.scheduled_start`).bind(day, pt.truck_id, tech?.id ?? -1).all()).results;

  pt.jobs = jobs;
  let st = await env.DB.prepare('SELECT * FROM truck_geo_state WHERE truck_id=?').bind(pt.truck_id).first()
    || { truck_id: pt.truck_id, zone: null, zone_since: null, moving_since: null, exit_job_id: null, exit_since: null };

  // Which zone is the truck in? Closest job geofence wins, then the shop.
  let zone = null, zoneJob = null, best = Infinity;
  for (const j of jobs) {
    if (j.lat == null || j.status === 'complete') continue;
    const d = distanceM(pt, j), r = j.geofence_radius_m || j.location_radius_m || settings.default_radius_m;
    if (d <= r && d < best) { best = d; zone = `job:${j.id}`; zoneJob = j; }
  }
  if (!zone && settings.shop?.lat != null && distanceM(pt, settings.shop) <= (settings.shop.radius_m || 200)) zone = 'shop';

  if (zone !== st.zone) {
    // Left an On-site job's geofence -> start the exit timer.
    if (st.zone?.startsWith('job:')) {
      const prev = jobs.find(j => `job:${j.id}` === st.zone);
      if (prev?.status === 'at_job') { st.exit_job_id = prev.id; st.exit_since = pt.at; }
    }
    st.zone = zone; st.zone_since = pt.at;
  }
  if (zoneJob && st.exit_job_id === zoneJob.id) { st.exit_job_id = null; st.exit_since = null; } // came back

  const R = settings.rules;
  // Rule: on_site
  if (R.on_site.on && zoneJob && zoneJob.auto_status && ORDER[zoneJob.status] < ORDER.at_job
      && pt.speed_mph <= R.on_site.max_speed_mph && secs(st.zone_since, pt.at) >= R.on_site.dwell_s) {
    actions.push(await setStatus(env, zoneJob, 'at_job', pt, `Auto: truck inside ${Math.round(best)} m of the service address for ${Math.round(secs(st.zone_since, pt.at))} s`));
  }
  // Rule: exit_done
  if (st.exit_job_id && R.exit_done.on && secs(st.exit_since, pt.at) >= R.exit_done.dwell_s) {
    const j = jobs.find(x => x.id === st.exit_job_id);
    if (j && j.status === 'at_job' && j.auto_status) {
      if (R.exit_done.auto_complete) {
        actions.push(await setStatus(env, j, 'complete', pt, `Auto: truck left the job site ${Math.round(secs(st.exit_since, pt.at))} s ago (auto-complete on)`));
      } else {
        const open = await env.DB.prepare("SELECT id FROM job_suggestions WHERE job_id=? AND kind='done' AND resolved IS NULL").bind(j.id).first();
        if (!open) {
          await env.DB.prepare("INSERT INTO job_suggestions (job_id,kind,lat,lng,at) VALUES (?,'done',?,?,?)").bind(j.id, pt.lat, pt.lng, pt.at).run();
          await env.DB.prepare("INSERT INTO job_events (job_id,status,note,source,lat,lng,at) VALUES (?,NULL,?,'verizon',?,?,?)")
            .bind(j.id, 'Truck left the job site. Suggested: mark Done (needs confirmation).' + (pt.source === 'simulator' ? ' [SIMULATED TRACK]' : ''), pt.lat, pt.lng, pt.at).run();
          actions.push({ job_id: j.id, suggestion: 'done' });
        }
      }
    }
    st.exit_job_id = null; st.exit_since = null;
  }
  // Rule: en_route
  const onSiteNow = jobs.some(j => ACTIVE.includes(j.status));   // one active job per tech
  if (!zone && pt.speed_mph >= R.en_route.min_speed_mph) { st.moving_since = st.moving_since || pt.at; }
  else if (zone) { st.moving_since = null; }
  if (R.en_route.on && !onSiteNow && st.moving_since && secs(st.moving_since, pt.at) >= R.en_route.dwell_s) {
    const next = jobs.find(j => j.status === 'idle' && j.auto_status);
    if (next) {
      actions.push(await setStatus(env, next, 'en_route', pt, `Auto: truck left ${st.exit_job_id || jobs.some(j => j.status === 'complete') ? 'previous job' : 'shop'} and is moving (${Math.round(pt.speed_mph)} mph)`));
    }
  }
  st.last_at = pt.at;
  await env.DB.prepare(`INSERT INTO truck_geo_state (truck_id,zone,zone_since,moving_since,exit_job_id,exit_since,last_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(truck_id) DO UPDATE SET zone=excluded.zone,zone_since=excluded.zone_since,moving_since=excluded.moving_since,
    exit_job_id=excluded.exit_job_id,exit_since=excluded.exit_since,last_at=excluded.last_at`)
    .bind(pt.truck_id, st.zone, st.zone_since, st.moving_since, st.exit_job_id, st.exit_since, st.last_at).run();
  return actions;
}

// ---- Reveal payload parsing (webhook + poll). Field names are tolerant until the real shape is confirmed. ----
export function parseRevealEvents(body) {
  const items = Array.isArray(body) ? body : (body?.Data || body?.data || body?.events || [body]);
  return items.map(e => {
    const lat = e.Latitude ?? e.latitude ?? e.Location?.Latitude ?? e.location?.lat;
    const lng = e.Longitude ?? e.longitude ?? e.Location?.Longitude ?? e.location?.lng;
    const vehicle = e.VehicleNumber ?? e.vehicleNumber ?? e.VehicleId ?? e.vehicleId ?? e.vehicle;
    const alert = e.AlertType ?? e.alertType ?? e.EventType ?? e.eventType ?? null;
    return { vehicle: vehicle != null ? String(vehicle) : null, lat: Number(lat), lng: Number(lng),
      speed_mph: Number(e.Speed ?? e.speed ?? e.SpeedMph ?? 0), heading: e.Heading ?? e.heading ?? null,
      at: e.UpdateUTC ?? e.updateUtc ?? e.EventDateTime ?? e.eventDateTime ?? e.at ?? null,
      kind: alert ? `alert:${alert}` : 'gps', raw: e };
  }).filter(p => p.vehicle && Number.isFinite(p.lat) && Number.isFinite(p.lng));
}

export async function ingest(env, events, source = 'verizon') {
  const trucks = (await env.DB.prepare('SELECT id,vehicle_no FROM trucks').all()).results;
  const settings = await getSettings(env);
  const out = [];
  for (const e of events) {
    const t = trucks.find(t => t.vehicle_no && t.vehicle_no === e.vehicle);
    if (!t) { out.push({ vehicle: e.vehicle, skipped: 'no truck with this vehicle number' }); continue; }
    out.push({ truck_id: t.id, actions: await processPoint(env, { ...e, truck_id: t.id, source }, settings) });
  }
  return out;
}

export async function markIntegration(env, key, value) {
  await env.DB.prepare("INSERT INTO integration_status (key,value,at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, at=excluded.at")
    .bind(key, value).run();
}

// ---- Simulator: replays a sample track for a truck (shop/previous spot -> next job -> dwell -> leave). ----
export async function simulateTruck(env, truckId, opts = {}) {
  const settings = await getSettings(env);
  const tech = await env.DB.prepare("SELECT id FROM users WHERE truck_id=? AND active=1 AND (role='tech' OR on_schedule=1)").bind(truckId).first();
  const day = azToday();
  const job = await env.DB.prepare(`SELECT j.id,l.lat,l.lng FROM jobs j JOIN locations l ON l.id=j.location_id
     WHERE substr(j.scheduled_start,1,10)=? AND (j.truck_id=? OR j.tech_id=?) AND j.status IN ('idle','en_route')
     ORDER BY j.scheduled_start LIMIT 1`).bind(day, truckId, tech?.id ?? -1).first();
  if (!job || job.lat == null) return { truck_id: truckId, note: 'no scheduled job with coordinates today' };
  const cur = await env.DB.prepare('SELECT lat,lng FROM truck_positions WHERE truck_id=?').bind(truckId).first();
  const start = cur && distanceM(cur, job) > 600 ? cur : settings.shop;
  const step = 30; // seconds between simulated GPS pings
  const pts = [];
  const add = (lat, lng, speed) => pts.push({ lat, lng, speed_mph: speed });
  for (let i = 0; i < 4; i++) add(start.lat, start.lng, 0);                         // parked
  for (let i = 1; i <= 14; i++) { const f = i / 14; add(start.lat + (job.lat - start.lat) * f, start.lng + (job.lng - start.lng) * f, i === 14 ? 0 : 32); } // drive
  for (let i = 0; i < (opts.dwell_points ?? 8); i++) add(job.lat + 0.0001 * Math.sin(i), job.lng + 0.0001 * Math.cos(i), 0); // on site
  if (opts.leave !== false) for (let i = 1; i <= 10; i++) add(job.lat + 0.0012 * i, job.lng + 0.0012 * i, 28); // drive away
  const t0 = Date.now() - pts.length * step * 1000; // timestamps end "now"
  const actions = [];
  for (let i = 0; i < pts.length; i++) {
    const a = await processPoint(env, { ...pts[i], truck_id: truckId, at: new Date(t0 + i * step * 1000).toISOString(), source: 'simulator', kind: 'gps' }, settings);
    actions.push(...a);
  }
  return { truck_id: truckId, job_id: job.id, points: pts.length, actions };
}
