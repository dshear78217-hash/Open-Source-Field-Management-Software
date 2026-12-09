#!/usr/bin/env python3
"""Schedule drag-and-drop API: POST /jobs/{id}/place (+ /place/undo), unscheduled visits, queue contents. Fake data only.
BASE=http://127.0.0.1:8811 python3 tests/schedule-place.py"""
import json, os, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8811'); BASE = ROOT + '/api/v1'
passed = failed = 0
def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'content-type': 'application/json'})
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
def queue(): return call('GET', '/work-queue')[1]
def qitem(jid, vid=None):
    return next((i for i in queue()['items'] if i['id'] == jid and (vid is None or i.get('visit_id') == vid)), None)

st, users = call('GET', '/users')
techs = [u for u in users if u.get('role') == 'tech' and u.get('on_schedule')] or users
tech, tech2 = techs[0], (techs[1] if len(techs) > 1 else techs[0])
st, cust = call('POST', '/customers', {'name': 'Place Test LLC', 'phone': '5205550388', 'force_duplicate': True, 'address': '9 Drop St', 'city': 'Tucson', 'state': 'AZ', 'zip': '85701', 'lat': 32.22, 'lng': -110.97})
cid = cust['id']

# 1) an unscheduled request sits in the queue; drop it on a tech: date/start/tech set, end from duration_min
st, j = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Drop me', 'type': 'repair', 'duration_min': 120, 'create_anyway': True}); jid = j['id']
check('request is in the queue', (qitem(jid) or {}).get('queue_kind'), 'service_request')
st, r = call('POST', f'/jobs/{jid}/place', {'date': '2026-12-21', 'start': '10:15', 'tech_id': tech['id']})
check('place: 200, visit #1, end from duration_min (120)', (st, r.get('visit_seq'), r.get('start'), r.get('end'), r.get('duration')), (200, 1, '10:15', '12:15', 120))
j = job(jid)
check('job mirrors the visit; tech set; one visit', (j['scheduled_start'], j['scheduled_end'], j['tech_id'], len(act(j)), act(j)[0]['tech_ids']), ('2026-12-21T10:15', '2026-12-21T12:15', tech['id'], 1, [tech['id']]))
check('no longer in the queue', qitem(jid), None)
tok = r['undo']

# 2) undo: back to the queue as an unscheduled request (its visit stays, unscheduled)
st, u = call('POST', f'/jobs/{jid}/place/undo', {'undo': tok})
j = job(jid)
check('undo: 200, job unscheduled again', (st, j['scheduled_start'], j['tech_id']), (200, None, None))
q = qitem(jid)
check('undo: back in the queue with its waiting visit', (q or {}).get('queue_kind'), 'service_request')
check('undo: the visit is unscheduled (no date, no techs)', [(v['date'], v['start'], v['tech_ids']) for v in act(j)], [(None, None, [])])
# drop again: reuses that waiting visit, still one visit
st, r = call('POST', f'/jobs/{jid}/place', {'date': '2026-12-21', 'start': '08:00', 'tech_id': tech2['id']})
j = job(jid)
check('drop again reuses the waiting visit (1 visit)', (st, len(act(j)), act(j)[0]['start'], act(j)[0]['end'], j['tech_id']), (200, 1, '08:00', '10:00', tech2['id']))

# 3) move the scheduled block to another tech/time: keeps its length; undo restores exactly
st, r = call('POST', f'/jobs/{jid}/place', {'date': '2026-12-21', 'start': '13:45', 'tech_id': tech['id'], 'from_tech_id': tech2['id']})
j = job(jid)
check('move keeps length (120) and changes tech', (st, j['scheduled_start'], j['scheduled_end'], j['tech_id']), (200, '2026-12-21T13:45', '2026-12-21T15:45', tech['id']))
call('POST', f'/jobs/{jid}/place/undo', {'undo': r['undo']})
j = job(jid)
check('undo of a move restores time + tech', (j['scheduled_start'], j['scheduled_end'], j['tech_id'], act(j)[0]['tech_ids']), ('2026-12-21T08:00', '2026-12-21T10:00', tech2['id'], [tech2['id']]))

# 4) Due Today (no tech): scheduled but unassigned -> shows in the queue as an unassigned appointment
st, r = call('POST', f'/jobs/{jid}/place', {'date': '2026-12-21', 'start': '09:00', 'tech_id': None})
j = job(jid)
check('drop on Due Today: no tech, time kept', (st, j['tech_id'], j['scheduled_start']), (200, None, '2026-12-21T09:00'))
check('unassigned appointment is queued with its visit', ((qitem(jid) or {}).get('queue_kind'), (qitem(jid) or {}).get('visit_id') == act(j)[0]['id']), ('unassigned_appointment', True))
st, r = call('POST', f'/jobs/{jid}/place', {'date': '2026-12-21', 'start': '09:00', 'tech_id': tech['id']})
check('assign it from the queue', (st, job(jid)['tech_id'], qitem(jid)), (200, tech['id'], None))

