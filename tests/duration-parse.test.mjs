// Unit tests for job duration parsing (no server). node tests/duration-parse.test.mjs
import { parseJobDuration, durationFromArgs, endFromStart, effectiveDurationMin, DEFAULT_JOB_DURATION_MIN } from '../functions/lib/duration.js';

let passed = 0, failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : `(got ${JSON.stringify(got)} want ${JSON.stringify(want)})`);
  if (ok) passed++; else failed++;
};

check('empty is undefined', parseJobDuration(undefined), undefined);
check('null is undefined', parseJobDuration(null), undefined);
check('blank is undefined', parseJobDuration(''), undefined);
check('integer minutes', parseJobDuration(90), 90);
check('numeric string minutes', parseJobDuration('240'), 240);
check('WEX 1:30 -> 90', parseJobDuration('1:30'), 90);
check('WEX 4:00 -> 240', parseJobDuration('4:00'), 240);
check('WEX 0:45 -> 45', parseJobDuration('0:45'), 45);
check('HH:MM 01:30 -> 90', parseJobDuration('01:30'), 90);
check('duration alias H:MM', durationFromArgs({ duration: '1:30' }), 90);
check('duration_minutes alias', durationFromArgs({ duration_minutes: 120 }), 120);
check('duration_min wins over duration', durationFromArgs({ duration_min: 90, duration: '4:00' }), 90);
check('end from start + 90', endFromStart('2026-12-02T09:00', 90), '2026-12-02T10:30');
check('end from start + 240', endFromStart('2026-12-02T09:30', 240), '2026-12-02T13:30');
check('effective uses stored duration_min', effectiveDurationMin({ duration_min: 240, scheduled_start: '2026-12-02T09:30', scheduled_end: '2026-12-02T10:00' }), 240);
check('effective from window when duration_min is null', effectiveDurationMin({ duration_min: null, scheduled_start: '2026-12-02T09:00', scheduled_end: '2026-12-02T10:30' }), 90);
check('effective from 9:30–13:30 window', effectiveDurationMin({ duration_min: null, scheduled_start: '2026-12-02T09:30', scheduled_end: '2026-12-02T13:30' }), 240);
check('fallback 90 when unscheduled and no duration', effectiveDurationMin({ duration_min: null }), DEFAULT_JOB_DURATION_MIN);
check('default constant is 90', DEFAULT_JOB_DURATION_MIN, 90);

let threw = false;
try { parseJobDuration('nope'); } catch (e) { threw = e.status === 400; }
check('invalid duration is 400', threw, true);

console.log(`duration-parse ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
