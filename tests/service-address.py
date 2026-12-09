#!/usr/bin/env python3
"""v34: pick a customer's main/billing address or a sub-location when creating a job.
Fake data only. BASE=http://127.0.0.1:8824 python3 tests/service-address.py"""
import json, os, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8824'); BASE = ROOT + '/api/v1'
passed = failed = 0

def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or 'null')
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw)
        except Exception: return e.code, {'raw': raw[:400].decode(errors='replace')}

def check(name, got, want):
    global passed, failed
    ok = got == want
    print('PASS' if ok else 'FAIL', name, '' if ok else f'(got {got!r} want {want!r})')
    passed += ok; failed += (not ok)

def msg(b):
    e = (b or {}).get('error')
    return (e.get('message') if isinstance(e, dict) else e) or (b or {}).get('message') or ''

# --- customer with a main house + several unit sub-locations: main house + several unit sub-locations ---
st, c = call('POST', '/customers', {
    'name': 'Demo – Harper Household',
    'address': '100 E Demo St',
    'city': 'Tucson',
    'zip': '85748',
    'phone': '5205550100',
    'force_duplicate': True,
})
check('create demo customer', st, 201 if st == 201 else st)  # allow 200
if st not in (200, 201):
    print('customer create failed', st, c)
    print(f'{passed} passed, {failed} failed')
    raise SystemExit(1)
cid = c['id']
check('new customer billing = main street', c.get('billing_address'), '100 E Demo St')
locs = c.get('locations') or []
check('new customer has one main location', (len(locs), locs[0].get('role') if locs else None, locs[0].get('is_main') if locs else None, locs[0].get('address') if locs else None),
      (1, 'main', 1, '100 E Demo St'))
main_id = locs[0]['id']

# listCustomers shows the main address, not a later sub
st, sub1 = call('POST', f'/customers/{cid}/locations', {'address': '100 E Demo St', 'unit': 'Unit 2', 'city': 'Tucson', 'zip': '85748', 'label': 'Casita'})
st, sub2 = call('POST', f'/customers/{cid}/locations', {'address': '101 E Demo St', 'unit': 'Ste 1', 'city': 'Tucson', 'zip': '85748', 'label': 'Guest house'})
check('add two sub-locations', (sub1.get('is_main') or 0, sub2.get('is_main') or 0, bool(sub1.get('id')), bool(sub2.get('id'))), (0, 0, True, True))
st, c2 = call('GET', f'/customers/{cid}')
roles = sorted((l.get('role'), l.get('label') or l.get('unit') or l.get('address')) for l in c2['locations'])
check('profile keeps one main and two service locations', [r[0] for r in roles], ['main', 'service', 'service'])
check('billing unchanged after adding subs', (c2.get('billing_address'), c2.get('billing_unit') or None), ('100 E Demo St', None))

st, listed = call('GET', '/customers?q=Harper%20Household')
row = next((x for x in listed if x['id'] == cid), None)
check('customer list shows main street, not a sub-location', (row or {}).get('address'), '100 E Demo St')
check('customer list unit is the main unit (empty)', (row or {}).get('unit') or None, None)

# job without a pick on a multi-location customer is refused
st, err = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'label': 'SERVICE CALL', 'summary': 'Need a location pick', 'create_anyway': True})
check('multi-location job without pick returns 400', st, 400)
check('400 mentions service addresses', 'several service addresses' in msg(err).lower() or 'location_id' in msg(err).lower(), True)

# use_main: job service address equals main/billing
st, jmain = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'label': 'SERVICE CALL', 'summary': 'Service the main house', 'use_main': True, 'create_anyway': True})
check('use_main creates job', st in (200, 201), True)
check('use_main job address is the main street', (jmain.get('address'), jmain.get('unit') or None, jmain.get('location_id')),
      ('100 E Demo St', None, main_id))

# pick a sub-location
st, jsub = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'label': 'SERVICE CALL', 'summary': 'Service the casita', 'location_id': sub1['id'], 'create_anyway': True})
check('sub-location job address and unit', (jsub.get('address'), jsub.get('unit'), jsub.get('location_id')),
      ('100 E Demo St', 'Unit 2', sub1['id']))
