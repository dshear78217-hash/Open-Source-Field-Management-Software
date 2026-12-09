// Pure tests (no server): markup bands/rounding, SKU/description normalisation, duplicate scoring, customer normalisers. Fake data only.
//   node tests/markup-dedupe.test.mjs
import { priceFromCost, roundSell, normBands, pickMatrix } from '../functions/lib/markup.js';
import { normSku, modelBase, descTokens, scoreItems, DUP_THRESHOLD, normName, normAddr, normPhone } from '../functions/lib/dedupe.js';
let pass = 0, fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`); };
const throws = (name, fn, re) => { try { fn(); fail++; console.log('FAIL', name, '(did not throw)'); } catch (e) { const ok = re.test(e.message); ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ': ' + e.message}`); } };

// ---- markup: example tiers 0-49.99 @100%, 50-499.99 @50%, 500+ @25%
const M = { rounding: 'up_99', min_sell: 0, bands: [{ from: 0, to: 49.99, markup_pct: 100, min_sell: 5 }, { from: 50, to: 499.99, markup_pct: 50, min_sell: null }, { from: 500, to: null, markup_pct: 25, min_sell: null }] };
const bandOf = c => priceFromCost(c, M).band;
eq('band edge 0.00 -> band 1', bandOf(0), 0);
eq('band edge 49.99 -> band 1', bandOf(49.99), 0);
eq('band edge 50.00 -> band 2', bandOf(50), 1);
eq('band edge 499.99 -> band 2', bandOf(499.99), 1);
eq('band edge 500.00 -> band 3', bandOf(500), 2);
eq('49.99 at 100% rounds up to .99', priceFromCost(49.99, M).sell, 99.99);
eq('50.00 at 50% = 75 -> 75.99?  (up_99 of 75.00)', priceFromCost(50, M).sell, 75.99);
eq('500 at 25% = 625 -> 625.99', priceFromCost(500, M).sell, 625.99);
eq('min sell applies on a cheap part', priceFromCost(0.5, { ...M, rounding: 'none' }).sell, 5);
eq('min_applied flag', priceFromCost(0.5, { ...M, rounding: 'none' }).min_applied, true);
eq('missing cost -> null', priceFromCost(null, M), null);
eq('margin % is on sell', priceFromCost(100, { rounding: 'none', bands: [{ from: 0, to: null, markup_pct: 100 }] }).margin_pct, 50);
eq('markup math exact in cents', priceFromCost(19.99, { rounding: 'none', bands: [{ from: 0, to: null, markup_pct: 50 }] }).sell, 29.99);
eq('round up_99 on 100.00', roundSell(10000, 'up_99'), 10099);
eq('round up_99 on 99.50', roundSell(9950, 'up_99'), 9999);
eq('round up_99 keeps 99.99', roundSell(9999, 'up_99'), 9999);
eq('round up_99 on 100.01', roundSell(10001, 'up_99'), 10099);
eq('round up_dollar 10.01', roundSell(1001, 'up_dollar'), 1100);
eq('round up_dollar 10.00', roundSell(1000, 'up_dollar'), 1000);
eq('round nearest_dollar 10.49', roundSell(1049, 'nearest_dollar'), 1000);
eq('round nearest_dollar 10.50', roundSell(1050, 'nearest_dollar'), 1100);
eq('round up_5 / up_10', [roundSell(1001, 'up_5'), roundSell(1001, 'up_10')], [1500, 2000]);
eq('multiplier 1.5 -> 50%', normBands([{ from: 0, multiplier: 1.5 }])[0].markup_pct, 50);
throws('first band must start at 0', () => normBands([{ from: 10, markup_pct: 10 }]), /start at \$0/);
throws('overlap refused', () => normBands([{ from: 0, to: 60, markup_pct: 10 }, { from: 50, markup_pct: 10 }]), /overlaps/);
throws('missing markup refused', () => normBands([{ from: 0 }]), /markup_pct or a multiplier/);
throws('negative from refused', () => normBands([{ from: -1, markup_pct: 5 }]), /0 or more/);
throws('open band must be last', () => normBands([{ from: 0, to: null, markup_pct: 5 }, { from: 10, markup_pct: 5 }]), /last band/);
const mats = [{ id: 1, active: 1, scope: 'global', scope_key: '' }, { id: 2, active: 1, scope: 'category', scope_key: 'Parts' }, { id: 3, active: 1, scope: 'supplier', scope_key: 'Acme' }, { id: 4, active: 1, scope: 'supplier_category', scope_key: 'acme||parts' }, { id: 5, active: 0, scope: 'supplier', scope_key: 'Dead' }];
eq('scope: supplier+category wins', pickMatrix(mats, { vendor: 'ACME', category: 'parts' }).id, 4);
eq('scope: supplier beats category', pickMatrix(mats, { vendor: 'Acme', category: 'Other' }).id, 3);
eq('scope: category', pickMatrix(mats, { vendor: 'Zed', category: 'Parts' }).id, 2);
eq('scope: global fallback', pickMatrix(mats, { vendor: 'Zed', category: 'Other' }).id, 1);
eq('scope: inactive ignored', pickMatrix(mats, { vendor: 'Dead' }).id, 1);

