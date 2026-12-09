#!/usr/bin/env python3
"""v39: every create-form customer field is patchable (phone, email, notes, billing_*, etc.).
BASE=http://127.0.0.1:8859 python3 tests/v39-customer-profile.py"""
import json, os, time, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8859').rstrip('/')
if ROOT.endswith('/api/v1'): ROOT = ROOT[:-7]
BASE = ROOT + '/api/v1'
OFFICE = 'office@example.com'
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
st, cu = call('POST', '/customers', {
    'name': 'V39 Profile ' + stamp,
    'customer_type': 'residential',
    'phone': '520-111-0001',
    'email': 'before@example.com',
    'preferred_payment': 'check',
    'address': '1 First St',
    'unit': 'A',
    'city': 'Tucson',
    'state': 'AZ',
    'zip': '85701',
    'notes': 'created note',
    'create_anyway': True,
})
assert 'id' in cu, (st, cu)
cid = cu['id']

# A second customer to be the property manager / bill-to
st, mgr = call('POST', '/customers', {'name': 'V39 Manager ' + stamp, 'address': '2 Mgr St', 'city': 'Tucson', 'zip': '85701', 'create_anyway': True})
assert 'id' in mgr, (st, mgr)
mid = mgr['id']

st, r = call('PATCH', f'/customers/{cid}', {
    'name': 'V39 Profile Edited ' + stamp,
    'customer_type': 'commercial',
    'phone': '520-555-0199',
    'email': 'after@example.com',
    'preferred_payment': 'card',
    'notes': 'updated note',
    'billing_address': '99 Bill Ave',
    'billing_unit': 'B2',
    'billing_city': 'Phoenix',
    'billing_state': 'AZ',
    'billing_zip': '85001',
    'managed_by': mid,
    'bill_to_managed': True,
    'tax_exempt': True,
    'alert_note': 'Call before arriving',
})
check('PATCH profile all create-form fields', st, 200)
c = r if isinstance(r, dict) and r.get('id') else call('GET', f'/customers/{cid}')[1]
check('name updated', c.get('name'), 'V39 Profile Edited ' + stamp)
check('customer_type updated', c.get('customer_type'), 'commercial')
check('phone updated', c.get('phone'), '520-555-0199')
check('email updated', c.get('email'), 'after@example.com')
check('preferred_payment updated', c.get('preferred_payment'), 'card')
# customers.notes is promoted into the notes hub and then cleared
st, notes = call('GET', f'/customers/{cid}/notes?type=customer')
bodies = [n.get('body') for n in (notes.get('items') or notes.get('notes') or [])] if isinstance(notes, dict) else []
if not bodies and isinstance(notes, dict):
    bodies = [n.get('body') for n in (notes.get('items') or [])]
check('notes promoted to customer notes hub', 'updated note' in bodies, True)
# also the created-form note should still be there
check('original create-form note kept', any('created note' in (b or '') for b in bodies), True)
check('billing_address updated', c.get('billing_address'), '99 Bill Ave')
check('billing_unit updated', c.get('billing_unit'), 'B2')
check('billing_city updated', c.get('billing_city'), 'Phoenix')
check('billing_state updated', c.get('billing_state'), 'AZ')
check('billing_zip updated', c.get('billing_zip'), '85001')
check('managed_by updated', int(c.get('managed_by') or 0), mid)
check('bill_to_managed updated', int(c.get('bill_to_managed') or 0), 1)
check('tax_exempt updated', int(c.get('tax_exempt') or 0), 1)
check('alert_note updated', c.get('alert_note'), 'Call before arriving')

print(f'{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
