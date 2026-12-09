// Shared employee / office sign-in for POST /api/login and POST /api/v1/auth/login.
import { signSession, sessionCookie, SESSION_HOURS, sha256hex, hashPassword, verifyPassword, normalizeUsername, safeEq } from './auth.js';
import { json, errorResponse, bucket, clientIp } from './gateway.js';

const fail = (message, status) => Object.assign(new Error(message), { status, data: { sign_in: true } });

export async function handleLogin(request, env, url) {
  try {
    if (!env.SESSION_SECRET) {
      return json({ error: { message: 'Sign-in is not set up. Set the SESSION_SECRET secret (and optionally APP_PASSWORD as an office break-glass). See the README.', status: 503 } }, 503);
    }
    const ip = clientIp(request), win = new Date().toISOString().slice(0, 15);   // 10-minute buckets
    const used = await env.DB.prepare('SELECT count FROM rate_limits WHERE actor=? AND window=?').bind(`loginfail:${ip}`, win).first();
    if ((used?.count || 0) >= 8) throw fail('Too many wrong passwords. Wait 10 minutes and try again.', 429);

    const body = await request.json().catch(() => ({}));
    const username = normalizeUsername(body.username);
    const password = String(body.password ?? '');

    let user = null;
    if (username) {
      user = await env.DB.prepare('SELECT id,email,name,role,username,password_hash,active FROM users WHERE (username=? OR email=?) COLLATE NOCASE').bind(username, username).first();
      const ok = user && user.active && user.password_hash && await verifyPassword(password, user.password_hash);
      if (!ok) {
        if (!user || !user.password_hash) await verifyPassword(password, null);   // same work as a real check
        await bucket(env, `loginfail:${ip}`, win, 8, 'Too many wrong passwords. Wait 10 minutes and try again.');
        throw fail('Wrong username or password', 401);
      }
    } else if (env.APP_PASSWORD) {
      const ok = safeEq(await sha256hex(password), await sha256hex(String(env.APP_PASSWORD)));
      if (!ok) {
        await bucket(env, `loginfail:${ip}`, win, 8, 'Too many wrong passwords. Wait 10 minutes and try again.');
        throw fail('Wrong username or password', 401);
      }
      user = (env.APP_USER_EMAIL && await env.DB.prepare('SELECT id,email,name,role,username FROM users WHERE email=? AND active=1').bind(env.APP_USER_EMAIL).first())
        || await env.DB.prepare("SELECT id,email,name,role,username FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1").first();
      if (!user) throw fail('No active office user exists to sign in as', 403);
    } else {
      throw fail('Wrong username or password', 401);
    }

    await env.DB.prepare("INSERT INTO audit_log (actor_type,actor_name,via,action,entity,entity_id,detail) VALUES ('user',?,?,?,?,?,?)")
      .bind(user.email, 'ui:session', 'auth.login', 'session', user.id, JSON.stringify({ ip_hash: (await sha256hex(ip)).slice(0, 12), username: user.username || null, break_glass: !username })).run();
    return json({ ok: true, email: user.email, name: user.name, role: user.role, username: user.username || null, hours: SESSION_HOURS }, 200, {
      'set-cookie': sessionCookie(await signSession(env, user.email), url, SESSION_HOURS * 3600),
    });
  } catch (e) { return errorResponse(e); }
}

export function handleLogout(url) {
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', url, 0) });
}

export { hashPassword };
