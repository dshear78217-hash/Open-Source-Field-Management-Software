#!/usr/bin/env node
// v34 backfill: split unit designators (Apt, Unit, #, Ste/Suite, Bldg, Spc) out of street lines into the new Unit# columns.
// SEPARATE from migration 0029 (which only adds the columns). DRY RUN BY DEFAULT: prints what it would change and writes SQL.
//
//   node scripts/backfill-address-units.mjs --remote            # read-only report against live D1 (SELECT only)
//   node scripts/backfill-address-units.mjs --local             # read-only report against the local D1
//   node scripts/backfill-address-units.mjs --remote --sql out.sql   # also write the UPDATE statements (does not run them)
//   node scripts/backfill-address-units.mjs --local --apply     # apply to the LOCAL db only (refuses --remote --apply)
//
// Rules:
// - locations.address -> street + locations.unit (only if locations.unit is empty)
// - customers.billing_address -> street + customers.billing_unit (only if billing_unit is empty)
// - locations.label is NOT changed (it is the location's name; live rows often repeat the unit there).
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { splitUnit } from '../functions/lib/address-unit.js';

const args = process.argv.slice(2);
const remote = args.includes('--remote');
const apply = args.includes('--apply');
const sqlOut = args.includes('--sql') ? args[args.indexOf('--sql') + 1] : null;
if (apply && remote) { console.error('Refusing --remote --apply. Review the dry run, then apply the generated SQL deliberately.'); process.exit(2); }
const W = process.env.WRANGLER || './node_modules/wrangler/bin/wrangler.js';
const persist = process.env.STATE ? ['--persist-to', process.env.STATE] : [];
function q(sql) {
  const out = execFileSync('node', [W, 'd1', 'execute', 'DB', remote ? '--remote' : '--local', ...persist, '--json', '--command', sql], { encoding: 'utf8', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  return JSON.parse(out)[0].results;
}
const esc = v => `'${String(v).replace(/'/g, "''")}'`;

const cols = q("SELECT name FROM pragma_table_info('locations')").map(r => r.name);
const hasUnit = cols.includes('unit');
const locs = q(`SELECT id, customer_id, label, address${hasUnit ? ', unit' : ''} FROM locations ORDER BY id`);
const custs = q(`SELECT id, name, billing_address${hasUnit ? ', billing_unit' : ''} FROM customers WHERE billing_address IS NOT NULL AND billing_address <> '' ORDER BY id`);

const locChanges = [], billChanges = [];
for (const l of locs) {
  const sp = splitUnit(l.address);
  if (sp.unit && !(l.unit && String(l.unit).trim())) locChanges.push({ id: l.id, customer_id: l.customer_id, label: l.label, from: l.address, street: sp.street, unit: sp.unit });
}
for (const c of custs) {
  const sp = splitUnit(c.billing_address);
  if (sp.unit && !(c.billing_unit && String(c.billing_unit).trim())) billChanges.push({ id: c.id, from: c.billing_address, street: sp.street, unit: sp.unit });
}
console.log(`Mode: ${remote ? 'REMOTE (read-only)' : 'local'} · migration 0029 columns present: ${hasUnit}`);
console.log(`Service locations: ${locs.length} total, ${locChanges.length} would be split`);
for (const c of locChanges) console.log(`  location #${c.id} (customer ${c.customer_id}): "${c.from}"  ->  street "${c.street}" + Unit#: "${c.unit}"${c.label ? `   [location name stays "${c.label}"]` : ''}`);
console.log(`Billing addresses: ${custs.length} total, ${billChanges.length} would be split`);
for (const c of billChanges) console.log(`  customer #${c.id}: "${c.from}"  ->  street "${c.street}" + Unit#: "${c.unit}"`);

const sql = [
  ...locChanges.map(c => `UPDATE locations SET address=${esc(c.street)}, unit=${esc(c.unit)} WHERE id=${c.id} AND address=${esc(c.from)} AND (unit IS NULL OR unit='');`),
  ...billChanges.map(c => `UPDATE customers SET billing_address=${esc(c.street)}, billing_unit=${esc(c.unit)} WHERE id=${c.id} AND billing_address=${esc(c.from)} AND (billing_unit IS NULL OR billing_unit='');`),
];
if (sqlOut) { writeFileSync(sqlOut, `-- v34 unit backfill (${remote ? 'from live data' : 'from local data'}), generated ${new Date().toISOString()}\n` + sql.join('\n') + '\n'); console.log(`SQL written to ${sqlOut} (not executed)`); }
if (apply) {
  if (!hasUnit) { console.error('Run migration 0029 first.'); process.exit(2); }
  for (const s of sql) execFileSync('node', [W, 'd1', 'execute', 'DB', '--local', ...persist, '--command', s], { stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  console.log(`Applied ${sql.length} updates to the LOCAL database.`);
} else console.log('Dry run: nothing was changed.');
