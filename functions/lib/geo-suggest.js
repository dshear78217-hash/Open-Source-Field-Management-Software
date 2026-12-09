// Address autocomplete suggestions. Default provider is Photon (photon.komoot.io),
// which is built for search-as-you-type. Do not send these queries to public
// Nominatim — its usage policy forbids autocomplete.
//
// Switch to Google Places later with:
//   GEO_PROVIDER=google
//   wrangler pages secret put GOOGLE_PLACES_API_KEY
// The Google path is implemented but stays off until both are set.
//
// Tests can point GEO_SUGGEST_URL at a local mock so the suite never hits the internet.

export const UA = 'FSM/1.0 (field service app; dispatch geocoding)';
export const TUCSON = { lat: 32.2226, lon: -110.9747 };
// Greater Tucson service area: Marana, Oro Valley, Catalina Foothills, Vail,
// Sahuarita, Green Valley, and surroundings. Photon bbox = minLon,minLat,maxLon,maxLat.
export const SERVICE_BBOX = '-111.30,31.80,-110.60,32.55';
export const CACHE_TTL_MS = 5 * 60 * 1000;
export const MIN_QUERY = 3;

const AREA_CITIES = new Set([
  'tucson', 'south tucson', 'marana', 'oro valley', 'sahuarita', 'vail',
  'green valley', 'catalina foothills', 'catalina', 'casas adobes',
  'flowing wells', 'drexel heights', 'tanque verde', 'tucson estates',
  'picture rocks', 'valencia west', 'corona de tucson', 'rincon valley',
  'rita ranch', 'cortaro', 'three points', 'arivaca', 'mount lemmon',
  'summerhaven', 'saddlebrooke', 'saddlebrooke ranch', 'oracle',
  'dove mountain', 'summit', 'midvale park', 'flowing wells',
]);

const STATE_ABBR = {
  arizona: 'AZ', california: 'CA', 'new mexico': 'NM', nevada: 'NV',
  texas: 'TX', colorado: 'CO', utah: 'UT', florida: 'FL',
};

const memCache = new Map();

export function providerName(env = {}) {
  const p = String(env.GEO_PROVIDER || 'photon').trim().toLowerCase();
  return p === 'google' ? 'google' : 'photon';
}

export function normalizeQuery(q) {
  return String(q || '').trim().replace(/\s+/g, ' ');
}

export function cacheKey(provider, q) {
  return `${provider}:${normalizeQuery(q).toLowerCase()}`;
}

export function typedHouse(q) {
  const m = normalizeQuery(q).match(/^(\d+[A-Za-z]?)\b/);
  return m ? m[1] : '';
}

export function stateAbbr(s) {
  const t = String(s || '').trim();
  if (!t) return '';
  if (/^[A-Za-z]{2}$/.test(t)) return t.toUpperCase();
  return STATE_ABBR[t.toLowerCase()] || t;
}

export function cityOf(props = {}) {
  return String(props.city || props.district || props.town || props.locality || '').trim();
}

export function inServiceCity(city) {
  return AREA_CITIES.has(String(city || '').trim().toLowerCase());
}

export function streetOf(props = {}, houseFromQuery = '') {
  const house = String(props.housenumber || houseFromQuery || '').trim();
  const isStreet = props.type === 'street' || props.osm_key === 'highway' || props.osm_value === 'residential';
  const st = String(props.street || (isStreet ? props.name : '') || '').trim();
  if (house && st) return `${house} ${st}`.replace(/\s+/g, ' ').trim();
  if (st) return st;
  if (house && props.name) return `${house} ${props.name}`.replace(/\s+/g, ' ').trim();
  return String(props.name || '').trim();
}

export function formatLabel(s) {
  const line = [s.street, [s.city, s.state].filter(Boolean).join(', '), s.zip].filter(Boolean).join(', ');
  return line;
}

export function parsePhotonFeature(feat, query = '') {
  if (!feat || typeof feat !== 'object') return null;
  const props = feat.properties || {};
  const coords = feat.geometry && feat.geometry.coordinates;
  const house = typedHouse(query);
  const street = streetOf(props, house);
  if (!street) return null;
  const state = stateAbbr(props.state || (props.county === 'Pima' ? 'Arizona' : ''));
  const zip = String(props.postcode || '').trim();
  let city = cityOf(props);
  if (!city && /^857/.test(zip)) city = 'Tucson';
  const lng = Array.isArray(coords) ? +coords[0] : NaN;
  const lat = Array.isArray(coords) ? +coords[1] : NaN;
  const sug = {
    street,
    city,
    state,
    zip,
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    source: 'photon',
  };
  sug.label = formatLabel(sug);
  sug.score = scoreSuggestion(sug, props, query);
  return sug;
}

