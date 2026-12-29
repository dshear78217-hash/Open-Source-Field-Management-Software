// Job file attachments (photos, PDFs, office docs). Bytes live in R2 when PHOTOS is bound, otherwise in job_photos.data.
import { must, err, audit, one, all, actorLabel, techAssignedToJob } from './core.js';
import { jobNo } from './numbers.js';
import { addFile, listFiles } from './files.js';   // circular, used only at call time

export const MAX_BYTES = 15 * 1024 * 1024;
export const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'image/gif': 'gif' };
export const DOC_TYPES = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/rtf': 'rtf'
};
export const ALL_TYPES = { ...IMAGE_TYPES, ...DOC_TYPES, 'image/jpg': 'jpg' };

const isHeic = f => /\.(heic|heif)$/i.test(f.name || '');
export function extOf(ctype, filename) {
  const c = String(ctype || '').toLowerCase();
  if (ALL_TYPES[c]) return ALL_TYPES[c];
  const m = String(filename || '').match(/\.([a-z0-9]{1,8})$/i);
  return m ? m[1].toLowerCase() : 'bin';
}
export function allowedType(ctype, filename) {
  let t = String(ctype || '').toLowerCase();
  if (!t && isHeic({ name: filename })) t = 'image/heic';
  if (t === 'image/jpg') t = 'image/jpeg';
  if (ALL_TYPES[t]) return t;
  const e = extOf('', filename);
  const byExt = Object.entries(ALL_TYPES).find(([, ext]) => ext === e);
  return byExt ? byExt[0] : null;
}

export function publicAttachment(row, job) {
  return {
    id: row.id, job_id: row.job_id, job_no: jobNo(job || row), filename: row.filename,
    content_type: row.content_type, size: row.size, kind: row.kind, note: row.note,
    uploaded_by: row.uploaded_by, at: row.at, stored: !!(row.r2_key || row.data)
  };
}

export async function listJobAttachments(env, actor, { job_id }) {
  must(actor, 'read');
  const j = await one(env, 'SELECT id, job_number, customer_id, tech_id FROM jobs WHERE id=?', job_id);
  if (!j) throw err('Job not found', 404);
  if (actor.type === 'user' && actor.role === 'tech' && j.tech_id !== actor.id) {
    const jt = await one(env, 'SELECT 1 x FROM job_techs WHERE job_id=? AND user_id=?', job_id, actor.id);
    if (!jt && !(await techAssignedToJob(env, actor, j.id))) throw err('Not your job', 403);
  }
  const l = await listFiles(env, actor, { job_id });
  return { job_id: j.id, job_no: jobNo(j), items: l.items.map(i => ({ ...i, job_no: i.job_no || j.job_number })) };
}

export async function listCustomerAttachments(env, actor, { customer_id }) {
  must(actor, 'read');
  const l = await listFiles(env, actor, { customer_id });
  return { customer_id: +customer_id, items: l.items };
}

export async function addJobAttachment(env, actor, { job_id, filename, content_type, bytes, size, kind, note }, ctx) {
  // Techs may attach files to their own jobs (assignment checked below); everyone else needs the schedule scope / office role.
  if (!(actor.type === 'user' && actor.role === 'tech')) must(actor, 'schedule');
  const j = await one(env, 'SELECT id, job_number, customer_id, tech_id FROM jobs WHERE id=?', job_id);
  if (!j) throw err('Job not found', 404);
  if (actor.type === 'user' && actor.role === 'tech' && !(await techAssignedToJob(env, actor, j.id))) throw err('Not your job', 403);
  const knd = ['photo', 'nameplate', 'part', 'attachment', 'pdf'].includes(kind) ? kind : undefined;
  const f = await addFile(env, actor, { job_id, filename, content_type, bytes: bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes, kind: knd, note }, ctx, { strict: false });
  return { ...f, job_no: j.job_number };
}

