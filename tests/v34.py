#!/usr/bin/env python3
"""v34: (1) Callback only after a real prior visit with logged on-site time (Return to Service Queue before anyone
was on site -> stays the job's type), (2) office can change a job's type / visit type back to Service call (audited),
(3) Unit# is a separate address field (street line split on save, geocode uses street only).
Fake data only. BASE=http://127.0.0.1:8824 python3 tests/v34.py"""
import json, os, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8824'); BASE = ROOT + '/api/v1'
passed = failed = 0

def call(method, path, body=None, headers=None):
    hdr = {'content-type': 'application/json'}
    if headers: hdr.update(headers)
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers=hdr)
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

def job(jid): return call('GET', f'/jobs/{jid}')[1]
def act(j): return [v for v in (j.get('visits') or []) if not v.get('deleted_at')]
def types(j): return [v.get('visit_type') for v in act(j)]

st, users = call('GET', '/users')
techs = [u for u in users if u.get('role') == 'tech' and u.get('on_schedule')] or users
tech = techs[0]
TECH = {'X-Dev-User': tech['email']}
n = [0]
def customer(addr='1 V34 St', **kw):
    n[0] += 1
    st, c = call('POST', '/customers', {'name': f'V34 Customer {n[0]}', 'address': addr, 'city': 'Tucson', 'force_duplicate': True, **kw})
    assert st == 200, (st, c)
    return c
def make_job(cid, label='SERVICE CALL', typ='repair'):
    n[0] += 1
    st, j = call('POST', '/jobs', {'customer_id': cid, 'type': typ, 'label': label, 'summary': f'v34 job {n[0]}',
                                   'scheduled_start': '2033-04-10T09:00', 'scheduled_end': '2033-04-10T10:30', 'tech_id': tech['id'], 'create_anyway': True})
    assert st == 200, (st, j)
    return j['id']
def ret(jid): return call('PATCH', f'/jobs/{jid}', {'scheduled_start': None, 'confirm_unschedule': True})
def place(jid, day='2033-04-11'): return call('POST', f'/jobs/{jid}/place', {'date': day, 'start': '10:00', 'tech_id': tech['id']})

c = customer()
cid = c['id']

print('--- 1) Callback rule')
a = make_job(cid)
check('return to queue (no time logged)', ret(a)[0], 200)
check('re-place from queue', place(a)[0], 200)
check('returned before anyone was on site -> new visit is Service call, job label unchanged', (types(job(a)), job(a)['label']), (['service'], 'SERVICE CALL'))
st, q = call('GET', '/work-queue')

b = make_job(cid)
for s in ('en_route', 'at_job'): call('POST', f'/jobs/{b}/status', {'status': s, 'confirm': True})
ret(b); place(b)
check('on site (At Job) then returned -> new visit is Callback', types(job(b)), ['callback'])

d = make_job(cid)
call('POST', f'/jobs/{d}/status', {'status': 'en_route', 'confirm': True})
ret(d); place(d)
check('En Route only (driving, not on site) then returned -> Service call', types(job(d)), ['service'])

e = make_job(cid)
call('POST', f'/jobs/{e}/status', {'status': 'complete', 'confirm': True})
ret(e); place(e)
check('Complete then returned -> new visit is Callback', types(job(e)), ['callback'])

f = make_job(cid, 'INSTALL', 'install')
st, v = call('POST', f'/jobs/{f}/visits', {'date': '2033-04-12', 'start': '09:00'})
check('Add visit while first visit never on site -> inherits Install', (st, v.get('visit_type')), (200, 'install'))
st, v = call('POST', f'/jobs/{f}/visits', {'unscheduled': True})
check('Add to queue while first visit never on site -> inherits Install', (st, v.get('visit_type')), (200, 'install'))

g = make_job(cid)
for s in ('en_route', 'at_job', 'complete'): call('POST', f'/jobs/{g}/status', {'status': s, 'confirm': True})
st, v = call('POST', f'/jobs/{g}/visits', {'date': '2033-04-13', 'start': '09:00'})
check('Add visit after a completed (on-site) visit -> Callback', (st, v.get('visit_type')), (200, 'callback'))
st, v = call('POST', f'/jobs/{g}/visits', {'date': '2033-04-14', 'start': '09:00', 'visit_type': 'Follow-up / recheck'})
check('explicit visit type still wins', (st, v.get('visit_type')), (200, 'followup'))

