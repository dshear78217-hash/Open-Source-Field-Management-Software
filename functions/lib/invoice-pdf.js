import { BRAND, BRAND_PAY_OFFICE } from '../../public/brand.js';
// Customer-facing invoice PDF. Built only from the public (cost-free) invoice object —
// never cost, markup, receipt, vendor, or margin.
import { COST_FIELDS } from './core.js';

const signedDate = iso => { try { return new Date(iso).toLocaleString('en-US', { timeZone: 'America/Phoenix', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' (Arizona time)'; } catch { return String(iso || ''); } };

export function invoicePdfFilename(number, kind) {
  const safe = String(number || 'invoice').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'invoice';
  return `${kind === 'estimate' ? 'Proposal' : 'Invoice'}-${safe}.pdf`;
}

/** Whether this browser can open a share sheet with a PDF file attached (typical on Android Chrome). */
export function canShareFiles(file, nav = typeof navigator !== 'undefined' ? navigator : undefined) {
  if (!nav || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return false;
  try { return !!nav.canShare({ files: [file] }); } catch { return false; }
}

const money = n => '$' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = d => { if (!d) return ''; const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${+m}/${+dd}/${y}`; };

function toWinAnsi(s) {
  return String(s ?? '').replace(/[^\t\n\r\x20-\x7e\xa0-\xff]/g, ch => ({
    '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"',
    '\u2013': '-', '\u2014': '-', '\u2026': '...', '\u00a0': ' ', '\u2022': '\u00b7', '\u2219': '\u00b7'
  }[ch] || '?'));
}
function pdfEsc(s) {
  return toWinAnsi(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
function wrap(s, width) {
  const words = toWinAnsi(s).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (next.length > width && cur) { lines.push(cur); cur = w; }
    else cur = next;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

/** Plain text that will appear in the PDF — used by tests and the renderer. */
export function invoicePdfText(inv) {
  const t = inv.totals || {};
  const addr = [inv.address, [inv.city, inv.state].filter(Boolean).join(', '), inv.zip].filter(Boolean).join(' ');
  const lines = [];
  lines.push(`${inv.kind === 'estimate' ? 'Proposal' : 'Invoice'} ${inv.number || ''}`);
  if (inv.invoice_name) lines.push(String(inv.invoice_name));
  if (inv.customer_po) lines.push(`PO ${inv.customer_po}`);
  if (inv.wex_number) lines.push(`WEX ${inv.wex_number}`);
  lines.push(BRAND.companyName);
  if (BRAND.contactLine) lines.push(BRAND.contactLine);
  lines.push('Bill to');
  if (inv.customer) lines.push(inv.customer);
  if (addr) lines.push(addr);
  if (inv.issue_date) lines.push(`Issued ${day(inv.issue_date)}`);
  if (inv.payment_terms) lines.push(`Terms ${inv.payment_terms}`);
  if (inv.due_date) lines.push(`Due ${day(inv.due_date)}`);
  if (inv.job_no) lines.push(`Job ${inv.job_no}`);
  lines.push('Item', 'Qty', 'Unit price', 'Amount');
  for (const l of inv.lines || []) {
    lines.push(l.name || l.description || '');
    if (l.name && l.description && l.description !== l.name) lines.push(l.description);
    lines.push(String(l.qty ?? ''), money(l.unit_price), money(l.line_total));
  }
  lines.push('Subtotal', money(t.subtotal));
  if (t.discount) lines.push('Discount', money(t.discount));
  if (t.tax_exempt) lines.push('Tax exempt', money(0));
  else if (t.tax) lines.push(`Tax (${t.tax_rate}%)`, money(t.tax));
  if (t.card_surcharge) lines.push('Card fee', money(t.card_surcharge));
  lines.push('Total', money(t.total));
  if (t.paid) { lines.push('Paid', money(t.paid)); lines.push('Balance due', money(t.balance)); }
  if (inv.notes) lines.push(inv.notes);
  if (inv.kind === 'estimate') lines.push('Customer acceptance', inv.signature ? `Signed by ${inv.signature.name}` : 'Customer signature / date');
  else if (inv.pay?.kind === 'processor' && inv.pay.url) lines.push(`Pay ${money(inv.pay.amount)} by card` + (inv.pay.label ? ` with ${inv.pay.label}` : ''));
  else lines.push('How to pay', inv.pay?.message || BRAND_PAY_OFFICE);
  return lines.join('\n');
}

function assertCostFree(inv, bytes) {
  const text = invoicePdfText(inv) + (typeof bytes === 'string' ? bytes : new TextDecoder('latin1').decode(bytes || new Uint8Array()));
  const leak = COST_FIELDS.filter(k => k !== 'cost' && text.includes(k));
  if (leak.length) throw new Error('Internal cost fields cannot appear on a customer invoice PDF');
}

// ---------- Branded invoice / proposal layout (company name and contact come from brand.js) ----------
// Helvetica / Helvetica-Bold character widths (per 1000 units) for ASCII 32..126.
const W1 = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W2 = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
function textWidth(s, size, bold) {
  const t = toWinAnsi(s), W = bold ? W2 : W1;
  let w = 0;
  for (const ch of t) { const c = ch.charCodeAt(0); w += (c >= 32 && c <= 126) ? W[c - 32] : (c === 0xB7 ? 278 : 556); }
  return w * size / 1000;
}
/** Wrap by measured width (points). Long single words are hard-split. */
function wrapW(s, maxW, size, bold = false) {
  const words = toWinAnsi(s).split(/\s+/).filter(Boolean), out = [];
  let cur = '';
  for (let w of words) {
    while (textWidth(w, size, bold) > maxW && w.length > 1) {
      let k = w.length - 1;
      while (k > 1 && textWidth(w.slice(0, k), size, bold) > maxW) k--;
      if (cur) { out.push(cur); cur = ''; }
      out.push(w.slice(0, k)); w = w.slice(k);
    }
    const next = cur ? cur + ' ' + w : w;
    if (textWidth(next, size, bold) > maxW && cur) { out.push(cur); cur = w; }
    else cur = next;
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}
const rgb = hex => { const h = hex.replace('#', ''); return [0, 2, 4].map(i => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3)).join(' '); };
const C = { ink: rgb('#111111'), yellow: rgb('#FFC300'), card: rgb('#F7F7F5'), border: rgb('#E5E5E0'), white: '1 1 1', light: rgb('#E5E5E5'), gray: rgb('#555555'), tint: rgb('#FBFBF9'), paleY: rgb('#FFF9E0') };
const CONTACT_PDF = String(BRAND.contactLine || '').replace(/\s*·\s*/g, '  |  ');
const FOOTER_PDF = String(BRAND.invoiceFooter || ('Thank you for choosing ' + BRAND.companyName + (BRAND.contactLine ? '  ·  ' + BRAND.contactLine : ''))).replace(/\s*·\s*/g, '  |  ');

function roundRect(x, y, w, h, r) {
  const k = 0.5523 * r;
  return [
    (x + r).toFixed(2) + ' ' + y.toFixed(2) + ' m',
    (x + w - r).toFixed(2) + ' ' + y.toFixed(2) + ' l',
    (x + w - r + k).toFixed(2) + ' ' + y.toFixed(2) + ' ' + (x + w).toFixed(2) + ' ' + (y + r - k).toFixed(2) + ' ' + (x + w).toFixed(2) + ' ' + (y + r).toFixed(2) + ' c',
    (x + w).toFixed(2) + ' ' + (y + h - r).toFixed(2) + ' l',
    (x + w).toFixed(2) + ' ' + (y + h - r + k).toFixed(2) + ' ' + (x + w - r + k).toFixed(2) + ' ' + (y + h).toFixed(2) + ' ' + (x + w - r).toFixed(2) + ' ' + (y + h).toFixed(2) + ' c',
    (x + r).toFixed(2) + ' ' + (y + h).toFixed(2) + ' l',
    (x + r - k).toFixed(2) + ' ' + (y + h).toFixed(2) + ' ' + x.toFixed(2) + ' ' + (y + h - r + k).toFixed(2) + ' ' + x.toFixed(2) + ' ' + (y + h - r).toFixed(2) + ' c',
    x.toFixed(2) + ' ' + (y + r).toFixed(2) + ' l',
    x.toFixed(2) + ' ' + (y + r - k).toFixed(2) + ' ' + (x + r - k).toFixed(2) + ' ' + y.toFixed(2) + ' ' + (x + r).toFixed(2) + ' ' + y.toFixed(2) + ' c',
    'h'
  ].join('\n');
}

/** Render a cost-free, branded invoice PDF (letter size, Helvetica). Returns Uint8Array. */
export function renderInvoicePdf(inv) {
  const textCheck = invoicePdfText(inv);
  const leak = COST_FIELDS.filter(k => k !== 'cost' && textCheck.includes(k));
  if (leak.length) throw new Error('Internal cost fields cannot appear on a customer invoice PDF');

  const pageW = 612, pageH = 792, left = 42, right = 570;
  const t = inv.totals || {};
  const prop = inv.kind === 'estimate';
  const title = prop ? 'PROPOSAL' : 'INVOICE';
  const draft = inv.status === 'draft' || inv.status === 'pending_approval';
  const addrLines = [];
  if (inv.address) addrLines.push(inv.address + (inv.unit ? ' ' + inv.unit : ''));
  const csz = [[inv.city, inv.state].filter(Boolean).join(', '), inv.zip].filter(Boolean).join(' ');
  if (csz) addrLines.push(csz);

  const pages = [];
  let ops = [];
  let y = 0;
  const rect = (x, yy, w, h, fill) => ops.push(fill + ' rg ' + x.toFixed(2) + ' ' + yy.toFixed(2) + ' ' + w.toFixed(2) + ' ' + h.toFixed(2) + ' re f');
  const strokeRect = (x, yy, w, h, color, lw = 0.8) => ops.push(color + ' RG ' + lw + ' w ' + x.toFixed(2) + ' ' + yy.toFixed(2) + ' ' + w.toFixed(2) + ' ' + h.toFixed(2) + ' re S');
  const hline = (x1, x2, yy, color, lw = 0.6) => ops.push(color + ' RG ' + lw + ' w ' + x1.toFixed(2) + ' ' + yy.toFixed(2) + ' m ' + x2.toFixed(2) + ' ' + yy.toFixed(2) + ' l S');
  const text = (str, x, yy, { size = 10, bold = false, color = C.ink, align = 'left' } = {}) => {
    let tx = x;
    if (align === 'right') tx = x - textWidth(str, size, bold);
    else if (align === 'center') tx = x - textWidth(str, size, bold) / 2;
    ops.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + size + ' Tf ' + color + ' rg 1 0 0 1 ' + tx.toFixed(2) + ' ' + yy.toFixed(2) + ' Tm (' + pdfEsc(str) + ') Tj ET');
  };

  // Rounded-square badge with the company's first letter.
  const badge = (x, yy, s) => {
    ops.push(C.yellow + ' rg\n' + roundRect(x, yy, s, s, s * 0.22) + '\nf');
    const fs = s * 0.72;
    text((String(BRAND.companyName || 'F').trim()[0] || 'F').toUpperCase(), x + s / 2, yy + s * 0.24, { size: fs, bold: true, color: C.ink, align: 'center' });
  };

  const footer = () => {
    hline(left, right, 40, C.yellow, 2);
    text(FOOTER_PDF, pageW / 2, 26, { size: 8.5, color: C.gray, align: 'center' });
  };
  const tableHead = () => {
    rect(left, y - 20, right - left, 20, C.ink);
    const ty = y - 14;
    text('ITEM', left + 10, ty, { size: 8.5, bold: true, color: C.white });
    text('QTY', 405, ty, { size: 8.5, bold: true, color: C.white, align: 'right' });
    text('UNIT PRICE', 485, ty, { size: 8.5, bold: true, color: C.white, align: 'right' });
    text('AMOUNT', right - 10, ty, { size: 8.5, bold: true, color: C.white, align: 'right' });
    y -= 20;
  };
  const firstHeader = () => {
    const H = 104, top = pageH;
    rect(0, top - H, pageW, H, C.ink);
    rect(0, top - H - 5, pageW, 5, C.yellow);
    badge(left, top - 76, 48);
    text(String(BRAND.companyName || '').toUpperCase(), left + 60, top - 52, { size: 21, bold: true, color: C.white });
    text(CONTACT_PDF, left + 60, top - 70, { size: 8.8, color: C.yellow });
    text(title, right, top - 44, { size: 12, bold: true, color: C.yellow, align: 'right' });
    text(inv.number || '', right, top - 68, { size: 19, bold: true, color: C.white, align: 'right' });
    if (draft) text('DRAFT', right, top - 84, { size: 8.5, bold: true, color: C.light, align: 'right' });
    y = top - H - 5 - 22;
  };
  const laterHeader = () => {
    rect(0, pageH - 40, pageW, 40, C.ink);
    rect(0, pageH - 44, pageW, 4, C.yellow);
    badge(left, pageH - 33, 26);
    text(String(BRAND.companyName || '').toUpperCase(), left + 34, pageH - 26, { size: 12, bold: true, color: C.white });
    text(title + ' ' + (inv.number || '') + ' (continued)', right, pageH - 25, { size: 9.5, bold: true, color: C.yellow, align: 'right' });
    y = pageH - 44 - 22;
  };
  const newPage = (withTableHead) => { footer(); pages.push(ops.join('\n')); ops = []; laterHeader(); if (withTableHead) tableHead(); };
  const bottom = 58;

  firstHeader();

  // Info card: BILL TO | details
  const billLines = wrapW(inv.customer || '', 250, 11, true);
  const addrW = addrLines.flatMap(a => wrapW(a, 250, 9.5));
  const details = [
    [(prop ? 'Proposal' : 'Invoice') + ' #', inv.number || ''],
    inv.invoice_name ? ['Name', inv.invoice_name] : null,
    inv.customer_po ? ['PO #', inv.customer_po] : null,
    inv.issue_date ? ['Issued', day(inv.issue_date)] : null,
    !prop && inv.payment_terms ? ['Terms', inv.payment_terms] : null,
    !prop && inv.due_date ? ['Due', day(inv.due_date)] : null,
    inv.job_no ? ['Job #', inv.job_no] : null,
    inv.wex_number ? ['Ref', inv.wex_number] : null,
  ].filter(Boolean);
  const leftH = 18 + billLines.length * 14 + addrW.length * 12;
  const rightH = 18 + details.length * 13;
  const cardH = Math.max(leftH, rightH, 56) + 12;
  const cardTop = y, cardBot = y - cardH;
  ops.push(C.card + ' rg\n' + roundRect(left, cardBot, right - left, cardH, 6) + '\nf');
  ops.push(C.border + ' RG 0.8 w\n' + roundRect(left, cardBot, right - left, cardH, 6) + '\nS');
  let ly = cardTop - 18;
  text('BILL TO', left + 14, ly, { size: 8, bold: true, color: C.gray }); ly -= 15;
  for (const b of billLines) { text(b, left + 14, ly, { size: 11, bold: true }); ly -= 14; }
  for (const a of addrW) { text(a, left + 14, ly, { size: 9.5, color: C.gray }); ly -= 12; }
  let ry = cardTop - 18;
  const dx = 330;
  text((prop ? 'PROPOSAL' : 'INVOICE') + ' DETAILS', dx, ry, { size: 8, bold: true, color: C.gray }); ry -= 15;
  for (const [k, v] of details) {
    text(k, dx, ry, { size: 9.5, color: C.gray });
    text(String(v), right - 14, ry, { size: 9.5, bold: true, align: 'right' });
    ry -= 13;
  }
  y = cardBot - 22;

  // Line items
  tableHead();
  const itemW = 405 - 40 - (left + 10);
  (inv.lines || []).forEach((l, i) => {
    const name = l.name || l.description || '';
    const nameLines = wrapW(name, 345 - (left + 10), 10, true);
    const descLines = (l.name && l.description && l.description !== l.name) ? wrapW(l.description, 345 - (left + 10), 8.8) : [];
    const rowH = 10 + nameLines.length * 12.5 + descLines.length * 11;
    if (y - rowH < bottom) newPage(true);
    if (i % 2 === 1) rect(left, y - rowH, right - left, rowH, C.tint);
    let ty = y - 15;
    for (const n of nameLines) { text(n, left + 10, ty, { size: 10, bold: true }); ty -= 12.5; }
    for (const dd of descLines) { text(dd, left + 10, ty + 1, { size: 8.8, color: C.gray }); ty -= 11; }
    const ny = y - 15;
    const qty = l.qty ?? '';
    text(String(qty), 405, ny, { size: 10, align: 'right' });
    text(money(l.unit_price), 485, ny, { size: 10, align: 'right' });
    text(money(l.line_total), right - 10, ny, { size: 10, align: 'right' });
    y -= rowH;
    hline(left, right, y, C.border, 0.6);
  });

  // Totals box
  const totRows = [['Subtotal', money(t.subtotal)]];
  if (t.discount) totRows.push(['Discount', '-' + money(t.discount)]);
  if (t.tax_exempt) totRows.push(['Tax exempt', money(0)]);
  else if (t.tax) totRows.push(['Tax (' + t.tax_rate + '%)', money(t.tax)]);
  if (t.card_surcharge) totRows.push(['Card fee', money(t.card_surcharge)]);
  const bigLabel = t.paid ? 'Balance Due' : 'Total';
  const bigVal = money(t.paid ? t.balance : t.total);
  const extraPaid = t.paid ? [['Total', money(t.total)], ['Paid', '-' + money(t.paid)]] : [];
  const totH = 10 + (totRows.length + extraPaid.length) * 15 + 26 + 6;
  if (y - totH - 12 < bottom) newPage(false);
  y -= 12;
  const tx0 = 340, tw = right - tx0, tTop = y, tBot = y - totH;
  ops.push(C.card + ' rg\n' + roundRect(tx0, tBot, tw, totH, 5) + '\nf');
  ops.push(C.border + ' RG 0.8 w\n' + roundRect(tx0, tBot, tw, totH, 5) + '\nS');
  let yy = tTop - 18;
  for (const [k, v] of totRows) { text(k, tx0 + 12, yy, { size: 9.5, color: C.gray }); text(v, right - 12, yy, { size: 9.5, align: 'right' }); yy -= 15; }
  for (const [k, v] of extraPaid) { text(k, tx0 + 12, yy, { size: 9.5, bold: true }); text(v, right - 12, yy, { size: 9.5, bold: true, align: 'right' }); yy -= 15; }
  const barTop = yy + 9, barBot = tBot + 3;
  rect(tx0 + 3, barBot, tw - 6, barTop - barBot, C.ink);
  const by = barBot + (barTop - barBot) / 2 - 4;
  text(bigLabel, tx0 + 12, by, { size: 11.5, bold: true, color: C.yellow });
  text(bigVal, right - 12, by, { size: 13, bold: true, color: C.yellow, align: 'right' });
  y = tBot - 22;

  // Service notes
  if (inv.notes) {
    const nl = String(inv.notes).split(/\r?\n/).flatMap(p => wrapW(p, right - left - 28, 9.5));
    const nh = 24 + nl.length * 12.5 + 8;
    if (y - nh < bottom) newPage(false);
    const nTop = y, nBot = y - nh;
    rect(left, nBot, right - left, nh, C.card);
    rect(left, nBot, 4, nh, C.yellow);
    text(prop ? 'NOTES' : 'SERVICE NOTES', left + 16, nTop - 15, { size: 8, bold: true, color: C.gray });
    let ny = nTop - 30;
    for (const n of nl) { text(n, left + 16, ny, { size: 9.5 }); ny -= 12.5; }
    y = nBot - 16;
  }

  // How to pay / acceptance
  if (!prop) {
    const payMsg = inv.pay?.kind === 'processor' && inv.pay.url
      ? 'Pay ' + money(inv.pay.amount) + ' by card' + (inv.pay.label ? ' with ' + inv.pay.label : '') + ': ' + inv.pay.url
      : (inv.pay?.message || BRAND_PAY_OFFICE);
    const pl = wrapW(payMsg, right - left - 28, 9.5);
    const ph = 24 + pl.length * 12.5 + 8;
    if (y - ph < bottom) newPage(false);
    const pTop = y, pBot = y - ph;
    ops.push(C.paleY + ' rg\n' + roundRect(left, pBot, right - left, ph, 6) + '\nf');
    ops.push(C.yellow + ' RG 1 w\n' + roundRect(left, pBot, right - left, ph, 6) + '\nS');
    text('HOW TO PAY', left + 14, pTop - 15, { size: 8.5, bold: true });
    let py = pTop - 30;
    for (const p of pl) { text(p, left + 14, py, { size: 9.5 }); py -= 12.5; }
    y = pBot - 16;
  } else {
    if (y - 140 < bottom) newPage(false);
    text('CUSTOMER ACCEPTANCE', left, y - 4, { size: 8.5, bold: true, color: C.gray });
    const sg = inv.signature;
    const bx = left, bw = 260, bh = 80;
    if (sg) {
      y -= 8 + bh;
      ops.push('0.9 w 0 0 0 RG 1 J 1 j');
      for (const s of sg.strokes || []) {
        if (!s.length) continue;
        const pts = s.map(pt => (bx + pt[0] * bw).toFixed(2) + ' ' + (y + (1 - pt[1]) * bh).toFixed(2));
        ops.push(s.length === 1 ? pts[0] + ' m ' + pts[0].split(' ')[0] + ' ' + (+pts[0].split(' ')[1] + 0.1).toFixed(2) + ' l S' : pts[0] + ' m ' + pts.slice(1).map(q => q + ' l').join(' ') + ' S');
      }
      hline(bx, bx + bw, y - 2, rgb('#888888'), 0.5);
      y -= 16;
      text('Signed by ' + sg.name, left, y, { size: 10, bold: true }); y -= 12;
      text('Date ' + signedDate(sg.signed_at), left, y, { size: 10 }); y -= 12;
      text('Accepted electronically by the customer.', left, y, { size: 9 }); y -= 12;
    } else {
      y -= 48; hline(left, left + 260, y, C.ink, 0.8); y -= 12;
      text('Customer signature / date', left, y, { size: 9, color: C.gray }); y -= 12;
    }
  }

  footer();
  pages.push(ops.join('\n'));

  // Assemble PDF 1.4. Content streams are written as single-byte WinAnsi (latin1), NOT UTF-8,
  // so characters like the middle dot, curly quotes and dashes never turn into mojibake.
  const latin1 = s => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff; return b; };
  const contentBufs = pages.map(stream => {
    const body = latin1(stream + '\n');
    return { body, header: '<< /Length ' + body.length + ' >>\nstream\n', footer: '\nendstream\n' };
  });
  const pageCount = pages.length;
  const font1 = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\n';
  const font2 = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\n';
  const pageObjNums = [], contentObjNums = [];
  let next = 5;
  for (let i = 0; i < pageCount; i++) { pageObjNums.push(next++); contentObjNums.push(next++); }
  const kids = pageObjNums.map(n => n + ' 0 R').join(' ');
  const objectBodies = {
    1: '<< /Type /Catalog /Pages 2 0 R >>\n',
    2: '<< /Type /Pages /Kids [' + kids + '] /Count ' + pageCount + ' >>\n',
    3: font1,
    4: font2
  };
  for (let i = 0; i < pageCount; i++) {
    objectBodies[pageObjNums[i]] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageW + ' ' + pageH + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + contentObjNums[i] + ' 0 R >>\n';
    objectBodies[contentObjNums[i]] = { stream: contentBufs[i] };
  }
  const out = [];
  let pos = 0;
  const writeBytes = arr => { for (const x of arr) out.push(x); };
  const wStr = s => { const b = latin1(s); writeBytes(b); pos += b.length; };
  wStr('%PDF-1.4\n');
  out.push(0x25, 0x80, 0x80, 0x80, 0x80, 0x0a); pos += 6;
  const objCount = next - 1;
  const xref = [0];
  for (let i = 1; i <= objCount; i++) {
    xref[i] = pos;
    wStr(i + ' 0 obj\n');
    const body = objectBodies[i];
    if (body && body.stream) {
      const st = body.stream;
      wStr(st.header);
      writeBytes(st.body); pos += st.body.length;
      wStr(st.footer);
    } else {
      wStr(body);
    }
    wStr('endobj\n');
  }
  const startxref = pos;
  wStr('xref\n0 ' + (objCount + 1) + '\n');
  wStr('0000000000 65535 f \n');
  for (let i = 1; i <= objCount; i++) wStr(String(xref[i]).padStart(10, '0') + ' 00000 n \n');
  wStr('trailer << /Size ' + (objCount + 1) + ' /Root 1 0 R >>\nstartxref\n' + startxref + '\n%%EOF\n');
  const bytes = new Uint8Array(out);
  assertCostFree(inv, bytes);
  return bytes;
}

export function pdfResponse(bytes, filename) {
  const name = String(filename || 'Invoice.pdf').replace(/[\r\n"]/g, '');
  return new Response(bytes, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY'
    }
  });
}
