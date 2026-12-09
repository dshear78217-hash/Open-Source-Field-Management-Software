// Public processor webhooks: POST /api/payments/webhook/{stripe|square|paypal|authorizenet|clover|helcim}.
// Each adapter verifies its own signature on the raw body before anything is parsed or applied. Raw bodies are never logged or stored.
import { handleWebhook } from '../../../lib/payments/index.js';
export async function onRequestPost({ request, env, params }) {
  let r;
  try { r = await handleWebhook(env, String(params.provider || '').toLowerCase(), request); }
  catch (e) { console.error('payments webhook error', e?.message?.slice(0, 120)); r = { status: 500, body: { error: 'internal error' } }; }
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
