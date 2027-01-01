// REST API v1. Same endpoints serve the web UI (Cloudflare Access users) and AI agents (API keys).
import { match, openapi } from '../../lib/routes.js';
import { json, authenticate, idempotent, errorResponse, bucket, clientIp, readOnlyError } from '../../lib/gateway.js';
import { signInConfigured } from '../../lib/auth.js';
import { handleLogin, handleLogout } from '../../lib/session-login.js';

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/v1/, '') || '/';
  if (request.method === 'GET' && path === '/openapi.json') return json(openapi(url.origin), 200, { 'access-control-allow-origin': '*' });
  if (path === '/auth/login' && request.method === 'POST') return handleLogin(request, env, url);
  if (path === '/auth/logout' && request.method === 'POST') return handleLogout(url);
  try {
    const actor = await authenticate(request, env);
    const m = match(request.method, path);
    if (!m) return json({ error: { message: `No route ${request.method} ${path}`, status: 404 } }, 404);
    // Open demo: everything works except keys, webhooks, QuickBooks and settings (PUT) — those need a real sign-in.
    // Users & techs (profile photos) and the Activity log are part of day-to-day use while the app is open, so they are allowed.
    if (actor.auth === 'demo' && (/^\/(agents|webhooks|qb|payments)(\/|$)|\/qb-sync$|\/pay-link$|^\/automation\/reveal-test$|^\/time\/settings$/.test(path) || request.method === 'PUT'))
      throw Object.assign(new Error('Keys, webhooks, QuickBooks and settings need the office sign-in, even in the open demo.'), { status: 401, data: { sign_in: true, configured: signInConfigured(env) } });
    if (actor.readonly && m.route[4] !== 'read') throw Object.assign(new Error(readOnlyError(env).message.replace('make changes', 'open this page')), { status: 401, data: { sign_in: true, configured: signInConfigured(env) } });
    const body = ['POST', 'PUT', 'PATCH'].includes(request.method) ? await request.json().catch(() => ({})) : {};
    const ctx = { via: actor.type === 'agent' ? 'rest' : 'ui', ip: request.headers.get('cf-connecting-ip') || null, user_agent: request.headers.get('user-agent') || null, idempotency_key: request.headers.get('Idempotency-Key') || null };
    const run = () => m.route[2](env, actor, m.params, body, ctx, url.searchParams);
    const result = request.method === 'GET' ? await run() : await idempotent(env, actor, request.headers.get('Idempotency-Key'), run, JSON.stringify({method:request.method,path,body}));
    if (result?.__replayed) return json(result.body, result.status, { 'idempotent-replayed': 'true' });
    if (result?.__raw) { const r = result.__raw; return new Response(r.body, { headers: { 'content-type': r.contentType, 'content-disposition': `attachment; filename="${r.filename}"`, 'cache-control': 'no-store', ...(r.headers || {}) } }); }
    if (result?.__http_status && result && typeof result === 'object') { const { __http_status, ...body } = result; return json(body, __http_status); }
    return json(result);
  } catch (e) { return errorResponse(e); }
}
