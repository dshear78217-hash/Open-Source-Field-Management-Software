// QuickBooks Online OAuth2 redirect target: /api/qb/callback?code=..&realmId=..&state=..  (office user must be signed in)
import { authenticate, errorResponse } from '../../lib/gateway.js';
import { qbCallback } from '../../lib/qb.js';
export async function onRequest({ request, env }) {
  try {
    const actor = await authenticate(request, env);
    const u = new URL(request.url);
    await qbCallback(env, actor, { code: u.searchParams.get('code'), realmId: u.searchParams.get('realmId'), state: u.searchParams.get('state'), redirect_uri: `${u.origin}/api/qb/callback` });
    return Response.redirect(`${u.origin}/#/quickbooks`, 302);
  } catch (e) { return errorResponse(e); }
}
