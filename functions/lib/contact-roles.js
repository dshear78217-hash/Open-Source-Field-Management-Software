// Extract explicitly labeled tenant numbers from the notes belonging to one job.
// Free-form mentions such as "if tenant is not there call ..." are ignored.
const PHONE = /(?<![\d])(?:\+?1[ .-]?)?(?:\(\d{3}\)[ ]?|\d{3}[ .-]?)\d{3}[ .-]?\d{4}(?![\d]|[ .-]?\d)/g;
const STOP = new Set(['if','not','no','is','was','will','reports','reported','said','says','states','stated','tried','could','cannot','can','has','had','user','update','call','called','or','and','the','to','of','at','in','on','for','with','when','wants','needs','be','there','texted','unavailable','unknown','none','owner','manager','pm','office','contact']);

function phones(text) { return [...String(text || '').matchAll(PHONE)]; }

export function tenantPhonesFromNote(body) {
  const out = [];
  for (const line of String(body || '').split(/\r?\n|\|/)) {
    const re = /\b(?:tenant|renter|resident)(?:['’]s|s(?=\s+new\b))?\b/gi;
    for (const m of line.matchAll(re)) {
      const before = line.slice(0, m.index);
      if (/\b(?:if|no|not|previous|old|former|ex)\s+(?:the\s+)?$/i.test(before)) continue;
      const rest = line.slice(m.index + m[0].length);
      const label = /^\s*(?:(?:new\s+)?(?:phone|number|tel)|new\s+number)?\s*[:-]?\s*/i.exec(rest);
      // Handle "Tenant phone: ..." and "tenant's number ..."
      const prefix = /^\s*(?:(?:new\s+)?(?:phone|number|tel)\b)?\s*(?:[:-]\s*)?/i.exec(rest);
      const tail = rest.slice((prefix || label)[0].length);
      const ps = phones(tail);
      if (!ps.length) continue;
      const p = ps[0];
      const between = tail.slice(0, p.index).replace(/\([^)]*\)/g, ' ').replace(/#/g, ' ').trim();
      if (between.length > 65) continue;
      const words = between ? between.split(/\s+/) : [];
      if (words.length > 4) continue;
      if (words.some(w => !/^[\p{L}][\p{L}'’./-]*$/u.test(w))) continue;
      if (words.some(w => STOP.has(w.toLowerCase().replace(/[.'’]+$/, '')))) continue;
      out.push(p[0].trim());
    }
  }
  return out;
}

/** notes are newest first; the newest explicitly recorded tenant number wins. */
export function tenantPhoneFromNotes(notes) {
  for (const n of notes) {
    const p = tenantPhonesFromNote(typeof n === 'string' ? n : n.body);
    if (p.length) return p[0];
  }
  return null;
}
