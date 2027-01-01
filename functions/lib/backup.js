import { BRAND_TITLE } from '../../public/brand.js';
// v40.4 Full data backup: one zip with a CSV per table (opens in Excel), a full JSON dump with the schema version,
// and a manifest (America/Phoenix export time, app version, row counts). Secrets are left out. Admin users only.
import { err, audit, actorLabel } from './core.js';

export const APP_VERSION = '40.36.0';
const PAGE = 500; // rows per read; each query binds 1 parameter (D1 limit is 100)
// Whole tables that only hold secrets or throwaway state.
const SKIP_TABLES = /^(_cf_|sqlite_)|^(sessions?|rate_limits|login_attempts|password_resets|auth_tokens|oauth_states|qb_tokens|idempotency|webhook_subscriptions|webhook_deliveries|invoice_view_tokens|payment_sessions)$/i;
// Columns that hold secrets on any table (password hashes, session tokens, API keys, OAuth tokens).
const SECRET_COL = /(password|passwd|pass_hash|pin_hash|secret|token|api_key|key_hash|apikey|session|access_key|private_key)/i;

const csvCell = v => { if (v == null) return ''; if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return '[binary]';
  const s = String(v); return /[",\r\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + (/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""') + '"' : s; };
const jsonVal = v => {
  if (!(v instanceof ArrayBuffer || ArrayBuffer.isView(v))) return v;
  const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  let raw = ''; for (let i=0; i<bytes.length; i+=8192) raw += String.fromCharCode(...bytes.subarray(i,i+8192));
  return { base64: btoa(raw) };
};

async function readTable(env, t) {
  const out = []; let last = -Infinity;
  try {
    for (;;) {
      const r = (await env.DB.prepare(`SELECT rowid AS __rid, * FROM "${t}" WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}`).bind(last === -Infinity ? -9e15 : last).all()).results;
      out.push(...r); if (r.length < PAGE) break; last = r[r.length - 1].__rid;
    }
  } catch { // WITHOUT ROWID table: page by OFFSET
    out.length = 0;
    for (let off = 0; ; off += PAGE) { const r = (await env.DB.prepare(`SELECT * FROM "${t}" LIMIT ${PAGE} OFFSET ?`).bind(off).all()).results; out.push(...r); if (r.length < PAGE) break; }
  }
  for (const r of out) delete r.__rid;
  return out;
}

export async function buildBackup(env, actor, ctx) {
  if (!(actor && actor.type === 'user' && actor.role === 'admin')) throw err('Admins only', 403);
  const tables = (await env.DB.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' ORDER BY name").all()).results.filter(t => !SKIP_TABLES.test(t.name));
  let schema_version = null;
  try { schema_version = (await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1').first())?.name || null; } catch {}
  const files = [], dump = {}, counts = {}, removed = {};
  // Sanitized application export, not a complete disaster-recovery image. Bound in-memory work.
  const maxBytes = 12 * 1024 * 1024; let budget = 0;
  for (const t of tables) {
    const rows0 = await readTable(env, t.name);
    const rows = t.name === 'settings' ? rows0.filter(r => !/(token|secret|oauth|conn|state|credential|password)/i.test(String(r.key)) && !/(access_token|refresh_token|api_key|client_secret|cpk_)/i.test(String(r.value))) : rows0;
    const cols = rows.length ? Object.keys(rows[0]) : [...(t.sql || '').matchAll(/^\s*"?(\w+)"?\s+[A-Z]/gm)].map(m => m[1]);
    const keep = cols.filter(c => !SECRET_COL.test(c)); const drop = cols.filter(c => SECRET_COL.test(c));
    if (drop.length) removed[t.name] = drop;
    const clean = rows.map(r => Object.fromEntries(keep.map(c => [c, jsonVal(r[c])])));
    const estimate = JSON.stringify(clean).length;
    budget += estimate;
    if (budget > maxBytes) throw err('This sanitized export is too large for an in-memory download. Use a D1 snapshot and separate object storage backup.', 413);
    dump[t.name] = { schema: t.sql, rows: clean }; counts[t.name] = clean.length;
    files.push([`csv/${t.name}.csv`, '\uFEFF' + [keep.join(','), ...rows.map(r => keep.map(c => csvCell(r[c])).join(','))].join('\r\n') + '\r\n']);
  }
  const now = new Date();
  const az = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Phoenix', dateStyle: 'medium', timeStyle: 'medium' }).format(now);
  const stamp = new Date(now.getTime() - 7 * 3600e3).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  const manifest = { app: BRAND_TITLE, app_version: APP_VERSION, schema_version, exported_at_phoenix: az + ' (Arizona time)', exported_at_utc: now.toISOString(),
    exported_by: actorLabel(actor), tables: Object.keys(counts).length, row_counts: counts, secrets_removed: { tables_skipped: 'sessions, rate limits, login/OAuth tokens', columns: removed },
    restore: 'Sanitized export only; credential/link records, certain settings and external file bytes are omitted. Use a separately tested D1/R2 backup for disaster recovery.' };
  files.unshift(['manifest.json', JSON.stringify(manifest, null, 2)], ['data.json', JSON.stringify({ schema_version, app_version: APP_VERSION, tables: dump })],
    ['README.txt', `${BRAND_TITLE} sanitized data export\r\nExported ${az} Arizona time by ${actorLabel(actor)}.\r\ncsv/ has one file per table (open in Excel). data.json is a sanitized record export, not a full recovery image. Contains private business and customer information; protect this extract. manifest.json lists row counts.\r\nPassword hashes, session tokens and API keys are not included.\r\n`]);
  await audit(env, actor, ctx, 'backup.download', 'backup', null, { tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, b) => a + b, 0) });
  return { __raw: { body: zipStore(files), contentType: 'application/zip', filename: `fsm-backup-${stamp}.zip` } };
}

// Minimal ZIP writer (stored, no compression) — no dependencies, works in Workers.
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
export function zipStore(files) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  for (const [name, content] of files) {
    const nb = enc.encode(name), data = typeof content === 'string' ? enc.encode(content) : content, crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nb.length, true); c.setUint32(42, off, true);
    parts.push(new Uint8Array(h.buffer), nb, data); central.push(new Uint8Array(c.buffer), nb); off += 30 + nb.length + data.length;
  }
  const csize = central.reduce((a, b) => a + b.length, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)], out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0; for (const a of all) { out.set(a, p); p += a.length; } return out;
}
