// Files (photos, PDFs) linked to a customer, location, job, equipment unit and/or document.
// Bytes live in R2 when the PHOTOS binding exists; otherwise in D1 as file_chunks (a D1 row is capped at 2 MB, so files are cut into pieces).
import { must, can, err, audit, one, all, actorLabel, techAssignedToJob } from './core.js';
import { jobNo } from './numbers.js';
import { ALL_TYPES, IMAGE_TYPES, allowedType, extOf } from './attachments.js';

// ---- storage interface -------------------------------------------------------------------------
// R2 is not enabled on this Cloudflare account yet, so files go into D1 (file_chunks) with tight limits to protect the 500 MB database cap.
// When an R2 bucket is bound as PHOTOS the same code stores there with the roomy limits; nothing else changes.
export const LIMITS = {
  d1: { storage: 'd1', image_bytes: 1_000_000, pdf_bytes: 2_000_000, other_bytes: 1_000_000, recommended_image_bytes: 300_000, import_call_bytes: 4_000_000, total_bytes: 300_000_000 },
  r2: { storage: 'r2', image_bytes: 15_000_000, pdf_bytes: 15_000_000, other_bytes: 15_000_000, recommended_image_bytes: 2_000_000, import_call_bytes: 25_000_000, total_bytes: Infinity }
};
export const limitsFor = env => (env.PHOTOS ? LIMITS.r2 : LIMITS.d1);
export const FILE_MAX = LIMITS.r2.image_bytes;            // hard ceiling (R2 mode); the active limit comes from limitsFor(env)
export const maxFor = (env, ctype) => { const L = limitsFor(env); return IMAGE_TYPES[ctype] ? L.image_bytes : (ctype === 'application/pdf' ? L.pdf_bytes : L.other_bytes); };
export async function storageInfo(env) {
  const L = limitsFor(env);
  const used = await one(env, 'SELECT coalesce(sum(size),0) b, count(*) n FROM files WHERE r2_key IS NULL AND chunks>0');
  return { ...L, total_bytes: L.total_bytes === Infinity ? null : L.total_bytes, used_bytes: used.b, files_in_d1: used.n,
    message: env.PHOTOS ? 'Files are stored in R2.' : 'R2 storage is not enabled yet, so files are stored in the database with tight limits: photos are shrunk to about 300 KB in the browser (1 MB hard limit), PDFs up to 2 MB.' };
}
export const STRICT_TYPES = { ...IMAGE_TYPES, 'application/pdf': 'pdf' };
const CHUNK = 512 * 1024;
export const FILE_KINDS = ['photo', 'nameplate', 'part', 'attachment', 'pdf'];

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export async function sha256(bytes) { return hex(await crypto.subtle.digest('SHA-256', bytes)); }
export function decodeBase64(s) {
  const clean = String(s || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  try { const bin = atob(clean); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
  catch { throw err('data_base64 is not valid base64', 400); }
}
/** Content type check. strict = photos and PDFs only (upload endpoint and import); otherwise the older wider list is accepted too. */
export function checkType(content_type, filename, strict) {
  const t = allowedType(content_type, filename);
  if (!t) throw err('Only photos (JPEG, PNG, WebP, HEIC, GIF) and PDFs are accepted' + (strict ? '' : ', plus Word/Excel/text files'), 415);
  if (strict && !STRICT_TYPES[t]) throw err('This endpoint accepts photos (JPEG, PNG, WebP, HEIC, GIF) and PDFs only', 415);
  return t;
}

export function publicFile(r) {
  return { id: r.id, source: 'files', url: `/api/files/${r.id}`, wex_id: r.wex_id || null, filename: r.filename, content_type: r.content_type, size: r.size, kind: r.kind, note: r.note,
    customer_id: r.customer_id ?? null, location_id: r.location_id ?? null, job_id: r.job_id ?? null, equipment_id: r.equipment_id ?? null, document_id: r.document_id ?? null,
    job_no: r.job_number || '', uploaded_by: r.uploaded_by, at: r.at, stored: !!(r.r2_key || r.chunks), customer_visible: !!r.customer_visible };
}
const SEL = 'id,wex_id,customer_id,location_id,job_id,equipment_id,document_id,filename,content_type,size,kind,note,r2_key,chunks,job_number,uploaded_by,at,customer_visible';

/** Optional opt-in flag from customer_visible (or alias include_with_invoice). undefined = not sent. */
export function visibleFlag(a) {
  const v = a?.customer_visible !== undefined ? a.customer_visible : a?.include_with_invoice;
  if (v === undefined || v === null || v === '') return undefined;
  if (v === true || v === 1 || /^(true|1|yes|on)$/i.test(String(v))) return 1;
  if (v === false || v === 0 || /^(false|0|no|off)$/i.test(String(v))) return 0;
  throw err('customer_visible must be true or false', 400);
}

async function putBytes(env, id, bytes, ctype, filename) {
  if (env.PHOTOS) {
    const key = `files/${id}/${crypto.randomUUID()}.${extOf(ctype, filename)}`;
    await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: ctype } });
    await env.DB.prepare('UPDATE files SET r2_key=? WHERE id=?').bind(key, id).run();
    return;
  }
  let n = 0;
  // One statement at a time: D1 batch() is JSON and cannot carry BLOB parameters (and the import tx queues writes).
  for (let off = 0; off < bytes.byteLength; off += CHUNK)
    await env.DB.prepare('INSERT INTO file_chunks (file_id,seq,data) VALUES (?,?,?)').bind(id, n++, bytes.slice(off, off + CHUNK)).run();
  await env.DB.prepare('UPDATE files SET chunks=? WHERE id=?').bind(n, id).run();
}

