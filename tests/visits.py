#!/usr/bin/env python3
"""Multi-visit jobs: visit #1 from the job window, add/edit/remove visits, per-visit status never completes the job,
roll-up, per-visit invoices, schedule blocks per visit, import visits[] upsert + re-import merge + legacy + atomic batch.
Fake data only. BASE=http://127.0.0.1:8811 python3 tests/visits.py"""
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
def job(jid): return call('GET', f'/jobs/{jid}')[1]
def act(j): return [v for v in j['visits'] if not v.get('deleted_at')]

st, users = call('GET', '/users')
techs = [u for u in users if u.get('role') == 'tech' and u.get('on_schedule')] or users
tech, tech2 = techs[0], (techs[1] if len(techs) > 1 else techs[0])
st, cust = call('POST', '/customers', {'name': 'Visit Test LLC', 'phone': '5205550377', 'force_duplicate': True,
                                      'address': '7 Visit St', 'city': 'Tucson', 'state': 'AZ', 'zip': '85701', 'lat': 32.22, 'lng': -110.97})
cid = cust['id']

# 1) a scheduled job is visit #1
st, j = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Multi visit job', 'type': 'install', 'scheduled_start': '2026-12-22T09:30',
                               'scheduled_end': '2026-12-22T11:00', 'tech_id': tech['id'], 'create_anyway': True})
jid = j['id']
v1 = j['visits'][0] if j.get('visits') else {}
check('new scheduled job has visit #1 with its window', (j.get('visit_count'), v1.get('seq'), v1.get('date'), v1.get('start'), v1.get('end'), v1.get('status')),
      (1, 1, '2026-12-22', '09:30', '11:00', 'idle'))
check('visit #1 carries the tech', tech['id'] in v1.get('tech_ids', []), True)
check('roll-up fields present', (j.get('total_actual_min'), j.get('in_progress_min')), (0, 0))

# 2) add a second visit (duration H:MM)
st, v2 = call('POST', f'/jobs/{jid}/visits', {'date': '2026-12-23', 'start': '13:00', 'duration': '2:00', 'tech_ids': [tech2['id']], 'notes': 'Finish install'})
check('add visit #2 (2:00 -> 13:00–15:00)', (st, v2.get('seq'), v2.get('end'), v2.get('duration'), v2.get('tech_ids')), (200, 2, '15:00', 120, [tech2['id']]))
st, dup = call('POST', f'/jobs/{jid}/visits', {'date': '2026-12-23', 'start': '13:00'})
check('same date+start twice is a 409', st, 409)
st, bad = call('POST', f'/jobs/{jid}/visits', {'date': '2026-12-23', 'start': '25:00'})
check('bad start is a 400', st, 400)
j = job(jid)
check('job lists 2 visits, job window = earliest visit', (j['visit_count'], j['scheduled_start']), (2, '2026-12-22T09:30'))

# 3) schedule: one block per visit per day
st, s1 = call('GET', '/schedule?date=2026-12-22'); st, s2 = call('GET', '/schedule?date=2026-12-23')
def blocks(s): return [b for t in s['techs'] for b in t['jobs'] if b['id'] == jid] + [b for b in s['unassigned'] if b['id'] == jid]
b1, b2 = blocks(s1), blocks(s2)
check('Dec 22 shows visit #1 block', [(b['visit_seq'], b['scheduled_start'], b['scheduled_end']) for b in b1], [(1, '2026-12-22T09:30', '2026-12-22T11:00')])
check('Dec 23 shows visit #2 block under its tech', [(b['visit_seq'], b['scheduled_start'], b['tech_id']) for b in b2], [(2, '2026-12-23T13:00', tech2['id'])])
st, lst = call('GET', '/jobs?date=2026-12-23')
check('GET /jobs?date= finds the job by its visit day', any(x['id'] == jid for x in lst), True)

# 4) per-visit status never completes the job or prompts an invoice
docs_before = len(j['documents'])
st, r = call('POST', f'/jobs/{jid}/visits/{v2["id"]}/status', {'status': 'En Route'})
check('visit #2 En Route', (st, r.get('status'), bool(r.get('en_route_at')), bool(r.get('actual_start'))), (200, 'en_route', True, True))
j = job(jid)
check('job status unchanged while a visit is En Route', j['status'], 'idle')
check('in_progress_min counts the running visit', isinstance(j['in_progress_min'], int) and j['in_progress_min'] >= 0, True)
st, r = call('POST', f'/jobs/{jid}/visits/{v2["id"]}/status', {'status': 'complete'})
j = job(jid)
check('visit #2 Complete, job still idle, no invoice_prompt, no invoice created',
      (r.get('status'), j['status'], bool(j.get('invoice_prompt')), len(j['documents'])), ('complete', 'idle', False, docs_before))