export function scoreSuggestion(sug, props = {}, query = '') {
  let n = 0;
  const st = stateAbbr(sug.state);
  if (st === 'AZ') n += 40;
  if (inServiceCity(sug.city)) n += 80;
  if (props.housenumber) n += 24;
  else if (typedHouse(query) && sug.street.startsWith(typedHouse(query) + ' ')) n += 12;
  if (props.type === 'house' || props.osm_key === 'place' || props.osm_value === 'house') n += 8;
  if (Number.isFinite(sug.lat) && Number.isFinite(sug.lng)) {
    const dlat = sug.lat - TUCSON.lat, dlng = sug.lng - TUCSON.lon;
    const dist2 = dlat * dlat + dlng * dlng;
    n += Math.max(0, 20 - dist2 * 400);
  }
  return n;
}

export function rankSuggestions(list, query = '') {
  const seen = new Set();
  const out = [];
  const sorted = [...list].filter(Boolean).sort((a, b) => (b.score || 0) - (a.score || 0));
  for (const s of sorted) {
    const key = [s.street.toLowerCase(), (s.city || '').toLowerCase(), s.zip || ''].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    const { score, ...rest } = s;
    out.push(rest);
  }
  // Arizona / Tucson-area first even if a fallback query mixed in out-of-area hits.
  out.sort((a, b) => {
    const as = (stateAbbr(a.state) === 'AZ' ? 2 : 0) + (inServiceCity(a.city) ? 3 : 0);
    const bs = (stateAbbr(b.state) === 'AZ' ? 2 : 0) + (inServiceCity(b.city) ? 3 : 0);
    return bs - as;
  });
  return out;
}

function cacheGet(key) {
  const hit = memCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) { memCache.delete(key); return null; }
  return hit.value;
}
function cacheSet(key, value) {
  if (memCache.size > 200) {
    const first = memCache.keys().next().value;
    memCache.delete(first);
  }
  memCache.set(key, { at: Date.now(), value });
}

async function fetchPhoton(base, q, { bbox } = {}) {
  const root = String(base || 'https://photon.komoot.io/api').replace(/\/$/, '');
  const u = new URL(root.includes('://') ? root : 'https://' + root);
  // If the mock or override is a bare origin, append /api.
  if (!/\/api(\/|$)/.test(u.pathname)) {
    u.pathname = (u.pathname.replace(/\/$/, '') + '/api').replace(/\/+/g, '/');
  }
  u.search = '';
  u.searchParams.set('q', q);
  u.searchParams.set('lat', String(TUCSON.lat));
  u.searchParams.set('lon', String(TUCSON.lon));
  u.searchParams.set('zoom', '12');
  u.searchParams.set('location_bias_scale', '0.2');
  u.searchParams.set('limit', '15');
  u.searchParams.set('lang', 'en');
  u.searchParams.set('countrycode', 'us');
  if (bbox) u.searchParams.set('bbox', bbox);
  const r = await fetch(u, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(4000),
  });
  if (!r.ok) throw new Error('photon HTTP ' + r.status);
  return r.json();
}

async function suggestPhoton(env, query) {
  const base = env.GEO_SUGGEST_URL || 'https://photon.komoot.io/api';
  let features = [];
  try {
    const data = await fetchPhoton(base, query, { bbox: SERVICE_BBOX });
    features = data?.features || [];
  } catch {
    return { suggestions: [], error: 'Address lookup is temporarily unavailable.', provider: 'photon' };
  }
  if (!features.length) {
    try {
      const data = await fetchPhoton(base, `${query}, Tucson, AZ`, { bbox: SERVICE_BBOX });
      features = data?.features || [];
    } catch { /* keep empty */ }
  }
  if (!features.length) {
    try {
      const data = await fetchPhoton(base, query, {});
      features = data?.features || [];
    } catch { /* keep empty */ }
  }
  const mapped = features.map(f => parsePhotonFeature(f, query)).filter(Boolean);
  return { suggestions: rankSuggestions(mapped, query).slice(0, 8), provider: 'photon' };
}

