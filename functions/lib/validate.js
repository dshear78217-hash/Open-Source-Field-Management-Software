// Shared input checks (v36). No imports, so core.js and visits.js can both use this.
export const MIN_YEAR = 2000, MAX_YEAR = 2100;
export const MAX_UNIT_PRICE = 10_000_000;
export const MAX_QTY = 100_000;

/** Parse a finite number. Rejects '', null, objects, booleans, NaN, and Infinity. */
export const num = v => {
  if (v === '' || v == null) return null;
  if (typeof v === 'boolean' || typeof v === 'object') return null;
  const n = +v;
  return Number.isFinite(n) ? n : null;
};

/** Real calendar day YYYY-MM-DD with year between 2000 and 2100 inclusive. */
export function isIsoDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (y < MIN_YEAR || y > MAX_YEAR || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Arizona local time YYYY-MM-DDTHH:MM, with a real calendar day and hour 0–23. */
export function isAzTime(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return false;
  if (!isIsoDay(s.slice(0, 10))) return false;
  const hh = +s.slice(11, 13), mm = +s.slice(14, 16);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

export function reqStr(v, field) {
  if (typeof v !== 'string') throw Object.assign(new Error(`${field} must be a string`), { status: 400 });
  const t = v.trim();
  if (!t) throw Object.assign(new Error(`${field} is required`), { status: 400 });
  return t;
}

export function optStr(v, field) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') throw Object.assign(new Error(`${field} must be a string`), { status: 400 });
  return v.trim() || null;
}

/** Round a finite number to cents. Null if the value is not a finite number. */
export function moneyCents(v) {
  const n = num(v);
  if (n == null) return null;
  return Math.round((n + (n < 0 ? -1e-7 : 1e-7)) * 100) / 100;
}

/** Tax rate: omitted/blank → defaultVal (0 on create, or null to mean "leave unchanged"). Otherwise a number 0–25. */
export function parseTaxRate(v, defaultVal = 0) {
  if (v === undefined || v === null || v === '') return defaultVal;
  const t = num(v);
  if (t == null || t < 0 || t > 25) throw Object.assign(new Error('tax_rate is a percent between 0 and 25'), { status: 400 });
  return t;
}

export const DATE_RANGE_MSG = 'a real calendar date YYYY-MM-DD between 2000 and 2100';
export const TIME_RANGE_MSG = 'Arizona local time YYYY-MM-DDTHH:MM (real calendar day, year 2000–2100, hour 0–23)';
