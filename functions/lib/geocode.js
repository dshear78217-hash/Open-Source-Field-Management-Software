import { splitUnit } from './address-unit.js';
// Server-side geocoding: Nominatim (OpenStreetMap) first, US Census as fallback.
// No API key. Results are cached in D1. GEOCODER_URL (tests) replaces both providers
// so automated tests never touch the public internet.
export const DEFAULT_RADIUS_M = 75;
const UA = 'FSM/1.0 (field service app; dispatch geocoding)';
const TUCSON_VIEWBOX = '-111.20,32.00,-110.65,32.45'; // west,south,east,north
const HIT_TTL_MS = 30 * 24 * 3600e3;
const MISS_TTL_MS = 24 * 3600e3;

export function normalizeQuery(address, city, zip, state = 'AZ') {
  // v34: look up the street only; a unit (Apt/Unit/Ste/#) left in the street line is dropped for the lookup.
  const street = splitUnit(address).street;
  const parts = [street];
  const blob = street.toLowerCase();
  const c = String(city || '').trim();
  if (c && !blob.includes(c.toLowerCase())) parts.push(c);
  else if (!c && !/\btucson\b/i.test(street)) parts.push('Tucson');
  const st = String(state || 'AZ').trim() || 'AZ';
  if (!/\b(az|arizona)\b/i.test(parts.join(' '))) parts.push(st);
  const z = String(zip || '').trim();
  if (z && !parts.join(' ').includes(z)) parts.push(z);
  if (!/\busa\b|\bunited states\b/i.test(parts.join(' '))) parts.push('USA');
  return parts.filter(Boolean).join(', ').replace(/\s+/g, ' ').trim();
}
const keyOf = q => q.toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();

async function cached(env, key) {
  try {
    const row = await env.DB.prepare('SELECT * FROM geocode_cache WHERE q=?').bind(key).first();
    if (!row) return null;
    const age = Date.now() - Date.parse(row.at + (/Z$|[+-]\d\d:\d\d$/.test(row.at) ? '' : 'Z'));
    const ttl = row.found ? HIT_TTL_MS : MISS_TTL_MS;
    if (!Number.isFinite(age) || age > ttl) return null;
    if (!row.found) return { found: false, source: 'cache' };
    return { found: true, lat: +row.lat, lng: +row.lng, display_name: row.display_name || null, source: 'cache' };
  } catch { return null; }
}
async function store(env, key, result) {
  try {
    await env.DB.prepare(`INSERT OR REPLACE INTO geocode_cache (q,lat,lng,display_name,source,found,at)
      VALUES (?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'))`)
      .bind(key, result.found ? result.lat : null, result.found ? result.lng : null, result.display_name ?? null, result.source ?? null, result.found ? 1 : 0).run();
  } catch { /* cache table may not exist yet on a stale local DB */ }
}

function censusUrl(base, q) {
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}address=${encodeURIComponent(q)}&benchmark=Public_AR_Current&format=json`;
}
function parseCensus(data) {
  const m = data?.result?.addressMatches?.[0] || data?.addressMatches?.[0];
  if (!m) return null;
  const lat = +m.coordinates?.y, lng = +m.coordinates?.x;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { found: true, lat, lng, display_name: m.matchedAddress || null, source: 'census' };
}
function parseNominatim(data) {
  const m = Array.isArray(data) ? data[0] : null;
  if (!m) return null;
  const lat = +m.lat, lng = +(m.lon ?? m.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { found: true, lat, lng, display_name: m.display_name || null, source: 'nominatim' };
}

async function fetchJson(url, timeout = 5000) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error('geocoder HTTP ' + r.status);
  return r.json();
}

/** Look up an address. Returns {found,lat,lng,display_name,source} or {found:false,warning}. Never throws for a miss. */
export async function lookupAddress(env, a = {}) {
  if (!String(a.address || '').trim()) return { found: false, warning: 'Enter a street address first.' };
  const q = normalizeQuery(a.address, a.city, a.zip, a.state);
  const key = keyOf(q);
  const hit = await cached(env, key);
  if (hit) return hit.found ? hit : { found: false, warning: 'Nothing was found for that address. Check the street, city, and ZIP, or drop a pin by hand.', source: 'cache' };

  const tryCensus = async (base) => parseCensus(await fetchJson(censusUrl(base, q)));
  const tryNominatim = async (base) => {
    const url = `${base}?q=${encodeURIComponent(q)}&format=json&limit=1&countrycodes=us&viewbox=${TUCSON_VIEWBOX}&bounded=0`;
    return parseNominatim(await fetchJson(url));
  };

  let result = null;
  try {
    if (env.GEOCODER_URL) {
      // Tests (and any override) never hit the public internet.
      const base = env.GEOCODER_URL.replace(/\/$/, '');
      result = await tryCensus(base).catch(() => null);
      if (!result) result = await tryNominatim(base.replace(/\/geo$/, '/search')).catch(() => null);
    } else {
      result = await tryNominatim('https://nominatim.openstreetmap.org/search').catch(() => null);
      if (!result) result = await tryCensus('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress').catch(() => null);
    }
  } catch { result = null; }

  if (result?.found) { await store(env, key, result); return result; }
  await store(env, key, { found: false, source: 'none' });
  return { found: false, warning: 'Nothing was found for that address. Check the street, city, and ZIP, or drop a pin by hand.' };
}

/** Back-compat used by create/update location: {lat,lng,...} or null. */
export async function geocode(env, address, city, zip, state) {
  const r = await lookupAddress(env, { address, city, zip, state });
  return r.found ? r : null;
}

const lastCallAt = { t: 0 };
export async function geocodeThrottled(env, address, city, zip, state) {
  const q = normalizeQuery(address, city, zip, state);
  const hit = await cached(env, keyOf(q));
  if (hit) return hit.found ? hit : null;
  const wait = 1100 - (Date.now() - lastCallAt.t);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastCallAt.t = Date.now();
  return geocode(env, address, city, zip, state);
}
