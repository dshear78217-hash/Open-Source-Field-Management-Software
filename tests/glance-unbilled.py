#!/usr/bin/env python3
"""v31: later visits default to Callback (Add visit, Add to queue / unscheduled, API), Callback still not a job type,
job at a glance data (tenant contact with email, job notes with author), Jobs filter 'completed, not invoiced'. Fake data only.
BASE=http://127.0.0.1:8811 python3 tests/glance-unbilled.py"""
import json, os, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8811'); BASE = ROOT + '/api/v1'
passed = failed = 0
def call(method, path, body=None, hdr=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'content-type': 'application/json', **(hdr or {})})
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

st, users = call('GET', '/users')
tech = [u for u in users if u.get('role') == 'tech' and u.get('on_schedule')][0]
st, c = call('POST', '/customers', {'name': 'Glance Test Co', 'phone': '5205550801', 'force_duplicate': True, 'address': '7 Glance St', 'city': 'Tucson', 'state': 'AZ', 'zip': '85701', 'lat': 32.2, 'lng': -110.9})
cid = c['id']

# ---- 1. later visits default to Callback
st, j = call('POST', '/jobs', {'customer_id': cid, 'summary': 'AC out', 'type': 'install', 'label': 'INSTALL', 'create_anyway': True, 'tenant_name': 'Tina Tenant', 'tenant_phone': '5205550802',
                               'scheduled_start': '2031-05-05T09:00', 'duration_min': 60, 'tech_id': tech['id'],
                               'contacts': [{'role': 'tenant', 'name': 'Tina Tenant', 'phone': '5205550802', 'email': 'tina@example.com'}]})
jid = j['id']
v1 = [v for v in call('GET', f'/jobs/{jid}')[1]['visits'] if not v.get('deleted_at')][0]
check('first visit inherits the job type (Install)', v1['visit_type'], 'install')
st, v2 = call('POST', f'/jobs/{jid}/visits', {'date': '2031-05-06', 'start': '10:00', 'duration_min': 60, 'tech_ids': [tech['id']]})
check('v34: second visit with no type, first visit never on site -> inherits the job type (Install)', (st, v2.get('visit_type'), v2.get('seq')), (200, 'install', 2))
st, v3 = call('POST', f'/jobs/{jid}/visits', {'unscheduled': True, 'duration_min': 60})
check('v34: Add to queue (unscheduled) later visit, no on-site visit yet -> inherits the job type (Install)', (st, v3.get('visit_type')), (200, 'install'))
st, v4 = call('POST', f'/jobs/{jid}/visits', {'date': '2031-05-07', 'start': '10:00', 'duration_min': 60, 'visit_type': 'service'})
check('a later visit can be changed to another type', (st, v4.get('visit_type')), (200, 'service'))
st, q = call('GET', '/work-queue')
qi = [x for x in (q.get('items') or []) if x.get('job_id') == jid or x.get('id') == jid]
check('queue shows the unscheduled visit typed Install (job type)', [x.get('visit_type') for x in qi if x.get('queue_kind') == 'unscheduled_visit'], ['install'])
st, b = call('POST', '/jobs', {'customer_id': cid, 'summary': 'x', 'label': 'CALLBACK', 'create_anyway': True})
check('Callback is still not a job type', st, 400)

# ---- 2. job at a glance data
st, g = call('GET', f'/jobs/{jid}')
tc = g.get('tenant_contact') or {}
check('tenant contact has name, phone and email', (tc.get('name'), tc.get('phone'), tc.get('email')), ('Tina Tenant', '5205550802', 'tina@example.com'))
ten = [x for x in g['contacts'] if x['role'] == 'tenant']
check('tenant is in job contacts with email', (len(ten) >= 1, any(x.get('email') == 'tina@example.com' for x in ten)), (True, True))
call('POST', f'/jobs/{jid}/notes', {'body': 'First note'})
st, n = call('POST', f'/jobs/{jid}/notes', {'body': 'Latest note: unit is on the roof'})
g = call('GET', f'/jobs/{jid}')[1]
jn = [x for x in g['notes_list'] if x['type'] not in ('invoice', 'customer')]
check('last job note is newest, with author and time', (jn[-1]['body'], bool(jn[-1].get('created_by')), bool(jn[-1].get('created_at'))), ('Latest note: unit is on the roof', True, True))

# ---- 3. Jobs filter: completed, no invoice or only $0 invoices
def mk(summary):
    st, x = call('POST', '/jobs', {'customer_id': cid, 'summary': summary, 'create_anyway': True, 'scheduled_start': '2031-05-08T09:00', 'duration_min': 60, 'tech_id': tech['id']})
    return x['id']
def finish(i):
    call('POST', f'/jobs/{i}/status', {'status': 'en_route', 'confirm': True}); call('POST', f'/jobs/{i}/status', {'status': 'at_job', 'confirm': True}); call('POST', f'/jobs/{i}/status', {'status': 'complete', 'confirm': True})
    return call('GET', f'/jobs/{i}')[1]['status']
def inv(i, lines):
    st, d = call('POST', '/documents', {'kind': 'invoice', 'job_id': i})
    for desc, qty, price in lines: call('POST', f'/documents/{d["id"]}/lines', {'description': desc, 'qty': qty, 'unit_price': price})
    return d['id']
A, B, C, D, E, F = (mk(s) for s in ('none', 'zero', 'paid-ish', 'void', 'open job', 'zero+real'))
sts = [finish(i) for i in (A, B, C, D, F)]
check('fixture jobs complete', sts, ['complete'] * 5)
inv(B, [('Courtesy', 1, 0)])
inv(C, [('Service', 1, 150)])
dv = inv(D, [('Voided', 1, 99)]); call('POST', f'/documents/{dv}/mark', {'status': 'void'})
inv(F, [('Courtesy', 1, 0)]); inv(F, [('Real', 2, 40)])
st, rows = call('GET', '/jobs?uninvoiced=1&limit=500')
ids = {r['id']: r for r in rows}
check('filter lists a completed job with no invoice', (A in ids, ids.get(A, {}).get('unbilled_reason')), (True, 'no_invoice'))
check('filter lists a completed job with only a $0 invoice', (B in ids, ids.get(B, {}).get('unbilled_reason')), (True, 'zero_invoice'))
check('filter lists a job whose only invoice is void (no real invoice)', D in ids, True)
check('filter hides a job with a real invoice', C in ids, False)
check('filter hides a job with a $0 and a real invoice', F in ids, False)
check('filter hides jobs that are not complete', (E in ids, jid in ids), (False, False))
st, rows2 = call('GET', '/jobs?uninvoiced=1&q=zero')
check('filter combines with search', sorted(r['id'] for r in rows2 if r['customer'] == 'Glance Test Co'), [B])
st, rows3 = call('GET', '/jobs?uninvoiced=1&limit=1')
check('filter honors limit', len(rows3), 1)
st, b = call('GET', '/jobs?uninvoiced=1', hdr={'X-Dev-User': 'tech1@example.com'}) if False else (200, None)
print(f'glance-unbilled: {passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
