#!/usr/bin/env python3
"""v39: fill-invoice reminders are only for techs assigned to the job; a draft with lines is done.
BASE=http://127.0.0.1:8859 python3 tests/v39-invoice-prompt.py"""
import json, os, time, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8859').rstrip('/')
if ROOT.endswith('/api/v1'): ROOT = ROOT[:-7]
BASE = ROOT + '/api/v1'
ALEX, CASEY, OFFICE = 'alex.tech@example.com', 'casey.tech@example.com', 'office@example.com'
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

def ids(user):
    st, r = call('GET', '/invoice-prompts', user=user)
    return st, [x['id'] for x in (r.get('items') or [])]

name = 'V39 Prompt Customer ' + str(int(time.time()))
st, cu = call('POST', '/customers', {'name': name, 'address': '8 Prompt Rd', 'city': 'Tucson', 'zip': '85701'})
assert 'id' in cu, (st, cu)
cid = cu['id']
st, job = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'summary': 'Prompt test job', 'tech_id': 2, 'label': 'SERVICE CALL',
    'scheduled_start': '2026-12-03T14:00', 'scheduled_end': '2026-12-03T15:00'})
assert 'id' in job, (st, job)
jid = job['id']
st, r = call('POST', f'/jobs/{jid}/status', {'status': 'en_route', 'confirm': True}, ALEX)
if st not in (200, 201):
    st, r = call('POST', f'/jobs/{jid}/status', {'status': 'en_route', 'confirm': True}, OFFICE)
st, r = call('POST', f'/jobs/{jid}/status', {'status': 'at_job', 'confirm': True}, ALEX)
if st >= 400:
    call('POST', f'/jobs/{jid}/status', {'status': 'at_job', 'confirm': True}, OFFICE)
st, r = call('POST', f'/jobs/{jid}/status', {'status': 'complete', 'confirm': True}, ALEX)
if st >= 400:
    st, r = call('POST', f'/jobs/{jid}/status', {'status': 'complete', 'confirm': True}, OFFICE)
check('job can be marked complete', st, 200)

st, j = call('GET', f'/jobs/{jid}', user=ALEX)
check('invoice_prompt set on complete', bool(j.get('invoice_prompt')), True)

st, alex = ids(ALEX)
st, casey = ids(CASEY)
st, office = ids(OFFICE)
check('assigned tech sees the reminder', jid in alex, True)
check('a different tech does not see it', jid in casey, False)
check('office list includes it (schedule alerts), but the sticky banner is tech-only in the UI', jid in office, True)

st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid}, ALEX)
check('tech can still open a draft', st, 200)
st, alex = ids(ALEX)
check('empty draft does not clear the reminder', jid in alex, True)
st, doc = call('POST', f"/documents/{doc['id']}/lines", {'description': 'Diagnostic', 'qty': 1, 'unit_price': 99}, ALEX)
check('adding a line succeeds', st, 200)
st, alex = ids(ALEX)
st, office = ids(OFFICE)
check('reminder gone for the tech after a draft has lines', jid in alex, False)
check('reminder gone for office after a draft has lines', jid in office, False)

print(f'{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
