// Planned job length. Stored as jobs.duration_min (nullable integer minutes; column exists since 0007).
// Import also accepts duration_minutes and WEX duration as 'H:MM' (e.g. '1:30', '4:00').
export const DEFAULT_JOB_DURATION_MIN = 90;
const MAX_MIN = 24 * 60;

const fmtMin = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.min(Math.max(0, m), MAX_MIN) % 60).padStart(2, '0')}`;

/** Parse minutes (number or numeric string) or WEX 'H:MM' / 'HH:MM'. Empty -> undefined. Invalid -> throw {status:400}. */
export function parseJobDuration(v) {
  if (v === undefined || v === null || v === '') return undefined;
  let n;
  if (typeof v === 'number' && Number.isFinite(v)) n = Math.round(v);
  else {
    const s = String(v).trim();
    const hmm = /^(\d{1,2}):([0-5]\d)$/.exec(s);
    if (hmm) n = +hmm[1] * 60 + +hmm[2];
    else if (/^\d+$/.test(s)) n = +s;
    else {
      const err = new Error(`duration must be minutes or H:MM (for example 90 or 1:30), not ${s.slice(0, 20)}`);
      err.status = 400;
      throw err;
    }
  }
  if (n < 0 || n > MAX_MIN) {
    const err = new Error(`duration must be between 0 and ${MAX_MIN} minutes`);
    err.status = 400;
    throw err;
  }
  return n;
}

export function durationFromArgs(a) {
  if (!a || typeof a !== 'object') return undefined;
  if (a.duration_min !== undefined && a.duration_min !== null && a.duration_min !== '') return parseJobDuration(a.duration_min);
  if (a.duration_minutes !== undefined && a.duration_minutes !== null && a.duration_minutes !== '') return parseJobDuration(a.duration_minutes);
  if (a.duration !== undefined && a.duration !== null && a.duration !== '') return parseJobDuration(a.duration);
  return undefined;
}

/** Arizona-local YYYY-MM-DDTHH:MM plus minutes, capped at 23:59 the same day. */
export function endFromStart(start, minutes) {
  if (!start) return null;
  const dur = Math.max(0, +minutes || 0);
  const base = +start.slice(11, 13) * 60 + +start.slice(14, 16);
  const em = Math.min(base + dur, 23 * 60 + 59);
  return start.slice(0, 11) + fmtMin(em);
}

export function effectiveDurationMin(j, fallback = DEFAULT_JOB_DURATION_MIN) {
  if (j && j.duration_min != null && j.duration_min !== '') return +j.duration_min;
  if (j && j.scheduled_start && j.scheduled_end) {
    const d = (+j.scheduled_end.slice(11, 13) * 60 + +j.scheduled_end.slice(14, 16))
      - (+j.scheduled_start.slice(11, 13) * 60 + +j.scheduled_start.slice(14, 16));
    if (d > 0) return d;
  }
  return fallback;
}
