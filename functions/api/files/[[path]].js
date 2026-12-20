// Files linked to customers, locations, jobs, equipment and documents.
//   POST /api/files            multipart upload: field "file" (or "photo") + customer_id | location_id | job_id | equipment_id | document_id (or *_wex_id), kind, note, wex_id
//   GET  /api/files/<id>       the bytes (signed-in staff or an API key)
// Photos (JPEG/PNG/WebP/HEIC/GIF) and PDFs only. Limits depend on where files are stored (GET /api/files/limits): in the database, photos up to 1 MB (browsers shrink to ~300 KB) and PDFs up to 2 MB; with R2, 15 MB.
// Works with an `import` or `schedule` scope key.
import { authenticate, json, errorResponse } from '../../lib/gateway.js';
import { addFile, getFileBytes, linksFromBody, limitsFor, storageInfo } from '../../lib/files.js';

export async function onRequest({ request, env, params }) {
  try {
    const actor = await authenticate(request, env);
    const parts = params.path || [];
    if (request.method === 'GET' && parts[0] === 'limits') return json(await storageInfo(env));
    if (request.method === 'GET') {
      const id = +parts[0]; if (!id) return json({ error: 'file id required' }, 400);
      const { body, contentType, filename } = await getFileBytes(env, actor, { id });
      const img = /^image\//.test(contentType) || contentType === 'application/pdf';
      return new Response(body, { headers: {
        'content-type': contentType, 'x-content-type-options': 'nosniff',
        'content-disposition': `${img ? 'inline' : 'attachment'}; filename="${String(filename || 'file').replace(/"/g, '')}"`,
        'cache-control': 'private, max-age=300', 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'none'; sandbox" } });
    }
    if (request.method !== 'POST') return json({ error: 'method' }, 405);
    const len = +(request.headers.get('content-length') || 0);
    const L = limitsFor(env);
    if (len > Math.max(L.image_bytes, L.pdf_bytes) + 200000) return json({ error: { message: `File is too large (limit ${Math.round(Math.max(L.image_bytes, L.pdf_bytes) / 1024)} KB while files are stored in the ${L.storage === 'd1' ? 'database' : 'cloud'})`, status: 413 } }, 413);
    const form = await request.formData();
    const file = form.get('file') || form.get('photo');
    if (!file || typeof file === 'string') return json({ error: { message: 'multipart field "file" is required', status: 400 } }, 400);
    const f = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string'));
    const links = await linksFromBody(env, f);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const out = await addFile(env, actor, { ...links, filename: file.name, content_type: file.type, bytes, kind: f.kind, note: f.note, wex_id: f.wex_id, customer_visible: f.customer_visible, include_with_invoice: f.include_with_invoice }, { via: actor.type === 'agent' ? 'rest' : 'ui' }, { strict: true });
    return json(out, out.duplicate ? 200 : 201);
  } catch (e) { return errorResponse(e); }
}
