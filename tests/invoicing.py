#!/usr/bin/env python3
"""Invoicing end to end (fake data) against a LOCAL dev server with DEV_AUTH=1.
   BASE=http://127.0.0.1:8811 python3 tests/invoicing.py"""
import json, os, sys, urllib.request
BASE = os.environ.get('BASE', 'http://127.0.0.1:8811') + '/api/v1'
passed = failed = 0
def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or 'null')
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw)
        except Exception: return e.code, {'raw': raw[:200].decode(errors='replace')}
def check(name, got, want):
    global passed, failed
    if got == want: passed += 1; print('PASS', name)
    else: failed += 1; print(f'FAIL {name}: got {got!r} want {want!r}')

# fixtures: customer + job + price book
st, cu = call('POST', '/customers', {'name': 'Invoicing Test Customer', 'address': '5 FOUND Billing Rd', 'city': 'Tucson', 'zip': '85701'})
cid = cu['id']
st, job = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'summary': 'Invoicing test job'})
jid = job['id']
st, pb1 = call('POST', '/price-book', {'name': 'IV Test Service', 'sku': 'IV-SVC', 'description': 'Fake service visit', 'category': 'Labor', 'unit': 'visit', 'regular_price': 100, 'cost': 30, 'taxable': True})
st, pb2 = call('POST', '/price-book', {'name': 'IV Test Nontaxable Fee', 'sku': 'IV-FEE', 'regular_price': 50, 'taxable': False})
check('price book item saved with new fields', (pb1['sku'], pb1['description'], pb1['category'], pb1['unit'], pb1['cost'], pb1['taxable']), ('IV-SVC', 'Fake service visit', 'Labor', 'visit', 30, 1))
st, pb1b = call('PATCH', f"/price-book/{pb1['id']}", {'note': 'edited'})
check('PATCH of one field no longer wipes the price', pb1b['regular_price'], 100)
check('duplicate name refused', call('POST', '/price-book', {'name': 'iv test service'})[0], 409)

# --- estimate: pick price book items, qty x price, tax on taxable lines, discount
st, est = call('POST', '/documents', {'kind': 'estimate', 'job_id': jid, 'tax_rate': 8})
eid = est['id']
st, est = call('POST', f'/documents/{eid}/lines', {'price_book_id': pb1['id'], 'qty': 2})
check('price book fills name, description and price', (est['lines'][0]['name'], est['lines'][0]['description'], est['lines'][0]['unit_price']), ('IV Test Service', 'Fake service visit', 100))
st, est = call('POST', f'/documents/{eid}/lines', {'item': 'IV-FEE', 'qty': 1})
check('SKU lookup works; non-taxable inherited from the item', (est['lines'][1]['unit_price'], est['lines'][1]['taxable']), (50, 0))
st, est = call('POST', f'/documents/{eid}/lines', {'description': 'Custom fake part', 'qty': 3, 'unit_price': 19.99})
check('line totals qty x price', [l['line_total'] for l in est['lines']], [200.0, 50.0, 59.97])
t = est['totals']
check('subtotal', t['subtotal'], 309.97)
check('tax only on taxable lines (200 + 59.97) x 8%', t['tax'], 20.80)
check('total', t['total'], 330.77)
st, est = call('PATCH', f'/documents/{eid}', {'discount_type': 'percent', 'discount_value': 10})
t = est['totals']
check('percent discount', t['discount'], 31.0)
check('tax recomputed after discount (taxable 259.97 - 10% = 233.97)', (t['taxable'], t['tax']), (233.97, 18.72))
check('total after discount', t['total'], round(309.97 - 31.0 + 18.72, 2))
st, est = call('PATCH', f'/documents/{eid}', {'discount_type': 'amount', 'discount_value': 20})
check('fixed discount', (est['totals']['discount'], est['totals']['total']), (20.0, round(309.97 - 20 + (259.97 - round(20 * 259.97 / 309.97, 2)) * 0.08, 2)))
check('discount over 100% refused', call('PATCH', f'/documents/{eid}', {'discount_type': 'percent', 'discount_value': 150})[0], 400)
check('bad tax rate refused', call('PATCH', f'/documents/{eid}', {'tax_rate': 99})[0], 400)

# --- edit a line: recalculated on the server, audit-logged
lid = est['lines'][0]['id']
st, est2 = call('PATCH', f'/documents/{eid}/lines/{lid}', {'qty': 3})
check('editing qty recalculates the total server-side', est2['lines'][0]['line_total'], 300.0)
check('zero qty refused', call('PATCH', f'/documents/{eid}/lines/{lid}', {'qty': 0})[0], 400)
hist = call('GET', f'/documents/{eid}/history')[1]['rows']
acts = [h['action'] for h in hist]
check('edits are audit-logged', all(a in acts for a in ('document.add_line', 'document.update_line', 'document.save_progress')), True)
upd = next(h for h in hist if h['action'] == 'document.update_line')
check('line edit log has before/after totals', 'total_before' in json.dumps(upd) and 'total_after' in json.dumps(upd), True)