/** Resolve the links a file should carry from whatever the caller gave (job -> customer/location, equipment -> location/customer ...). */
export async function resolveLinks(env, a) {
  const L = { customer_id: a.customer_id || null, location_id: a.location_id || null, job_id: a.job_id || null, equipment_id: a.equipment_id || null, document_id: a.document_id || null };
  let job = null;
  if (L.document_id) { const d = await one(env, 'SELECT id,job_id,customer_id FROM documents WHERE id=?', L.document_id); if (!d) throw err('Document not found', 404); L.job_id ||= d.job_id; L.customer_id ||= d.customer_id; }
  if (L.job_id) { job = await one(env, 'SELECT id,job_number,customer_id,location_id,tech_id FROM jobs WHERE id=?', L.job_id); if (!job) throw err('Job not found', 404); L.customer_id ||= job.customer_id; L.location_id ||= job.location_id; }
  if (L.equipment_id) { const e = await one(env, 'SELECT id,location_id,customer_id FROM equipment WHERE id=?', L.equipment_id); if (!e) throw err('Equipment not found', 404); L.location_id ||= e.location_id; L.customer_id ||= e.customer_id; }
  if (L.location_id) { const l = await one(env, 'SELECT id,customer_id FROM locations WHERE id=?', L.location_id); if (!l) throw err('Location not found', 404); L.customer_id ||= l.customer_id; }
  if (L.customer_id) { const c = await one(env, 'SELECT id FROM customers WHERE id=?', L.customer_id); if (!c) throw err('Customer not found', 404); }
  if (L.document_id) { const d = await one(env, 'SELECT job_id,customer_id FROM documents WHERE id=?', L.document_id); if (d.customer_id !== Number(L.customer_id) || (d.job_id != null && d.job_id !== Number(L.job_id))) throw err('Document and file links must belong to the same job/customer', 400); }
  if (job && (Number(L.customer_id) !== job.customer_id || (job.location_id != null && Number(L.location_id) !== job.location_id))) throw err('Job and file links must belong to the same customer/location', 400);
  if (L.equipment_id) { const eq = await one(env, 'SELECT location_id,customer_id FROM equipment WHERE id=?', L.equipment_id); if (Number(L.location_id) !== eq.location_id || Number(L.customer_id) !== eq.customer_id) throw err('Equipment and file links must belong to the same customer/location', 400); }
  if (L.location_id) { const loc = await one(env, 'SELECT customer_id FROM locations WHERE id=?', L.location_id); if (Number(L.customer_id) !== loc.customer_id) throw err('Location and file links must belong to the same customer', 400); }
  if (!L.customer_id && !L.job_id) throw err('A file needs a customer, location, job, equipment or document to attach to', 400);
  return { L, job };
}

