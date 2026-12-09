#!/usr/bin/env python3
"""v30 on-call redesign: Callback / On call are not job types, On call is not a visit type, on-call assignments
(range, rotation, swap) with precedence and 409 on same-kind overlap, /on-call/today, GET /schedule on_call, MCP tools,
Type colors indicator entry, existing Callback / On call jobs still display. Fake data only.
BASE=http://127.0.0.1:8811 STATE=/tmp/fsm-wex-state-8811 python3 tests/on-call.py"""
import json, os, subprocess, datetime, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8811'); BASE = ROOT + '/api/v1'
STATE = os.environ.get('STATE')
passed = failed = 0

def call(method, path, body=None, base=None):
    req = urllib.request.Request((base or BASE) + path, method=method, data=json.dumps(body).encode() if body is not None else None,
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

def msg(b):
    e = (b or {}).get('error')
    return (e.get('message') if isinstance(e, dict) else e) or (b or {}).get('message') or ''
def keys(lst): return [t['key'] if isinstance(t, dict) else t for t in (lst or [])]
def d(n, base=None): return ((base or datetime.date(2031, 3, 3)) + datetime.timedelta(days=n)).isoformat()  # 2031-03-03 is a Monday

st, users = call('GET', '/users')
techs = [u for u in users if u.get('active', 1) and (u.get('role') == 'tech' or u.get('on_schedule'))]
A, B, Cc = techs[0]['id'], techs[1]['id'], techs[2 % len(techs)]['id']
st, cust = call('POST', '/customers', {'name': 'On Call Test Co', 'phone': '5205550990', 'force_duplicate': True,
                                      'address': '5 Oncall Way', 'city': 'Tucson', 'zip': '85701', 'lat': 32.2, 'lng': -110.9})
cid = cust['id']

# ---- section 1: job / visit types
for lab, want in (('CALLBACK', 'Callback is a visit type'), ('ON CALL', 'On call is a schedule indicator')):
    st, b = call('POST', '/jobs', {'customer_id': cid, 'summary': 't', 'label': lab, 'create_anyway': True})
    check(f'POST /jobs label {lab} -> 400 with clear message', (st, want in msg(b)), (400, True))
for typ, want in (('callback', 'Callback is a visit type'), ('oncall', 'On call is a schedule indicator')):
    st, b = call('POST', '/jobs', {'customer_id': cid, 'summary': 't', 'type': typ, 'create_anyway': True})
    check(f'POST /jobs type {typ} -> 400 with clear message', (st, want in msg(b)), (400, True))
st, j = call('POST', '/jobs', {'customer_id': cid, 'summary': 'normal job', 'label': 'SERVICE CALL', 'create_anyway': True,
                               'scheduled_start': d(1) + 'T09:00', 'duration_min': 60, 'tech_id': A})
check('normal job creates', st in (200, 201), True)
jid = j.get('id') or j.get('job', {}).get('id')
st, b = call('PATCH', f'/jobs/{jid}', {'label': 'ON CALL'})
check('PATCH job label -> ON CALL is 400', (st, 'schedule indicator' in msg(b)), (400, True))
st, b = call('PATCH', f'/jobs/{jid}', {'label': 'CALLBACK'})
check('PATCH job label -> CALLBACK is 400', st, 400)
st, v = call('POST', f'/jobs/{jid}/visits', {'date': d(2), 'start': '10:00', 'duration_min': 60, 'visit_type': 'callback'})
check('visit create with visit_type callback still works', (st in (200, 201), (v.get('visit') or v).get('visit_type') if isinstance(v, dict) else None) [0], True)
st, b = call('POST', f'/jobs/{jid}/visits', {'date': d(3), 'start': '10:00', 'duration_min': 60, 'visit_type': 'oncall'})
check('visit create with visit_type oncall -> 400', (st, 'schedule indicator' in msg(b)), (400, True))
st, b = call('POST', f'/jobs/{jid}/visits', {'date': d(3), 'start': '10:00', 'duration_min': 60, 'visit_type': 'On call'})
check('visit create with visit_type "On call" (label form) -> 400', st, 400)
st, me = call('GET', '/me')
jt, vt, ty = keys(me.get('job_types')), keys(me.get('visit_types')), keys(me.get('types'))
check('/me job_types has neither callback nor oncall', ('callback' in jt, 'oncall' in jt, 'service' in jt), (False, False, True))
check('/me visit_types has callback, not oncall', ('callback' in vt, 'oncall' in vt), (True, False))
check('/me types (display catalog) still has callback + oncall', ('callback' in ty, 'oncall' in ty), (True, True))
st, tc = call('GET', '/type-colors')
oc = next((t for t in tc['types'] if t['key'] == 'oncall'), None)
check('Type colors: On call is an indicator entry with a description', (oc and oc.get('kind'), bool(oc and oc.get('description'))), ('indicator', True))
check('Type colors: indicators.oncall default #9f1239', (tc.get('indicators') or {}).get('oncall', {}).get('color'), '#9f1239')
st, _ = call('PUT', '/type-colors', {'key': 'oncall', 'color': '#2563EB'})
st2, tc2 = call('GET', '/type-colors')
check('Type colors: indicator color can be changed', (st, tc2['indicators']['oncall']['color']), (200, '#2563eb'))
st, _ = call('POST', '/type-colors/reset', {'key': 'oncall'})
check('Type colors: reset restores the default indicator color', call('GET', '/type-colors')[1]['indicators']['oncall']['color'], '#9f1239')
st, op = call('GET', '/openapi.json')
enum = (((op.get('paths') or {}).get('/jobs') or {}).get('post') or {}).get('requestBody', {}).get('content', {}).get('application/json', {}).get('schema', {}).get('properties', {}).get('label', {}).get('enum') or []
check('OpenAPI POST /jobs label enum excludes CALLBACK and ON CALL', ('CALLBACK' in enum, 'ON CALL' in enum, 'SERVICE CALL' in enum), (False, False, True))

# Existing Callback / On call jobs (legacy rows) still display. Make them directly in the local D1 (fake data).
if STATE:
    st, j2 = call('POST', '/jobs', {'customer_id': cid, 'summary': 'legacy on call', 'label': 'SERVICE CALL', 'create_anyway': True})
    st, j3 = call('POST', '/jobs', {'customer_id': cid, 'summary': 'legacy callback', 'label': 'SERVICE CALL', 'create_anyway': True})
    j2id, j3id = j2.get('id'), j3.get('id')
    W = './node_modules/wrangler/bin/wrangler.js'
    sql = f"UPDATE jobs SET label='ON CALL' WHERE id={j2id}; UPDATE jobs SET label='CALLBACK' WHERE id={j3id};"
    r = subprocess.run(['node', W, 'd1', 'execute', 'DB', '--local', '--persist-to', STATE, '--command', sql], capture_output=True, text=True,
                       env={**os.environ, 'WRANGLER_SEND_METRICS': 'false'})
    check('fixture: legacy labels written to local D1', r.returncode, 0)
    st, g2 = call('GET', f'/jobs/{j2id}'); st, g3 = call('GET', f'/jobs/{j3id}')
    check('existing ON CALL job still loads with its label', (st, g2.get('label')), (200, 'ON CALL'))
    check('existing CALLBACK job still loads with its label', g3.get('label'), 'CALLBACK')
    st, b = call('PATCH', f'/jobs/{j2id}', {'summary': 'legacy on call (edited)', 'label': 'ON CALL'})
    check('editing an existing ON CALL job without changing its label is allowed', st, 200)
    st, b = call('PATCH', f'/jobs/{j2id}', {'label': 'SERVICE CALL'})
    check('existing ON CALL job can be changed TO a creatable type', (st, call('GET', f'/jobs/{j2id}')[1].get('label')), (200, 'SERVICE CALL'))
else:
    print('SKIP legacy-row checks (STATE not set)')

# ---- section 3: assignments
st, b = call('PUT', '/on-call', {'tech_id': A, 'date': d(0), 'kind': 'range'})
check('single-day range creates', (st, b['assignment']['start_date'], b['assignment']['end_date']), (200, d(0), d(0)))
day_id = b['assignment']['id']
st, b = call('PUT', '/on-call', {'tech_id': B, 'start_date': d(0), 'end_date': d(2), 'kind': 'range'})
check('overlapping range -> 409', (st, ((b.get('error') or {}).get('data') or {}).get('conflict_id')), (409, day_id))
st, b = call('DELETE', f'/on-call/{day_id}')
check('delete range', (st, b.get('deleted')), (200, day_id))
st, rot = call('PUT', '/on-call', {'kind': 'rotation', 'start_date': d(0), 'rotation': {'roster': [A, B], 'anchor': d(0)}, 'note': 'weekly'})
check('weekly rotation creates open-ended', (st, rot['assignment']['end_date'], rot['assignment']['open_ended']), (200, '9999-12-31', True))
rot_id = rot['assignment']['id']
st, ls = call('GET', f'/on-call?from={d(0)}&to={d(20)}')
eff = {x['date']: x['tech_id'] for x in ls['days']}
check('rotation: week 1 = A, week 2 = B, week 3 = A', (eff[d(0)], eff[d(6)], eff[d(7)], eff[d(13)], eff[d(14)]), (A, A, B, B, A))
st, b = call('PUT', '/on-call', {'kind': 'rotation', 'start_date': d(30), 'rotation': {'roster': [Cc]}})
check('second overlapping rotation -> 409', st, 409)
st, rg = call('PUT', '/on-call', {'tech_id': Cc, 'start_date': d(1), 'end_date': d(3), 'kind': 'range'})
check('range on top of a rotation is allowed', st, 200)
rg_id = rg['assignment']['id']
st, sw = call('PUT', '/on-call', {'tech_id': B, 'date': d(2), 'kind': 'swap', 'note': 'doctor appt'})
check('swap creates', st, 200)
sw_id = sw['assignment']['id']
st, ls = call('GET', f'/on-call?from={d(0)}&to={d(4)}')
eff = {x['date']: (x['tech_id'], x.get('kind')) for x in ls['days']}
check('precedence: rotation / range / swap / range / rotation',
      [eff[d(i)] for i in range(5)], [(A, 'rotation'), (Cc, 'range'), (B, 'swap'), (Cc, 'range'), (A, 'rotation')])
st, b = call('PUT', '/on-call', {'tech_id': A, 'date': d(2), 'kind': 'swap'})
check('second swap on the same day -> 409', st, 409)
st, b = call('PUT', '/on-call', {'id': sw_id, 'tech_id': A})
check('edit the swap (PUT with id)', (st, b['assignment']['tech_id'], b['assignment']['kind']), (200, A, 'swap'))
st, b = call('DELETE', f'/on-call/{sw_id}')
check('delete swap falls back to the range underneath', call('GET', f'/on-call?from={d(2)}&to={d(2)}')[1]['days'][0]['tech_id'], Cc)
st, b = call('DELETE', f'/on-call/{rg_id}')
check('delete range falls back to the rotation', call('GET', f'/on-call?from={d(2)}&to={d(2)}')[1]['days'][0]['tech_id'], A)
st, b = call('PUT', '/on-call', {'tech_id': 999999, 'date': d(40), 'kind': 'range'})
check('unknown tech -> 400', st, 400)
st, b = call('PUT', '/on-call', {'tech_id': A, 'start_date': d(5), 'end_date': d(4)})
check('end before start -> 400', st, 400)
st, b = call('PUT', '/on-call', {'tech_id': A, 'date': d(5), 'kind': 'weird'})
check('bad kind -> 400', st, 400)
st, b = call('DELETE', '/on-call/987654')
check('delete missing -> 404', st, 404)

# ---- /on-call/today and GET /schedule
today = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=7)).date()
st, b = call('PUT', '/on-call', {'tech_id': B, 'date': today.isoformat(), 'kind': 'swap'})
today_swap = b['assignment']['id']
st, t = call('GET', '/on-call/today')
check('/on-call/today returns the Arizona date and the effective tech', (st, t['date'], (t['on_call'] or {}).get('tech_id')), (200, today.isoformat(), B))
st, s = call('GET', f'/schedule?date={d(1)}')
check('GET /schedule includes on_call (rotation tech A on day 1)', ((s.get('on_call') or {}).get('tech_id'), s.get('on_call_tech_ids')), (A, [A]))
row = next((t for t in s['techs'] if t['id'] == A), {})
check('GET /schedule marks techs[].on_call and keeps their jobs', (row.get('on_call'), any(x['id'] == jid for x in row.get('jobs', []))), (True, True))
check('Due Today (unassigned) is never on call', 'on_call' in (s.get('unassigned') or [{}])[0] if s.get('unassigned') else False, False)
st, s = call('GET', '/schedule?date=2031-01-01')
check('GET /schedule with nobody on call: on_call null', (s.get('on_call'), s.get('on_call_tech_ids')), (None, []))

