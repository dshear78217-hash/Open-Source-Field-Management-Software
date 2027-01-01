import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
const db = new DatabaseSync(':memory:');
for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()) {
  db.exec(readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8'));
}
db.exec(readFileSync(new URL('../seed/demo.sql', import.meta.url), 'utf8'));
db.exec('PRAGMA foreign_keys=ON');

const DB = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    const bind = (args = []) => {
      const numbered = [...sql.matchAll(/\?(\d+)/g)].map(x => +x[1]);
      const z = numbered.length ? [Object.fromEntries([...new Set(numbered)].map(i => ['?' + i, args[i - 1]]))] : args.map(v => v === undefined ? null : typeof v === 'boolean' ? +v : v);
      const run = () => {
        const r = stmt.run(...z);
        return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      };
      const exec = () => {
        if (/\bRETURNING\b/i.test(sql)) {
          const row = stmt.get(...z) ?? null;
          return { results: row ? [row] : [], meta: { changes: row ? 1 : 0, last_row_id: Number(row?.id || 0) } };
        }
        return run();
      };
      return { bind(...a) { return bind(a); }, async first() { return stmt.get(...z) ?? null; }, async all() { return { results: stmt.all(...z) }; }, async run() { return exec(); }, runSync: exec };
    };
    return bind();
  },
  async batch(xs) { db.exec('BEGIN'); try { const out = xs.map(s => s.runSync()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } }
};
const env = { DB };
const office = { type: 'user', role: 'admin', id: 1, email: 'office@example.com', name: 'Demo Office' };
export { db, env, office };
