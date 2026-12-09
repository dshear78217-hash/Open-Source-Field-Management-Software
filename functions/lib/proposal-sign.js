// Customer signing for proposals (estimates). Two ways in:
//   1) POST /invoice/{token}/sign  (public; only a valid, unexpired, unrevoked token for an ESTIMATE that is Final/Presented and not yet signed)
//   2) POST /api/v1/documents/{id}/sign  (tech phone "Sign now", or office; agents are refused)
// Storage: proposal_signatures (migration 0035). Signing sets the status to accepted (shown as Signed); lines are already locked outside draft.
import { err, one, all, audit, must, getDocument, techOnJob } from './core.js';
import { hashToken, TOKEN_RE } from './invoice-email.js';

export const MAX_PNG_BYTES = 200 * 1024;
const MAX_STROKES = 120, MAX_POINTS = 4000;
const PNG_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const SIGNABLE = ['final', 'sent'];
const isoNow = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

/** Validate + normalise the drawn signature, typed name and agreement. Throws 400 with a plain message. */
export function validateSignature(a) {
  const name = String(a?.name ?? a?.signer_name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw err('Type your full name to sign', 400);
  if (a?.agree !== true && a?.agree !== 'true' && a?.agree !== 1) throw err('Confirm that you agree to this proposal', 400);
  const png = String(a?.signature_png ?? a?.signature ?? '');
  if (!png) throw err('Draw your signature', 400);
  if (!PNG_RE.test(png)) throw err('The signature must be a PNG image', 400);
  const b64len = png.length - png.indexOf(',') - 1;
  if (Math.floor(b64len * 3 / 4) > MAX_PNG_BYTES) throw err('The signature image is too large (200 KB max)', 413);
  let strokes = a?.strokes;
  if (typeof strokes === 'string') { try { strokes = JSON.parse(strokes); } catch { strokes = null; } }
  const clean = [];
  if (strokes != null) {
    if (!Array.isArray(strokes) || strokes.length > MAX_STROKES) throw err('Invalid signature strokes', 400);
    let pts = 0;
    for (const s of strokes) {
      if (!Array.isArray(s) || s.length > MAX_POINTS) throw err('Invalid signature strokes', 400);
      const row = [];
      for (const p of s) {
        if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(+p[0]) || !Number.isFinite(+p[1])) throw err('Invalid signature strokes', 400);
        const x = Math.min(1, Math.max(0, +p[0])), y = Math.min(1, Math.max(0, +p[1]));
        row.push([Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000]);
      }
      pts += row.length;
      if (pts > MAX_POINTS) throw err('Invalid signature strokes', 400);
      if (row.length) clean.push(row);
    }
  }
  return { name, png, strokes: clean };
}

async function docFingerprint(env, d) {
  const lines = await all(env, 'SELECT name, description, qty, unit_price FROM line_items WHERE document_id=? ORDER BY id', d.id);
  const s = JSON.stringify({ n: d.number, l: lines, t: d.tax_rate, x: d.tax_exempt ? 1 : 0, dt: d.discount_type, dv: d.discount_value });
  return hashToken(s);
}

