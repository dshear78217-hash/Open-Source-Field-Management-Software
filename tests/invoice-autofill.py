#!/usr/bin/env python3
"""Price book autofill on invoice lines (local DEV_AUTH server).
   BASE=http://127.0.0.1:8848 python3 tests/invoice-autofill.py
   Picking a price book item (by id, name, or SKU) must fill name, description,
   customer unit price, and taxable — without the client sending unit_price.
   Cost, markup, and receipt_cost must never appear on the document or on a
   technician's price book search.
"""
import json, os, sys, urllib.request
BASE = os.environ.get('BASE', 'http://127.0.0.1:8848') + '/api/v1'
passed = failed = 0

def call(method, path, body=None, headers=None):
    hdr = {'content-type': 'application/json'}
    if headers: hdr.update(headers)
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers=hdr)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or 'null')
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw)
        except Exception: return e.code, {'raw': raw[:200].decode(errors='replace')}

def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
        print('PASS', name)
    else:
        failed += 1
        print(f'FAIL {name}: got {got!r} want {want!r}')

COST_KEYS = {'cost', 'cost_category', 'vendor', 'internal_note', 'supplier_sku',
             'cost_updated_at', 'cost_source', 'receipt_cost', 'unit_cost', 'markup_pct', 'price_locked'}

def cost_keys_present(obj):
    found = []
    def walk(o, p='$'):
        if isinstance(o, dict):
            for k, v in o.items():
                if k in COST_KEYS: found.append(f'{p}.{k}')
                walk(v, f'{p}.{k}')
        elif isinstance(o, list):
            for i, v in enumerate(o): walk(v, f'{p}[{i}]')
    walk(obj)
    return found

# fixtures
st, cu = call('POST', '/customers', {'name': 'Autofill Test Customer', 'address': '8 FOUND Autofill Rd', 'city': 'Tucson', 'zip': '85701'})
cid = cu['id']
st, job = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'summary': 'Autofill test job'})
jid = job['id']
st, svc = call('POST', '/price-book', {
    'name': 'AF Test Diagnostic', 'sku': 'AF-DIAG', 'description': 'Autofill diagnostic visit',
    'category': 'Labor', 'unit': 'visit', 'regular_price': 129.5, 'lower_price': 123.0,
    'cost': 40, 'taxable': True, 'kind': 'service'
})
check('service item saved (admin can see cost)', (st, svc.get('regular_price'), svc.get('cost')), (200, 129.5, 40))
st, fee = call('POST', '/price-book', {
    'name': 'AF Test Permit Fee', 'sku': 'AF-FEE', 'regular_price': 35, 'taxable': False, 'kind': 'service'
})
check('nontaxable fee saved', st, 200)
st, part = call('POST', '/price-book', {
    'name': 'AF Test Capacitor', 'sku': 'AF-CAP', 'regular_price': 0, 'cost': 12, 'kind': 'part', 'taxable': True
})
check('$0 part saved', st, 200)

st, inv = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 8.1})
iid = inv['id']

# --- core autofill: no unit_price in the body ---
st, doc = call('POST', f'/documents/{iid}/lines', {'price_book_id': svc['id'], 'qty': 1})
line = doc['lines'][0]
check('price_book_id fills name', line['name'], 'AF Test Diagnostic')
check('price_book_id fills description', line['description'], 'Autofill diagnostic visit')
check('price_book_id fills regular customer price (no unit_price sent)', line['unit_price'], 129.5)
check('price_book_id fills taxable from the book', line['taxable'], 1)
check('line total is qty x filled price', line['line_total'], 129.5)
check('document response has no cost/receipt fields', cost_keys_present(doc), [])

st, doc = call('POST', f'/documents/{iid}/lines', {'item': 'AF-FEE'})
line = doc['lines'][1]
check('SKU lookup fills price without unit_price', line['unit_price'], 35)
check('SKU lookup inherits non-taxable', line['taxable'], 0)

st, doc = call('POST', f'/documents/{iid}/lines', {'item': 'AF Test Diagnostic', 'qty': 2})
line = doc['lines'][2]
check('exact name lookup fills price', (line['unit_price'], line['line_total']), (129.5, 259.0))

# search endpoint used by the typeahead
st, search = call('GET', '/price-book?q=AF%20Test%20Diagnostic&paged=1&limit=20')
items = search['items'] if isinstance(search, dict) else search
hit = next(x for x in items if x['id'] == svc['id'])
check('typeahead search returns regular_price', hit.get('regular_price'), 129.5)
check('office search may include cost (admin)', 'cost' in hit, True)

st, tech_search = call('GET', '/price-book?q=AF%20Test%20Diagnostic&paged=1&limit=20', headers={'X-Dev-User': 'alex.tech@example.com'})
titems = tech_search['items'] if isinstance(tech_search, dict) else tech_search
thit = next(x for x in titems if x['id'] == svc['id'])
check('tech search still returns customer price', thit.get('regular_price'), 129.5)
check('tech search never includes cost fields', cost_keys_present(thit), [])

# $0 part + receipt_cost: markup applied, cost stripped from the invoice
st, doc = call('POST', f'/documents/{iid}/lines', {'price_book_id': part['id'], 'qty': 1, 'receipt_cost': 40})
pline = next(l for l in doc['lines'] if l['price_book_id'] == part['id'])
check('$0 part + receipt $40 becomes $50 customer price (25% markup)', pline['unit_price'], 50.0)
check('invoice line does not echo receipt_cost or unit_cost', cost_keys_present(pline), [])

# custom one-off: receipt only, no book item, no unit_price
st, doc = call('POST', f'/documents/{iid}/lines', {'description': 'Store-bought fan motor', 'qty': 1, 'receipt_cost': 80})
cline = next(l for l in doc['lines'] if l['description'] == 'Store-bought fan motor')
check('custom line receipt $80 becomes $100 customer price', (st, cline['unit_price']), (200, 100.0))
check('custom receipt line does not echo cost', cost_keys_present(cline), [])

# custom line with an explicit unit price still works
st, doc = call('POST', f'/documents/{iid}/lines', {'description': 'One-off labor', 'qty': 1, 'unit_price': 75})
check('custom one-off line with typed price', (st, doc['lines'][-1]['unit_price']), (200, 75))

print(f'invoice-autofill {passed} passed, {failed} failed')
sys.exit(1 if failed else 0)
