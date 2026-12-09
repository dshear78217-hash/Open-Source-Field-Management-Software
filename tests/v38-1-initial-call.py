#!/usr/bin/env python3
"""v38.1: the New service request 'what the customer needs' text is also the Initial call note.
One note when text is sent; no note when the box is empty/whitespace; job summary still set.
Fake data only. BASE=http://127.0.0.1:8860 python3 tests/v38-1-initial-call.py"""
import json, os, urllib.request, urllib.error
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8860'); BASE = ROOT + '/api/v1'
passed = failed = 0

def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'content-type': 'application/json'})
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

def job_notes(job):
    return [n for n in (job.get('notes_list') or []) if not n.get('deleted_at')]

TEXT = 'Furnace starts then shuts off after two minutes. Wants it looked at today.'

st, c = call('POST', '/customers', {'name': 'V38.1 Initial Call Customer', 'address': '410 Initial Call Way', 'city': 'Tucson', 'zip': '85701', 'force_duplicate': True})
check('create customer', st, 200)
cid = c['id']

# --- text in the box: summary + one Initial call note (the form sends both fields with the same text) ---
st, job = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'label': 'SERVICE CALL', 'summary': TEXT, 'initial_call': TEXT, 'create_anyway': True})
check('create request with text', st, 200)
jid = job['id']
check('job summary is the same text (schedule cards still show the problem)', job.get('summary'), TEXT)
notes = job_notes(job)
check('exactly one note on the job', len(notes), 1)
n = notes[0]
check('note type is initial_call', n.get('type'), 'initial_call')
check('note body is the box text once (not prefixed, not duplicated)', n.get('body'), TEXT)
# Reload to confirm it is not duplicated on read
st, job2 = call('GET', f'/jobs/{jid}')
check('reload job', st, 200)
notes2 = job_notes(job2)
check('still exactly one note after reload', len(notes2), 1)
check('reloaded summary still set', job2.get('summary'), TEXT)

# Editable and deletable like other notes (v35)
nid = n['id']
st, edited = call('PATCH', f'/notes/{nid}', {'body': TEXT + ' Customer will be home after 3.'})
check('can edit the initial call note', st, 200)
check('edited marker is set', bool(edited.get('edited_at')), True)
check('edited body saved', edited.get('body'), TEXT + ' Customer will be home after 3.')
st, job3 = call('GET', f'/jobs/{jid}')
check('edited note still the only one', len(job_notes(job3)), 1)
st, deleted = call('DELETE', f'/notes/{nid}')
check('can delete the initial call note', st in (200, 204), True)
st, job4 = call('GET', f'/jobs/{jid}')
check('deleted note is gone from the job list', len(job_notes(job4)), 0)
check('job summary stays after the note is deleted', job4.get('summary'), TEXT)

# --- empty / missing initial_call: job still created with summary, no note ---
st, empty = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'label': 'SERVICE CALL', 'summary': 'No call notes entered, just a short description', 'create_anyway': True})
check('create request with empty box (no initial_call field)', st, 200)
check('empty-box job still has a summary', empty.get('summary'), 'No call notes entered, just a short description')
check('empty box creates no note', len(job_notes(empty)), 0)

st, blank = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'label': 'SERVICE CALL', 'summary': 'Whitespace call notes should not become a note', 'initial_call': '   \n  ', 'create_anyway': True})
check('create request with whitespace initial_call', st, 200)
check('whitespace box creates no note', len(job_notes(blank)), 0)
check('whitespace-box job still has a summary', blank.get('summary'), 'Whitespace call notes should not become a note')

print(f'\n{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