/** Store one file. Returns { ...publicFile, duplicate? }. Idempotent on wex_id, else on (links + filename + sha256). */
export async function addFile(env, actor, a, ctx, { strict = false, source = null } = {}) {
  const isTech = actor.type === 'user' && actor.role === 'tech';
  const canWrite = actor.type === 'wex-import' || isTech || can(actor, 'schedule') || can(actor, 'import');
  if (!canWrite) throw err(actor.type === 'agent' ? 'This API key needs the "import" or "schedule" scope to upload files' : 'Not allowed for your role', 403);
  const wantVisible = visibleFlag(a);
  if (wantVisible !== undefined && !canSetFileVisibility(actor)) throw err(actor.type === 'agent' ? 'Only the office (or an API key with the "import" scope) can set customer_visible' : 'Only the office can set customer_visible', 403);
  const bytes = a.bytes;
  if (!bytes || !bytes.byteLength) throw err('The file is empty', 400);
  const filename = String(a.filename || 'file').replace(/[^\w.\- ]/g, '_').slice(0, 80) || 'file';
  const ctype = checkType(a.content_type, filename, strict);
  const cap = maxFor(env, ctype);
  if (bytes.byteLength > cap) throw err(`File is too large: ${(bytes.byteLength / 1024).toFixed(0)} KB, the limit for ${IMAGE_TYPES[ctype] ? 'photos' : ctype === 'application/pdf' ? 'PDFs' : 'this file type'} is ${(cap / 1024).toFixed(0)} KB while files are stored in the database${IMAGE_TYPES[ctype] ? ' (shrink the photo, about 300 KB is plenty)' : ''}`, 413);
  const { L, job } = await resolveLinks(env, a);
  if (isTech) {
    if (!job) throw err('Techs can only upload files to a job they are assigned to', 403);
    if (!(await techAssignedToJob(env, actor, job.id))) throw err('Not your job', 403);
  }
  const kind = FILE_KINDS.includes(a.kind) ? a.kind : (IMAGE_TYPES[ctype] ? 'photo' : (ctype === 'application/pdf' ? 'pdf' : 'attachment'));
  const wex_id = a.wex_id ? String(a.wex_id) : null;
  const hash = await sha256(bytes);
  let dup = wex_id ? await one(env, `SELECT ${SEL} FROM files WHERE wex_id=?`, wex_id) : null;
  if (!dup) dup = await one(env, `SELECT ${SEL} FROM files WHERE sha256=? AND filename=? AND coalesce(customer_id,0)=? AND coalesce(job_id,0)=? AND coalesce(location_id,0)=? AND coalesce(equipment_id,0)=? AND coalesce(document_id,0)=?`,
    hash, filename, L.customer_id || 0, L.job_id || 0, L.location_id || 0, L.equipment_id || 0, L.document_id || 0);
  if (dup) {
    // A repeat upload never changes the existing file's customer visibility; use PATCH /api/v1/files/{id} (office only).
    const out = { ...publicFile(dup), duplicate: true };
    if (wantVisible !== undefined && (dup.customer_visible ? 1 : 0) !== wantVisible) out.warning = 'This file was already uploaded; its customer_visible setting was not changed. The office can change it with PATCH /files/{id}.';
    return out;
  }
  if (!env.PHOTOS) {
    const L = limitsFor(env), used = (await one(env, 'SELECT coalesce(sum(size),0) b FROM files WHERE r2_key IS NULL AND chunks>0')).b;
    if (used + bytes.byteLength > L.total_bytes) throw err(`File storage in the database is full (${Math.round(used / 1048576)} MB of ${Math.round(L.total_bytes / 1048576)} MB). Enable R2 storage or delete old files.`, 507);
  }
  const uploader = a.uploaded_by || actorLabel(actor);
  const r = await env.DB.prepare('INSERT INTO files (wex_id,customer_id,location_id,job_id,equipment_id,document_id,filename,content_type,size,kind,note,sha256,job_number,uploaded_by,user_id,source,at,customer_visible) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,coalesce(?,strftime(\'%Y-%m-%dT%H:%M:%SZ\',\'now\')),?) RETURNING id')
    .bind(wex_id, L.customer_id, L.location_id, L.job_id, L.equipment_id, L.document_id, filename, ctype, bytes.byteLength, kind, a.note ? String(a.note).slice(0, 500) : null, hash, job ? job.job_number : null, uploader, actor.type === 'user' ? actor.id : null, source || a.source || null, a.at || null, wantVisible ?? 0).first();
  try { await putBytes(env, r.id, bytes, ctype, filename); }
  catch (e) { await env.DB.prepare('DELETE FROM file_chunks WHERE file_id=?').bind(r.id).run(); await env.DB.prepare('DELETE FROM files WHERE id=?').bind(r.id).run(); throw err('Could not store the file: ' + (e.message || e), 500); }
  await audit(env, actor, ctx, 'attachment.create', job ? 'job' : 'customer', job ? job.id : L.customer_id,
    { number: job?.job_number, file_id: r.id, filename, content_type: ctype, size: bytes.byteLength, links: Object.fromEntries(Object.entries(L).filter(([, v]) => v)), wex_id, customer_visible: !!(wantVisible ?? 0) });
  const row = await one(env, `SELECT ${SEL} FROM files WHERE id=?`, r.id);
  return publicFile(row);
}

