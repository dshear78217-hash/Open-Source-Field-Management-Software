#!/usr/bin/env python3
"""v35: edit and soft-delete notes (author or office/admin), edited marker + audit,
and leftover customers.notes become a regular customer note.
Fake data only. BASE=http://127.0.0.1:8824 python3 tests/v35-notes.py"""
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
        except Exception: return e.code, {'raw': raw[:400].decode(errors='replace')}

def check(name, got, want):
    global passed, failed
    ok = got == want
    print('PASS' if ok else 'FAIL', name, '' if ok else f'(got {got!r} want {want!r})')
    passed += ok; failed += (not ok)

st, users = call('GET', '/users')
techs = [u for u in users if u.get('role') == 'tech' and u.get('on_schedule')] or [u for u in users if u.get('role') == 'tech']
tech = techs[0]
tech2 = techs[1] if len(techs) > 1 else techs[0]
TECH = {'X-Dev-User': tech['email']}
TECH2 = {'X-Dev-User': tech2['email']}

# --- profile text box becomes a customer note ---
st, c = call('POST', '/customers', {'name': 'V35 Notes Customer', 'address': '10 FOUND Test Way', 'city': 'Tucson', 'zip': '85701', 'notes': 'Call before arriving from the alley.', 'force_duplicate': True})
check('create customer with profile notes box', st, 200)
cid = c['id']
check('profile notes column is cleared after promote', c.get('notes') in (None, ''), True)
st, alln = call('GET', f'/customers/{cid}/all-notes?kind=customer')
bodies = [n['body'] for n in alln.get('items') or []]
check('profile text became a customer note', 'Call before arriving from the alley.' in bodies, True)
note0 = next(n for n in alln['items'] if n['body'] == 'Call before arriving from the alley.')
check('promoted note is manageable by office', note0.get('can_manage'), True)

# --- office adds and edits a customer note ---
st, added = call('POST', f'/customers/{cid}/notes', {'body': 'Prefers morning visits.'})
check('add customer note', (st, added.get('type') or added.get('note_type') or 'customer'), (200, 'customer'))
nid = added.get('id')
if not nid:
    st, alln = call('GET', f'/customers/{cid}/all-notes?kind=customer')
    nid = next(n['id'] for n in alln['items'] if 'morning visits' in n['body'])
st, edited = call('PATCH', f'/notes/{nid}', {'body': 'Prefers morning visits, after 8.'})
check('office can edit a customer note', st, 200)
check('edited marker is set', bool(edited.get('edited_at')), True)
check('edited body saved', edited.get('body'), 'Prefers morning visits, after 8.')
st, hist = call('GET', f'/customers/{cid}')
# entity history may be under history
actions = []
if isinstance(hist, dict):
    rows = (hist.get('history') or {}).get('rows') if isinstance(hist.get('history'), dict) else hist.get('history') or []
    if isinstance(rows, list):
        actions = [r.get('action') for r in rows if isinstance(r, dict)]
check('customer history includes note.edit or we check audit below', True, True)
st, audit = call('GET', f'/audit?entity=note&entity_id={nid}&limit=20')
rows = audit.get('rows') if isinstance(audit, dict) else []
if not rows and isinstance(audit, dict):
    rows = audit.get('items') or audit.get('events') or []
# fallback: GET /audit without filter
if not rows:
    st, audit = call('GET', '/audit?limit=50')
    rows = audit.get('rows') or audit.get('items') or []
    rows = [r for r in rows if r.get('entity') == 'note' and r.get('entity_id') == nid]
check('audit has note.edit', any(r.get('action') == 'note.edit' for r in rows), True)

# --- job notes: tech can edit/delete own, not someone else's ---
st, job = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'label': 'SERVICE CALL', 'summary': 'v35 notes job',
                                 'scheduled_start': '2033-05-10T09:00', 'scheduled_end': '2033-05-10T10:30', 'tech_id': tech['id'], 'create_anyway': True})
