// Public: GET /invoice/{token} (no session). Token is 48 hex chars, never an invoice id.
// Wrong, expired, voided, or revoked tokens return 404. The page is cost-free.
import { getPublicInvoice, renderPublicInvoiceHtml, notFoundPage } from '../lib/invoice-email.js';

export async function onRequestGet({ params, env }) {
  try {
    const inv = await getPublicInvoice(env, String(params.token || ''));
    const html = renderPublicInvoiceHtml(inv);
    return new Response(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'private, no-store',
        'x-robots-tag': 'noindex, nofollow',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'DENY'
      }
    });
  } catch (e) {
    if (e?.status && e.status !== 404) console.error('invoice view', e.message?.slice(0, 160));
    return notFoundPage();
  }
}
