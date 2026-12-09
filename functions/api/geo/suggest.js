// GET /api/geo/suggest?q=... — signed-in proxy for address autocomplete.
// The browser never talks to Photon or Google directly. Only the typed query is forwarded.
import { suggestAddresses, MIN_QUERY } from '../../lib/geo-suggest.js';
import { json, authenticate, errorResponse, clientIp } from '../../lib/gateway.js';

const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const win = 10_000;
  const lim = 12;
  const row = hits.get(ip) || [];
  const keep = row.filter(t => now - t < win);
  keep.push(now);
  hits.set(ip, keep);
  if (hits.size > 500) {
    const first = hits.keys().next().value;
    hits.delete(first);
  }
  return keep.length > lim;
}

export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') return json({}, 204);
  if (request.method !== 'GET') return json({ error: { message: 'Method not allowed', status: 405 } }, 405);
  try {
    await authenticate(request, env);
    if (tooMany(clientIp(request))) {
      return json({ suggestions: [], error: 'Too many address lookups. Wait a moment.' }, 200);
    }
    const q = new URL(request.url).searchParams.get('q') || '';
    if (q.length && q.length < MIN_QUERY) return json({ suggestions: [] });
    const result = await suggestAddresses(env, q);
    return json({ suggestions: result.suggestions || [], provider: result.provider, ...(result.error ? { error: result.error } : {}), ...(result.cached ? { cached: true } : {}) });
  } catch (e) {
    if (e.status === 401 || e.status === 403) return errorResponse(e);
    // Lookup failures must not break the form: return an empty list.
    return json({ suggestions: [], error: 'Address lookup is temporarily unavailable.' });
  }
}