st, c3 = call('GET', f'/customers/{cid}')
check('picking a sub for a job does not change billing', (c3.get('billing_address'), c3.get('billing_unit') or None), ('100 E Demo St', None))

# add a sub inline from the new-request payload
st, jnew = call('POST', '/jobs', {
    'customer_id': cid, 'type': 'repair', 'label': 'SERVICE CALL', 'summary': 'New casita unit 3',
    'new_location': {'address': '100 E Demo St', 'unit': 'Unit 3', 'city': 'Tucson', 'zip': '85748', 'label': 'Unit 3'},
    'create_anyway': True,
})
check('inline new_location job', (st in (200, 201), jnew.get('address'), jnew.get('unit'), jnew.get('location_id') != main_id),
      (True, '100 E Demo St', 'Unit 3', True))
st, c4 = call('GET', f'/customers/{cid}')
check('inline add does not change billing', (c4.get('billing_address'), c4.get('billing_unit') or None), ('100 E Demo St', None))
check('inline add created a service location', any(l.get('unit') == 'Unit 3' and l.get('role') == 'service' for l in c4['locations']), True)

# wrong customer's location refused
st, other = call('POST', '/customers', {'name': 'Other Demo Customer', 'address': '100 N Other St', 'city': 'Tucson', 'zip': '85701', 'force_duplicate': True})
st, bad = call('POST', '/jobs', {'customer_id': cid, 'location_id': other['locations'][0]['id'], 'summary': 'Wrong loc', 'create_anyway': True})
check('location for another customer is 400', st, 400)

# single-location customer still works without a pick (compat)
st, solo = call('POST', '/customers', {'name': 'Solo Main Only', 'address': '10 Solo St', 'city': 'Tucson', 'zip': '85705', 'force_duplicate': True})
st, jsolo = call('POST', '/jobs', {'customer_id': solo['id'], 'type': 'repair', 'label': 'SERVICE CALL', 'summary': 'Default to the only address', 'create_anyway': True})
check('single-location job defaults to that location', (st in (200, 201), jsolo.get('address'), jsolo.get('location_id')),
      (True, '10 Solo St', solo['locations'][0]['id']))

# editing billing updates the main location, not subs
st, _ = call('PATCH', f'/customers/{cid}', {'billing_address': '100 E Demo St', 'billing_unit': 'House', 'billing_city': 'Tucson', 'billing_zip': '85748'})
st, c5 = call('GET', f'/customers/{cid}')
main = next(l for l in c5['locations'] if l.get('role') == 'main')
subs_units = sorted(l.get('unit') or '' for l in c5['locations'] if l.get('role') == 'service')
check('editing billing updates the main location unit', (c5.get('billing_unit'), main.get('unit'), main.get('address')), ('House', 'House', '100 E Demo St'))
check('editing billing leaves sub-location units alone', 'Unit 2' in subs_units and 'Unit 3' in subs_units, True)

# editing a sub-location does not change billing
st, _ = call('PATCH', f'/locations/{sub2["id"]}', {'unit': 'Ste 1B'})
st, c6 = call('GET', f'/customers/{cid}')
check('editing a sub does not change billing', (c6.get('billing_address'), c6.get('billing_unit')), ('100 E Demo St', 'House'))
sub2b = next(l for l in c6['locations'] if l['id'] == sub2['id'])
check('sub unit actually changed', sub2b.get('unit'), 'Ste 1B')

# job GET still shows the service address after billing was edited
st, jsub2 = call('GET', f"/jobs/{jsub['id']}")
check('existing sub job still shows its own unit, not billing unit', (jsub2.get('address'), jsub2.get('unit')), ('100 E Demo St', 'Unit 2'))
st, jmain2 = call('GET', f"/jobs/{jmain['id']}")
check('main job now shows synced billing unit on the main location', (jmain2.get('address'), jmain2.get('unit') or None), ('100 E Demo St', 'House'))

print(f'{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