/** Links from ids or wex ids: customer_id|customer_wex_id, location_*, job_*, equipment_*, document_id */
export async function linksFromBody(env, a) {
  const look = async (table, id, wid) => {
    if (id) return +id;
    if (!wid) return null;
    const r = await one(env, `SELECT id FROM ${table} WHERE wex_id=?`, String(wid));
    if (!r) throw err(`${table} with wex_id ${wid} not found`, 404);
    return r.id;
  };
  return { customer_id: await look('customers', a.customer_id, a.customer_wex_id), location_id: await look('locations', a.location_id, a.location_wex_id),
    job_id: await look('jobs', a.job_id, a.job_wex_id), equipment_id: await look('equipment', a.equipment_id, a.equipment_wex_id), document_id: await look('documents', a.document_id, a.document_wex_id) };
}
/** JSON body: { filename, content_type, data_base64, <links>, kind, note, wex_id } */
export async function addFileFromJson(env, actor, a, ctx) {
  if (!a.data_base64) throw err('data_base64 is required (or send multipart to POST /api/files)', 400);
  const links = await linksFromBody(env, a);
  const bytes = decodeBase64(a.data_base64);
  return addFile(env, actor, { ...links, filename: a.filename, content_type: a.content_type, bytes, kind: a.kind, note: a.note, wex_id: a.wex_id, customer_visible: a.customer_visible, include_with_invoice: a.include_with_invoice }, ctx, { strict: true });
}

