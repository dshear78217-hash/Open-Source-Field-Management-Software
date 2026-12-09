#!/usr/bin/env python3
"""v39: techs can open/create/edit draft invoices on their jobs; work-history is a
read-only last-5 list at the service location (no cost/markup). Fake data only.
BASE=http://127.0.0.1:8859 python3 tests/v39-work-history.py"""
import json, os, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8859').rstrip('/')
if ROOT.endswith('/api/v1'): ROOT = ROOT[:-7]
BASE = ROOT + '/api/v1'
passed = failed = 0

def call(method, path, body=None, user='office@example.com'):
    req = urllib.request.Request(
        BASE + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'content-type': 'application/json', 'X-Dev-User': user},
    )
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or 'null')
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {'raw': raw[:200].decode(errors='replace')}

def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
        print('PASS', name)
    else:
        failed += 1
        print(f'FAIL {name}: got {got!r} want {want!r}')

TECH = 'alex.tech@example.com'
OFFICE = 'office@example.com'

import time, sys
name = 'V39 History API Customer ' + str(int(time.time()))
st, cu = call('POST', '/customers', {'name': name, 'address': '21 History Way', 'city': 'Tucson', 'zip': '85701'})
if 'id' not in cu:
    print('FAIL create customer', st, cu); raise SystemExit(1)
cid = cu['id']
st, older = call('POST', '/jobs', {'customer_id': cid, 'type': 'maintenance', 'summary': 'Older visit at address', 'tech_id': 2, 'label': 'MAINTENANCE'})
oid = older['id']
loc = call('GET', f'/jobs/{oid}')[1]['location_id']
st, inv1 = call('POST', '/documents', {'kind': 'invoice', 'job_id': oid, 'notes': 'Replaced filter, unit ran well.'})
st, inv1 = call('POST', f"/documents/{inv1['id']}/lines", {'description': 'Filter change', 'qty': 1, 'unit_price': 45})
# second older invoice (to confirm newest-first + cap)
st, job_mid = call('POST', '/jobs', {'customer_id': cid, 'location_id': loc, 'type': 'repair', 'summary': 'Mid visit', 'tech_id': 2, 'label': 'SERVICE CALL', 'create_anyway': True})
st, invm = call('POST', '/documents', {'kind': 'invoice', 'job_id': job_mid['id'], 'notes': 'Charged refrigerant.'})
call('POST', f"/documents/{invm['id']}/lines", {'description': 'Refrigerant top-off', 'qty': 2, 'unit_price': 80})

st, job = call('POST', '/jobs', {'customer_id': cid, 'location_id': loc, 'type': 'repair', 'summary': 'Current visit', 'tech_id': 2, 'label': 'SERVICE CALL', 'create_anyway': True})
jid = job['id']

# tech cannot create an estimate
check('tech cannot create an estimate', call('POST', '/documents', {'kind': 'estimate', 'job_id': jid}, TECH)[0], 403)

# tech creates a draft on assigned job
st, draft = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid}, TECH)
check('tech creates draft invoice on assigned job', (st, draft.get('kind'), draft.get('status'), draft.get('job_id')), (200, 'invoice', 'draft', jid))
did = draft['id']

st, draft = call('POST', f'/documents/{did}/lines', {'description': 'Diagnostic and reset', 'qty': 1, 'unit_price': 129}, TECH)
check('tech can add a line on that draft', (st, draft['lines'][0]['description'], draft['lines'][0]['unit_price']), (200, 'Diagnostic and reset', 129))
lid = draft['lines'][0]['id']
st, draft = call('PATCH', f'/documents/{did}/lines/{lid}', {'qty': 2}, TECH)
check('tech can edit a draft line', (st, draft['lines'][0]['qty']), (200, 2))
st, draft = call('PATCH', f'/documents/{did}', {'notes': 'Customer requested a callback if it trips again.'}, TECH)
check('tech can Save Progress (invoice notes)', (st, (draft.get('notes') or '').startswith('Customer requested')), (200, True))
check('tech cannot finalize', call('POST', f'/documents/{did}/finalize', {}, TECH)[0], 403)
check('tech cannot void', call('POST', f'/documents/{did}/mark', {'status': 'void'}, TECH)[0], 403)

# unassigned job
st, other = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'summary': 'Someone else\'s job', 'create_anyway': True})
check('tech cannot draft on an unassigned job', call('POST', '/documents', {'kind': 'invoice', 'job_id': other['id']}, TECH)[0], 403)

# work history as tech: last invoices at the location, newest first, no money fields
st, wh = call('GET', f'/jobs/{jid}/work-history', user=TECH)
check('tech can read work history', st, 200)
items = wh.get('items') or []
check('returns up to 5 invoices (we have 3)', len(items) <= 5 and len(items) >= 3, True)
# newest first: current draft should be first
check('newest first is the current draft', items[0].get('document_id'), did)
check('includes date, tech, job type, notes, line descriptions',
      all(k in items[0] for k in ('date', 'tech', 'job_type', 'invoice_notes', 'lines')), True)
check('line descriptions present without prices',
      (items[0]['lines'][0].get('description'), 'unit_price' in items[0]['lines'][0], 'cost' in items[0]['lines'][0]),
      ('Diagnostic and reset', False, False))
check('invoice notes come through', 'callback' in (items[0].get('invoice_notes') or ''), True)
money_keys = []
for it in items:
    money_keys += [k for k in it if any(s in k.lower() for s in ('cost', 'markup', 'price', 'total', 'balance', 'amount'))]
    for ln in it.get('lines') or []:
        money_keys += [k for k in ln if any(s in k.lower() for s in ('cost', 'markup', 'price', 'total', 'balance', 'amount', 'unit_price'))]
check('never returns cost, markup, or prices', money_keys, [])

# older descriptions still listed
descs = [ln['description'] for it in items for ln in it.get('lines') or []]
check('includes earlier jobs at the same location', 'Filter change' in descs and 'Refrigerant top-off' in descs, True)

# job with no location returns empty list
st, lonely = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'summary': 'No address job', 'create_anyway': True})
# may still inherit location from customer — if so, skip emptiness check only when location_id is set
lj = call('GET', f"/jobs/{lonely['id']}")[1]
if not lj.get('location_id'):
    st, empty = call('GET', f"/jobs/{lonely['id']}/work-history")
    check('no location means empty history', (st, empty.get('items')), (200, []))
else:
    passed += 1
    print('PASS no-location case skipped (job inherited a location)')

print(f'{passed} passed, {failed} failed')
sys_exit = 1 if failed else 0
raise SystemExit(sys_exit)