async function store(env, d, sig, extra) {
  const full = await getDocument(env, { type: 'agent', scopes: ['read'] }, { id: d.id });
  const hash = await docFingerprint(env, d);
  const at = isoNow();
  // The unique index makes a second signature impossible even in a race.
  try {
    await env.DB.prepare('INSERT INTO proposal_signatures (document_id,signer_name,signature_png,strokes,signed_at,method,captured_by,ip,user_agent,token_id,total,doc_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(d.id, sig.name, sig.png, JSON.stringify(sig.strokes), at, extra.method, extra.captured_by ?? null, extra.ip ?? null, String(extra.user_agent || '').slice(0, 300) || null, extra.token_id ?? null, full.totals.total, hash).run();
  } catch (e) {
    if (/UNIQUE|constraint/i.test(String(e?.message || e))) throw err('This proposal is already signed', 409);
    throw e;
  }
  const r = await env.DB.prepare("UPDATE documents SET status='accepted' WHERE id=? AND status IN ('final','sent')").bind(d.id).run();
  if (r?.meta && r.meta.changes === 0) throw err('This proposal can no longer be signed', 409);
  return { signed_at: at, total: full.totals.total, doc_hash: hash };
}

/** Public: token must be a live view token for an estimate that is Final/Presented and unsigned. Touches only that document. */
export async function signByToken(env, token, a, { ip, user_agent, origin_ok = true } = {}) {
  if (!origin_ok) throw err('Not allowed', 403);
  const raw = String(token || '').trim().toLowerCase();
  if (!TOKEN_RE.test(raw)) throw err('Proposal not found', 404);
  const row = await one(env, 'SELECT t.id token_id, t.document_id, t.expires_at, t.revoked_at, d.kind, d.status, d.number, d.job_id, d.customer_id FROM invoice_view_tokens t JOIN documents d ON d.id=t.document_id WHERE t.token_hash=?', await hashToken(raw));
  if (!row || row.revoked_at || row.expires_at <= new Date().toISOString() || row.status === 'void') throw err('Proposal not found', 404);
  if (row.kind !== 'estimate') throw err('Proposal not found', 404);
  if (!SIGNABLE.includes(row.status)) throw err(row.status === 'accepted' ? 'This proposal is already signed' : 'This proposal cannot be signed right now', 409);
  const sig = validateSignature(a);
  const d = await one(env, 'SELECT id, number, tax_rate, tax_exempt, discount_type, discount_value, job_id, customer_id FROM documents WHERE id=?', row.document_id);
  const r = await store(env, d, sig, { method: 'link', ip, user_agent, token_id: row.token_id });
  await audit(env, { type: 'customer', name: `${sig.name} (customer)` }, { via: 'public-link' }, 'proposal.signed', 'document', d.id, { number: d.number, signer: sig.name, method: 'link', ip, total: r.total, doc_hash: r.doc_hash });
  return { ok: true, signed: true, signed_at: r.signed_at, number: d.number };
}

/** Authenticated: office, or the tech assigned to the proposal's job. Agents can never sign. */
export async function signByActor(env, actor, a, ctx, { ip, user_agent } = {}) {
  if (actor.type === 'agent') throw err('Assistants/agents cannot sign a proposal for a customer', 403);
  if (actor.readonly) throw err('Sign in to sign a proposal', 401);
  must(actor, 'read');
  const d = await one(env, 'SELECT id, kind, status, number, job_id, customer_id, tax_rate, tax_exempt, discount_type, discount_value FROM documents WHERE id=?', a.id);
  if (!d) throw err('Document not found', 404);
  if (d.kind !== 'estimate') throw err('Only a proposal can be signed', 409);
  if (actor.role !== 'admin') {
    if (!d.job_id) throw err('Not allowed for your role', 403);
    const j = await one(env, 'SELECT id, tech_id FROM jobs WHERE id=?', d.job_id);
    if (!j || !(await techOnJob(env, j, actor.id))) throw err('Not your job', 403);
  }
  if (!SIGNABLE.includes(d.status)) throw err(d.status === 'accepted' ? 'This proposal is already signed' : d.status === 'draft' || d.status === 'pending_approval' ? 'The office must finalize this proposal before the customer can sign' : 'This proposal cannot be signed', 409);
  const sig = validateSignature(a);
  const label = actor.email || actor.name || 'staff';
  const r = await store(env, d, sig, { method: 'tech_phone', captured_by: label, ip, user_agent });
  await audit(env, actor, ctx, 'proposal.signed', 'document', d.id, { number: d.number, signer: sig.name, method: 'tech_phone', captured_by: label, total: r.total, doc_hash: r.doc_hash });
  return getDocument(env, actor, { id: d.id });
}

/** Signature for display/PDF. Never includes ip / user agent. */
export async function getSignature(env, documentId) {
  const r = await one(env, 'SELECT signer_name name, signed_at, strokes, signature_png, method FROM proposal_signatures WHERE document_id=?', documentId).catch(() => null);
  if (!r) return null;
  let strokes = []; try { strokes = JSON.parse(r.strokes || '[]'); } catch { strokes = []; }
  return { name: r.name, signed_at: r.signed_at, strokes, png: r.signature_png, method: r.method };
}