export async function listFiles(env, actor, q = {}) {
  must(actor, 'read');
  const where = [], args = [];
  for (const k of ['customer_id', 'location_id', 'job_id', 'equipment_id', 'document_id']) if (q[k]) { where.push(`${k}=?`); args.push(+q[k]); }
  if (!where.length) throw err('Pass customer_id, location_id, job_id, equipment_id or document_id', 400);
  if (actor.type === 'user' && actor.role === 'tech' && !q.job_id) throw err('Open your assigned job for files', 403);
  if (q.job_id && actor.type === 'user' && actor.role === 'tech') {
    const j = await one(env, 'SELECT tech_id FROM jobs WHERE id=?', +q.job_id); if (!j) throw err('Job not found', 404);
    const jt = await one(env, 'SELECT 1 x FROM job_techs WHERE job_id=? AND user_id=?', +q.job_id, actor.id);
    if (j.tech_id !== actor.id && !jt && !(await techAssignedToJob(env, actor, +q.job_id))) throw err('Not your job', 403);
  }
  const rows = await all(env, `SELECT ${SEL} FROM files WHERE ${where.join(' AND ')} ORDER BY at DESC, id DESC LIMIT 500`, ...args);
  const items = rows.map(publicFile);
  // older uploads that live in job_photos
  let legacy = [];
  if (q.job_id) legacy = await all(env, 'SELECT p.id,p.job_id,p.filename,p.content_type,p.size,p.kind,p.note,p.uploaded_by,p.at,p.r2_key,CASE WHEN p.data IS NOT NULL OR p.r2_key IS NOT NULL THEN 1 ELSE 0 END stored,j.job_number,j.customer_id,j.location_id FROM job_photos p JOIN jobs j ON j.id=p.job_id WHERE p.job_id=?', +q.job_id);
  else if (q.customer_id) legacy = await all(env, 'SELECT p.id,p.job_id,p.filename,p.content_type,p.size,p.kind,p.note,p.uploaded_by,p.at,p.r2_key,CASE WHEN p.data IS NOT NULL OR p.r2_key IS NOT NULL THEN 1 ELSE 0 END stored,j.job_number,j.customer_id,j.location_id FROM job_photos p JOIN jobs j ON j.id=p.job_id WHERE j.customer_id=?', +q.customer_id);
  else if (q.location_id) legacy = await all(env, 'SELECT p.id,p.job_id,p.filename,p.content_type,p.size,p.kind,p.note,p.uploaded_by,p.at,p.r2_key,CASE WHEN p.data IS NOT NULL OR p.r2_key IS NOT NULL THEN 1 ELSE 0 END stored,j.job_number,j.customer_id,j.location_id FROM job_photos p JOIN jobs j ON j.id=p.job_id WHERE j.location_id=?', +q.location_id);
  else if (q.equipment_id) legacy = await all(env, 'SELECT p.id,p.job_id,p.filename,p.content_type,p.size,p.kind,p.note,p.uploaded_by,p.at,p.r2_key,CASE WHEN p.data IS NOT NULL OR p.r2_key IS NOT NULL THEN 1 ELSE 0 END stored,j.job_number,j.customer_id,j.location_id FROM job_photos p JOIN jobs j ON j.id=p.job_id WHERE p.equipment_id=?', +q.equipment_id);
  for (const p of legacy) items.push({ id: p.id, source: 'job_photos', url: `/api/photos/${p.job_id}/${p.id}`, filename: p.filename, content_type: p.content_type, size: p.size, kind: p.kind, note: p.note,
    customer_id: p.customer_id, location_id: p.location_id, job_id: p.job_id, job_no: p.job_number || '', uploaded_by: p.uploaded_by, at: p.at, stored: !!p.stored });
  items.sort((a, b) => String(b.at).localeCompare(String(a.at)) || b.id - a.id);
  return { filter: Object.fromEntries(Object.entries(q).filter(([k, v]) => v && /_id$/.test(k))), count: items.length, items };
}

export async function getFileBytes(env, actor, { id }) {
  must(actor, 'read');
  const f = await one(env, 'SELECT * FROM files WHERE id=?', id);
  if (!f) throw err('File not found', 404);
  if (actor.type === 'user' && actor.role === 'tech' && !f.job_id) throw err('File is not on your assigned job', 403);
  if (f.job_id && actor.type === 'user' && actor.role === 'tech') {
    const j = await one(env, 'SELECT tech_id FROM jobs WHERE id=?', f.job_id);
    const jt = await one(env, 'SELECT 1 x FROM job_techs WHERE job_id=? AND user_id=?', f.job_id, actor.id);
    if (j?.tech_id !== actor.id && !jt && !(j && await techAssignedToJob(env, actor, +f.job_id))) throw err('Not your job', 403);
  }
  let body = null;
  if (f.r2_key && env.PHOTOS) { const obj = await env.PHOTOS.get(f.r2_key); if (obj) body = obj.body; }
  if (!body && f.chunks) {
    const rows = await all(env, 'SELECT data FROM file_chunks WHERE file_id=? ORDER BY seq', id);
    const out = new Uint8Array(rows.reduce((n, r) => n + (r.data.byteLength ?? r.data.length), 0)); let o = 0;
    for (const r of rows) { const d = r.data instanceof ArrayBuffer ? new Uint8Array(r.data) : Uint8Array.from(r.data); out.set(d, o); o += d.length; }
    body = out;
  }
  if (!body) throw err('File bytes are not stored (metadata only)', 404);
  return { row: f, body, contentType: f.content_type || 'application/octet-stream', filename: f.filename };
}

