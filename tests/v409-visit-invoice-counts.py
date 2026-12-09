#!/usr/bin/env python3
"""v40.9: per-job visit_count and invoice_count are live totals (non-deleted visits, non-void invoices).
BASE=http://127.0.0.1:8869 python3 tests/v409-visit-invoice-counts.py"""
import json, os, time, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8869').rstrip('/')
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
    'name': 'V409 Counts Demo ' + stamp,
    'phone': '520-555-0190',
    'address': '101 Fake Canyon Rd',
    'city': 'Tucson', 'state': 'AZ', 'zip': '85701',
    'force_duplicate': True,
})
assert 'id' in cu, (st, cu)
cid = cu['id']

# Unscheduled jobs have no visit until one is added (ensureLegacyVisits only fills scheduled jobs).
# Job A: one visit, no invoices
st, ja = call('POST', '/jobs', {'customer_id': cid, 'summary': 'No-cool diagnostic', 'type': 'repair', 'create_anyway': True})
assert 'id' in ja, (st, ja)
aid = ja['id']
st, va = call('POST', f'/jobs/{aid}/visits', {'date': '2026-12-07', 'start': '09:00', 'duration_min': 60})
assert st == 200, (st, va)

# Job B: three visits, two live invoices + one void (ignored) + one estimate (ignored)
st, jb = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Heat pump follow-up', 'type': 'repair', 'create_anyway': True})
assert 'id' in jb, (st, jb)
bid = jb['id']
st, v1 = call('POST', f'/jobs/{bid}/visits', {'date': '2026-12-07', 'start': '11:00', 'duration_min': 90})
assert st == 200 and v1.get('id'), (st, v1)
# v1 may be the visit object or a job with visits — normalize
if 'visits' in v1 and 'seq' not in v1:
    v1 = next((v for v in v1.get('visits') or [] if not v.get('deleted_at')), v1)
for day, start in (('2026-12-08', '09:00'), ('2026-12-10', '13:00')):
    st, v = call('POST', f'/jobs/{bid}/visits', {'date': day, 'start': start, 'duration_min': 90})
    check(f'add visit {day}', st, 200)
    if st != 200: print('  body', v)

st, inv1 = call('POST', '/documents', {'kind': 'invoice', 'job_id': bid, 'visit_id': v1['id']})
check('visit-linked invoice created', st, 200)
st, inv2 = call('POST', '/documents', {'kind': 'invoice', 'job_id': bid})
check('job-level invoice created', st, 200)
st, voided = call('POST', '/documents', {'kind': 'invoice', 'job_id': bid})
check('void-candidate invoice created', st, 200)
if voided.get('id'):
    st, mk = call('POST', f"/documents/{voided['id']}/mark", {'status': 'void'})
    check('void invoice ignored in count', st, 200)
st, est = call('POST', '/documents', {'kind': 'estimate', 'job_id': bid})
check('estimate does not count as invoice', st, 200)

def counts_of(jobs, jid):
    j = next((x for x in jobs if x.get('id') == jid), None)
    return None if not j else (j.get('visit_count'), j.get('invoice_count'))

st, cust = call('GET', f'/customers/{cid}')
check('GET customer 200', st, 200)
check('job A on customer: 1 visit, 0 invoices', counts_of(cust.get('jobs') or [], aid), (1, 0))
check('job B on customer: 3 visits, 2 invoices', counts_of(cust.get('jobs') or [], bid), (3, 2))

st, prof = call('GET', f'/customers/{cid}/profile')
check('GET profile 200', st, 200)
check('job A on profile open_requests: 1 visit, 0 invoices', counts_of(prof.get('open_requests') or [], aid), (1, 0))
check('job B on profile open_requests: 3 visits, 2 invoices', counts_of(prof.get('open_requests') or [], bid), (3, 2))

st, ja2 = call('GET', f'/jobs/{aid}')
check('GET job A visit_count', (st, ja2.get('visit_count'), ja2.get('invoice_count')), (200, 1, 0))
st, jb2 = call('GET', f'/jobs/{bid}')
check('GET job B visit_count/invoice_count', (st, jb2.get('visit_count'), jb2.get('invoice_count')), (200, 3, 2))
check('visit_rollup.invoice_count', jb2.get('visit_rollup', {}).get('invoice_count'), 2)
# per-visit invoice ids on the first visit
v1b = next((v for v in jb2.get('visits') or [] if v.get('id') == v1['id']), None)
check('visit 1 has its invoice listed', bool(v1b and inv1.get('id') in (v1b.get('invoices') or [])), True)

# soft-delete one extra visit — count drops to 2
extra = [v for v in jb2.get('visits') or [] if not v.get('deleted_at') and v.get('id') != v1['id']]
assert extra, 'expected extra visits to delete'
st, _ = call('DELETE', f"/jobs/{bid}/visits/{extra[0]['id']}")
check('soft-delete visit', st, 200)
st, jb3 = call('GET', f'/jobs/{bid}')
check('after soft-delete: 2 visits, 2 invoices', (jb3.get('visit_count'), jb3.get('invoice_count')), (2, 2))
st, cust2 = call('GET', f'/customers/{cid}')
check('customer list follows soft-delete', counts_of(cust2.get('jobs') or [], bid), (2, 2))

print(f'\n{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
