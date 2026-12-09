#!/usr/bin/env python3
"""v33: Return to Service Queue — a tech can do it, any tech status is allowed,
and a billed job (any non-void, non-draft invoice, including $0) is blocked.
Fake data only. BASE=http://127.0.0.1:8811 python3 tests/return-to-queue.py"""
import json, os, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8811'); BASE = ROOT + '/api/v1'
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
        except Exception: return e.code, {'raw': raw[:400].decode(errors='replace')}

def check(name, got, want):
    global passed, failed
    ok = got == want
    print('PASS' if ok else 'FAIL', name, '' if ok else f'(got {got!r} want {want!r})')
    passed += ok; failed += (not ok)

def job(jid, headers=None):
    return call('GET', f'/jobs/{jid}', headers=headers)[1]

def make_job(cid, tech_id, summary, start='2032-03-15T09:00'):
    st, j = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'summary': summary,
                                   'scheduled_start': start, 'scheduled_end': start[:11] + '10:30',
                                   'tech_id': tech_id, 'create_anyway': True})
    if st != 200: raise SystemExit(f'create job failed {st} {j}')
    return j

def set_status(jid, status):
    order = ['en_route', 'at_job', 'complete']
    steps = order[:order.index(status)+1] if status in order else [status]
    r = None
    for s in steps:
        st, r = call('POST', f'/jobs/{jid}/status', {'status': s, 'confirm': True})
        if st != 200: raise SystemExit(f'status {s} failed {st} {r}')
    return r
def unschedule(jid, headers=None):
    return call('PATCH', f'/jobs/{jid}', {'scheduled_start': None, 'confirm_unschedule': True}, headers=headers)

st, users = call('GET', '/users')
techs = [u for u in users if u.get('role') == 'tech' and u.get('on_schedule')]
if len(techs) < 2: raise SystemExit('need two techs in the seed')
alex, sam = techs[0], techs[1]
ALEX = {'X-Dev-User': alex['email']}
SAM = {'X-Dev-User': sam['email']}

st, cust = call('POST', '/customers', {'name': 'Return Queue Test LLC', 'phone': '5205550333', 'force_duplicate': True,
                                       'address': '33 Queue St', 'city': 'Tucson', 'state': 'AZ', 'zip': '85701', 'lat': 32.22, 'lng': -110.97})
cid = cust['id']

# ---- 1) tech allowed (assigned tech can return; cannot edit other fields; other tech cannot)
j1 = make_job(cid, alex['id'], 'Return-queue tech allowed')
st, other = call('PATCH', f"/jobs/{j1['id']}", {'summary': 'hacked'}, headers=ALEX)
check('tech cannot edit other job fields', st, 403)
st, r = unschedule(j1['id'], headers=ALEX)
j1b = r if st == 200 else job(j1['id'])
check('tech allowed: assigned tech can return a job to the Service Queue', (st, j1b.get('scheduled_start'), j1b.get('tech_id'), j1b.get('status'), j1b.get('can_return_to_queue')),
      (200, None, None, 'idle', False))
in_q = any(x['id'] == j1['id'] for x in call('GET', '/work-queue')[1].get('items', []))
check('tech allowed: job sits in the Service Queue', in_q, True)
# a different tech, on a still-scheduled job, cannot return someone else's job
j1c = make_job(cid, alex['id'], 'Return-queue not your job')
st, r = unschedule(j1c['id'], headers=SAM)
msg = (r.get('error') or {}).get('message') or r.get('message') or ''
check('tech allowed: another tech cannot return a job they are not on', (st, 'Not your job' in msg or 'Not allowed' in msg), (403, True))

