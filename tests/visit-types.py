#!/usr/bin/env python3
"""Visit types + office-customizable colors: first visit inherits the job type, later defaults to callback,
Callback is black, Service call is bright green, shared color keys, import never overwrites a type with blank,
completing a Callback on a multi-visit job does not complete the job or prompt an invoice, callback report.
Fake data only. BASE=http://127.0.0.1:8811 python3 tests/visit-types.py"""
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
def bykey(rows, k): return next((r for r in rows if r['key'] == k), None)

st, users = call('GET', '/users')
techs = [u for u in users if u.get('role') == 'tech' and u.get('on_schedule')] or users
tech, tech2 = techs[0], (techs[1] if len(techs) > 1 else techs[0])
st, cust = call('POST', '/customers', {'name': 'Visit Types LLC', 'phone': '5205550477', 'force_duplicate': True,
                                      'address': '9 Type St', 'city': 'Tucson', 'state': 'AZ', 'zip': '85701', 'lat': 32.22, 'lng': -110.97})
cid = cust['id']

# /me exposes catalogs
st, me = call('GET', '/me')
vt_keys = [t['key'] if isinstance(t, dict) else t for t in (me.get('visit_types') or [])]
check('/me includes visit_types with callback + return_with_part + overtime + emergency',
      all(k in vt_keys for k in ('callback', 'return_with_part', 'overtime', 'emergency', 'service', 'install')), True)
jt_keys = [t['key'] if isinstance(t, dict) else t for t in (me.get('job_types') or [])]
ty_keys = [t['key'] if isinstance(t, dict) else t for t in (me.get('types') or [])]
check('/me job_types omits Callback and On call (v30) but includes Return with part',
      ('callback' not in jt_keys, 'return_with_part' in jt_keys, 'oncall' not in jt_keys), (True, True, True))
check('/me types (unified catalog) includes Callback and Return with part',
      ('callback' in ty_keys, 'return_with_part' in ty_keys), (True, True))
check('/me includes type_colors.job and .visit', (isinstance((me.get('type_colors') or {}).get('job'), list),
      isinstance((me.get('type_colors') or {}).get('visit'), list)), (True, True))

# default colors (Service call bright green / dark text; Callback black / white; Emergency red / white; Overtime orange / dark)
st, tc = call('GET', '/type-colors')
svc, em, ot, cb = [bykey(tc['job'], k) for k in ('service', 'emergency', 'overtime', 'callback')]
vsvc, vcb = bykey(tc['visit'], 'service'), bykey(tc['visit'], 'callback')
check('Service call default is bright green with dark text (job + visit)',
      (svc['color'], svc['fg'], vsvc['color'], vsvc['fg']), ('#22c55e', '#111827', '#22c55e', '#111827'))
check('Callback default is black with white text (job + visit)',
      (cb['color'], cb['fg'], vcb['color'], vcb['fg']), ('#111111', '#ffffff', '#111111', '#ffffff'))
check('Emergency call default is red with white text', (em['color'], em['fg']), ('#b42318', '#ffffff'))
check('Overtime call default is orange with dark text', (ot['color'], ot['fg']), ('#ea580c', '#111827'))
check('Service / Callback start as defaults', (svc['is_default'], cb['is_default']), (True, True))
types = tc.get('types') or []
by_t = {r['key']: r for r in types}
check('type-colors.types is one combined list including Callback and Return with part',
      (len(types) >= 15, 'callback' in by_t, 'return_with_part' in by_t, len({r['key'] for r in types}) == len(types)),
      (True, True, True, True))
check('unified types list uses the same Service call color as job and visit',
      (by_t['service']['color'], by_t['service']['fg']), (svc['color'], svc['fg']))

# first visit inherits job type; later defaults to callback
st, j = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Pink install then callback', 'type': 'install', 'label': 'INSTALL',
                               'scheduled_start': '2026-12-15T09:00', 'scheduled_end': '2026-12-15T11:00',
                               'tech_id': tech['id'], 'create_anyway': True})
jid = j['id']
v1 = act(j)[0]
check('first visit on an Install job is Install', (v1.get('visit_type'), v1.get('visit_type_label'), v1.get('seq')),
      ('install', 'Install', 1))