print('--- 2) Manual type switch (office) with audit')
h = make_job(cid)
for s in ('en_route', 'at_job'): call('POST', f'/jobs/{h}/status', {'status': s, 'confirm': True})
ret(h); place(h)
jh = job(h); vid = act(jh)[0]['id']
check('setup: visit shows Callback after on-site return', types(jh), ['callback'])
st, r = call('PATCH', f'/jobs/{h}/visits/{vid}', {'visit_type': 'Service call'})
check('office switches the visit type back to Service call', (st, r.get('visit_type')), (200, 'service'))
st, r = call('PATCH', f'/jobs/{h}', {'label': 'SERVICE CALL'})
check('office sets the job type to Service call', (st, r.get('label')), (200, 'SERVICE CALL'))
st, r = call('PATCH', f'/jobs/{h}', {'label': 'INSTALL'})
check('office changes job type to Install', (st, r.get('label')), (200, 'INSTALL'))
hist = job(h).get('history', {}).get('rows', [])
check('job type change is in the audit history', any(x['action'] == 'job.update' and any(ch.get('field') == 'label' for ch in (x.get('detail') or {}).get('changes', [])) for x in hist), True)
check('visit type change is in the audit history', any(x['action'] == 'visit.update' for x in hist), True)
st, r = call('PATCH', f'/jobs/{h}', {'label': 'MAINTENANCE'}, headers=TECH)
check('tech cannot change the job type (403)', st, 403)

print('--- 3) Unit# field')
cu = customer('200 N Sample Ave, Unit 2202')
check('customer create: unit in street moved to Unit#', [(l['address'], l.get('unit')) for l in cu['locations']], [('200 N Sample Ave', 'Unit 2202')])
cu2 = customer('10 Clean St', unit='Apt 3')
check('customer create: explicit Unit# stored', [(l['address'], l.get('unit')) for l in cu2['locations']], [('10 Clean St', 'Apt 3')])
lid = cu2['locations'][0]['id']
st, l = call('PATCH', f'/locations/{lid}', {'address': '10 Clean St, Ste 9'})
check('location edit: unit in street moved to Unit#', (st, l.get('address'), l.get('unit')), (200, '10 Clean St', 'Ste 9'))
st, l = call('PATCH', f'/locations/{lid}', {'unit': 'Unit#: B2'})
check('location edit: Unit# only, label prefix cleaned', (st, l.get('address'), l.get('unit')), (200, '10 Clean St', 'B2'))
st, l = call('PATCH', f'/locations/{lid}', {'unit': ''})
check('location edit: Unit# can be cleared', (st, l.get('unit')), (200, None))
st, l = call('POST', f"/customers/{cu2['id']}/locations", {'address': '77 Oak Ave Bldg C'})
check('add location: Bldg split out', (st, l.get('address'), l.get('unit')), (200, '77 Oak Ave', 'Bldg C'))
st, l = call('POST', f"/customers/{cu2['id']}/locations", {'address': '55 Space Center Dr'})
check('street named "Space Center Dr" not split', (st, l.get('address'), l.get('unit')), (200, '55 Space Center Dr', None))
st, p = call('PATCH', f"/customers/{cu2['id']}", {'billing_address': '400 E. Fictional Ste 516'})
check('billing address: suite split into billing Unit#', (st, p.get('billing_address'), p.get('billing_unit')), (200, '400 E. Fictional', 'Ste 516'))
ju = make_job(cu['id'])
jj = job(ju)
check('job page data carries unit', (jj.get('address'), jj.get('unit')), ('200 N Sample Ave', 'Unit 2202'))
st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': ju})
if st == 200:
    st, dd = call('GET', f"/documents/{doc['id']}")
    check('invoice data carries unit', (dd.get('address'), dd.get('unit')), ('200 N Sample Ave', 'Unit 2202'))
else:
    check('invoice created', st, 200)
st, rows = call('GET', '/customers?q=Sample')
row = [x for x in rows if x['id'] == cu['id']]
check('customer list carries unit', [(x.get('unit')) for x in row], ['Unit 2202'])

print(f'\n{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