function parseGoogleComponents(components = []) {
  const get = (type) => {
    const c = components.find(x => (x.types || []).includes(type));
    return c ? (c.shortText || c.short_name || c.longText || c.long_name || '') : '';
  };
  const streetNum = get('street_number');
  const route = get('route');
  const street = [streetNum, route].filter(Boolean).join(' ').trim();
  const city = get('locality') || get('sublocality') || get('neighborhood');
  const state = stateAbbr(get('administrative_area_level_1'));
  const zip = get('postal_code');
  return { street, city, state, zip };
}

function predictionFallback(pred) {
  const text = pred?.text?.text || pred?.structuredFormat?.mainText?.text || '';
  const secondary = pred?.structuredFormat?.secondaryText?.text || '';
  // Best-effort parse of "123 Main St, Tucson, AZ 85701, USA"
  const parts = `${text}, ${secondary}`.split(',').map(s => s.trim()).filter(Boolean);
  let street = parts[0] || text, city = '', state = '', zip = '';
  if (parts[1]) city = parts[1].replace(/\s+USA$/i, '').trim();
  const stz = parts[2] || '';
  const m = stz.match(/^([A-Za-z]{2})\s*(\d{5}(?:-\d{4})?)?/);
  if (m) { state = m[1].toUpperCase(); zip = m[2] || ''; }
  if (!street) return null;
  const sug = { street, city, state, zip, lat: null, lng: null, source: 'google', place_id: pred.placeId || pred.place_id || null };
  sug.label = formatLabel(sug);
  sug.score = scoreSuggestion(sug, {}, street);
  return sug;
}

async function googlePlaceDetails(key, placeId) {
  const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`;
  const r = await fetch(url, {
    headers: {
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'addressComponents,formattedAddress,location',
      'User-Agent': UA,
    },
    signal: AbortSignal.timeout(4000),
  });
  if (!r.ok) throw new Error('google details HTTP ' + r.status);
  const d = await r.json();
  const parsed = parseGoogleComponents(d.addressComponents || []);
  if (!parsed.street) return null;
  const sug = {
    ...parsed,
    lat: d.location?.latitude ?? null,
    lng: d.location?.longitude ?? null,
    source: 'google',
    place_id: placeId,
  };
  sug.label = formatLabel(sug);
  sug.score = scoreSuggestion(sug, parsed.street ? { housenumber: typedHouse(parsed.street) } : {}, parsed.street);
  return sug;
}

async function suggestGoogle(env, query) {
  const key = env.GOOGLE_PLACES_API_KEY;
  if (!key) {
    return { suggestions: [], error: 'Google Places is not configured (missing GOOGLE_PLACES_API_KEY).', provider: 'google' };
  }
  try {
    const r = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.text',
        'User-Agent': UA,
      },
      body: JSON.stringify({
        input: query,
        includedRegionCodes: ['us'],
        languageCode: 'en',
        locationBias: {
          rectangle: {
            low: { latitude: 31.80, longitude: -111.30 },
            high: { latitude: 32.55, longitude: -110.60 },
          },
        },
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw new Error('google HTTP ' + r.status);
    const data = await r.json();
    const preds = (data.suggestions || []).map(s => s.placePrediction).filter(Boolean).slice(0, 8);
    const mapped = [];
    for (const p of preds) {
      if (!p.placeId) { const fb = predictionFallback(p); if (fb) mapped.push(fb); continue; }
      try {
        const det = await googlePlaceDetails(key, p.placeId);
        mapped.push(det || predictionFallback(p));
      } catch {
        mapped.push(predictionFallback(p));
      }
    }
    return { suggestions: rankSuggestions(mapped.filter(Boolean), query).slice(0, 8), provider: 'google' };
  } catch {
    return { suggestions: [], error: 'Address lookup is temporarily unavailable.', provider: 'google' };
  }
}

/** Look up address suggestions. Never throws; a failure is an empty list so the form stays usable. */
export async function suggestAddresses(env, q) {
  const query = normalizeQuery(q);
  if (query.length < MIN_QUERY) return { suggestions: [], provider: providerName(env) };
  const prov = providerName(env);
  const key = cacheKey(prov, query);
  const hit = cacheGet(key);
  if (hit) return { ...hit, cached: true };
  const result = prov === 'google' ? await suggestGoogle(env, query) : await suggestPhoton(env, query);
  if (result.suggestions && result.suggestions.length) cacheSet(key, result);
  return result;
}

export function _cacheClearForTests() { memCache.clear(); }
