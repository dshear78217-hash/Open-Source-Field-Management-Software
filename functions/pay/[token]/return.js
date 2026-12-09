// Customer is back from the hosted page. A browser return never marks an invoice paid by itself: PayPal is captured server-side,
// Helcim's transaction is fetched from Helcim with the API token, and everything else waits for the verified webhook.
import { returnPay } from '../../lib/payments/index.js';
import { page } from '../../lib/payments/page.js';
async function run(request, env, params, extra = {}) {
  const u = new URL(request.url);
  let r;
  try { r = await returnPay(env, String(params.token || ''), { token: u.searchParams.get('token'), ...extra }); }
  catch (e) { r = { state: 'pending' }; }
  return page(r, params.token);
}
export const onRequestGet = ({ request, env, params }) => run(request, env, params);
export async function onRequestPost({ request, env, params }) {
  const f = await request.formData().catch(() => null);
  const tx = f?.get('transaction_id');
  return run(request, env, params, /^[0-9A-Za-z-]{1,40}$/.test(tx || '') ? { transaction_id: tx } : {});
}
