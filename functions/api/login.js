// Website Employee Login: POST /api/login (also /customfsm/api/login or /fsm/api/login after the prefix is stripped).
// Alias of POST /api/v1/auth/login. Body: {username, password}. 200 {ok:true} + Set-Cookie, or {error:{message,status}}.
import { handleLogin } from '../lib/session-login.js';

export async function onRequestPost({ request, env }) {
  return handleLogin(request, env, new URL(request.url));
}
export async function onRequest({ request, env }) {
  if (request.method === 'POST') return handleLogin(request, env, new URL(request.url));
  return new Response(JSON.stringify({ error: { message: 'Method not allowed', status: 405 } }), { status: 405, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
