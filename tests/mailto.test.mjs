// Unit tests for mailto: encoding and invoice email templates (no server).
import { buildMailto, fillTemplate, isValidEmail, TOKEN_RE, DEFAULT_EMAIL_SETTINGS } from '../functions/lib/invoice-email.js';
import { invoicePdfFilename, canShareFiles, renderInvoicePdf, invoicePdfText } from '../functions/lib/invoice-pdf.js';

let passed = 0, failed = 0;
const check = (name, got, want) => {
  const ok = got === want;
  console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : `(got ${JSON.stringify(got)} want ${JSON.stringify(want)})`);
  if (ok) passed++; else failed++;
};

check('plain email is valid', isValidEmail('maria@example.com'), true);
check('blank is invalid', isValidEmail(''), false);
check('spaces invalid', isValidEmail('maria @example.com'), false);
check('token 48 hex ok', TOKEN_RE.test('a'.repeat(48)), true);
check('token invoice id rejected', TOKEN_RE.test('12'), false);
check('token 47 hex rejected', TOKEN_RE.test('a'.repeat(47)), false);

const m = buildMailto({ to: 'maria@example.com', subject: 'Invoice INV-1 from Your Company', body: 'Hi Maria,\n\nView: https://example.com/invoice/abc\n\nTotal: $12.50' });
check('mailto starts with address', m.startsWith('mailto:maria@example.com?'), true);
check('subject is encoded', m.includes('subject=' + encodeURIComponent('Invoice INV-1 from Your Company')), true);
check('newlines in body are %0A', m.includes(encodeURIComponent('Hi Maria,\n\nView: https://example.com/invoice/abc\n\nTotal: $12.50')), true);
check('body ampersand encoded', buildMailto({ to: 'a@b.co', subject: 'A & B', body: 'x=1&y=2' }).includes('subject=A%20%26%20B') && buildMailto({ to: 'a@b.co', subject: 'A & B', body: 'x=1&y=2' }).includes('body=x%3D1%26y%3D2'), true);
check('@ in address is not encoded', buildMailto({ to: 'a@b.co', subject: 'Hi' }).startsWith('mailto:a@b.co?'), true);

const vars = { customer_name: 'Maria', invoice_number: 'INV-9', job: ' for job 42', total: '$10.00', link: 'https://shop.example/invoice/tok' };
check('fills all placeholders', fillTemplate('Hi {customer_name} {invoice_number}{job} {total} {link}', vars), 'Hi Maria INV-9 for job 42 $10.00 https://shop.example/invoice/tok');
check('empty job is blank', fillTemplate('x{job}y', { ...vars, job: '' }), 'xy');
check('default template includes {link}', DEFAULT_EMAIL_SETTINGS.body.includes('{link}'), true);
check('default subject includes number', DEFAULT_EMAIL_SETTINGS.subject.includes('{invoice_number}'), true);

let threw = false;
try { buildMailto({ to: 'not-an-email', subject: 'x' }); } catch (e) { threw = e.status === 400; }
check('invalid to is 400', threw, true);


check('pdf filename', invoicePdfFilename('INV-100'), 'Invoice-INV-100.pdf');
check('pdf filename strips slashes', invoicePdfFilename('INV/100 a'), 'Invoice-INV-100-a.pdf');
check('canShare false without navigator', canShareFiles({ name: 'x.pdf' }, null), false);
check('canShare false when canShare throws', canShareFiles({ name: 'x.pdf' }, { share() {}, canShare() { throw new Error('no'); } }), false);
check('canShare true when browser allows files', canShareFiles({ name: 'x.pdf' }, { share() {}, canShare({ files }) { return !!(files && files.length); } }), true);

const inv = {
  number: 'INV-TEST-1', customer: 'Maria Sandoval', address: '80 Mailto Rd', city: 'Tucson', state: 'AZ', zip: '85701',
  job_no: '42', notes: 'Thanks for your business.',
  lines: [{ name: 'Capacitor', description: '45/5 MFD', qty: 1, unit_price: 40, line_total: 40 }],
  totals: { subtotal: 40, tax: 3.24, tax_rate: 8.1, total: 43.24, paid: 0, balance: 43.24 },
  pay: { kind: 'office', message: 'Pay by phone or at the office. Contact Your Company.' }
};
const text = invoicePdfText(inv);
check('pdf text has invoice number', text.includes('Invoice INV-TEST-1'), true);
check('pdf text has pay wording', text.includes('Pay by phone'), true);
check('pdf text has customer total not cost', text.includes('$40.00') && !text.includes('receipt_cost') && !text.includes('18.50'), true);
const COST = ['receipt_cost', 'unit_cost', 'markup_pct', 'cost_category', 'internal_note', 'supplier_sku', 'vendor'];
const bytes = renderInvoicePdf(inv);
const head = String.fromCharCode(...bytes.slice(0, 5));
check('pdf magic', head, '%PDF-');
const raw = new TextDecoder('latin1').decode(bytes);
check('pdf binary has invoice number', raw.includes('INV-TEST-1'), true);
check('pdf binary has no cost field names', COST.every(k => !raw.includes(k)), true);
check('pdf binary has pay wording', raw.includes('Pay by phone'), true);
check('pdf ends with EOF', raw.includes('%%EOF'), true);

console.log(`mailto ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