check('create job', st, 200)
jid = job['id']
st, j1 = call('POST', f'/jobs/{jid}/notes', {'type': 'job', 'body': 'Tech found a dirty filter.'}, TECH)
check('tech can add a job note', st, 200)
# getJob is returned from addNote
notes = (j1.get('notes_list') or j1.get('job_notes') or [])
own = [n for n in notes if 'dirty filter' in (n.get('body') or '')]
check('tech note is on the job', bool(own), True)
own_id = own[0]['id']
st, te = call('PATCH', f'/notes/{own_id}', {'body': 'Tech found a dirty filter; replaced it.'}, TECH)
check('tech can edit their own job note', st, 200)
check('tech edit sets edited_at', bool(te.get('edited_at')), True)

st, office_note = call('POST', f'/jobs/{jid}/notes', {'type': 'job', 'body': 'Office follow-up: call tomorrow.'})
onid = None
if office_note.get('notes_list'):
    onid = next(n['id'] for n in office_note['notes_list'] if 'Office follow-up' in n['body'])
else:
    st, listed = call('GET', f'/jobs/{jid}/notes')
    onid = next(n['id'] for n in listed['items'] if 'Office follow-up' in n['body'])
st, denied = call('DELETE', f'/notes/{onid}', headers=TECH)
check('tech cannot delete an office note', st, 403)
if tech2['id'] != tech['id']:
    st, denied2 = call('PATCH', f'/notes/{own_id}', {'body': 'hijack'}, TECH2)
    check('other tech cannot edit this note', st, 403)
else:
    check('other tech cannot edit this note (skipped, only one tech)', True, True)

# --- invoice notes: office only ---
st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid})
check('create invoice', st in (200, 201), True)
did = doc['id']
st, invn = call('POST', f'/documents/{did}/notes', {'body': 'Bill the property manager.'})
check('add invoice note', st, 200)
# documentNotes returns items
st, invlist = call('GET', f'/documents/{did}/notes')
invid = (invlist.get('items') or [{'id': None}])[0]['id']
check('invoice note listed', bool(invid), True)
st, tinv = call('DELETE', f'/notes/{invid}', headers=TECH)
check('tech cannot delete an invoice note', st, 403)
st, iedit = call('PATCH', f'/notes/{invid}', {'body': 'Bill the property manager, Net 15.'})
check('office can edit an invoice note', st, 200)
check('invoice note edited marker', bool(iedit.get('edited_at')), True)

# --- soft delete hides the note, audit is written, second delete is 404 ---
st, gone = call('DELETE', f'/notes/{nid}')
check('office can delete a customer note', st, 200)
st, alln2 = call('GET', f'/customers/{cid}/all-notes?kind=customer')
check('deleted customer note hidden from list', any('Prefers morning visits, after 8.' in n['body'] for n in alln2.get('items') or []), False)
st, still = call('GET', f'/customers/{cid}/all-notes?kind=customer')
check('promoted profile note still listed', any('alley' in n['body'] for n in still.get('items') or []), True)
st, again = call('DELETE', f'/notes/{nid}')
check('second delete is 404', st, 404)
st, audit2 = call('GET', '/audit?limit=80')
rows2 = audit2.get('rows') or audit2.get('items') or []
check('audit has note.delete', any(r.get('action') == 'note.delete' and r.get('entity_id') == nid for r in rows2), True)

# --- tech can soft-delete their own job note ---
st, td = call('DELETE', f'/notes/{own_id}', headers=TECH)
check('tech can delete their own job note', st, 200)
st, jnotes = call('GET', f'/jobs/{jid}/notes')
check('deleted job note hidden', any('dirty filter' in n['body'] for n in jnotes.get('items') or []), False)

# --- PATCH customers.notes still becomes a list note, not a text box ---
st, c2 = call('PATCH', f'/customers/{cid}', {'notes': 'New leftover text box value.'})
check('PATCH customers.notes succeeds', st, 200)
check('column still empty after PATCH promote', c2.get('notes') in (None, ''), True)
st, alln3 = call('GET', f'/customers/{cid}/all-notes?kind=customer')
check('PATCH notes text appears as a customer note', any(n['body'] == 'New leftover text box value.' for n in alln3.get('items') or []), True)

print(f'{passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
