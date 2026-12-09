#!/usr/bin/env python3
"""v40.1.3: location.label is the property name on schedule jobs; fallback is customer name.
Fake data only. BASE=http://127.0.0.1:8873 python3 tests/v40-1-3-schedule-cards.py"""
import json, os, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8873'); BASE = ROOT + '/api/v1'
passed = failed = 0
DATE = '2026-12-08'

def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or 'none')
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw)
        except Exception: return e.code, {'raw': raw[:400].decode(errors='replace')}

def check(name, got, want):
    global passed, failed
    ok = got == want
    print('PASS' if ok else 'FAIL', name, '' if ok else f'(got {got!r} want {want!r})')
    passed += ok; failed += (not ok)

st, techs = call('GET', '/techs')
check('list techs', st, 200)
tech_id = next((t['id'] for t in (techs or []) if t.get('on_schedule')), (techs[0]['id'] if techs else None))
check('has a tech', bool(tech_id), True)

st, pm = call('POST', '/customers', {
    'name': 'Summit Residential', 'customer_type': 'property_manager',
    'address': '100 N Office St', 'city': 'Tucson', 'zip': '85701',
    'phone': '5205550199', 'force_duplicate': True,
})
check('create PM customer', st in (200, 201), True)
cid = pm['id']
st, loc = call('POST', f'/customers/{cid}/locations', {
    'address': '8500 E Demo Ridge Dr', 'city': 'Tucson', 'zip': '85750', 'label': 'Demo Ridge',
})
check('add named service location', (st in (200, 201), loc.get('label')), (True, 'Demo Ridge'))
lid = loc['id']

st, job = call('POST', '/jobs', {
    'customer_id': cid, 'location_id': lid, 'type': 'repair', 'label': 'SERVICE CALL',
    'summary': 'AC at Demo Ridge', 'create_anyway': True,
    'scheduled_start': f'{DATE}T09:00', 'scheduled_end': f'{DATE}T10:30',
    'tech_id': tech_id,
})
check('create named-location job', st in (200, 201), True)
check('job payload has location_label', job.get('location_label'), 'Demo Ridge')
check('job customer is the PM', job.get('customer'), 'Summit Residential')

st, bare = call('POST', '/customers', {
    'name': 'Jane Homeowner', 'customer_type': 'residential',
    'address': '12 W Oak St', 'city': 'Tucson', 'zip': '85705',
    'phone': '5205550188', 'force_duplicate': True,
})
check('create residential customer', st in (200, 201), True)
bid = bare['id']
main = (bare.get('locations') or [None])[0] or {}
st, job2 = call('POST', '/jobs', {
    'customer_id': bid, 'use_main': True, 'type': 'repair', 'label': 'SERVICE CALL',
    'summary': 'No property name on this house', 'create_anyway': True,
    'scheduled_start': f'{DATE}T11:00', 'scheduled_end': f'{DATE}T12:00',
    'tech_id': tech_id,
})
check('create unnamed-location job', st in (200, 201), True)
lab2 = (job2.get('location_label') or '').strip()
addr2 = (job2.get('address') or '').strip()
# "Main" is the default main-location placeholder, not a property name — the UI falls back to the customer
generic = lab2.lower() in ('', 'main', 'main / billing', 'main/billing', 'service location', 'service') or lab2.lower() == addr2.lower()
check('unnamed job location_label is empty or a generic placeholder (UI falls back)', generic, True)
check('unnamed job customer is Jane', job2.get('customer'), 'Jane Homeowner')

st, sched = call('GET', f'/schedule?date={DATE}')
check('schedule loads', st, 200)
jobs = []
for t in (sched.get('techs') or []):
    jobs.extend(t.get('jobs') or [])
jobs.extend(sched.get('unassigned') or [])
named = next((j for j in jobs if j.get('id') == job.get('id')), None)
unnamed = next((j for j in jobs if j.get('id') == job2.get('id')), None)
check('named job is on the schedule', named is not None, True)
check('schedule named job location_label', (named or {}).get('location_label'), 'Demo Ridge')
check('unnamed job is on the schedule', unnamed is not None, True)
check('schedule unnamed job customer', (unnamed or {}).get('customer'), 'Jane Homeowner')

st, saved = call('PATCH', f'/locations/{lid}', {'label': 'Demo Ridge Apartments'})
check('patch property name', (st in (200, 201), saved.get('label')), (True, 'Demo Ridge Apartments'))
st, sched2 = call('GET', f'/schedule?date={DATE}')
jobs2 = []
for t in (sched2.get('techs') or []):
    jobs2.extend(t.get('jobs') or [])
jobs2.extend(sched2.get('unassigned') or [])
named2 = next((j for j in jobs2 if j.get('id') == job.get('id')), None)
check('schedule reflects saved property name', (named2 or {}).get('location_label'), 'Demo Ridge Apartments')

# restore for screenshots
call('PATCH', f'/locations/{lid}', {'label': 'Demo Ridge'})

print(f'{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
