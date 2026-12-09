#!/usr/bin/env python3
"""Job duration_min: import H:MM, start+duration implies end, schedule uses stored duration, 90 only as fallback.
Fake data only. BASE=http://127.0.0.1:8811 python3 tests/duration.py"""
import json, os, urllib.request, urllib.error
from urllib.parse import quote
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8811'); BASE = ROOT + '/api/v1'
passed = failed = 0
def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or 'null')
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw)
        except Exception: return e.code, {'raw': raw[:300].decode(errors='replace')}
def check(name, got, want):
    global passed, failed
    ok = got == want
    print('PASS' if ok else 'FAIL', name, '' if ok else f'(got {got!r} want {want!r})')
    passed += ok; failed += (not ok)

# staff + customer for imports
st, users = call('GET', '/users')
tech = next((u for u in users if u.get('role') == 'tech' and u.get('on_schedule')), users[0])
st, cust = call('POST', '/customers', {'name': 'Duration Test LLC', 'phone': '5205550299', 'force_duplicate': True,
                                      'address': '9 Duration St', 'city': 'Tucson', 'state': 'AZ', 'zip': '85701', 'lat': 32.22, 'lng': -110.97})
check('customer created', st in (200, 201) and bool(cust.get('id')), True)
cid = cust['id']

# 1) POST job with duration H:MM via duration field is rejected at REST (schema int) — use duration_min
st, j = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Duration start+min no end', 'type': 'repair',
                               'scheduled_start': '2026-12-20T09:00', 'duration_min': 90, 'tech_id': tech['id'], 'create_anyway': True})
check('create start+duration_min sets end to 10:30', (st in (200, 201), j.get('scheduled_end'), j.get('duration_min'), j.get('duration')), (True, '2026-12-20T10:30', 90, 90))

st, j4 = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Duration 240', 'type': 'install',
                                'scheduled_start': '2026-12-20T09:30', 'duration_minutes': 240, 'tech_id': tech['id'], 'create_anyway': True})
# duration_minutes may only be honored in update/import if POST schema doesn't pass unknown fields through.
# createJob uses durationFromArgs which reads a.duration_minutes from the raw body if the router forwards it.
check('create duration_minutes 240 sets 9:30–13:30', (j4.get('scheduled_end'), j4.get('duration_min'), j4.get('duration')), ('2026-12-20T13:30', 240, 240))

# 2) import WEX H:MM and start without end
st, r = call('POST', '/import/wex', {
    'customers': [{'wex_id': 'DUR-C-1', 'name': 'Duration Import Customer', 'phone': '5205550298',
                   'locations': [{'wex_id': 'DUR-L-1', 'address': '10 Duration Ave', 'city': 'Tucson', 'zip': '85701'}]}],
    'jobs': [
        {'wex_id': 'DUR-J-HMM', 'customer_wex_id': 'DUR-C-1', 'location_wex_id': 'DUR-L-1', 'type': 'repair', 'summary': 'H:MM import',
         'scheduled_start': '2026-12-21T09:00', 'duration': '1:30'},
        {'wex_id': 'DUR-J-4H', 'customer_wex_id': 'DUR-C-1', 'location_wex_id': 'DUR-L-1', 'type': 'install', 'summary': '4:00 import',
         'scheduled_start': '2026-12-21T09:30', 'duration': '4:00'},
        {'wex_id': 'DUR-J-Q', 'customer_wex_id': 'DUR-C-1', 'location_wex_id': 'DUR-L-1', 'type': 'repair', 'summary': 'Queue only',
         'duration': '4:00'},
    ]})
check('import H:MM no errors', st in (200, 201) and not r.get('errors'), True)
if r.get('errors'): print('  errors', r['errors'])

def job_of(q):
    st, d = call('GET', '/jobs?q=' + quote(q))
    rows = d if isinstance(d, list) else (d or {}).get('items') or []
    return rows[0] if rows else {}

a = job_of('DUR-J-HMM') or job_of('H:MM import')
b = job_of('DUR-J-4H') or job_of('4:00 import')
c = job_of('DUR-J-Q') or job_of('Queue only')
# fetch full job if list is thin
if a.get('id'): a = call('GET', f"/jobs/{a['id']}")[1]
if b.get('id'): b = call('GET', f"/jobs/{b['id']}")[1]
if c.get('id'): c = call('GET', f"/jobs/{c['id']}")[1]
check('import 1:30 stores 90 and end 10:30', (a.get('duration_min'), a.get('duration'), a.get('scheduled_end')), (90, 90, '2026-12-21T10:30'))
check('import 4:00 stores 240 and end 13:30', (b.get('duration_min'), b.get('duration'), b.get('scheduled_end')), (240, 240, '2026-12-21T13:30'))
check('unscheduled import keeps 4:00 and no window', (c.get('duration_min'), c.get('duration'), c.get('scheduled_start')), (240, 240, None))

# 3) add/merge does not blank duration
st, r2 = call('POST', '/import/wex', {'jobs': [{'wex_id': 'DUR-J-Q', 'summary': 'Queue only'}]})
check('re-import without duration has no errors', st in (200, 201) and not r2.get('errors'), True)
c2 = call('GET', f"/jobs/{c['id']}")[1]
check('re-import does not blank duration_min', c2.get('duration_min'), 240)

# 4) invalid duration is 400 all-or-nothing
st, bad = call('POST', '/import/wex', {'jobs': [{'wex_id': 'DUR-J-BAD', 'customer_wex_id': 'DUR-C-1', 'summary': 'Bad dur', 'duration': 'nope'}]})
check('invalid H:MM is 4xx and applied false', st >= 400 and bad.get('applied') is False, True)

# 5) GET returns duration fields
check('GET has duration_min and duration', 'duration_min' in a and 'duration' in a, True)

# 6) schedule from queue uses stored 240, not 90
# need a tech
st, scheduled = call('POST', f"/jobs/{c['id']}/schedule", {'tech_id': tech['id'], 'date': '2026-12-22', 'start': '09:00'})
check('schedule queue job uses stored 4h end 13:00', (st in (200, 201), scheduled.get('scheduled_end'), scheduled.get('duration_min')), (True, '2026-12-22T13:00', 240))

# 7) PATCH duration on a scheduled job updates end
st, patched = call('PATCH', f"/jobs/{a['id']}", {'duration_min': 120})
check('PATCH duration_min 120 updates end to 11:00', (st in (200, 201), patched.get('duration_min'), patched.get('scheduled_end')), (True, 120, '2026-12-21T11:00'))

# 8) window-sized duration when duration_min is null (J-10014/J-10015 shape)
st, w = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Window only 9:30-13:30', 'type': 'install',
                               'scheduled_start': '2026-12-23T09:30', 'scheduled_end': '2026-12-23T13:30',
                               'tech_id': tech['id'], 'create_anyway': True})
check('window-only job effective duration is 240', (w.get('duration_min'), w.get('duration'), w.get('scheduled_end')), (None, 240, '2026-12-23T13:30'))
st, w2 = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Window only 9:00-10:30', 'type': 'maintenance',
                                'scheduled_start': '2026-12-23T09:00', 'scheduled_end': '2026-12-23T10:30',
                                'tech_id': tech['id'], 'create_anyway': True})
check('window-only 90-minute job effective duration is 90', (w2.get('duration_min'), w2.get('duration')), (None, 90))

print(f'duration {passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