# ---- MCP (agent key with schedule + read scopes)
st, ak = call('POST', '/agents', {'name': 'On-call test agent', 'scopes': ['read', 'schedule']})
AUTH = {'Authorization': 'Bearer ' + ((ak or {}).get('api_key') or '')}
def mcp(method, params=None):
    req = urllib.request.Request(ROOT + '/mcp', method='POST', data=json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params or {}}).encode(),
                                 headers={'content-type': 'application/json', 'accept': 'application/json, text/event-stream', **AUTH})
    try:
        with urllib.request.urlopen(req) as r: raw = r.read().decode()
    except urllib.error.HTTPError as e: raw = e.read().decode()
    if raw.startswith('event:') or 'data:' in raw[:20]: raw = next(l[5:] for l in raw.splitlines() if l.startswith('data:'))
    return json.loads(raw)
tl = mcp('tools/list')
names = [t['name'] for t in (tl.get('result') or {}).get('tools', [])]
check('MCP lists on-call read tools to a read agent', all(n in names for n in ('list_on_call', 'get_on_call_today')), True)
r = mcp('tools/call', {'name': 'create_job', 'arguments': {'customer_id': cid, 'summary': 'mcp oncall', 'label': 'ON CALL', 'create_anyway': True}})
txt = json.dumps(r)
check('MCP create_job label ON CALL is rejected', 'schedule indicator' in txt, True)
r = mcp('tools/call', {'name': 'get_on_call_today', 'arguments': {}})
check('MCP get_on_call_today returns the swap tech', ('\\"tech_id\\": ' + str(B)) in json.dumps(r) or ('"tech_id": ' + str(B)) in json.dumps(r) or ('tech_id\\":' + str(B)) in json.dumps(r), True)
r = mcp('tools/call', {'name': 'set_on_call', 'arguments': {'tech_id': A, 'date': d(60), 'kind': 'range'}})
check('MCP set_on_call refused without admin scope', 'scope' in json.dumps(r) or 'not' in json.dumps(r).lower(), True)
call('DELETE', f'/on-call/{today_swap}'); call('DELETE', f'/on-call/{rot_id}')

print(f'on-call: {passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
