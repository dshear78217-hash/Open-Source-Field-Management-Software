// Files and tech profile photos. POST multipart field "photo" (or "file").
//   POST/GET /api/photos/<jobId>            list (GET) / upload (POST)
//   GET       /api/photos/<jobId>/<photoId> file bytes
//   POST/GET  /api/photos/user/<userId>     profile photo (circle crop is done in the browser)
//   DELETE    /api/photos/user/<userId>
import { authenticate, json, errorResponse } from '../../lib/gateway.js';
import { listJobAttachments, addJobAttachment, getAttachmentBytes, saveUserPhoto, clearUserPhoto, userPhotoBytes, MAX_BYTES } from '../../lib/attachments.js';

async function fileFromForm(request) {
  const form = await request.formData();
  const file = form.get('photo') || form.get('file');
  if (!file || typeof file === 'string') return { error: 'photo file required', status: 400 };
  if (file.size > MAX_BYTES) return { error: 'max 15 MB', status: 413 };
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { file, bytes, kind: form.get('kind'), note: form.get('note') };
}

function fileResponse(body, contentType, filename, inline) {
  const ext = (filename || '').split('.').pop() || 'bin';
  const img = /^image\//.test(contentType) || contentType === 'application/pdf';
  return new Response(body, { headers: {
    'content-type': contentType || 'application/octet-stream',
    'x-content-type-options': 'nosniff',
    'content-disposition': `${(inline ?? img) ? 'inline' : 'attachment'}; filename="${String(filename || 'file').replace(/"/g, '')}"`,
    'cache-control': 'private, max-age=300',
    'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'none'; sandbox"
  } });
}

export async function onRequest({ request, env, params }) {
  try {
    const actor = await authenticate(request, env);
    const parts = params.path || [];
    if (parts[0] === 'user') {
      const userId = +parts[1];
      if (!userId) return json({ error: 'user id required' }, 400);
      if (request.method === 'GET') {
        const { body, contentType } = await userPhotoBytes(env, { id: userId });
        return fileResponse(body, contentType, `user-${userId}.jpg`, true);
      }
      if (request.method === 'DELETE') return json(await clearUserPhoto(env, actor, { id: userId }, { via: 'ui' }));
      if (request.method !== 'POST') return json({ error: 'method' }, 405);
      const got = await fileFromForm(request);
      if (got.error) return json({ error: got.error }, got.status);
      return json(await saveUserPhoto(env, actor, { id: userId, bytes: got.bytes, content_type: got.file.type }, { via: 'ui' }));
    }
    const jobId = +parts[0], photoId = parts[1] ? +parts[1] : null;
    if (!jobId) return json({ error: 'job id required' }, 400);
    if (request.method === 'GET' && !photoId) return json(await listJobAttachments(env, actor, { job_id: jobId }));
    if (request.method === 'GET' && photoId) {
      const { row, body, contentType, filename } = await getAttachmentBytes(env, actor, { job_id: jobId, id: photoId });
      return fileResponse(body, contentType, filename, true);
    }
    if (request.method !== 'POST') return json({ error: 'method' }, 405);
    const got = await fileFromForm(request);
    if (got.error) return json({ error: got.error }, got.status);
    return json(await addJobAttachment(env, actor, {
      job_id: jobId, filename: got.file.name, content_type: got.file.type, bytes: got.bytes, size: got.bytes.byteLength, kind: got.kind, note: got.note
    }, { via: 'ui' }));
  } catch (e) { return errorResponse(e); }
}
