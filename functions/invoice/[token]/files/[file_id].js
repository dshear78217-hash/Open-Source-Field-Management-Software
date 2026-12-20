// Public: GET /invoice/{token}/files/{file_id} (no session). Serves a file ONLY when the token is a valid
// public view token, the file is linked to that token's document, and the file is opted in (customer_visible = 1).
// Anything else returns 404, so staff-only files are never reachable through a customer link.
import { getPublicDocumentFile } from '../../../lib/files.js';

const nf = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } });

export async function onRequestGet({ params, env }) {
  try {
    const f = await getPublicDocumentFile(env, String(params.token || ''), String(params.file_id || ''));
    if (!f) return nf();
    const inline = /^image\//.test(f.contentType) || f.contentType === 'application/pdf';
    return new Response(f.body, { headers: {
      'content-type': f.contentType, 'x-content-type-options': 'nosniff',
      'content-disposition': (inline ? 'inline' : 'attachment') + '; filename="' + String(f.filename || 'file').replace(/[^\w.\- ]/g, '_') + '"',
      'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'none'; sandbox" } });
  } catch (e) { return nf(); }
}