// ---- SKU normalisation
eq('sku: case/dash/space/dot/slash', new Set(['GSX140361', 'gsx-14-0361', 'GSX 140361', 'gsx.140361', 'GSX/140361'].map(normSku)).size, 1);
eq('sku: leading zeros', normSku('000123-A'), normSku('123 a'));
eq('sku: different parts stay different', normSku('GSX140361') === normSku('GSX140481'), false);
eq('model base drops Goodman-style suffix noise', modelBase('GSX140361AA') === modelBase('GSX140361'), true);
eq('model base keeps different capacity', modelBase('GSX140361') === modelBase('GSX140481'), false);

// ---- description normalisation
const same = (a, b) => descTokens(a).join(' ') === descTokens(b).join(' ');
eq('desc: 1/2 = .5 = 0.5', same('Copper tube 1/2 in', 'copper tube 0.5 in') && same('tube .5 in', 'tube 0.5 in'), true);
eq('desc: in / " / inch', same('Filter 16 in', 'filter 16"') && same('filter 16 inch', 'Filter 16 in'), true);
eq('desc: ton / tn', same('3 ton coil', '3 tn coil'), true);
eq('desc: word order + punctuation', same('Capacitor, dual-run 45/5', '45/5 dual run capacitor'), true);
const sc = (a, b) => scoreItems(a, b).score;
eq('score: same thing different format is a duplicate', sc({ name: 'Dual run capacitor 45/5 MFD', sku: 'CAP-455' }, { name: 'capacitor dual-run 45/5 mfd', sku: 'cap455' }) >= DUP_THRESHOLD, true);
eq('score: 2 ton vs 3 ton coil are NOT duplicates', sc({ name: 'Evaporator coil 2 ton', sku: 'C2' }, { name: 'Evaporator coil 3 ton', sku: 'C3' }) < DUP_THRESHOLD, true);
eq('score: unrelated parts', sc({ name: 'Contactor 30A', sku: 'K1' }, { name: 'Condensate pump', sku: 'P9' }) < DUP_THRESHOLD, true);

eq('score: different Goodman model numbers with the same words are NOT duplicates', sc({ name: 'Goodman GR9S80 Furnace 80,000 BTU (GR9S800803BNA)', supplier_sku: 'GR9S800803BNA' }, { name: 'Goodman GR9S80 Furnace 80,000 BTU (GR9S800804BNA)', supplier_sku: 'GR9S800804BNA' }) < DUP_THRESHOLD, true);
eq('score: trailing suffix noise IS a near duplicate', sc({ name: 'Coil GLXS5BA1810', sku: 'GLXS5BA1810' }, { name: 'Coil GLXS5BA1810', sku: 'GLXS5BA1810A*' }) >= DUP_THRESHOLD, true);
eq('score: same words, SKU only on one side -> still flagged', sc({ name: 'Dual run capacitor 45/5 MFD', sku: 'CAP455' }, { name: '45/5 dual-run capacitor MFD' }) >= DUP_THRESHOLD, true);

// ---- customers
eq('name: llc/inc/punctuation/order', normName('Zed Example Apartments, LLC') === normName('apartments zed example inc.'), true);
eq('name: different people differ', normName('Quinn Resident') === normName('Quinn Renter'), false);
eq('addr: street abbreviations', normAddr('123 N. Main Street, #4') === normAddr('123 n main st 4'), true);
eq('phone: formatting', normPhone('(520) 555-0111') === normPhone('+1 520.555.0111'), true);
eq('phone: too short is empty', normPhone('555-0111'), '');

// dual capacitors are two numbers, not a division
eq('capacitor 50/5 is not 10', scoreItems({ name: 'Capacitor 10 MFD' }, { name: 'Capacitor 50/5 MFD' }).score < 0.75, true);
eq('capacitor 25/5 is not 5', scoreItems({ name: 'Capacitor 25/5 MFD' }, { name: 'Capacitor 5 MFD' }).score < 0.75, true);
eq('fractions still equal decimals', scoreItems({ name: 'Pipe 1/2 in copper' }, { name: 'Pipe 0.5 inch copper' }).score >= 0.75, true);

console.log(`markup-dedupe ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
