// v34: split a unit designator (Apt, Unit, #, Ste/Suite, Bldg/Building, Spc/Space) out of a street line.
// Used when saving a location / billing address (only when no Unit# was typed) and by the backfill script.
// Conservative: the designator must follow the street (after a comma or a space) and be the LAST thing on the line,
// and what is left must still start with a street number. Anything else is left alone.
const DESIGNATOR = String.raw`(?:apt|apartment|unit|ste|suite|bldg|building|spc|space)`;
// ", Unit 2202"  |  " Ste 516"  |  ", #4B"  |  " # 4"
const TAIL = new RegExp(String.raw`^(.*?)(?:\s*,\s*|\s+)(?:\b(${DESIGNATOR})\b\.?\s*#?\s*|#\s*)([A-Za-z0-9][A-Za-z0-9\-\/ ]*?)\s*$`, 'i');
const STREET_TYPES = /^(st|street|rd|road|ave|avenue|dr|drive|blvd|boulevard|ln|lane|ct|court|pl|place|way|cir|circle|pkwy|parkway|trl|trail|ter|terrace|hwy|loop|plz|plaza|sq)$/i;
const NICE = { apt: 'Apt', apartment: 'Apt', unit: 'Unit', ste: 'Ste', suite: 'Ste', bldg: 'Bldg', building: 'Bldg', spc: 'Spc', space: 'Spc' };

/** Returns {street, unit, designator} — unit is null when nothing was split. Unit keeps its designator, e.g. "Unit 2202", "#4B". */
export function splitUnit(address) {
  const s = String(address ?? '').trim();
  if (!s) return { street: s, unit: null, designator: null };
  const m = TAIL.exec(s);
  if (!m) return { street: s, unit: null, designator: null };
  const street = m[1].replace(/[\s,]+$/, '').trim();
  if (!/^\d/.test(street)) return { street: s, unit: null, designator: null };   // e.g. "Unit 5" alone, or "Suite" street names
  const id = m[3].trim();
  if (!id) return { street: s, unit: null, designator: null };
  // "12 Building Rd", "55 Space Center Dr": the word after the designator is part of the street name (ends in a street type).
  if (STREET_TYPES.test(id.split(/\s+/).pop())) return { street: s, unit: null, designator: null };
  const des = m[2] ? NICE[m[2].toLowerCase()] : '#';
  const unit = des === '#' ? `#${id}` : `${des} ${id}`;
  return { street, unit, designator: des };
}

/** Clean a Unit# typed by a person: trim, collapse spaces, drop a leading "Unit#:" label. */
export function cleanUnit(u) {
  if (u === undefined || u === null) return u;
  const s = String(u).replace(/^\s*unit\s*#?\s*:\s*/i, '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, 60) : null;
}

/** Display: "123 Main St" + "Unit 4" -> "123 Main St, Unit#: Unit 4"? No: label is "Unit#:" then the value. */
export function formatUnit(u) {
  const s = cleanUnit(u);
  return s ? `Unit#: ${s}` : '';
}
