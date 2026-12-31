import { handleLogin, handleLogout } from './lib/session-login.js';
// Prefix strip (/customfsm or /fsm), security headers, and session lockdown.
// Public: the sign-in shell + its static assets, robots.txt (Disallow: /; the noindex header still applies), POST /api/login and logout, and inbound
// webhooks that verify their own signature or secret. Everything else needs a session,
// a verified Access JWT, a cpk_ agent key, or DEV_AUTH=1 (local tests only).
// DEMO_OPEN is ignored: the shop is not a public demo.

function stripPrefix(pathname) {
  for (const pre of ['/customfsm', '/fsm']) {
    if (pathname === pre || pathname.startsWith(pre + '/')) return pathname.slice(pre.length) || '/';
  }
  return pathname;
}

function isPublic(method, path) {
  const m = method.toUpperCase();
  if (path === '/api/login' || path === '/api/logout' || path === '/api/v1/auth/login' || path === '/api/v1/auth/logout') {
    return m === 'POST' || m === 'OPTIONS';
  }
  if (path === '/api/reveal/webhook' || path.startsWith('/api/reveal/webhook/')) return m === 'POST' || m === 'OPTIONS';
  // Card payments: provider webhooks verify their own signature; /pay/{token} is the customer's pay page (48-hex unguessable token).
  if (/^\/api\/payments\/webhook\/[a-z]+$/.test(path)) return m === 'POST';
  if (/^\/pay\/[a-f0-9]{48}(\/return)?$/.test(path)) return m === 'GET' || m === 'HEAD' || (m === 'POST' && path.endsWith('/return'));
  // Public customer invoice and its PDF (48-hex token, same format the app mints). GET/HEAD only.
  if (/^\/invoice\/[0-9a-f]{48}(\/pdf|\/files\/[0-9]+)?$/.test(path)) return m === 'GET' || m === 'HEAD';   // /files/<id>: only opted-in files of that document (checked in the route)
  // Customer signs a proposal: POST only, exact path, 48-hex token (validated again, with expiry/revocation, inside the handler).
  if (/^\/invoice\/[0-9a-f]{48}\/sign$/.test(path)) return m === 'POST';
  if (!(m === 'GET' || m === 'HEAD')) return false;
  if (path === '/' || path === '/index.html' || path === '/signin' || path === '/signin/' || path === '/sw.js' || path === '/manifest.webmanifest' || path === '/robots.txt') return true;
  if (path.startsWith('/api/') || path.startsWith('/mcp')) return false;
  if (path.startsWith('/vendor/')) return true;
  return /\.(js|css|svg|png|jpe?g|gif|webp|ico|woff2?|map|webmanifest)$/i.test(path);
}

function cookiePath(setCookie, prefixed, originalPath) {
  if (!prefixed) return setCookie;
  const pre = ['/customfsm', '/fsm'].find(x => originalPath === x || originalPath.startsWith(x + '/'));
  return pre ? setCookie.replace(/;\s*Path=\/(?=;|$)/gi, '; Path=' + pre) : setCookie;
}