check('total_actual_min = finished visits only', j['total_actual_min'], r.get('actual_min'))
check('in_progress_min back to 0', j['in_progress_min'], 0)
st, r = call('POST', f'/jobs/{jid}/visits/{v2["id"]}/status', {'status': 'bogus'})
check('bad visit status is a 400', st, 400)

# 5) edit keeps the length when only start moves
st, v1e = call('PATCH', f'/jobs/{jid}/visits/{v1["id"]}', {'start': '10:00'})
check('edit visit #1 start keeps 90 min', (st, v1e.get('start'), v1e.get('end')), (200, '10:00', '11:30'))
check('job window follows the earliest visit', job(jid)['scheduled_start'], '2026-12-22T10:00')

# 6) per-visit invoice + roll-up totals
st, inv = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'visit_id': v2['id'], 'lines': [{'description': 'Visit 2 labor', 'qty': 1, 'unit_price': 150, 'taxable': False}]})
check('invoice for visit #2', (st, inv.get('visit_id')), (200, v2['id']))
st, jinv = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'lines': [{'description': 'Job level', 'qty': 1, 'unit_price': 100, 'taxable': False}]})
j = job(jid)
vv2 = next(v for v in j['visits'] if v['id'] == v2['id'])
check('job-level invoice stays job-level', next(d for d in j['documents'] if d['id'] == jinv['id'])['visit_id'], None)
check('visit #2 charges + roll-up', (vv2['charges_total'], j['visit_rollup']['visit_charges'], j['visit_rollup']['job_level_charges'], j['visit_rollup']['charges_total']), (150, 150, 100, 250))
st, other = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Other job', 'type': 'repair', 'scheduled_start': '2026-12-24T09:00', 'tech_id': tech['id'], 'create_anyway': True})
st, x = call('POST', '/documents', {'kind': 'invoice', 'job_id': other['id'], 'visit_id': v2['id']})
check('visit_id from another job is refused', st, 404)

# 7) soft remove
st, r = call('DELETE', f'/jobs/{jid}/visits/{v2["id"]}')
j = job(jid)
check('soft remove: kept with deleted_at, not counted', (st, bool(r.get('deleted_at')), j['visit_count'], len(j['visits'])), (200, True, 1, 2))
st, s2 = call('GET', '/schedule?date=2026-12-23')
check('removed visit leaves the board', blocks(s2), [])

# 8) single-visit job: job status mirrors onto its visit (existing semantics unchanged)
sid = other['id']
st, r = call('POST', f'/jobs/{sid}/status', {'status': 'en_route', 'confirm': True})
o = job(sid)
check('single-visit job: job En Route mirrors to visit #1', (o['status'], act(o)[0]['status']), ('en_route', 'en_route'))
call('POST', f'/jobs/{sid}/status', {'status': 'complete', 'confirm': True})
o = job(sid)
check('single-visit job complete: visit complete, roll-up counts it', (o['status'], act(o)[0]['status'], o['total_actual_min'] >= 0), ('complete', 'complete', True))

# 9) import visits[] + re-import merge
C = {'wex_id': 'VIS-C-1', 'name': 'Visit Import Customer', 'phone': '5205550376', 'locations': [{'wex_id': 'VIS-L-1', 'address': '11 Visit Ave', 'city': 'Tucson', 'zip': '85701'}]}
def imp(jobs, **kw): return call('POST', '/import/wex', {'customers': [C], 'jobs': jobs, **kw})
base = {'wex_id': 'VIS-J-1', 'customer_wex_id': 'VIS-C-1', 'location_wex_id': 'VIS-L-1', 'type': 'install', 'summary': 'Visits import',
        'scheduled_start': '2026-12-28T08:00', 'scheduled_end': '2026-12-28T12:00'}
st, r = imp([{**base, 'visits': [
    {'visit_key': 'K1', 'date': '2026-12-28', 'start': '8:00', 'end': '12:00', 'tech_names': [tech['name']]},
    {'visit_key': 'K2', 'date': '2026-12-29', 'start': '9:30 AM', 'duration': '1:30', 'status': 'En Route', 'en_route_at': '2026-12-29T09:18', 'techs': [{'name': tech2['name']}]}]}], dry_run=True)
check('dry run counts 2 visits to create', (st, r.get('counts', {}).get('visits', {}).get('created')), (200, 2))
st, r = imp([{**base, 'visits': [
    {'visit_key': 'K1', 'date': '2026-12-28', 'start': '8:00', 'end': '12:00', 'tech_names': [tech['name']]},
    {'visit_key': 'K2', 'date': '2026-12-29', 'start': '9:30 AM', 'duration': '1:30', 'status': 'En Route', 'en_route_at': '2026-12-29T09:18', 'techs': [{'name': tech2['name']}]}]}])