# --- finalize, present, accept, convert
check('cannot convert a draft estimate', call('POST', f'/documents/{eid}/convert')[0], 409)
call('POST', f'/documents/{eid}/finalize')
st, e3 = call('POST', f'/documents/{eid}/mark', {'status': 'sent'})
check('estimate presented', e3['status'], 'sent')
st, inv = call('POST', f'/documents/{eid}/convert')
check('convert creates a draft invoice with INV label', (st, inv['kind'], inv['status'], inv['number'].startswith('INV-')), (200, 'invoice', 'draft', True))
check('converted invoice copies lines, tax and discount', (len(inv['lines']), inv['tax_rate'], inv['discount_type'], inv['totals']['total']), (3, 8, 'amount', call('GET', f'/documents/{eid}')[1]['totals']['total']))
check('converted invoice keeps price book links', sorted(bool(l['price_book_id']) for l in inv['lines']), [False, True, True])
check('invoice links back to the estimate', inv['source_document']['id'], eid)
check('estimate becomes accepted', call('GET', f'/documents/{eid}')[1]['status'], 'accepted')
st, again = call('POST', f'/documents/{eid}/convert')
check('second conversion refused with the existing number', (st, again.get('error', {}).get('data', {}).get('document_id')), (409, inv['id']))
iid = inv['id']

# --- invoice: finalize, partial payments, balance, paid, overpay refused, void rules
check('cannot pay a draft', call('POST', f'/documents/{iid}/payments', {'amount': 10})[0], 409)
call('POST', f'/documents/{iid}/finalize')
total = call('GET', f'/documents/{iid}')[1]['totals']['total']
st, p1 = call('POST', f'/documents/{iid}/payments', {'amount': 100, 'method': 'check', 'reference': '1001'})
check('partial payment: status partial, balance due', (p1['status'], p1['display_status'], p1['totals']['paid'], p1['totals']['balance']), ('partial', 'Partially Paid', 100.0, round(total - 100, 2)))
check('overpayment refused', call('POST', f'/documents/{iid}/payments', {'amount': total})[0], 409)
check('zero/negative payment refused', (call('POST', f'/documents/{iid}/payments', {'amount': 0})[0], call('POST', f'/documents/{iid}/payments', {'amount': -5})[0]), (400, 400))
check('cannot void once payments exist', call('POST', f'/documents/{iid}/mark', {'status': 'void'})[0], 409)
st, p2 = call('POST', f'/documents/{iid}/payments', {'amount': 50, 'method': 'cash'})
check('second partial payment', (p2['status'], p2['totals']['paid']), ('partial', 150.0))
st, p3 = call('POST', f'/documents/{iid}/mark', {'status': 'paid'})
check('Record paid pays the remaining balance and closes it', (p3['status'], p3['totals']['balance'], p3['totals']['paid'], len(p3['payments'])), ('paid', 0.0, total, 3))
check('audit trail has payments', [h['action'] for h in call('GET', f'/documents/{iid}/history')[1]['rows']].count('payment.record'), 3)
check('job shows invoice balance in totals', next(d for d in call('GET', f'/jobs/{jid}')[1]['documents'] if d['id'] == iid)['totals']['balance'], 0.0)

# --- listing, void on an unpaid invoice, agent restrictions
st, inv2 = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 0, 'lines': [{'description': 'Void me', 'qty': 1, 'unit_price': 10}]})
call('POST', f"/documents/{inv2['id']}/finalize")
check('unpaid invoice can be voided', call('POST', f"/documents/{inv2['id']}/mark", {'status': 'void'})[1]['status'], 'void')
lst = call('GET', f'/documents?job_id={jid}')[1]
row = next(d for d in lst if d['id'] == iid)
check('document list carries total and balance', (row['total'], row['balance']), (total, 0.0))
check('estimate cannot take payments', call('POST', f'/documents/{eid}/payments', {'amount': 5})[0], 409)

# --- card surcharge still works with discount
st, c1 = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 10, 'pay_method': 'card', 'lines': [{'description': 'Card fake', 'qty': 1, 'unit_price': 100}]})
check('card surcharge on (subtotal + tax)', (c1['totals']['tax'], c1['totals']['card_surcharge'], c1['totals']['total']), (10.0, 5.5, 115.5))


# --- minting an agent key with the import scope keeps the scope (it was silently dropped before)
st, ak = call('POST', '/agents', {'name': 'TEST import key', 'scopes': ['read', 'import']})
check('agent key keeps the import scope', sorted(ak.get('scopes') or []), ['import', 'read'])

print(f'invoicing {passed} passed, {failed} failed')
sys.exit(1 if failed else 0)