/** Who may change whether a file is shown on the customer invoice: office admins, or agent keys with the import scope. */
export const canSetFileVisibility = actor => !!actor && ((actor.type === 'user' && actor.role === 'admin') || (actor.type === 'agent' && Array.isArray(actor.scopes) && actor.scopes.includes('import')));

/** Toggle "Include with customer invoice" on an existing file. Office admins, or agent keys with the import scope. */
export async function setFileCustomerVisible(env, actor, a, ctx) {
  const okActor = canSetFileVisibility(actor);
  if (!okActor) throw err(actor.type === 'agent' ? 'This API key needs the "import" scope to change invoice attachments' : 'Only the office can change invoice attachments', 403);
  const id = Number(a.id);
  if (!Number.isInteger(id) || id <= 0) throw err('file id must be a positive integer', 400);
  const v = visibleFlag(a);
  if (v === undefined) throw err('customer_visible (true or false) is required', 400);
  const f = await one(env, `SELECT ${SEL} FROM files WHERE id=?`, id);
  if (!f) throw err('File not found', 404);
  if ((f.customer_visible ? 1 : 0) !== v) {
    await env.DB.prepare('UPDATE files SET customer_visible=? WHERE id=?').bind(v, id).run();
    await audit(env, actor, ctx, 'attachment.customer_visible', 'attachment', id, { file_id: id, filename: f.filename, document_id: f.document_id ?? null, from: !!f.customer_visible, customer_visible: !!v });
  }
  const row = await one(env, `SELECT ${SEL} FROM files WHERE id=?`, id);
  const out = publicFile(row);
  if (v && !row.document_id) out.warning = 'This file is not linked to an invoice/proposal (document_id), so it will not appear on any customer invoice until it is linked to one.';
  return out;
}

/** Files a customer may see on one document: linked to it AND opted in. */
export async function customerVisibleFiles(env, documentId) {
  if (!documentId) return [];
  return all(env, 'SELECT id, filename, content_type, size, kind, note FROM files WHERE document_id=? AND customer_visible=1 ORDER BY at, id', documentId);
}

/**
 * Public, token-scoped file bytes. Served only when ALL hold:
 *  (a) token is a valid, unexpired, unrevoked view token of a non-void document,
 *  (b) the file is linked to that token's document (files.document_id),
 *  (c) files.customer_visible = 1.
 * Anything else -> null (caller returns 404).
 */
export async function getPublicDocumentFile(env, token, fileId) {
  const { resolvePublicDocumentId } = await import('./invoice-email.js');
  const docId = await resolvePublicDocumentId(env, token);
  if (!docId) return null;
  const id = Number(fileId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const f = await one(env, 'SELECT * FROM files WHERE id=? AND document_id=? AND customer_visible=1', id, docId);
  if (!f) return null;
  let body = null;
  if (f.r2_key && env.PHOTOS) { const obj = await env.PHOTOS.get(f.r2_key); if (obj) body = obj.body; }
  if (!body && f.chunks) {
    const rows = await all(env, 'SELECT data FROM file_chunks WHERE file_id=? ORDER BY seq', id);
    const out = new Uint8Array(rows.reduce((n, r) => n + (r.data.byteLength ?? r.data.length), 0)); let o = 0;
    for (const r of rows) { const d = r.data instanceof ArrayBuffer ? new Uint8Array(r.data) : Uint8Array.from(r.data); out.set(d, o); o += d.length; }
    body = out;
  }
  if (!body) return null;
  return { body, contentType: f.content_type || 'application/octet-stream', filename: f.filename };
}
