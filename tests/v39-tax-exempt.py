#!/usr/bin/env python3
"""v39: customer + invoice tax-exempt flags; office-only to change; new invoices inherit.
BASE=http://127.0.0.1:8859 python3 tests/v39-tax-exempt.py"""
import json, os, time, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8859').rstrip('/')
if ROOT.endswith('/api/v1'): ROOT = ROOT[:-7]
BASE = ROOT + '/api/v1'
ALEX, OFFICE = 'alex.tech@example.com', 'office@example.com'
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

stamp = str(int(time.time()))
st, cu = call('POST', '/customers', {'name': 'V39 Exempt ' + stamp, 'address': '9 Exempt Rd', 'city': 'Tucson', 'zip': '85701', 'create_anyway': True})
assert 'id' in cu, (st, cu)
cid = cu['id']
st, c = call('GET', f'/customers/{cid}')
check('new customer is not tax exempt', int(c.get('tax_exempt') or 0), 0)

st, r = call('PATCH', f'/customers/{cid}', {'tax_exempt': True}, ALEX)
check('tech cannot set customer tax exempt', st, 403)

st, r = call('PATCH', f'/customers/{cid}', {'tax_exempt': True}, OFFICE)
check('office can set customer tax exempt', st, 200)
st, c = call('GET', f'/customers/{cid}')
check('profile shows tax exempt', int(c.get('tax_exempt') or 0), 1)

st, job = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'summary': 'Exempt job', 'tech_id': 2, 'label': 'SERVICE CALL',
    'scheduled_start': '2026-12-03T14:00', 'scheduled_end': '2026-12-03T15:00'})
assert 'id' in job, (st, job)
jid = job['id']

st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 8.1}, OFFICE)
check('office can create invoice', st, 200)
check('new invoice inherits customer tax exempt', int(doc.get('tax_exempt') or 0), 1)
# add a taxable line
st, doc = call('POST', f"/documents/{doc['id']}/lines", {'description': 'Service', 'qty': 1, 'unit_price': 100, 'taxable': 1}, OFFICE)
check('add line', st, 200)
tot = doc.get('totals') or {}
check('exempt invoice tax is 0', float(tot.get('tax') or 0), 0.0)
check('exempt invoice total is subtotal', float(tot.get('total') or 0), 100.0)
check('tax_rate is still stored', float(doc.get('tax_rate') or 0), 8.1)

st, r = call('PATCH', f"/documents/{doc['id']}", {'tax_exempt': 0}, ALEX)
check('tech cannot clear invoice tax exempt', st, 403)

st, doc = call('PATCH', f"/documents/{doc['id']}", {'tax_exempt': 0}, OFFICE)
check('office can clear invoice tax exempt', st, 200)
tot = doc.get('totals') or {}
check('un-exempt uses stored tax_rate', abs(float(tot.get('tax') or 0) - 8.1) < 0.001, True)
check('un-exempt total includes tax', abs(float(tot.get('total') or 0) - 108.1) < 0.001, True)
check('flag off', int(doc.get('tax_exempt') or 0), 0)

st, cu2 = call('POST', '/customers', {'name': 'V39 Taxable ' + stamp, 'address': '10 Tax Rd', 'city': 'Tucson', 'zip': '85701', 'create_anyway': True})
cid2 = cu2['id']
st, job2 = call('POST', '/jobs', {'customer_id': cid2, 'type': 'repair', 'summary': 'Taxable job', 'tech_id': 2, 'label': 'SERVICE CALL',
    'scheduled_start': '2026-12-03T16:00', 'scheduled_end': '2026-12-03T17:00'})
st, doc2 = call('POST', '/documents', {'kind': 'invoice', 'job_id': job2['id'], 'tax_rate': 8.1}, OFFICE)
check('non-exempt customer invoice starts not exempt', int(doc2.get('tax_exempt') or 0), 0)

print(f'{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
