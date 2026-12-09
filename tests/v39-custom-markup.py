#!/usr/bin/env python3
"""v39: custom lines can use markup (default) or a typed price; techs never see cost/markup %;
manually priced lines are flagged for the office. Price book items keep their set price.
BASE=http://127.0.0.1:8859 python3 tests/v39-custom-markup.py"""
import json, os, time, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8859').rstrip('/')
if ROOT.endswith('/api/v1'): ROOT = ROOT[:-7]
BASE = ROOT + '/api/v1'
ALEX, OFFICE = 'alex.tech@example.com', 'office@example.com'
COST_KEYS = ('cost', 'unit_cost', 'cost_category', 'vendor', 'internal_note', 'supplier_sku',
             'markup_pct', 'cost_updated_at', 'cost_source', 'receipt_cost', 'price_locked', 'margin')
passed = failed = 0

def call(method, path, body=None, user=OFFICE):
    req = urllib.request.Request(BASE + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'content-type': 'application/json', 'X-Dev-User': user})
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
        passed += 1; print('PASS', name)
    else:
        failed += 1; print(f'FAIL {name}: got {got!r} want {want!r}')

def cost_keys(obj):
    return sorted(k for k in (obj or {}) if k in COST_KEYS)

stamp = str(int(time.time()))
st, cu = call('POST', '/customers', {'name': 'V39 Markup ' + stamp, 'address': '11 Markup Rd', 'city': 'Tucson', 'zip': '85701', 'create_anyway': True})
assert 'id' in cu, (st, cu)
st, job = call('POST', '/jobs', {'customer_id': cu['id'], 'type': 'repair', 'summary': 'Markup test', 'tech_id': 2, 'label': 'SERVICE CALL',
    'scheduled_start': '2026-12-03T18:00', 'scheduled_end': '2026-12-03T19:00'})
assert 'id' in job, (st, job)
st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': job['id'], 'tax_rate': 0}, ALEX)
check('tech can open a draft', st, 200)
did = doc['id']

# Use markup (explicit): receipt $80 → $100 (25%)
st, doc = call('POST', f'/documents/{did}/lines', {'description': 'Fan motor', 'qty': 1, 'receipt_cost': 80, 'use_markup': True}, ALEX)
check('markup custom line accepted', st, 200)
line = doc['lines'][-1]
check('receipt $80 becomes $100 customer price', line.get('unit_price'), 100)
check('markup line is not flagged manual', int(line.get('manual_price') or 0), 0)
check('use_markup is on', int(line.get('use_markup') or 0), 1)
check('tech response has no cost or markup fields', cost_keys(line), [])
# totals on the server
check('server total is the marked-up price', (doc.get('totals') or {}).get('total'), 100)

# default path: receipt only, no flag (as today)
st, doc = call('POST', f'/documents/{did}/lines', {'description': 'Capacitor', 'qty': 1, 'receipt_cost': 40}, ALEX)
check('receipt-only custom line uses markup', (st, doc['lines'][-1]['unit_price']), (200, 50))

# Use markup without a receipt
st, err = call('POST', f'/documents/{did}/lines', {'description': 'No receipt', 'qty': 1, 'use_markup': True}, ALEX)
check('markup without what-you-paid is rejected', st, 400)

# Turn markup off, type a price
st, doc = call('POST', f'/documents/{did}/lines', {'description': 'One-off labor', 'qty': 2, 'unit_price': 75, 'use_markup': False}, ALEX)
check('manual custom line accepted', st, 200)
man = doc['lines'][-1]
check('typed price is kept (not marked up)', man.get('unit_price'), 75)
check('manual line is flagged', int(man.get('manual_price') or 0), 1)
check('use_markup is off', int(man.get('use_markup') or 0), 0)
check('manual line has no cost fields for the tech', cost_keys(man), [])
# 100 + 50 + 2*75 = 300
check('server totals include the manual line', (doc.get('totals') or {}).get('subtotal'), 300)

# Office can see the flag (and still must not get cost on the invoice itself)
st, office_doc = call('GET', f'/documents/{did}', user=OFFICE)
off_man = next(l for l in office_doc['lines'] if l['description'] == 'One-off labor')
check('office sees Manual price flag', int(off_man.get('manual_price') or 0), 1)
check('invoice GET still strips cost/markup for office', cost_keys(off_man), [])
hist = office_doc.get('history') or {}
rows = hist.get('rows') if isinstance(hist, dict) else (hist or [])
blob = json.dumps(rows).lower()
check('office history logs the manual price', 'manual_price' in blob or 'manual price' in blob, True)
check('history does not include receipt or markup %', ('receipt_cost' not in blob and 'markup_pct' not in blob), True)

# Price book item keeps its set price; tech cannot override
st, book = call('GET', '/price-book?q=Service&paged=1&limit=20', user=OFFICE)
items = book.get('items') if isinstance(book, dict) else book
svc = next((x for x in (items or []) if x.get('regular_price') and not x.get('kind') == 'part'), None)
if not svc:
    # create one
    st, svc = call('POST', '/price-book', {'name': 'V39 Markup Service ' + stamp, 'kind': 'service', 'regular_price': 129.5, 'taxable': 1})
check('have a priced book item', bool(svc and svc.get('id')), True)
st, doc = call('POST', f'/documents/{did}/lines', {'price_book_id': svc['id'], 'qty': 1}, ALEX)
check('tech can add a price book line', st, 200)
book_line = doc['lines'][-1]
book_price = book_line['unit_price']
st, doc = call('PATCH', f"/documents/{did}/lines/{book_line['id']}", {'unit_price': 1}, ALEX)
check('tech cannot change a price book price', st, 403)
st, doc = call('GET', f'/documents/{did}', user=ALEX)
still = next(l for l in doc['lines'] if l['id'] == book_line['id'])
check('price book line still has its set price', still.get('unit_price'), book_price)

# Tech can turn markup off on a custom line and type a new price
fan = next(l for l in doc['lines'] if l['description'] == 'Fan motor')
st, doc = call('PATCH', f"/documents/{did}/lines/{fan['id']}", {'use_markup': 0, 'unit_price': 90}, ALEX)
check('tech can switch a custom line to a typed price', st, 200)
fan2 = next(l for l in doc['lines'] if l['id'] == fan['id'])
check('switched line uses the typed price', fan2.get('unit_price'), 90)
check('switched line is flagged manual', int(fan2.get('manual_price') or 0), 1)
check('switch still hides cost from the tech', cost_keys(fan2), [])

print(f'{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