st, v2 = call('POST', f'/jobs/{jid}/visits', {'date': '2026-12-16', 'start': '13:00', 'duration': '1:00', 'tech_ids': [tech['id']]})
# v34: a later visit is Callback only when a real prior visit logged on-site time. Visit #1 here was never worked.
check('v34: later visit with no type, first visit never on site -> inherits Install (not Callback)', (st, v2.get('visit_type'), v2.get('visit_type_label'), v2.get('seq')),
      (200, 'install', 'Install', 2))
st, v3 = call('POST', f'/jobs/{jid}/visits', {'date': '2026-12-17', 'start': '10:00', 'duration_min': 60, 'tech_ids': [tech['id']], 'visit_type': 'Callback'})
check('explicit Callback is stored', (st, v3.get('visit_type'), v3.get('visit_type_label')), (200, 'callback', 'Callback'))
j = job(jid)
check('job callback_count is 1 (only the explicit Callback visit)', (j.get('callback_count'), (j.get('visit_rollup') or {}).get('callback_count')), (1, 1))

# schedule block carries visit_type (visit color override)
st, sched = call('GET', '/schedule?date=2026-12-17')
blocks = [b for t in sched['techs'] for b in t['jobs'] if b['id'] == jid] + [b for b in sched.get('unassigned') or [] if b['id'] == jid]
check('Dec 17 schedule block is the Callback visit', [(b.get('visit_seq'), b.get('visit_type'), b.get('visit_type_label')) for b in blocks],
      [(3, 'callback', 'Callback')])

# completing a Callback on a multi-visit job does not complete the job or prompt an invoice
docs_before = len(j.get('documents') or [])
st, r = call('POST', f'/jobs/{jid}/visits/{v3["id"]}/status', {'status': 'complete'})
j = job(jid)
check('Callback complete does not finish the job or prompt an invoice',
      (st, r.get('status'), j['status'], bool(j.get('invoice_prompt')), len(j.get('documents') or [])),
      (200, 'complete', 'idle', False, docs_before))

# PATCH blank type leaves current; return_with_part is accepted
st, same = call('PATCH', f'/jobs/{jid}/visits/{v3["id"]}', {'notes': 'still a callback', 'visit_type': ''})
check('blank visit_type on PATCH leaves Callback', (st, same.get('visit_type'), same.get('notes')), (200, 'callback', 'still a callback'))
st, v4 = call('POST', f'/jobs/{jid}/visits', {'date': '2026-12-18', 'start': '11:00', 'duration_min': 45, 'visit_type': 'Return with part', 'tech_ids': [tech['id']]})
check('Return with part is a visit-only type', (st, v4.get('visit_type'), v4.get('visit_type_label')), (200, 'return_with_part', 'Return with part'))
st, bad = call('POST', f'/jobs/{jid}/visits', {'date': '2026-12-19', 'start': '09:00', 'duration_min': 30, 'visit_type': 'initial_call'})
# initial_call aliases to service (not stored as initial_call)
check('initial_call aliases to service (not a stored code)', (st, bad.get('visit_type') if st == 200 else st), (200, 'service'))

# Emergency call + Overtime call as job types, first visit inherits
st, ej = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Emergency no heat', 'label': 'EMERGENCY CALL', 'priority': 'emergency',
                                'scheduled_start': '2026-12-15T14:00', 'duration_min': 60, 'tech_id': tech['id'], 'create_anyway': True})
check('Emergency call job: first visit is emergency', (st, act(ej)[0].get('visit_type')), (200, 'emergency'))
st, oj = call('POST', '/jobs', {'customer_id': cid, 'summary': 'After hours', 'label': 'OVERTIME CALL',
                                'scheduled_start': '2026-12-15T17:00', 'duration_min': 60, 'tech_id': tech2['id'], 'create_anyway': True})
check('Overtime call job: first visit is overtime', (st, act(oj)[0].get('visit_type')), (200, 'overtime'))

# shared color: set install once (pink), both kinds update; auto contrast; reset restores default
st, setc = call('PUT', '/type-colors', {'kind': 'job', 'key': 'install', 'color': '#FF69B4'})
inst_j, inst_v = bykey(setc['job'], 'install'), bykey(setc['visit'], 'install')
check('customizing Install once updates job and visit, not default',
      (st, inst_j['color'], inst_v['color'], inst_j['is_default'], inst_v['is_default'], inst_j['fg'] == inst_v['fg']),
      (200, '#ff69b4', '#ff69b4', False, False, True))