export async function onRequest(context) {
  const { request, next, env } = context;
  const incoming = new URL(request.url);
  const originalPath = incoming.pathname;
  if (originalPath === '/fsm' || originalPath === '/customfsm') {
    const redir = new URL(request.url);
    redir.pathname = originalPath + '/';
    return new Response(null, { status: 301, headers: { Location: redir.pathname + redir.search, 'X-Robots-Tag': 'noindex, nofollow', 'cache-control': 'no-store' } });
  }
  const mountPrefix = ['/customfsm', '/fsm'].find(x => originalPath === x || originalPath.startsWith(x + '/')) || '';
  const prefixed = !!mountPrefix;
  const path = stripPrefix(originalPath);

  const headersOut = {
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
  };

  const cleaned = new Headers(request.headers);
  if (env?.DEV_AUTH !== '1') {
    cleaned.delete('X-Dev-User');
    cleaned.delete('X-Gate-Email');
  }

  // Handle login/logout here so POST /customfsm/api/login or /fsm/api/login works even if the function
  // router still sees the prefixed path. Cookie is Path=/; rewritten to /fsm below.
  if (request.method === 'POST' && (path === '/api/login' || path === '/api/v1/auth/login')) {
    const res = await handleLogin(request, env, incoming);
    return finish(res, prefixed, incoming, path, headersOut);
  }
  if (request.method === 'POST' && (path === '/api/logout' || path === '/api/v1/auth/logout')) {
    const res = handleLogout(incoming);
    return finish(res, prefixed, incoming, path, headersOut);
  }

  const publicRoute = isPublic(request.method, path);
  const hasKey = /^Bearer cpk_/.test(cleaned.get('Authorization') || '');
  const hasJwt = !!cleaned.get('Cf-Access-Jwt-Assertion');
  const hasCookie = /(?:^|;\s*)fsm_session=/.test(cleaned.get('Cookie') || '');
  const dev = env?.DEV_AUTH === '1';
  const allowed = publicRoute || dev || hasKey || hasJwt || hasCookie;

  if (!allowed) {
    const wantsHtml = (cleaned.get('Accept') || '').includes('text/html') && !path.startsWith('/api/') && path !== '/mcp' && !path.startsWith('/mcp/');
    if (wantsHtml) {
      const loc = mountPrefix + '/signin';
      return new Response(null, { status: 302, headers: { ...headersOut, Location: loc, 'cache-control': 'no-store' } });
    }
    return new Response(JSON.stringify({ error: { message: 'Sign in required', status: 401, data: { sign_in: true } } }), {
      status: 401,
      headers: { ...headersOut, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'www-authenticate': 'Bearer' },
    });
  }

  if (path === '/mcp' || path.startsWith('/mcp/')) {
    const authz = cleaned.get('Authorization') || '';
    const jwt = cleaned.get('Cf-Access-Jwt-Assertion');
    if (!/^Bearer cpk_/.test(authz) && !jwt) {
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Sign-in required: agent API key (Bearer cpk_…) or Cloudflare Access' },
      }), {
        status: 401,
        headers: { ...headersOut, 'content-type': 'application/json; charset=utf-8', 'www-authenticate': 'Bearer', 'cache-control': 'no-store' },
      });
    }
  }

  // Serve the SPA shell for /signin (hash-free URL the website and redirects use).
  let destPath = path;
  if (path === '/signin' || path === '/signin/') destPath = '/';

  const dest = new URL(request.url);
  dest.pathname = destPath;
  const req = new Request(dest, { method: request.method, headers: cleaned, body: request.body, redirect: request.redirect, duplex: 'half' });

  const res = await next(req);
  return finish(res, prefixed, incoming, destPath, headersOut);
}

function finish(res, prefixed, incoming, destPath, headersOut) {
  const out = new Headers();
  for (const [k, v] of res.headers) {
    if (k.toLowerCase() === 'set-cookie') out.append('set-cookie', cookiePath(v, prefixed, incoming.pathname));
    else out.set(k, v);
  }
  out.set('X-Robots-Tag', headersOut['X-Robots-Tag']);
  out.set('X-Content-Type-Options', headersOut['X-Content-Type-Options']);
  const staticAsset = /^\/(?:app\.js|app\.css|brand\.js|list-controls\.js|logo\.svg|favicon\.svg|manifest\.webmanifest|robots\.txt|vendor\/[^?]+)$/.test(destPath);
  const versioned = incoming.searchParams.has('v') || String(destPath).startsWith('/vendor/');
  if (!staticAsset || res.status >= 400) out.set('Cache-Control', 'no-store');
  else if (versioned) out.set('Cache-Control', 'public, max-age=31536000, immutable');
  else if (!out.has('cache-control')) out.set('Cache-Control', 'public, max-age=3600');
  if (/^\/(invoice|pay)(\/|$)/.test(destPath)) out.set('Referrer-Policy', 'no-referrer');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
}
