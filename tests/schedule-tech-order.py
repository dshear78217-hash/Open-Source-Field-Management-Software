#!/usr/bin/env python3
"""Shared schedule tech order (Settings → Schedule tech order): default A-Z, PUT reorders GET /techs and GET /schedule, reset, validation.
Due Today is not a user. Fake data only. BASE=http://127.0.0.1:8811 python3 tests/schedule-tech-order.py"""
import json, os, urllib.request, urllib.error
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

def names(rows):
    return [t.get('name') for t in rows]

def ids(rows):
    return [t['id'] for t in rows]

# Start from a clean A-Z so this test does not depend on leftover local state.
call('POST', '/schedule/tech-order/reset', {})

st, techs = call('GET', '/techs')
check('GET /techs 200 and at least two on-schedule techs', (st, len(techs) >= 2), (200, True))
st, order = call('GET', '/schedule/tech-order')
check('GET /schedule/tech-order 200, same ids as /techs, not customized after reset',
      (st, ids(order.get('techs') or []), bool(order.get('customized'))),
      (200, ids(techs), False))
az = sorted(names(techs), key=lambda n: (n or '').lower())
check('default order is A-Z by name', names(techs), az)

# Due Today is a lane, not a user. If this DB has the WEX staff record named Office Follow-up, we must not have renamed it.
# (Local demo seed may reuse id 109 for a different person, so do not key this check on id.)
check('no tech is named Due Today (it is not a user)', any((t.get('name') or '') == 'Due Today' for t in techs), False)
of = next((t for t in techs if (t.get('name') or '') == 'Office Follow-up'), None)
if of:
    check('WEX staff user Office Follow-up was not renamed', of.get('name'), 'Office Follow-up')
    check('Office Follow-up still has a real user id', isinstance(of.get('id'), int) and of['id'] > 0, True)

st, board = call('GET', '/schedule?date=2026-12-21')
check('GET /schedule techs follow the same order; unassigned (Due Today) is a separate list, not a tech',
      (st, ids(board.get('techs') or []), isinstance(board.get('unassigned'), list),
       all(t.get('name') != 'Due Today' and t.get('id') is not None for t in board.get('techs') or [])),
      (200, ids(techs), True, True))

# Reverse the list (or swap first two if only two).
rev = list(reversed(ids(techs)))
st, saved = call('PUT', '/schedule/tech-order', {'tech_ids': rev})
check('PUT /schedule/tech-order 200, customized, ids match the new order',
      (st, ids(saved.get('techs') or []), bool(saved.get('customized'))),
      (200, rev, True))
st, techs2 = call('GET', '/techs')
check('GET /techs follows the saved order', (st, ids(techs2)), (200, rev))
st, board2 = call('GET', '/schedule?date=2026-12-21')
check('GET /schedule techs follow the saved order', (st, ids(board2.get('techs') or [])), (200, rev))

st, bad = call('PUT', '/schedule/tech-order', {'tech_ids': [rev[0], 999999]})
check('PUT with an unknown tech id is 400', st, 400)
st, empty = call('PUT', '/schedule/tech-order', {'tech_ids': []})
check('PUT with an empty list is 400', st, 400)
# Order must be unchanged after the rejected writes.
st, still = call('GET', '/techs')
check('rejected PUTs leave the saved order in place', (st, ids(still)), (200, rev))

st, reset = call('POST', '/schedule/tech-order/reset', {})
check('POST reset 200, not customized, back to A-Z',
      (st, bool(reset.get('customized')), names(reset.get('techs') or [])),
      (200, False, az))
st, techs3 = call('GET', '/techs')
check('GET /techs is A-Z after reset', (st, names(techs3)), (200, az))

print(f'{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
