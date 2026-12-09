// Identity for Cloudflare Access.
// Production: Cloudflare Access can sit in front of the app hostname and add
//   Cf-Access-Jwt-Assertion (signed JWT) and Cf-Access-Authenticated-User-Email.
//   We verify the JWT (RS256, team JWKS, audience tag) and then look the email up in `users`.
// Local dev (DEV_AUTH = "1"): no Access in front, so we accept an X-Dev-User header
//   (email) and default to the demo office admin.

let jwksCache = { at: 0, keys: null, domain: null };

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

export async function verifyAccessJwt(token, env) {
  const domain = env.ACCESS_TEAM_DOMAIN.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const [h, p, sig] = token.split('.');
  if (!h || !p || !sig) throw new Error('bad token');
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(h)));
  const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(p)));
  if (Date.now() - jwksCache.at > 3600_000 || jwksCache.domain !== domain) {
    const r = await fetch(`https://${domain}/cdn-cgi/access/certs`);
    jwksCache = { at: Date.now(), keys: (await r.json()).keys, domain };
  }
  const jwk = jwksCache.keys.find(k => k.kid === header.kid);
  if (!jwk) throw new Error('unknown kid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('bad signature');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) throw new Error('wrong audience');
  if (payload.exp && payload.exp * 1000 < Date.now()) throw new Error('expired');
  if (payload.iss && payload.iss !== `https://${domain}`) throw new Error('wrong issuer');
  return payload;
}

export async function sha256hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function err(msg, status) { return Object.assign(new Error(msg), { status }); }

/**
 * Returns an actor:
 *  { type:'user', id, email, name, role:'admin'|'tech', truck_id }
 *  { type:'agent', agent_id, name, scopes:[...] }   (API key or Cloudflare Access service token)
 */
// ---- signed session cookie (simple office sign-in, APP_PASSWORD + SESSION_SECRET) ----
const te = new TextEncoder();
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function hmac(secret, data) {
  const k = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', k, te.encode(data))));
}
export const SESSION_COOKIE = 'cpfsm_session';
export const SESSION_HOURS = 12;
export async function signSession(env, email) {
  const body = b64url(te.encode(JSON.stringify({ e: email, x: Date.now() + SESSION_HOURS * 3600e3 })));
  return `${body}.${await hmac(env.SESSION_SECRET, body)}`;
}
export async function readSession(request, env) {
  if (!env.SESSION_SECRET) return null;
  const m = (request.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  if (!m) return null;
  const [body, sig] = m[1].split('.');
  if (!body || !sig || !safeEq(sig, await hmac(env.SESSION_SECRET, body))) return null;
  try { const p = JSON.parse(new TextDecoder().decode(b64urlToBytes(body))); return p.x > Date.now() && p.e ? p.e : null; } catch { return null; }
}
export function safeEq(a, b) {   // constant-time-ish string compare
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

const PBKDF2_ITER = 100000;
export function normalizeUsername(s) {
  const u = String(s || '').trim().toLowerCase();
  return u || null;
}
export function validUsername(s) {
  const u = normalizeUsername(s);
  return u && /^[a-z0-9][a-z0-9._-]{1,63}$/.test(u) ? u : null;
}

/** Store as pbkdf2$sha256$iterations$salt_b64url$hash_b64url. Never store or return the plain password. */
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', te.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256);
  return `pbkdf2$sha256$${PBKDF2_ITER}$${b64url(salt)}$${b64url(new Uint8Array(bits))}`;
}

let dummyHash = null;
export async function verifyPassword(password, stored) {
  let record = stored;
  if (!record || !String(record).startsWith('pbkdf2$')) {
    dummyHash = dummyHash || await hashPassword('timing-dummy-not-a-real-password');
    record = dummyHash;
  }
  const parts = String(record).split('$');
  if (parts.length !== 5 || parts[0] !== 'pbkdf2') return false;
  const iter = +parts[2] || PBKDF2_ITER;
  let salt, expect;
  try { salt = b64urlToBytes(parts[3]); expect = parts[4]; } catch { return false; }
  const key = await crypto.subtle.importKey('raw', te.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
  return safeEq(b64url(new Uint8Array(bits)), expect);
}
export const sessionCookie = (value, url, maxAge) => `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${url.protocol === 'https:' ? '; Secure' : ''}`;
export const signInConfigured = env => !!env.SESSION_SECRET;

/**
 * Returns an actor:
 *  { type:'user', id, email, name, role:'admin'|'tech', truck_id, auth:'access'|'session'|'dev'|'anon', readonly }
 *  { type:'agent', agent_id, name, scopes:[...] }   (API key or Cloudflare Access service token)
 * Unauthenticated visitors (no Access, no session, no API key) are rejected (401). DEMO_OPEN does not grant access.
 */
export async function identify(request, env) {
  const dev = env.DEV_AUTH === '1';
  const accessOn = !!(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD);
  const authz = request.headers.get('Authorization') || '';
  if (/^Bearer cpk_/.test(authz)) {
    const hash = await sha256hex(authz.slice(7).trim());
    const a = await env.DB.prepare('SELECT id,name,scopes,signature FROM agents WHERE key_hash=? AND active=1').bind(hash).first();
    if (!a) throw err('Invalid or revoked API key', 401);
    await env.DB.prepare("UPDATE agents SET last_used_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?").bind(a.id).run();
    return { type: 'agent', agent_id: a.id, name: a.name, signature: a.signature, scopes: a.scopes.split(',').map(x => x.trim()), role: 'agent' };
  }
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
  let email = null, auth = null;
  if (accessOn) {
    // Access is configured: a header is only trusted after full signature / audience / expiry verification.
    if (!jwt) throw err('Sign-in required (Cloudflare Access) or an agent API key', 401);
    let payload;
    try { payload = await verifyAccessJwt(jwt, env); } catch (e) { throw err(`Access token rejected: ${e.message}`, 401); }
    if (!payload.email && payload.common_name) {
      const a = await env.DB.prepare('SELECT id,name,scopes,signature FROM agents WHERE access_client_id=? AND active=1').bind(payload.common_name).first();
      if (!a) throw err('Service token is not registered as an agent', 403);
      return { type: 'agent', agent_id: a.id, name: a.name, signature: a.signature, scopes: a.scopes.split(',').map(x => x.trim()), role: 'agent' };
    }
    email = payload.email; auth = 'access';
  } else if (dev) {
    email = request.headers.get('X-Dev-User') || 'office@example.com'; auth = 'dev';   // local wrangler only (DEV_AUTH=1)
  } else {
    // An unverified Cf-Access-Jwt-Assertion header is IGNORED here (it can't grant anything).
    email = await readSession(request, env);
    if (email) auth = 'session';
  }
  if (email) {
    const user = await env.DB.prepare('SELECT id,email,name,nickname,role,truck_id FROM users WHERE email = ? AND active = 1').bind(email).first();
    if (!user) throw err(`No active FSM user for ${email}. Ask the office to add you.`, 403);
    return { type: 'user', ...user, dev, auth, readonly: false };
  }
  // Locked: no anonymous read-only or open-demo fallback. DEMO_OPEN is ignored for access control.
  throw Object.assign(new Error('Sign in required'), { status: 401, data: { sign_in: true } });
}