check('pink Install gets readable auto contrast', inst_j['fg'] in ('#ffffff', '#111827'), True)
st, rst = call('POST', '/type-colors/reset', {'kind': 'job', 'key': 'install'})
inst_j, inst_v = bykey(rst['job'], 'install'), bykey(rst['visit'], 'install')
check('reset Install restores the default on both kinds',
      (st, inst_j['is_default'], inst_v['is_default'], inst_j['color'], inst_v['color']),
      (200, True, True, inst_j['color'], inst_j['color']))

# import: first visit inherits job type; later omitted type = callback; blank does not overwrite
C = {'wex_id': 'VT-C-1', 'name': 'Type Import Customer', 'phone': '5205550476',
     'locations': [{'wex_id': 'VT-L-1', 'address': '12 Type Ave', 'city': 'Tucson', 'zip': '85701'}]}
def imp(jobs, **kw): return call('POST', '/import/wex', {'customers': [C], 'jobs': jobs, **kw})
base = {'wex_id': 'VT-J-1', 'customer_wex_id': 'VT-C-1', 'location_wex_id': 'VT-L-1', 'type': 'install', 'label': 'INSTALL',
        'summary': 'Type import job', 'scheduled_start': '2026-12-20T08:00', 'scheduled_end': '2026-12-20T10:00'}
st, r = imp([{**base, 'visits': [
    {'visit_key': 'T1', 'date': '2026-12-20', 'start': '08:00', 'end': '10:00', 'tech_names': [tech['name']]},
    {'visit_key': 'T2', 'date': '2026-12-21', 'start': '09:00', 'duration': '1:00', 'visit_type': 'Callback', 'techs': [{'name': tech['name']}]}]}])
check('import with mixed types applied', (st, r.get('errors'), r.get('counts', {}).get('visits', {}).get('created')), (200, [], 2))
ij = job(call('GET', '/jobs?q=' + quote('Type import job'))[1][0]['id'])
k = {v['visit_key']: v for v in act(ij)}
check('imported first visit inherits Install; T2 is Callback',
      (k['T1']['visit_type'], k['T2']['visit_type']), ('install', 'callback'))
# re-import T2 without visit_type / with blank — must stay callback
st, r = imp([{**base, 'visits': [
    {'visit_key': 'T2', 'date': '2026-12-21', 'start': '09:00', 'duration': '1:00', 'notes': 'still callback'},
    {'visit_key': 'T3', 'date': '2026-12-22', 'start': '10:00', 'duration_min': 60, 'visit_type': ''}]}])
ij = job(ij['id']); k = {v['visit_key']: v for v in act(ij)}
check('re-import without visit_type does not overwrite Callback', k['T2']['visit_type'], 'callback')
check('v34: new imported visit with blank visit_type, no prior on-site visit -> Install (job type), not Callback', k['T3']['visit_type'], 'install')

# callback report
st, rep = call('GET', '/reports/callbacks?from=2026-12-01&to=2026-12-31')
check('callback report 200 with totals', (st, isinstance(rep.get('total'), int), isinstance(rep.get('by_tech'), list),
      rep.get('from'), rep.get('to')), (200, True, True, '2026-12-01', '2026-12-31'))
check('callback report includes the Callback visits we created', rep.get('total', 0) >= 2, True)


# Callback is not a new job type; it remains a visit type. Return with part is on the unified list.
st, rej = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Should not be a Callback job', 'label': 'CALLBACK', 'create_anyway': True})
check('POST /jobs with label CALLBACK is 400', st, 400)
st, rw = call('POST', '/jobs', {'customer_id': cid, 'summary': 'Return with part job', 'label': 'RETURN WITH PART',
                               'scheduled_start': '2026-12-19T09:00', 'scheduled_end': '2026-12-19T10:00',
                               'tech_id': tech['id'], 'create_anyway': True})
check('POST /jobs with Return with part is 200 and first visit inherits it',
      (st, (act(rw) or [{}])[0].get('visit_type')), (200, 'return_with_part'))
# one color for the type, both sides
st, pink = call('PUT', '/type-colors', {'key': 'install', 'color': '#f472b6'})
uni = bykey((pink.get('types') or []), 'install') or {}
jobc = bykey(pink['job'], 'install'); visc = bykey(pink['visit'], 'install')
check('PUT /type-colors key=install updates the unified list and both job and visit',
      (st, uni.get('color'), jobc['color'], visc['color'], uni.get('is_default')),
      (200, '#f472b6', '#f472b6', '#f472b6', False))
call('POST', '/type-colors/reset', {'key': 'install'})

print(f'\nvisit-types: {passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
