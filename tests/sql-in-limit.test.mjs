// Simulates D1's 100 bound-parameter cap and checks id-list queries stay under it.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { chunkIds, allIn, IN_CHUNK } from '../functions/lib/sql-in.js';

const SRC = process.argv[2];
const db = new DatabaseSync(':memory:');
if(SRC) {
  throw new Error('This test now builds its own migration fixture; run without a database path.');
}
for(const f of readdirSync(new URL('../migrations/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync(new URL('../migrations/'+f,import.meta.url),'utf8'));
db.exec(readFileSync(new URL('../seed/demo.sql',import.meta.url),'utf8'));
db.exec('PRAGMA foreign_keys=OFF');

const D1_MAX_BINDS = 100;
let queries = 0, overLimit = 0, maxBinds = 0;

function stmt(sql) {
  const s = db.prepare(sql);
  return {
    bind(...args) {
      const n = args.length;
      if (n > maxBinds) maxBinds = n;
      if (n > D1_MAX_BINDS) {
        overLimit++;
        throw new Error('too many SQL variables');
      }
      return {
        async all() { queries++; return { results: s.all(...args) }; },
        async first() { queries++; return s.get(...args) ?? null; },
        async run() { queries++; return s.run(...args); },
      };
    },
    async all() { queries++; return { results: s.all() }; },
    async first() { queries++; return s.get() ?? null; },
    async run() { queries++; return s.run(); },
  };
}

const env = { DB: { prepare: stmt } };
const actor = { type: 'user', role: 'admin', email: 'office@example.com', id: 1 };
const all = async (e, sql, ...b) => (await e.DB.prepare(sql).bind(...b).all()).results || [];

let failed = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`  PASS  ${name}${detail ? '  ' + detail : ''}`);
  else { failed++; console.log(`  FAIL  ${name}${detail ? '  ' + detail : ''}`); }
}

console.log(`IN_CHUNK=${IN_CHUNK}`);
ok('chunkIds splits 500 into 90s', JSON.stringify(chunkIds(Array.from({ length: 500 }, (_, i) => i + 1)).map(c => c.length)) === JSON.stringify([90, 90, 90, 90, 90, 50]));
ok('chunkIds drops nulls', chunkIds([1, null, 2, '', 3]).length === 1 && chunkIds([1, null, 2, '', 3])[0].length === 3);

// Unchunked control: 128 binds must throw under the D1 cap
try {
  const ids = Array.from({ length: 128 }, (_, i) => i + 1);
  await all(env, `SELECT id FROM jobs WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids);
  ok('unchunked 128-id IN throws under D1 cap', false, 'did not throw');
} catch (e) {
  ok('unchunked 128-id IN throws under D1 cap', e.message === 'too many SQL variables');
}

queries = 0; maxBinds = 0; overLimit = 0;
const ids500 = Array.from({ length: 500 }, (_, i) => i + 1);
const rows500 = await allIn(all, env, ids500, (ph, chunk) => [`SELECT id FROM jobs WHERE id IN (${ph})`, ...chunk]);
ok('allIn 500 ids does not throw', overLimit === 0, `rows=${rows500.length} queries=${queries} maxBinds=${maxBinds}`);
ok('allIn 500 ids stays <= 90 binds', maxBinds <= IN_CHUNK, `maxBinds=${maxBinds}`);
ok('allIn 500 ids uses 6 chunks', queries === 6, `queries=${queries}`);

const root = new URL('../functions/lib/', import.meta.url).href;
const C = await import(root + 'core.js');
const V = await import(root + 'visits.js');

const jobCount = db.prepare('SELECT COUNT(*) n FROM jobs').get().n;
const visitCount = db.prepare("SELECT COUNT(*) n FROM job_visits WHERE deleted_at IS NULL").get().n;
console.log(`backup jobs=${jobCount} active_visits=${visitCount}`);

queries = 0; maxBinds = 0; overLimit = 0;
const allJobs = (await all(env, 'SELECT id, customer_id, tech_id, scheduled_start FROM jobs')).map(j => ({ ...j }));
await V.attachVisits(env, allJobs);
ok('attachVisits on all backup jobs', overLimit === 0, `jobs=${allJobs.length} visits=${allJobs.reduce((n, j) => n + (j.visits?.length || 0), 0)} queries=${queries} maxBinds=${maxBinds}`);
ok('attachVisits bind cap', maxBinds <= D1_MAX_BINDS, `maxBinds=${maxBinds}`);

queries = 0; maxBinds = 0; overLimit = 0;
await C.attachContacts(env, allJobs);
ok('attachContacts on all backup jobs (split+chunk)', overLimit === 0, `queries=${queries} maxBinds=${maxBinds}`);
ok('attachContacts bind cap', maxBinds <= D1_MAX_BINDS, `maxBinds=${maxBinds}`);

queries = 0; maxBinds = 0; overLimit = 0;
try {
  const r = await C.getSchedule(env, actor, { date: '2026-11-20' });
  const nJobs = r.jobs?.length ?? r.techs?.reduce((n, t) => n + (t.jobs?.length || 0), 0) ?? '?';
  ok('getSchedule 2026-11-20', overLimit === 0, `jobs=${nJobs} queries=${queries} maxBinds=${maxBinds}`);
} catch (e) {
  ok('getSchedule 2026-11-20', false, e.message);
}

queries = 0; maxBinds = 0; overLimit = 0;
try {
  const r = await C.listJobs(env, actor, {});
  const n = r.items?.length ?? r.jobs?.length ?? r.length ?? '?';
  ok('listJobs (no date, all jobs)', overLimit === 0, `n=${n} queries=${queries} maxBinds=${maxBinds}`);
} catch (e) {
  ok('listJobs (no date, all jobs)', false, e.message);
}

// 500 synthetic visit ids through the same allIn path attachVisits uses
queries = 0; maxBinds = 0; overLimit = 0;
const v500 = Array.from({ length: 500 }, (_, i) => i + 1);
await allIn(all, env, v500, (ph, chunk) => [
  `SELECT vt.visit_id, u.id, u.name, u.nickname FROM job_visit_techs vt JOIN users u ON u.id=vt.user_id WHERE vt.visit_id IN (${ph}) ORDER BY u.name`,
  ...chunk,
]);
ok('visit_tech IN with 500 ids', overLimit === 0 && maxBinds <= IN_CHUNK, `queries=${queries} maxBinds=${maxBinds}`);

if (failed) {
  console.log(`\n${failed} FAILED`);
  process.exit(1);
}
console.log('\nall tests passed');
