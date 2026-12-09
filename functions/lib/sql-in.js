// D1 (SQLite) allows at most 100 bound parameters per query.
// Any IN (...) built from a list of ids must be chunked below that cap.
export const IN_CHUNK = 90;

export function chunkIds(ids, size = IN_CHUNK) {
  const a = [...ids].filter(v => v != null && v !== '');
  const out = [];
  for (let i = 0; i < a.length; i += size) out.push(a.slice(i, i + size));
  return out;
}

/** Run a SELECT that binds an id list, in batches of 90.
 *  `runAll` is (env, sql, ...binds) => rows (same shape as core/visits `all`).
 *  `make(placeholders, chunk)` returns [sql, ...binds] (include the chunk in binds). */
export async function allIn(runAll, env, ids, make) {
  const rows = [];
  for (const chunk of chunkIds(ids)) {
    const ph = chunk.map(() => '?').join(',');
    const [sql, ...binds] = make(ph, chunk);
    const part = await runAll(env, sql, ...binds);
    if (part && part.length) rows.push(...part);
  }
  return rows;
}
