// Truck location providers. Pick with env TRUCK_PROVIDER = "sample" | "reveal".
// Every provider returns [{truck_id, name, vehicle_no, lat, lng, heading, speed_mph, status, at, sample}].

const TUCSON_SAMPLE = [ // SAMPLE positions around Tucson — not real truck data.
  [32.2730, -110.9690], [32.3900, -110.9650], [32.2420, -110.9230],
  [32.3360, -111.0770], [32.2210, -110.8830], [32.1640, -110.9400],
];

async function sampleProvider(env, trucks) {
  // Positions written by the simulator take precedence over the static sample spots.
  const sim = Object.fromEntries(((await env.DB.prepare("SELECT * FROM truck_positions WHERE source='simulator'").all()).results || []).map(p => [p.truck_id, p]));
  const t = Date.now() / 60000; // drift a little each minute so the map visibly "moves"
  return trucks.map((tr, i) => {
    const s = sim[tr.id];
    if (s) return { truck_id: tr.id, name: tr.name, vehicle_no: tr.vehicle_no, lat: s.lat, lng: s.lng, heading: s.heading,
      speed_mph: s.speed_mph, status: s.speed_mph > 2 ? 'moving' : 'stopped', at: s.at, sample: true, simulated: true };
    const [lat, lng] = TUCSON_SAMPLE[i % TUCSON_SAMPLE.length];
    const moving = i % 3 === 2;
    return {
      truck_id: tr.id, name: tr.name, vehicle_no: tr.vehicle_no,
      lat: lat + (moving ? Math.sin(t + i) * 0.004 : 0), lng: lng + (moving ? Math.cos(t + i) * 0.004 : 0),
      heading: (i * 60) % 360, speed_mph: moving ? 31 : 0,
      status: moving ? 'moving' : 'stopped', at: new Date().toISOString(), sample: true,
    };
  });
}

// ---- Verizon Connect Reveal (stub, ready for credentials) ----
// OAuth2 client credentials. Client ID/secret come from Reveal Marketplace > API Integrations.
// Env: REVEAL_CLIENT_ID, REVEAL_CLIENT_SECRET (secrets), optional REVEAL_LOCATION_URL template.
// TODO: confirm the exact vehicle-location endpoint on developers.vzconnect.com once the
// account has API access; set REVEAL_LOCATION_URL accordingly ({vehicle} is replaced by vehicle_no).
let tokenCache = { token: null, exp: 0 };
export async function revealToken(env) {
  if (tokenCache.token && Date.now() < tokenCache.exp - 60_000) return tokenCache.token;
  if (!env.REVEAL_CLIENT_ID || !env.REVEAL_CLIENT_SECRET) throw new Error('REVEAL_CLIENT_ID / REVEAL_CLIENT_SECRET not set');
  const r = await fetch('https://login.us.vzconnect.com/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.REVEAL_CLIENT_ID,
      client_secret: env.REVEAL_CLIENT_SECRET,
      audience: 'https://api.us.vzconnect.com/integration',
    }),
  });
  if (!r.ok) throw new Error(`Reveal token error ${r.status}`);
  const j = await r.json();
  tokenCache = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return tokenCache.token;
}

async function revealProvider(env, trucks) {
  // Prefer positions pushed by the Reveal GPS webhook (cached in D1), fall back to polling.
  const cached = await env.DB.prepare('SELECT * FROM truck_positions').all();
  const byId = Object.fromEntries((cached.results || []).map(p => [p.truck_id, p]));
  const tmpl = env.REVEAL_LOCATION_URL; // e.g. https://api.us.vzconnect.com/integration/...{vehicle}... (to confirm)
  const token = tmpl ? await revealToken(env) : null;
  return Promise.all(trucks.map(async tr => {
    let p = byId[tr.id];
    if (tmpl && tr.vehicle_no) {
      try {
        const r = await fetch(tmpl.replace('{vehicle}', encodeURIComponent(tr.vehicle_no)), { headers: { authorization: `Bearer ${token}` } });
        if (r.ok) {
          const j = await r.json(); // TODO: map real field names once the response shape is confirmed
          p = { lat: j.Latitude ?? j.latitude, lng: j.Longitude ?? j.longitude, heading: j.Heading ?? j.heading,
                speed_mph: j.Speed ?? j.speed, at: j.UpdateUTC ?? j.updateUtc ?? new Date().toISOString() };
        }
      } catch (e) { /* keep cached */ }
    }
    return { truck_id: tr.id, name: tr.name, vehicle_no: tr.vehicle_no, lat: p?.lat ?? null, lng: p?.lng ?? null,
      heading: p?.heading ?? null, speed_mph: p?.speed_mph ?? null,
      status: p ? ((p.speed_mph || 0) > 2 ? 'moving' : 'stopped') : 'no data', at: p?.at ?? null, sample: false };
  }));
}

export async function truckPositions(env) {
  const trucks = (await env.DB.prepare('SELECT id,name,vehicle_no FROM trucks WHERE active=1 ORDER BY id').all()).results;
  const provider = env.TRUCK_PROVIDER === 'reveal' ? revealProvider : sampleProvider;
  const list = await provider(env, trucks);
  // Attach the driver and current job for each truck.
  const day = azToday();
  const drivers = (await env.DB.prepare("SELECT id,name,truck_id FROM users WHERE active=1 AND (role='tech' OR on_schedule=1)").all()).results;
  const active = (await env.DB.prepare(`SELECT j.id,j.truck_id,j.status,j.summary,c.name customer FROM jobs j JOIN customers c ON c.id=j.customer_id
     WHERE substr(j.scheduled_start,1,10)=? AND j.status IN ('en_route','at_job') ORDER BY j.scheduled_start`).bind(day).all()).results;
  return list.map(t => ({ ...t, driver: drivers.find(d => d.truck_id === t.truck_id)?.name || null,
    job: active.find(j => j.truck_id === t.truck_id) || null }));
}

export function azToday(offsetDays = 0) {
  return new Date(Date.now() - 7 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);
}
