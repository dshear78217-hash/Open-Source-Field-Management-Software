// Pure math tests: node tests/invoice-math.test.mjs   (no server needed)
import { computeTotals, totalsFromCents, lineCents, statusAfterPayment } from '../functions/lib/invoice-math.js';
let pass = 0, fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`); };

// basic qty x price, tax on taxable lines only
let t = computeTotals([{ qty: 2, unit_price: 49.99, taxable: 1 }, { qty: 1, unit_price: 100, taxable: 0 }], { tax_rate: 8.1 });
eq('line totals + subtotal', t.subtotal, 199.98);
eq('tax only on taxable lines', t.tax, 8.1);        // 99.98 * 8.1% = 8.098 -> 8.10
eq('grand total', t.total, 208.08);
eq('balance with no payments', t.balance, 208.08);

// float trap: 3 x 0.1 and 1.005 style values
eq('3 x 0.10', lineCents({ qty: 3, unit_price: 0.1 }), 30);
eq('1.005 x 1 rounds up to cents', lineCents({ qty: 1, unit_price: 1.005 }), 101);
eq('fractional qty 2.5 x 19.99', lineCents({ qty: 2.5, unit_price: 19.99 }), 4998);

// percent discount spreads over taxable lines pro rata
t = computeTotals([{ qty: 1, unit_price: 200, taxable: 1 }, { qty: 1, unit_price: 100, taxable: 0 }], { tax_rate: 10, discount_type: 'percent', discount_value: 10 });
eq('percent discount amount', t.discount, 30);
eq('taxable base after discount', t.taxable, 180);
eq('tax after discount', t.tax, 18);
eq('total with percent discount', t.total, 288);

// fixed discount, capped at subtotal
t = computeTotals([{ qty: 1, unit_price: 50, taxable: 1 }], { tax_rate: 8, discount_type: 'amount', discount_value: 80 });
eq('amount discount capped', t.discount, 50);
eq('total never negative', t.total, 0);
eq('no tax when fully discounted', t.tax, 0);

// card surcharge applies to (sub - discount + tax)
t = computeTotals([{ qty: 1, unit_price: 100, taxable: 1 }], { tax_rate: 8, pay_method: 'card' }, 5);
eq('card surcharge', t.card_surcharge, 5.4);
eq('card total', t.total, 113.4);
t = computeTotals([{ qty: 1, unit_price: 100, taxable: 1 }], { tax_rate: 8, pay_method: 'check' }, 5);
eq('no surcharge for check', t.card_surcharge, 0);

// negative (credit) line reduces subtotal and tax base
t = computeTotals([{ qty: 1, unit_price: 100, taxable: 1 }, { qty: 1, unit_price: -20, taxable: 1 }], { tax_rate: 10 });
eq('credit line subtotal', t.subtotal, 80);
eq('credit line tax', t.tax, 8);

// payments and balance, statuses
t = computeTotals([{ qty: 1, unit_price: 300, taxable: 0 }], {}, 0, 100);
eq('partial balance', t.balance, 200);
eq('partial status', statusAfterPayment(t.total, 100), 'partial');
eq('paid in full status', statusAfterPayment(300, 300), 'paid');
eq('no payment status', statusAfterPayment(300, 0), null);
eq('zero total never auto-paid', statusAfterPayment(0, 0), null);
eq('paid after two payments (floats)', statusAfterPayment(0.3, 0.1 + 0.2), 'paid');

// empty doc
eq('empty lines', computeTotals([], { tax_rate: 8 }).total, 0);
eq('cents entry point matches', totalsFromCents({ sub_c: 10000, taxable_c: 10000 }, { tax_rate: 8.1 }).total, 108.1);

// tax exempt: tax is 0 but the stored tax_rate is not used; un-exempt uses the rate again
t = computeTotals([{ qty: 1, unit_price: 100, taxable: 1 }], { tax_rate: 8.1, tax_exempt: 1 });
eq('tax exempt zeros tax', t.tax, 0);
eq('tax exempt total is subtotal', t.total, 100);
eq('tax exempt flag on totals', t.tax_exempt, 1);
t = computeTotals([{ qty: 1, unit_price: 100, taxable: 1 }], { tax_rate: 8.1, tax_exempt: 0 });
eq('un-exempt uses tax_rate', t.tax, 8.1);
eq('un-exempt total', t.total, 108.1);
t = totalsFromCents({ sub_c: 10000, taxable_c: 10000 }, { tax_rate: 8.1, tax_exempt: 1 });
eq('cents tax exempt zeros tax', t.tax, 0);
eq('cents tax exempt total', t.total, 100);

console.log(`invoice-math ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