# ---- 2) any status allowed (en_route, at_job, complete)
for status, summary in (('en_route', 'Return-queue from En Route'),
                        ('at_job', 'Return-queue from At Job'),
                        ('complete', 'Return-queue from Complete')):
    j = make_job(cid, alex['id'], summary)
    set_status(j['id'], status)
    if status == 'complete':
        # complete may have already gone through en_route/at_job if we only set complete
        pass
    st, r = unschedule(j['id'])
    active = [v for v in (r.get('visits') or []) if not v.get('deleted_at')]
    ev_notes = ' '.join((e.get('note') or '') for e in (r.get('events') or []))
    check(f'any status allowed: {status} returns 200, idle, unassigned, no window',
          (st, r.get('status'), r.get('tech_id'), r.get('scheduled_start'), r.get('job_status')),
          (200, 'idle', None, None, 'opened'))
    check(f'any status allowed: {status} visits leave the board (soft-removed)', len(active), 0)
    check(f'any status allowed: {status} is in the Service Queue',
          any(x['id'] == j['id'] for x in call('GET', '/work-queue')[1].get('items', [])), True)
    if status in ('en_route', 'at_job'):
        check(f'any status allowed: {status} records ending active tech time', 'Ended active tech time' in ev_notes, True)

# complete needs the chain: idle -> en_route -> at_job -> complete may be required? check set_status
# If set_status('complete') from idle works with confirm, fine. If not, the script already exited.

# ---- 3) invoiced blocked (draft/void/estimate do not block; $0 finalized invoice does)
j_draft = make_job(cid, alex['id'], 'Return-queue draft invoice')
st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': j_draft['id']})
call('POST', f"/documents/{doc['id']}/lines", {'description': 'Draft only', 'qty': 1, 'unit_price': 50})
st, r = unschedule(j_draft['id'])
check('invoiced blocked: a draft invoice does not block return', (st, r.get('scheduled_start')), (200, None))

j_est = make_job(cid, alex['id'], 'Return-queue estimate only')
st, est = call('POST', '/documents', {'kind': 'estimate', 'job_id': j_est['id']})
call('POST', f"/documents/{est['id']}/lines", {'description': 'Proposal', 'qty': 1, 'unit_price': 200})
call('POST', f"/documents/{est['id']}/finalize")
st, r = unschedule(j_est['id'])
check('invoiced blocked: an estimate does not block return', (st, r.get('scheduled_start')), (200, None))

j_void = make_job(cid, alex['id'], 'Return-queue void invoice')
st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': j_void['id']})
call('POST', f"/documents/{doc['id']}/lines", {'description': 'To void', 'qty': 1, 'unit_price': 75})
call('POST', f"/documents/{doc['id']}/finalize")
call('POST', f"/documents/{doc['id']}/mark", {'status': 'void'})
st, r = unschedule(j_void['id'])
check('invoiced blocked: a void invoice does not block return', (st, r.get('scheduled_start')), (200, None))

j_paid = make_job(cid, alex['id'], 'Return-queue billed invoice')
st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': j_paid['id']})
call('POST', f"/documents/{doc['id']}/lines", {'description': 'Labor', 'qty': 1, 'unit_price': 125})
st, fin = call('POST', f"/documents/{doc['id']}/finalize")
check('invoiced blocked: finalize succeeded', st, 200)
st, r = unschedule(j_paid['id'])
msg = (r.get('error') or {}).get('message') or r.get('message') or json.dumps(r)
still = job(j_paid['id'])
check('invoiced blocked: a finalized invoice is refused with a clear error', (st, 'billed' in msg.lower() and 'Service Queue' in msg), (409, True))
check('invoiced blocked: billed job stays on the schedule', (still.get('scheduled_start') is not None, still.get('tech_id')), (True, alex['id']))
check('invoiced blocked: GET marks the job billed and hides return', (still.get('billed'), still.get('can_return_to_queue')), (True, False))

j_zero = make_job(cid, alex['id'], 'Return-queue zero invoice')
st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': j_zero['id']})
call('POST', f"/documents/{doc['id']}/lines", {'description': 'Warranty / no charge', 'qty': 1, 'unit_price': 0})
call('POST', f"/documents/{doc['id']}/finalize")
st, r = unschedule(j_zero['id'])
msg = (r.get('error') or {}).get('message') or r.get('message') or ''
check('invoiced blocked: a $0 finalized invoice also blocks return', (st, 'billed' in msg.lower()), (409, True))

# confirm still required
j_cf = make_job(cid, alex['id'], 'Return-queue needs confirm')
st, r = call('PATCH', f"/jobs/{j_cf['id']}", {'scheduled_start': None})
check('confirm_unschedule is still required', st, 409)

print(f'\n{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
