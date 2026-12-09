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
    '\u2013': '-', '\u2014': '-', '\u2026': '...', '\u00a0': ' '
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

/** Render a cost-free invoice PDF (letter size, Helvetica). Returns Uint8Array. */
export function renderInvoicePdf(inv) {
  const textCheck = invoicePdfText(inv);
  const leak = COST_FIELDS.filter(k => k !== 'cost' && textCheck.includes(k));
  if (leak.length) throw new Error('Internal cost fields cannot appear on a customer invoice PDF');

  const pageW = 612, pageH = 792, left = 50, right = 562, top = 742, bottom = 56;
  const t = inv.totals || {};
  const addr = [inv.address, [inv.city, inv.state].filter(Boolean).join(', '), inv.zip].filter(Boolean).join(' ');

  const pages = [];
  let ops = [];
  let y = top;
  const flush = () => { pages.push(ops.join('\n')); ops = []; y = top; };
  const ensure = (need = 16) => { if (y - need < bottom) flush(); };

  const write = (str, { font = 'F1', size = 11, x = left, align = 'left', bold = false } = {}) => {
    const f = bold || font === 'F2' ? 'F2' : 'F1';
    const s = pdfEsc(str);
    let tx = x;
    if (align === 'right') tx = x; // caller passes the right edge as x and we use a text matrix
    if (align === 'right') {
      // approx width: Helvetica ~0.5*size*chars
      const w = toWinAnsi(str).length * size * 0.5;
      tx = x - w;
    }
    ops.push(`BT /${f} ${size} Tf 1 0 0 1 ${tx.toFixed(2)} ${y.toFixed(2)} Tm (${s}) Tj ET`);
  };
  const line = (ypos) => { ops.push(`0.7 w ${left} ${ypos.toFixed(2)} m ${right} ${ypos.toFixed(2)} l S`); };

  const prop = inv.kind === 'estimate';
  write(`${prop ? 'Proposal' : 'Invoice'} ${inv.number || ''}`, { font: 'F2', size: 18, bold: true });
  y -= 16;
  if (inv.wex_number) { write(`WEX ${inv.wex_number}`, { size: 9 }); y -= 12; }
  y -= 6;
  write(BRAND.companyName, { font: 'F2', size: 11, bold: true }); y -= 13;
  if (BRAND.contactLine) { write(BRAND.contactLine, { size: 10 }); y -= 12; }
  y -= 6;

  write('Bill to', { font: 'F2', size: 10, bold: true }); y -= 13;
  if (inv.customer) { write(inv.customer, { size: 11 }); y -= 13; }
  if (addr) { write(addr, { size: 10 }); y -= 13; }
  const meta = [
    inv.issue_date ? `Issued ${day(inv.issue_date)}` : '',
    !prop && inv.payment_terms ? `Terms ${inv.payment_terms}` : '',
    !prop && inv.due_date ? `Due ${day(inv.due_date)}` : '',
    inv.job_no ? `Job ${inv.job_no}` : ''
  ].filter(Boolean);
  for (const m of meta) { write(m, { size: 10 }); y -= 12; }
  y -= 10;

  // Table header
  ensure(20);
  write('Item', { font: 'F2', size: 9, bold: true, x: left });
  write('Qty', { font: 'F2', size: 9, bold: true, x: 360, align: 'right' });
  write('Unit price', { font: 'F2', size: 9, bold: true, x: 450, align: 'right' });
  write('Amount', { font: 'F2', size: 9, bold: true, x: right, align: 'right' });
  y -= 6; line(y); y -= 14;

  for (const l of inv.lines || []) {
    const nameLines = wrap(l.name || l.description || '', 46);
    const descLines = (l.name && l.description && l.description !== l.name) ? wrap(l.description, 46) : [];
    ensure(14 + (nameLines.length + descLines.length - 1) * 12);
    write(nameLines[0], { size: 10, x: left });
    write(String(l.qty ?? ''), { size: 10, x: 360, align: 'right' });
    write(money(l.unit_price), { size: 10, x: 450, align: 'right' });
    write(money(l.line_total), { size: 10, x: right, align: 'right' });
    y -= 12;
    for (const extra of nameLines.slice(1).concat(descLines)) { write(extra, { size: 9, x: left }); y -= 11; }
    y -= 2;
  }

  y -= 8;
  ensure(80);
  const totXlab = 400, totXval = right;
  const totRow = (lab, val, bold = false) => {
    write(lab, { font: bold ? 'F2' : 'F1', size: bold ? 12 : 10, bold, x: totXlab });
    write(val, { font: bold ? 'F2' : 'F1', size: bold ? 12 : 10, bold, x: totXval, align: 'right' });
    y -= bold ? 16 : 13;
  };
  totRow('Subtotal', money(t.subtotal));
  if (t.discount) totRow('Discount', '-' + money(t.discount));
  if (t.tax_exempt) totRow('Tax exempt', money(0));
  else if (t.tax) totRow(`Tax (${t.tax_rate}%)`, money(t.tax));
  if (t.card_surcharge) totRow('Card fee', money(t.card_surcharge));
  totRow('Total', money(t.total), true);
  if (t.paid) { totRow('Paid', '-' + money(t.paid)); totRow('Balance due', money(t.balance), true); }

  if (inv.notes) {
    y -= 8; ensure(30);
    for (const ln of wrap(inv.notes, 90)) { write(ln, { size: 10 }); y -= 12; }
  }

  if (!prop) {
    y -= 16; ensure(50);
    write('How to pay', { font: 'F2', size: 11, bold: true }); y -= 14;
    const payMsg = inv.pay?.kind === 'processor' && inv.pay.url
      ? `Pay ${money(inv.pay.amount)} by card` + (inv.pay.label ? ` with ${inv.pay.label}` : '') + '.'
      : (inv.pay?.message || BRAND_PAY_OFFICE);
    for (const ln of wrap(payMsg, 90)) { write(ln, { size: 10 }); y -= 12; }
  } else {
    y -= 18; ensure(150);
    write('Customer acceptance', { font: 'F2', size: 11, bold: true }); y -= 8;
    const sg = inv.signature;
    const bx = left, bw = 260, bh = 80;
    if (sg) {
      // Vector strokes (0..1 coords) drawn inside the signature box; avoids PNG decoding in the hand-rolled writer.
      y -= bh;
      ops.push('0.9 w 0 0 0 RG 1 J 1 j');
      for (const s of sg.strokes || []) {
        if (!s.length) continue;
        const pts = s.map(pt => `${(bx + pt[0] * bw).toFixed(2)} ${(y + (1 - pt[1]) * bh).toFixed(2)}`);
        ops.push(s.length === 1 ? `${pts[0]} m ${pts[0].split(' ')[0]} ${(+pts[0].split(' ')[1] + 0.1).toFixed(2)} l S` : `${pts[0]} m ` + pts.slice(1).map(q => `${q} l`).join(' ') + ' S');
      }
      ops.push(`0.5 w 0.5 G ${bx} ${(y - 2).toFixed(2)} m ${bx + bw} ${(y - 2).toFixed(2)} l S 0 G`);
      y -= 16;
      write(`Signed by ${sg.name}`, { font: 'F2', size: 10, bold: true }); y -= 12;
      write(`Date ${signedDate(sg.signed_at)}`, { size: 10 }); y -= 12;
      write('Accepted electronically by the customer.', { size: 9 }); y -= 12;
    } else {
      y -= 40; line(y); y -= 12;
      write('Customer signature / date', { size: 9 }); y -= 12;
    }
  }

  flush();

  // Assemble a valid PDF 1.4
  const encoder = new TextEncoder();
  const chunks = [];
  const add = s => { const b = typeof s === 'string' ? encoder.encode(s) : s; chunks.push(b); return b.length; };
  // We'll build as one binary buffer with offsets
  const parts = [];
  const push = s => parts.push(typeof s === 'string' ? s : s);
  push('%PDF-1.4\n%\x80\x80\x80\x80\n');

  const contentBufs = pages.map(stream => {
    const body = encoder.encode(stream + '\n');
    return { body, header: `<< /Length ${body.length} >>\nstream\n`, footer: '\nendstream\n' };
  });

  const objs = [];
  const pageCount = pages.length;
  const font1 = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\n';
  const font2 = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\n';
  // object numbers: 1 catalog, 2 pages, 3 font1, 4 font2, then per page (page + contents)
  // 1 Catalog, 2 Pages, 3 F1, 4 F2, 5.. page objects, then content objects
  const pageObjNums = [];
  const contentObjNums = [];
  let next = 5;
  for (let i = 0; i < pageCount; i++) { pageObjNums.push(next++); contentObjNums.push(next++); }

  const kids = pageObjNums.map(n => `${n} 0 R`).join(' ');
  const catalog = '<< /Type /Catalog /Pages 2 0 R >>\n';
  const pagesObj = `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>\n`;

  const objectBodies = {
    1: catalog,
    2: pagesObj,
    3: font1,
    4: font2
  };
  for (let i = 0; i < pageCount; i++) {
    objectBodies[pageObjNums[i]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjNums[i]} 0 R >>\n`;
    objectBodies[contentObjNums[i]] = { stream: contentBufs[i] };
  }

  // Build with binary streams
  let buf = '';
  const binParts = []; // mixed
  const offsets = { 0: 0 };
  const enc = new TextEncoder();
  const out = [];
  const writeBytes = arr => { for (const x of arr) out.push(x); };
  const writeStr = s => { const b = enc.encode(s); writeBytes(b); return b.length; };
  let pos = 0;
  const wStr = s => { const n = writeStr(s); pos += n; return n; };
  // header
  wStr('%PDF-1.4\n');
  // binary marker so readers treat the file as binary
  out.push(0x25, 0x80, 0x80, 0x80, 0x80, 0x0a); pos += 6;

  const objCount = next - 1;
  const xref = [0];
  for (let i = 1; i <= objCount; i++) {
    xref[i] = pos;
    wStr(`${i} 0 obj\n`);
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
  wStr(`xref\n0 ${objCount + 1}\n`);
  wStr('0000000000 65535 f \n');
  for (let i = 1; i <= objCount; i++) wStr(String(xref[i]).padStart(10, '0') + ' 00000 n \n');
  wStr(`trailer << /Size ${objCount + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`);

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
