// Durable, human-readable job and document numbers (J-10001, INV-10001, EST-10001-2).
// Assigned server-side from a D1 counter. Never reused, including after cancel or draft delete.
export const formatJobNumber = n => 'J-' + n;
export const jobSeq = jobOrNumber => {
  const s = typeof jobOrNumber === 'object' ? jobOrNumber?.job_number : jobOrNumber;
  const m = String(s || '').match(/J-(\d+)/i);
  return m ? +m[1] : null;
};
/** Human job number from a job row (or a J-… string). Do not pass a raw numeric id. */
export const jobNo = job => {
  if (job == null) return '';
  if (typeof job === 'object') return job.job_number || '';
  if (typeof job === 'string' && /^J-\d+$/i.test(job)) return job.toUpperCase();
  return '';
};

export async function allocJobNumber(env) {
  const r = await env.DB.prepare("UPDATE number_sequences SET next_value = next_value + 1 WHERE name = 'job' RETURNING next_value - 1 AS n").first();
  if (!r || r.n == null) throw Object.assign(new Error('Job number sequence is not initialized'), { status: 500 });
  return 'J-' + r.n;
}

function docPrefix(kind) { return kind === 'invoice' ? 'INV' : 'EST'; }
function docSeqKey({ kind, job_id, customer_id }) {
  return job_id ? `doc:${kind}:job:${job_id}` : `doc:${kind}:cust:${customer_id}`;
}
/** Suffix index encoded in INV-10001 or INV-10001-2 (or EST-C12 / EST-C12-3). First doc is 1. */
export function documentNumberSuffix(number, { kind, job_id, customer_id, job_seq }) {
  const prefix = docPrefix(kind);
  const seq = job_id ? String(job_seq ?? '') : ('C' + customer_id);
  if (!seq || seq === 'Cundefined' || seq === 'Cnull') return null;
  const m = String(number || '').match(new RegExp(`^${prefix}-${seq}(?:-(\\d+))?$`, 'i'));
  if (!m) return null;
  return m[1] ? +m[1] : 1;
}

async function bumpDocSequence(env, key, nextValue) {
  const n = Math.max(1, +nextValue || 1);
  await env.DB.prepare(`INSERT INTO number_sequences(name, next_value) VALUES (?,?)
    ON CONFLICT(name) DO UPDATE SET next_value = CASE WHEN excluded.next_value > number_sequences.next_value THEN excluded.next_value ELSE number_sequences.next_value END`)
    .bind(key, n).run();
}

async function maxUsedDocumentSuffix(env, { kind, job_id, customer_id, job_seq }) {
  const key = docSeqKey({ kind, job_id, customer_id });
  let max = 0;
  const rows = job_id
    ? await env.DB.prepare('SELECT number FROM documents WHERE job_id=? AND kind=?').bind(job_id, kind).all()
    : await env.DB.prepare('SELECT number FROM documents WHERE customer_id=? AND kind=? AND job_id IS NULL').bind(customer_id, kind).all();
  const list = rows?.results || [];
  for (const r of list) {
    const s = documentNumberSuffix(r.number, { kind, job_id, customer_id, job_seq });
    if (s && s > max) max = s;
  }
  const seqRow = await env.DB.prepare('SELECT next_value FROM number_sequences WHERE name=?').bind(key).first();
  if (seqRow && seqRow.next_value != null) max = Math.max(max, Math.max(0, +seqRow.next_value - 1));
  return { max, key, prefix: docPrefix(kind), seq: job_id ? String(job_seq) : ('C' + customer_id) };
}

/** Remember a deleted document's number so the next assign skips it. */
export async function reserveDocumentNumber(env, { kind, job_id, customer_id, number }) {
  let job_seq = null;
  if (job_id) {
    const j = await env.DB.prepare('SELECT job_number FROM jobs WHERE id=?').bind(job_id).first();
    job_seq = jobSeq(j);
  }
  const used = documentNumberSuffix(number, { kind, job_id, customer_id, job_seq });
  const { max, key } = await maxUsedDocumentSuffix(env, { kind, job_id, customer_id, job_seq });
  const hold = Math.max(max, used || 0);
  if (hold > 0) await bumpDocSequence(env, key, hold + 1);
}

export async function assignDocumentNumber(env, { kind, job_id, customer_id, id }) {
  const prefix = docPrefix(kind);
  let job_seq = null;
  if (job_id) {
    const j = await env.DB.prepare('SELECT job_number FROM jobs WHERE id=?').bind(job_id).first();
    job_seq = jobSeq(j);
  }
  const { max, key, seq } = await maxUsedDocumentSuffix(env, { kind, job_id, customer_id, job_seq });
  const n = max + 1;
  await bumpDocSequence(env, key, n + 1);
  return n <= 1 ? `${prefix}-${seq}` : `${prefix}-${seq}-${n}`;
}

export function diffFields(before, after, keys) {
  const changes = [];
  const ks = keys || [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])];
  for (const k of ks) {
    if (k === 'photo_data' || k === 'data') continue;
    const o = before?.[k], n = after?.[k];
    if (String(o ?? '') !== String(n ?? '')) changes.push({ field: k, from: o ?? null, to: n ?? null });
  }
  return changes;
}
