// Shared request plumbing for /api/v1 and /mcp: auth, rate limiting, idempotency, JSON errors.
import { identify, sha256hex, signInConfigured } from './auth.js';
import { agentSettings } from './core.js';

export const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });

export const clientIp = request => request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'local';
export function readOnlyError(env) {
  const configured = signInConfigured(env);
  return Object.assign(new Error(configured ? 'This demo is read-only. Sign in to make changes.' : 'Changes are turned off: no sign-in is set up. Set the APP_PASSWORD and SESSION_SECRET secrets (see README, Round 5).'),
    { status: 401, data: { sign_in: true, configured } });
}
export async function authenticate(request, env) {
  const actor = await identify(request, env);
  if (actor.type === 'agent') await rateLimit(env, `agent:${actor.agent_id}`);
  else if (actor.auth === 'demo') {   // open demo (DEMO_OPEN=1): full use, but still rate-limited per address
    const win = new Date().toISOString().slice(0, 16);
    await bucket(env, `anon:${clientIp(request)}`, win, +env.ANON_RATE_LIMIT || 240, 'Too many requests from this address. Slow down a little.');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) await bucket(env, `anonw:${clientIp(request)}`, win, +env.ANON_WRITE_LIMIT || 90, 'Too many changes from this address. Wait a minute.');
  } else if (actor.readonly) {
    await bucket(env, `anon:${clientIp(request)}`, new Date().toISOString().slice(0, 16), +env.ANON_RATE_LIMIT || 240, 'Too many requests from this address. Slow down or sign in.');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) throw readOnlyError(env);
  }
  return actor;
}
/** Count one hit in a rate-limit bucket (D1). Throws 429 over the limit. */
export async function bucket(env, key, window, limit, message, countOnly = true) {
  const r = await env.DB.prepare(`INSERT INTO rate_limits (actor,window,count) VALUES (?,?,1)
     ON CONFLICT(actor,window) DO UPDATE SET count=count+1 RETURNING count`).bind(key, window).first();
  if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM rate_limits WHERE window < ?").bind(new Date(Date.now() - 3600e3).toISOString().slice(0, 15)).run();
  if (r.count > limit) throw Object.assign(new Error(message), { status: 429 });
  return r.count;
}

async function rateLimit(env, key) {
  // Fixed one-minute window in D1. Good enough for a handful of agents; add a Cloudflare
  // WAF rate-limiting rule on /api/v1/* and /mcp for heavier protection.
  const limit = (await agentSettings(env)).rate_limit_per_min;
  const window = new Date().toISOString().slice(0, 16);
  const r = await env.DB.prepare(`INSERT INTO rate_limits (actor,window,count) VALUES (?,?,1)
     ON CONFLICT(actor,window) DO UPDATE SET count=count+1 RETURNING count`).bind(key, window).first();
  if (Math.random() < 0.05) await env.DB.prepare('DELETE FROM rate_limits WHERE window < ?').bind(window).run();
  if (r.count > limit) throw Object.assign(new Error(`Rate limit: ${limit} requests per minute`), { status: 429 });
}

/** Run a write once per Idempotency-Key (per actor, 24h). */
export async function idempotent(env, actor, key, fn) {
  if (!key) return fn();
  const who = actor.type === 'agent' ? `agent:${actor.agent_id}` : `user:${actor.id}`;
  const k = String(key).slice(0, 200);
  const hit = await env.DB.prepare("SELECT status,response FROM idempotency WHERE actor=? AND key=? AND at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 day')").bind(who, k).first();
  if (hit) return { __replayed: true, status: hit.status, body: JSON.parse(hit.response) };
  const body = await fn();
  await env.DB.prepare("INSERT OR REPLACE INTO idempotency (key,actor,status,response,at) VALUES (?,?,?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'))")
    .bind(k, who, 200, JSON.stringify(body)).run();
  return body;
}

export function errorResponse(e) {
  const status = e.status || 500;
  if (status >= 500) {
    // Log the real error server-side, but never send raw internal messages (SQL errors, stack traces) to clients.
    console.error(e?.stack || e);
    return json({ error: { message: 'Something went wrong on the server. Please try again; if it keeps happening, tell the office.', status } }, status);
  }
  return json({ error: { message: e.message, status, ...(e.data ? { data: e.data } : {}) } }, status);
}
export { sha256hex };