# 5) multi-visit: an unscheduled extra visit is its own queue card; drop sets only that visit
st, v2 = call('POST', f'/jobs/{jid}/visits', {'unscheduled': True, 'duration_min': 60, 'notes': 'Come back with the part'})
check('unscheduled visit created (visit #2, no date)', (st, v2.get('seq'), v2.get('date'), v2.get('tech_ids')), (200, 2, None, []))
q = qitem(jid, v2['id'])
check('unscheduled visit is in the queue', ((q or {}).get('queue_kind'), (q or {}).get('visit_seq'), (q or {}).get('duration')), ('unscheduled_visit', 2, 60))
j = job(jid)
check('job window still visit #1 (unscheduled visit ignored)', (j['scheduled_start'], j['visit_count']), ('2026-12-21T09:00', 2))
st, r = call('POST', f'/jobs/{jid}/place', {'date': '2026-12-22', 'start': '11:30', 'tech_id': tech2['id']})
check('multi-visit job needs a visit_id', st, 400)
st, r = call('POST', f'/jobs/{jid}/place', {'date': '2026-12-22', 'start': '11:30', 'tech_id': tech2['id'], 'visit_id': v2['id']})
j = job(jid)
vv = [v for v in act(j) if v['id'] == v2['id']][0]
check('visit #2 placed: date/start/end(60)/tech', (st, vv['date'], vv['start'], vv['end'], vv['tech_ids']), (200, '2026-12-22', '11:30', '12:30', [tech2['id']]))
check('visit #1 untouched; job window still visit #1', ([v for v in act(j) if v['seq'] == 1][0]['start'], j['scheduled_start'], j['tech_id']), ('09:00', '2026-12-21T09:00', tech['id']))
check('queue no longer has the visit', qitem(jid, v2['id']), None)
st, s = call('GET', '/schedule?date=2026-12-22')
bl = [b for t in s['techs'] for b in t['jobs'] if b['id'] == jid]
check('schedule shows the V2 block under its tech', [(b['visit_seq'], b['tech_id'], b['scheduled_start']) for b in bl], [(2, tech2['id'], '2026-12-22T11:30')])
# move visit #2 with from_tech
call('POST', f'/jobs/{jid}/place', {'date': '2026-12-22', 'start': '14:00', 'tech_id': tech['id'], 'visit_id': v2['id'], 'from_tech_id': tech2['id']})
vv = [v for v in act(job(jid)) if v['id'] == v2['id']][0]
check('moved visit #2 to the other tech, length kept', (vv['start'], vv['end'], vv['tech_ids']), ('14:00', '15:00', [tech['id']]))
st, r = call('POST', f'/jobs/{jid}/place', {'date': '2026-12-22', 'start': '15:00', 'tech_id': tech2['id'], 'visit_id': v2['id']})
st, u = call('POST', f'/jobs/{jid}/place/undo', {'undo': r['undo']})
vv = [v for v in act(job(jid)) if v['id'] == v2['id']][0]
check('undo of a visit move restores it', (st, vv['start'], vv['tech_ids']), (200, '14:00', [tech['id']]))

# 6) rules: started / complete work cannot be moved; bad input; do-not-service; techs cannot place
st, j3 = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Started job', 'type': 'repair', 'scheduled_start': '2026-12-21T07:00', 'scheduled_end': '2026-12-21T08:00', 'tech_id': tech['id'], 'create_anyway': True})
call('POST', f"/jobs/{j3['id']}/status", {'status': 'en_route', 'confirm': True})
st, r = call('POST', f"/jobs/{j3['id']}/place", {'date': '2026-12-21', 'start': '12:00', 'tech_id': tech['id']})
check('a started job cannot be dragged (409)', st, 409)
call('POST', f"/jobs/{j3['id']}/status", {'status': 'complete', 'confirm': True})
st, r = call('POST', f"/jobs/{j3['id']}/place", {'date': '2026-12-21', 'start': '12:00', 'tech_id': tech['id']})
check('a complete job cannot be dragged (409)', st, 409)
st, r = call('POST', f'/jobs/{jid}/place', {'date': '2026-12-22', 'start': '25:00', 'tech_id': tech['id'], 'visit_id': v2['id']})
check('bad start is a 400', st, 400)
st, r = call('POST', f'/jobs/{jid}/place', {'start': '10:00', 'tech_id': tech['id'], 'visit_id': v2['id']})
check('missing date is a 400', st, 400)
st, r = call('POST', f'/jobs/{jid}/place', {'date': '2026-12-22', 'start': '10:00', 'tech_id': 999999, 'visit_id': v2['id']})
check('unknown tech is a 404', st, 404)
st, dn = call('POST', '/customers', {'name': 'Do Not Drop Co', 'phone': '5205550399', 'force_duplicate': True, 'address': '1 No St', 'city': 'Tucson', 'state': 'AZ', 'zip': '85701'})
call('PATCH', f"/customers/{dn['id']}", {'do_not_service': True, 'alert_note': 'test'})
st, jd = call('POST', '/jobs', {'customer_id': dn['id'], 'summary': 'DNS drop', 'type': 'repair', 'create_anyway': True, 'override_do_not_service': True})
st, r = call('POST', f"/jobs/{jd['id']}/place", {'date': '2026-12-21', 'start': '10:00', 'tech_id': tech['id']})
check('do-not-service customer: drop is refused with an override option', (st, (r.get('error') or {}).get('data', r.get('data', {})).get('can_override') if isinstance(r, dict) else None), (409, True))
st, r = call('POST', f"/jobs/{jd['id']}/place", {'date': '2026-12-21', 'start': '10:00', 'tech_id': tech['id'], 'override_do_not_service': True})
check('office override books it', st, 200)

# 7) queue payload
q = queue()
check('queue counts include unscheduled_visits', 'unscheduled_visits' in q['counts'], True)
st, v3 = call('POST', f"/jobs/{jd['id']}/visits", {'unscheduled': True})
check('visit with no duration reports the 90 fallback', (st, v3.get('duration')), (200, 90))

print(f'\nschedule-place: {passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