check('import job with 2 visits', (st, r.get('errors'), r.get('counts', {}).get('visits', {}).get('created')), (200, [], 2))
ij = call('GET', '/jobs?q=' + quote('Visits import'))[1][0]
ij = job(ij['id'])
k = {v['visit_key']: v for v in act(ij)}
check('K1 + K2 stored (no extra legacy visit)', sorted(k), ['K1', 'K2'])
check('K2 window from 9:30 AM + 1:30, En Route since 09:18 AZ', (k['K2']['start'], k['K2']['end'], k['K2']['status'], k['K2']['en_route_at'], k['K2']['tech_ids']),
      ('09:30', '11:00', 'en_route', '2026-12-29T16:18:00Z', [tech2['id']]))
check('job status untouched by visit status', ij['status'], 'idle')
# re-import: change K1 end, add K3, omit K2 -> K2 untouched
st, r = imp([{**base, 'visits': [
    {'visit_key': 'K1', 'date': '2026-12-28', 'start': '08:00', 'end': '13:00'},
    {'visit_key': 'K3', 'date': '2026-12-30', 'start': '10:00', 'duration_min': 60, 'status': 'Complete', 'actual_start': '2026-12-30T10:05', 'actual_end': '2026-12-30T11:00'}]}])
ij = job(ij['id']); k = {v['visit_key']: v for v in act(ij)}
check('re-import merge: K1 updated, K3 added, K2 left alone', (st, k['K1']['end'], sorted(k), k['K2']['status'], k['K2']['end']), (200, '13:00', ['K1', 'K2', 'K3'], 'en_route', '11:00'))
check('re-import counts', {x: r['counts']['visits'][x] for x in ('created', 'changed')}, {'created': 1, 'changed': 1})
check('K3 Complete counts in total_actual_min (55)', (k['K3']['actual_min'], ij['total_actual_min'], ij['status']), (55, 55, 'idle'))
# identical re-import changes nothing
st, r = imp([{**base, 'visits': [{'visit_key': 'K1', 'date': '2026-12-28', 'start': '08:00', 'end': '13:00'}]}])
check('identical re-import: unchanged', (r['counts']['visits']['created'], r['counts']['visits']['changed'], r['counts']['visits']['unchanged']), (0, 0, 1))
# no visit_key: match by date+start
st, r = imp([{**base, 'visits': [{'date': '2026-12-30', 'start': '10:00', 'notes': 'Matched by date+start'}]}])
ij = job(ij['id']); k = {v['visit_key']: v for v in act(ij)}
check('keyless visit matched by date+start (no new visit)', (len(k), k['K3']['notes']), (3, 'Matched by date+start'))

# 10) legacy single-schedule payloads
leg = {'wex_id': 'VIS-J-LEG', 'customer_wex_id': 'VIS-C-1', 'location_wex_id': 'VIS-L-1', 'type': 'repair', 'summary': 'Legacy schedule',
       'scheduled_start': '2026-12-28T14:00', 'duration': '1:00', 'techs': [{'name': tech['name']}]}
st, r = imp([leg])
lj = job(call('GET', '/jobs?q=' + quote('Legacy schedule'))[1][0]['id'])
check('legacy payload creates visit #1', [(v['seq'], v['date'], v['start'], v['end']) for v in act(lj)], [(1, '2026-12-28', '14:00', '15:00')])
st, r = imp([{**leg, 'scheduled_start': '2026-12-28T15:00', 'duration': '1:00'}])
lj = job(lj['id'])
check('legacy reschedule moves visit #1 (still 1 visit)', [(v['seq'], v['start'], v['end']) for v in act(lj)], [(1, '15:00', '16:00')])
st, r = imp([{'wex_id': 'VIS-J-LEG', 'status': 'Complete', 'actual_start': '2026-12-28T15:02', 'actual_end': '2026-12-28T15:50'}])
lj = job(lj['id'])
check('legacy status follows onto the only visit', (lj['status'], act(lj)[0]['status'], act(lj)[0]['actual_min']), ('complete', 'complete', 48))

# 11) all-or-nothing: one bad visit sinks the batch
st, r = imp([{'wex_id': 'VIS-J-ATOM', 'customer_wex_id': 'VIS-C-1', 'location_wex_id': 'VIS-L-1', 'type': 'repair', 'summary': 'Atomic visits'},
             {**base, 'visits': [{'visit_key': 'K9', 'date': '2026-12-31', 'start': '25:99'}]}])
check('bad visit -> 400, not applied', (st, r.get('applied')), (400, False))
check('nothing from the batch was written', call('GET', '/jobs?q=' + quote('Atomic visits'))[1], [])
st, r = imp([{**base, 'visits': [{'visit_key': 'K10', 'date': '2026-12-31'}]}])
check('new visit without start -> 400', st, 400)
st, r = imp([{**base, 'visits': [{'visit_key': 'K11', 'date': '2026-12-31', 'start': '09:00', 'status': 'Paused'}]}])
check('unknown visit status -> 400', st, 400)
ij = job(ij['id'])
check('job still has exactly 3 visits', len(act(ij)), 3)

print(f'\nvisits: {passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
