// Unit check for v40.6 / v40.6.1 schedule-card gate display helpers in public/app.js
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'public/app.js'), 'utf8');

const grab = (name) => {
  const re = new RegExp(`function ${name}\\(j\\) \\{[\\s\\S]*?\\n\\}`);
  const m = src.match(re);
  if (!m) throw new Error('missing ' + name);
  return m[0];
};
const fn = new Function(grab('scheduleGateCode') + '\n' + grab('scheduleSecondGateCode') + '\nreturn { scheduleGateCode, scheduleSecondGateCode };');
const { scheduleGateCode, scheduleSecondGateCode } = fn();

const gateShort = g => String(g).replace(/\s*\(demo\)\s*/ig, " ").replace(/^\s*(gate\s*code|gate|access\s*code|code|door\s*code)\s*[:#-]?\s*/i, "").trim() || String(g);
const lines = (j) => {
  const gate = scheduleGateCode(j);
  const gate2 = scheduleSecondGateCode(j);
  if (!gate) return [];
  const out = [`🔑 ${gateShort(gate)}`];
  if (gate2) out.push(`gate ${gateShort(gate2)}`);
  return out;
};

let fails = 0;
const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };

ok(JSON.stringify(lines({ access: { code: '1234', gate_code: '5678' } })) === JSON.stringify(['🔑 1234', 'gate 5678']), 'both codes on two lines');
ok(JSON.stringify(lines({ access: { code: '1234', gate_code: '1234' } })) === JSON.stringify(['🔑 1234']), 'equal codes not duplicated');
ok(JSON.stringify(lines({ access: { code: '', gate_code: '9999' } })) === JSON.stringify(['🔑 9999']), 'gate only shows as key');
ok(JSON.stringify(lines({ access: { gate_code: '9999' } })) === JSON.stringify(['🔑 9999']), 'gate only via access.gate_code');
ok(JSON.stringify(lines({ access: { code: '1234' } })) === JSON.stringify(['🔑 1234']), 'access only');
ok(JSON.stringify(lines({ access: {} })) === JSON.stringify([]), 'no codes');
ok(JSON.stringify(lines({ access: { code: 'ABCD', gate_code: 'WXYZ' }, gate_code: 'WXYZ' })) === JSON.stringify(['🔑 ABCD', 'gate WXYZ']), 'job.gate_code matches access.gate_code');
ok(JSON.stringify(lines({ gate_code: '5555' })) === JSON.stringify(['🔑 5555']), 'bare job.gate_code fallback');
ok(JSON.stringify(lines({ access: { code: 'LOCK-1', location_code: 'LOCK-1', gate_code: '9876' } })) === JSON.stringify(['🔑 LOCK-1', 'gate 9876']), 'location_code same as access, gate differs');
ok(JSON.stringify(lines({ access: { code: ' 1234 ', gate_code: '5678' } })) === JSON.stringify(['🔑 1234', 'gate 5678']), 'trims whitespace');
ok(scheduleSecondGateCode({ access: { code: '1234', gate_code: '1234' } }) === '', 'second helper empty when equal');
ok(src.includes('class="jgate jgate2"'), 'jobBlock renders second gate as its own .jgate2 line');
ok(src.includes('has-gate2'), 'jobBlock adds has-gate2 when both codes show');
ok(!src.includes(' · gate ${esc(gateShort(gate2))}'), 'second gate is not inlined on the key line');
ok(src.includes('scheduleSecondGateCode(j)'), 'jobBlock calls scheduleSecondGateCode');

if (fails) { console.error(fails + ' failed'); process.exit(1); }
console.log('all v40.6.1 schedule gate unit checks passed');