export async function getAttachmentBytes(env, actor, { job_id, id }) {
  must(actor, 'read');
  const p = await one(env, `SELECT p.*, j.tech_id, j.job_number FROM job_photos p JOIN jobs j ON j.id=p.job_id WHERE p.id=? AND p.job_id=?`, id, job_id);
  if (!p) throw err('Attachment not found', 404);
  if (actor.type === 'user' && actor.role === 'tech' && p.tech_id !== actor.id && !(await techAssignedToJob(env, actor, +job_id))) throw err('Not your job', 403);
  let body = null;
  if (env.PHOTOS && p.r2_key) {
    const obj = await env.PHOTOS.get(p.r2_key);
    if (obj) body = obj.body;
  }
  if (!body && p.data) body = p.data;
  if (!body) throw err('File is not stored', 404);
  return { row: p, body, contentType: p.content_type || 'application/octet-stream', filename: p.filename || `file-${id}` };
}

export async function getUserPhoto(env, { id }) {
  return one(env, 'SELECT id,name,photo_r2_key,photo_type,photo_data,photo_at FROM users WHERE id=?', id);
}

export async function saveUserPhoto(env, actor, { id, bytes, content_type }, ctx) {
  must(actor, 'admin');
  const u = await one(env, 'SELECT * FROM users WHERE id=?', id);
  if (!u) throw err('User not found', 404);
  const ctype = allowedType(content_type, 'photo.jpg') || 'image/jpeg';
  if (!IMAGE_TYPES[ctype]) throw err('Profile photos must be JPEG, PNG, WebP, HEIC, or GIF', 415);
  const len = bytes?.byteLength ?? bytes?.length ?? 0;
  if (len > MAX_BYTES) throw err('max 15 MB', 413);
  let key = null, data = null;
  if (env.PHOTOS && bytes) {
    key = `users/${id}/${crypto.randomUUID()}.jpg`;
    await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: ctype } });
  } else if (bytes) data = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
  await env.DB.prepare("UPDATE users SET photo_r2_key=?, photo_type=?, photo_data=?, photo_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?")
    .bind(key, ctype, data, id).run();
  await audit(env, actor, ctx, 'user.photo', 'user', id, { name: u.name, stored: !!(key || data) });
  return { id: +id, has_photo: true };
}

export async function clearUserPhoto(env, actor, { id }, ctx) {
  must(actor, 'admin');
  await env.DB.prepare('UPDATE users SET photo_r2_key=NULL, photo_type=NULL, photo_data=NULL, photo_at=NULL WHERE id=?').bind(id).run();
  await audit(env, actor, ctx, 'user.photo.clear', 'user', id, {});
  return { id: +id, has_photo: false };
}

export async function userPhotoBytes(env, { id }) {
  const u = await one(env, 'SELECT photo_r2_key, photo_type, photo_data FROM users WHERE id=?', id);
  if (!u) throw err('User not found', 404);
  let body = null;
  if (env.PHOTOS && u.photo_r2_key) {
    const obj = await env.PHOTOS.get(u.photo_r2_key);
    if (obj) body = obj.body;
  }
  if (!body && u.photo_data) body = u.photo_data;
  if (!body) throw err('No photo', 404);
  return { body, contentType: u.photo_type || 'image/jpeg' };
}

/** MCP/REST JSON body: { filename, content_type, data_base64, note, kind } */
export async function addAttachmentFromJson(env, actor, a, ctx) {
  if (!a.data_base64) throw err('data_base64 is required (or upload via POST /api/photos/<jobId>)', 400);
  let raw;
  try { raw = Uint8Array.from(atob(a.data_base64), c => c.charCodeAt(0)); }
  catch { throw err('data_base64 is not valid base64', 400); }
  return addJobAttachment(env, actor, { job_id: a.job_id, filename: a.filename, content_type: a.content_type, bytes: raw, size: raw.byteLength, kind: a.kind, note: a.note }, ctx);
}
