// Public: GET /pay/{token} (no session). The token is 48 hex chars from crypto.getRandomValues, never an invoice id.
import { openPay } from '../lib/payments/index.js';
import { page } from '../lib/payments/page.js';
export async function onRequestGet({ request, env, params }) {
  let r;
  try { r = await openPay(env, String(params.token || ''), new URL(request.url).origin); }
  catch (e) { r = { state: 'closed' }; console.error('pay page', e?.message?.slice(0, 120)); }
  return page(r, params.token);
}
