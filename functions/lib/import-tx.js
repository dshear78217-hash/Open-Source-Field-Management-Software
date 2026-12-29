// All-or-nothing write queue for a WEX import call.
// D1 rejects BEGIN/COMMIT; env.DB.batch([...]) is one SQLite transaction.
// Writes are queued; INSERT ... RETURNING id gets a pre-allocated id so later
// statements can use it. Simple SELECTs see the queued rows. commit() flushes
// everything in one batch, or the caller discards the queue on validation errors.

const WRITE = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i;
const FROM = /\bFROM\s+([a-z_][a-z0-9_]*)\b/i;
const INTO = /^\s*INSERT(?:\s+OR\s+(?:IGNORE|REPLACE))?\s+INTO\s+([a-z_][a-z0-9_]*)\s*\(([^)]+)\)\s*VALUES\s*\(/i;
const UPDATE = /^\s*UPDATE\s+([a-z_][a-z0-9_]*)\s+SET\s+/i;
const TABLES = new Set([
  'users', 'customers', 'agreements', 'locations', 'contacts', 'jobs', 'job_techs', 'notes', 'flags',
  'documents', 'line_items', 'payments', 'price_book', 'equipment', 'job_equipment',
  'checklists', 'checklist_items', 'job_checklists', 'checklist_results', 'job_checklist_docs',
  'checklist_dismissals', 'files', 'file_chunks', 'job_photos', 'audit_log', 'attachments',
  'geocode_cache', 'job_visits', 'job_visit_techs',
]);

function normSql(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

function parseInsert(sql) {
  const m = INTO.exec(sql);
  if (!m) return null;
  const table = m[1];
  const cols = m[2].split(',').map(c => c.trim()).filter(Boolean);
  return { table, cols, hasReturning: /\bRETURNING\b/i.test(sql) };
}

function rowFrom(cols, args) {
  const o = {};
  cols.forEach((c, i) => { if (i < args.length) o[c] = args[i]; });
  return o;
}

function matchWhere(row, sql, args) {
  const q = normSql(sql);
  const w = q.match(/\bWHERE\s+(.+?)(?:\s+ORDER\s+BY\s+.+)?$/i);
  if (!w) return true;
  let i = 0;
  const parts = w[1].split(/\s+AND\s+/i);
  for (const p of parts) {
    const t = p.trim();
    if (/^[a-z_][a-z0-9_]*\s+IN\s*\(/i.test(t)) return null;          // too hard, fall through
    if (/\bOR\b|\(|JOIN|\./i.test(t) && !/^[a-z_]+\.[a-z_]+/.test(t)) return null;
    let m = t.match(/^(?:[a-z_]+\.)?([a-z_][a-z0-9_]*)\s*=\s*\?$/i);
    if (m) { if (String(row[m[1]] ?? '') !== String(args[i++] ?? '')) return false; continue; }
    m = t.match(/^(?:[a-z_]+\.)?([a-z_][a-z0-9_]*)\s+IS\s+NULL$/i);
    if (m) { if (row[m[1]] != null) return false; continue; }
    m = t.match(/^(?:[a-z_]+\.)?([a-z_][a-z0-9_]*)\s+IS\s+NOT\s+NULL$/i);
    if (m) { if (row[m[1]] == null) return false; continue; }
    m = t.match(/^(?:[a-z_]+\.)?([a-z_][a-z0-9_]*)\s*=\s*'((?:\\'|[^'])*)'$/i);
    if (m) { if (String(row[m[1]] ?? '') !== m[2].replace(/\\'/g, "'")) return false; continue; }
    m = t.match(/^(?:[a-z_]+\.)?([a-z_][a-z0-9_]*)\s*=\s*(\d+)$/i);
    if (m) { if (String(row[m[1]] ?? '') !== m[2]) return false; continue; }
    return null;
  }
  return true;
}

export function createImportTx(realEnv) {
  const real = realEnv.DB;
  const queue = [];
  const blobQueue = [];
  const alloc = Object.create(null);
  const seqMem = Object.create(null);
  const byId = Object.create(null);     // table -> Map(id, row)
  const byWex = Object.create(null);

  async function nextId(table) {
    if (alloc[table] == null) {
      const r = await real.prepare(`SELECT coalesce(max(id),0) AS n FROM ${table}`).first();
      alloc[table] = r?.n || 0;
    }
    return ++alloc[table];
  }
  async function nextSeq(name) {
    if (seqMem[name] == null) {
      const r = await real.prepare('SELECT next_value AS n FROM number_sequences WHERE name=?').bind(name).first();
      if (!r || r.n == null) return null;
      seqMem[name] = r.n;
    }
    const n = seqMem[name];
    seqMem[name] = n + 1;
    return n;
  }
  function bucket(table) { return (byId[table] ||= new Map()); }
  function remember(table, row) {
    if (!row || row.id == null) return row;
    const prev = bucket(table).get(row.id) || {};
    const rec = { ...prev, ...row };
    bucket(table).set(rec.id, rec);
    if (rec.wex_id) (byWex[table] ||= new Map()).set(String(rec.wex_id), rec);
    return rec;
  }
  function findWex(table, wex_id) { return (byWex[table] ||= new Map()).get(String(wex_id)) || null; }
  function findId(table, id) { return bucket(table).get(+id) || null; }

  function memOne(sql, args) {
    const q = normSql(sql);
    if (/\bJOIN\b/i.test(q)) return undefined;
    const fm = FROM.exec(q);
    if (!fm || !byId[fm[1]] || !byId[fm[1]].size) return undefined;
    const table = fm[1];
    const idm = q.match(/\bWHERE\s+(?:[a-z_]+\.)?id\s*=\s*\?/i);
    if (idm) {
      const row = findId(table, args[0]);
      if (row) return row;
    }
    const wx = q.match(/\bWHERE\s+(?:[a-z_]+\.)?wex_id\s*=\s*\?/i);
    if (wx) {
      const row = findWex(table, args[0]);
      if (row) return row;
    }
    const hits = [];
    for (const row of byId[table].values()) {
      const ok = matchWhere(row, q, args);
      if (ok === null) return undefined;
      if (ok) hits.push(row);
    }
    if (/\bcount\(\*\)/i.test(q)) return hits.length ? { n: hits.length, count: hits.length } : undefined;
    return hits[0] || undefined;   // undefined => also try DB (may be an existing row)
  }
  function memAll(sql, args, dbRows) {
    const q = normSql(sql);
    const fm = FROM.exec(q);
    const table = fm && fm[1];
    const out = Array.isArray(dbRows) ? dbRows.slice() : (dbRows?.results || []);
    if (!table || !byId[table] || !byId[table].size || /\bJOIN\b/i.test(q)) return dbRows;
    const seen = new Set(out.map(r => r.id));
    for (let i = 0; i < out.length; i++) {
      const m = findId(table, out[i].id);
      if (m) out[i] = { ...out[i], ...m };
    }
    for (const row of byId[table].values()) {
      if (seen.has(row.id)) continue;
      const ok = matchWhere(row, q, args);
      if (ok === null) continue;
      if (ok) out.push(row);
    }
    return out;
  }

  const isBlob = v => v && (typeof ArrayBuffer !== 'undefined') && (v instanceof ArrayBuffer || ArrayBuffer.isView(v));
  function queueStmt(sql, args) {
    if (args.some(isBlob)) { blobQueue.push({ sql, args }); return; }
    queue.push(args.length ? real.prepare(sql).bind(...args) : real.prepare(sql));
  }

  const NO_ID = new Set(['job_visit_techs','job_techs','job_equipment','job_checklist_docs','checklist_dismissals','file_chunks','geocode_cache','number_sequences','chat_members','rate_limits','settings']);
  async function tableHasId(table) {
    if (NO_ID.has(table)) return false;
    if (alloc[table] != null) return true;
    try {
      const r = await real.prepare(`SELECT coalesce(max(id),0) AS n FROM ${table}`).first();
      alloc[table] = r?.n || 0;
      return true;
    } catch { NO_ID.add(table); return false; }
  }
  async function queueInsert(sql, args) {
    const p = parseInsert(sql);
    if (!p || !TABLES.has(p.table) || /\bON CONFLICT\b/i.test(sql) || !(await tableHasId(p.table))) { queueStmt(sql, args); return {}; }
    let cols = p.cols.slice(), vals = args.slice(), id;
    const idIdx = cols.findIndex(c => c.toLowerCase() === 'id');
    if (idIdx >= 0 && vals[idIdx] != null) id = +vals[idIdx];
    else {
      id = await nextId(p.table);
      if (idIdx >= 0) vals[idIdx] = id;
      else { cols = ['id', ...cols]; vals = [id, ...vals]; sql = sql.replace(INTO, (m, t, c) => m.replace(`(${c})`, `(id,${c})`).replace(/VALUES\s*\(/i, 'VALUES (?' + (c ? ',' : ''))); }
    }
    const rec = remember(p.table, { ...rowFrom(cols, vals), id });
    queueStmt(sql, vals);
    return rec;
  }

  async function queueSeqUpdate(sql, args) {
    const q = normSql(sql);
    const m = q.match(/^UPDATE number_sequences SET next_value = next_value \+ 1 WHERE name = (?:\?|'([^']+)') RETURNING next_value - 1 AS n$/i);
    if (!m) return null;
    const name = m[1] || args[0];
    const n = await nextSeq(name);
    queueStmt(sql, args);
    return n == null ? {} : { n };
  }

  function queueUpdate(sql, args) {
    queueStmt(sql, args);
    const m = UPDATE.exec(sql);
    if (!m || !byId[m[1]]) return;
    const q = normSql(sql);
    const wm = q.match(/\bWHERE\s+id\s*=\s*\?$/i);
    if (!wm) return;
    const id = args[args.length - 1];
    const row = findId(m[1], id);
    if (!row) return;
    const sets = q.slice(q.indexOf(' SET ') + 5, q.search(/\bWHERE\b/i)).split(',');
    let i = 0;
    for (const s of sets) {
      const km = s.trim().match(/^([a-z_][a-z0-9_]*)\s*=\s*\?$/i);
      if (km) row[km[1]] = args[i++];
      else i++;
    }
    remember(m[1], row);
  }

  const proxy = {
    prepare(sql) {
      const write = WRITE.test(sql);
      const runWrite = async (args) => {
        const seq = await queueSeqUpdate(sql, args);
        if (seq) return seq;
        if (UPDATE.test(sql)) queueUpdate(sql, args);
        else if (INTO.test(sql)) return queueInsert(sql, args);
        else queueStmt(sql, args);
        return { success: true, meta: { changes: 1, last_row_id: 0 } };
      };
      const runReadFirst = async (args) => memOne(sql, args) ?? await (args.length ? real.prepare(sql).bind(...args) : real.prepare(sql)).first();
      const runReadAll = async (args) => {
        const bound = args.length ? real.prepare(sql).bind(...args) : real.prepare(sql);
        const r = await bound.all();
        const rows = memAll(sql, args, r.results || r);
        return Array.isArray(r) ? rows : { ...r, results: rows };
      };
      const api = (args = []) => ({
        bind(...a) { return api(a); },
        first: async () => write ? (await runWrite(args) || {}) : runReadFirst(args),
        all: async () => write ? { results: [] } : runReadAll(args),
        run: async () => write ? runWrite(args) : (args.length ? real.prepare(sql).bind(...args) : real.prepare(sql)).run(),
      });
      return api([]);
    },
    batch: (...a) => real.batch(...a),
  };

  return {
    proxy,
    findWex, findId,
    pendingRefresh: [],
    get length() { return queue.length; },
    async commit() {
      if (queue.length) await real.batch(queue);
      for (const { sql, args } of blobQueue) await real.prepare(sql).bind(...args).run();
      return { statements: queue.length + blobQueue.length };
    },
  };
}

/** Wrap env so every env.DB write during an import is queued. */
export function withImportTx(env) {
  const tx = createImportTx(env);
  const wrapped = new Proxy(env, {
    get(t, k) { if (k === 'DB') return tx.proxy; if (k === 'importTx') return tx; return t[k]; },
  });
  return { env: wrapped, tx };
}

export function constraintError(e) {
  const msg = String(e?.message || e || '');
  const unique = /UNIQUE constraint failed:\s*([^\s(]+)/i.exec(msg);
  if (unique) return Object.assign(new Error(`This import was not applied (nothing was written). A unique value conflicted (${unique[1]}). Check for a repeated wex_id or a clash with an existing record.`), { status: 409, data: { applied: false, constraint: unique[1] } });
  if (/CONSTRAINT|CHECK constraint|NOT NULL constraint|FOREIGN KEY/i.test(msg))
    return Object.assign(new Error(`This import was not applied (nothing was written). ${msg.split('\n')[0]}`), { status: 400, data: { applied: false } });
  return e;
}
