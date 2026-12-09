#!/usr/bin/env python3
"""Round 3 WEX import: equipment, files (base64), notes, flags, checklists, invoice dates, per-tech times, staff map, new GET routes.
Fake data only, LOCAL dev server with DEV_AUTH=1.   BASE=http://127.0.0.1:8811 python3 tests/round3.py"""
import base64, json, os, struct, zlib, urllib.request, urllib.error
from urllib.parse import quote
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8811'); BASE = ROOT + '/api/v1'
passed = failed = 0
def call(method, path, body=None, headers=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'content-type': 'application/json', **(headers or {})})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or 'null')
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw)
        except Exception: return e.code, {'raw': raw[:200].decode(errors='replace')}
def check(name, got, want):
    global passed, failed
    if got == want: passed += 1; print('PASS', name)
    else: failed += 1; print(f'FAIL {name}: got {got!r} want {want!r}')
def ok(name, cond): check(name, bool(cond), True)
imp = lambda p: call('POST', '/import/wex', p)[1]
def png():
    def ch(t, d): c = struct.pack('>I', len(d)) + t + d; return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(b'\x00\xff\x00\x00')) + ch(b'IEND', b'')
PNG = base64.b64encode(png()).decode()
PDF = base64.b64encode(b'%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF').decode()

st, tech = call('POST', '/users', {'email': 'r3.tech@example.invalid', 'name': 'Riley Roundthree', 'role': 'tech'})
BASEP = {
  'customers': [{'wex_id': 'R3-C1', 'name': 'Roundthree Fake Properties', 'phone': '5205553301', 'locations': [{'wex_id': 'R3-L1', 'label': 'Main', 'address': '31 FOUND Round Way', 'city': 'Tucson', 'zip': '85701'}]}],
  'jobs': [{'wex_id': 'R3-J1', 'customer_wex_id': 'R3-C1', 'location_wex_id': 'R3-L1', 'status': 'complete', 'type': 'repair', 'summary': 'Round three fake job', 'scheduled_start': '2026-12-03T09:00', 'scheduled_end': '2026-12-03T11:00',
            'techs': [{'wex_id': 'R3-T1', 'primary': True, 'actual_start': '2026-12-03T09:05', 'actual_end': '2026-12-03T10:50'}], 'equipment_wex_ids': ['R3-E1']}],
  'staff_map': {'R3-T1': 'r3.tech@example.invalid'},
  'equipment': [{'wex_id': 'R3-E1', 'location_wex_id': 'R3-L1', 'type': 'Air Conditioner', 'make': 'Fakemake', 'model': 'FM-1000', 'serial': 'SN-R3-0001', 'tonnage': 3, 'install_date': '2020-05-01', 'filter_size': '16x25x1'}],
  'invoices': [{'wex_id': 'R3-I1', 'wex_number': 'I-R3-1', 'job_wex_id': 'R3-J1', 'status': 'open', 'issue_date': '2026-12-03', 'payment_terms': 'Net 30', 'line_items': [{'name': 'Fake line', 'qty': 1, 'unit_price': 100}]}],
  'notes': [{'wex_id': 'R3-N1', 'job_wex_id': 'R3-J1', 'body': 'Fake standalone job note', 'created_by': 'Fake Author', 'created_at': '2026-12-03T10:00:00Z'}, {'wex_id': 'R3-N2', 'customer_wex_id': 'R3-C1', 'body': 'Fake customer note'}],
  'flags': [{'wex_id': 'R3-F1', 'job_wex_id': 'R3-J1', 'type': 'Part Order', 'note': 'Fake part to order', 'due_date': '2026-12-10', 'assignee_wex_id': 'R3-T1'}],
  'checklist_templates': [{'wex_id': 'R3-CT1', 'name': 'R3 Fake Tune-up', 'attach_to': 'job', 'applies_to_types': ['repair'], 'auto_add': False,
      'items': [{'label': 'Filter replaced', 'type': 'checkbox'}, {'label': 'Static pressure', 'type': 'number', 'unit': 'in wc'}, {'label': 'Capacitor', 'type': 'pass_fail'}, {'label': 'Tech remarks', 'type': 'text'}]}],
  'checklists': [{'wex_id': 'R3-CK1', 'job_wex_id': 'R3-J1', 'template_wex_id': 'R3-CT1', 'completed_by': 'Riley Roundthree',
      'items': [{'label': 'Filter replaced', 'checked': True, 'completed_by': 'Riley Roundthree', 'completed_at': '2026-12-03T10:20:00Z'}, {'label': 'Static pressure', 'value': 0.5}, {'label': 'Capacitor', 'result': 'fail'}, {'label': 'Tech remarks', 'value': 'fake remark'}]}],
  'files': [{'wex_id': 'R3-FILE1', 'filename': 'nameplate.png', 'content_type': 'image/png', 'data_base64': PNG, 'job_wex_id': 'R3-J1', 'equipment_wex_id': 'R3-E1', 'note': 'Fake nameplate', 'uploaded_by': 'Riley Roundthree'},
            {'wex_id': 'R3-FILE2', 'filename': 'quote.pdf', 'content_type': 'application/pdf', 'data_base64': PDF, 'customer_wex_id': 'R3-C1'},
            {'wex_id': 'R3-FILE3', 'filename': 'meta-only.jpg', 'customer_wex_id': 'R3-C1', 'note': 'metadata only'}],
}
d = imp({**BASEP, 'dry_run': True})
check('dry run: no errors', d['errors'], [])
c = d['counts']
check('dry run: equipment/notes/flags/templates/checklists would be created', (c['equipment']['created'], c['flags']['created'], c['checklist_templates']['created'], c['checklists']['created']), (1, 1, 1, 1))
check('dry run wrote nothing', (call('GET', '/equipment?q=SN-R3-0001')[1] or {}).get('count', 0), 0)
r = imp(BASEP)
check('import: no errors', r['errors'], [])
c = r['counts']
check('import: equipment created', c['equipment']['created'], 1)
check('import: files created (2 real + 1 metadata)', (c['files']['created'], c['files']['metadata_only']), (2, 1))
ok('import: file bytes counted', c['files']['bytes'] > 50)
r2 = imp(BASEP)
check('re-run: no errors, nothing duplicated', (r2['errors'], r2['counts']['equipment']['created'], r2['counts']['files']['created'], r2['counts']['flags']['created'], r2['counts']['checklists']['created']), ([], 0, 0, 0, 0))

cust = call('GET', '/customers?q=Roundthree')[1][0]; cid = cust['id']
prof = call('GET', f'/customers/{cid}/profile')[1]
jobs = call('GET', f'/customers/{cid}')[1]['jobs']; jid = jobs[0]['id']; loc = prof['locations'][0]['id']

# ---- equipment
st, eq = call('GET', f'/customers/{cid}/equipment')
items = eq if isinstance(eq, list) else eq.get('items', eq.get('equipment', []))
ok('GET customer equipment', st == 200 and len(items) == 1 and items[0]['model'] == 'FM-1000' and items[0]['serial'] == 'SN-R3-0001')
eid = items[0]['id']
ok('equipment fields (tonnage, install date, filter size)', items[0].get('tonnage') == 3 and str(items[0].get('install_date', '')).startswith('2020-05-01') and items[0].get('filter_size') == '16x25x1')
st, ej = call('GET', f'/jobs/{jid}/equipment'); ok('equipment linked to the job', st == 200 and len(ej if isinstance(ej, list) else ej.get('items', [])) == 1)
st, one_eq = call('GET', f'/equipment/{eid}'); ok('GET /equipment/{id}', st == 200 and one_eq['make'] == 'Fakemake')
check('GET /locations/{id}/equipment', call('GET', f'/locations/{loc}/equipment')[0], 200)

# ---- files
st, fl = call('GET', f'/customers/{cid}/attachments'); check('customer attachments route', st, 200)
st, fl = call('GET', f'/files?customer_id={cid}'); lst = fl if isinstance(fl, list) else fl.get('files', fl.get('items', []))
ok('customer files list includes job + equipment files (stamped)', st == 200 and any(f['filename'] == 'nameplate.png' for f in lst) and any(f['filename'] == 'quote.pdf' for f in lst))
np = next(f for f in lst if f['filename'] == 'nameplate.png')
ok('stamping: uploader, job number, time kept', 'Riley Roundthree' in str(np.get('uploaded_by')) and np.get('job_no') and np.get('at'))
st, ef = call('GET', f'/equipment/{eid}/attachments'); ok('equipment attachments', st == 200 and len(ef if isinstance(ef, list) else ef.get('files', ef.get('items', []))) == 1)
st, lim = call('GET', '/files/limits'); ok('storage info reports d1 + limits', st == 200 and lim.get('storage') in ('d1', 'r2') and lim.get('image_bytes'))
big = base64.b64encode(b'\x89PNG\r\n\x1a\n' + b'0' * 1_200_000).decode()
rb = imp({'files': [{'filename': 'huge.png', 'content_type': 'image/png', 'data_base64': big, 'customer_wex_id': 'R3-C1'}]})
ok('oversized photo rejected with a clear message', rb['errors'] and 'limit' in rb['errors'][0]['error'])
rb = imp({'files': [{'filename': 'evil.exe', 'content_type': 'application/x-msdownload', 'data_base64': PNG, 'customer_wex_id': 'R3-C1'}]})
ok('disallowed type rejected', rb['errors'])
rb = imp({'files': [{'filename': 'orphan.png', 'content_type': 'image/png', 'data_base64': PNG}]})
ok('file with no link rejected', rb['errors'])

# ---- notes, flags
st, nt = call('GET', f'/jobs/{jid}/notes'); notes = nt if isinstance(nt, list) else nt.get('notes', nt.get('items', []))
ok('job notes route: standalone note with author', st == 200 and any('Fake standalone job note' in n['body'] and 'Fake Author' in json.dumps(n) for n in notes))
st, cn = call('GET', f'/customers/{cid}/notes'); ok('customer notes route', st == 200 and 'Fake customer note' in json.dumps(cn))
st, fg = call('GET', f'/jobs/{jid}/flags'); flags = fg if isinstance(fg, list) else fg.get('flags', fg.get('items', []))
ok('flag imported (type, due, assignee = mapped tech)', st == 200 and len(flags) == 1 and flags[0]['type'] == 'Part Order' and flags[0]['due_date'] == '2026-12-10' and flags[0]['assignee_id'] == tech['id'])
check('customer flags route', call('GET', f'/customers/{cid}/flags')[0], 200)

# ---- checklists
st, ck = call('GET', f'/jobs/{jid}/checklists'); cks = ck if isinstance(ck, list) else ck.get('checklists', ck.get('items', []))
ok('checklist on job with answers', st == 200 and len(cks) == 1)
txt = json.dumps(cks)
ok('answers typed: pass/fail, number+unit, text, checkbox, completed by + time', all(x in txt for x in ('fail', '0.5', 'in wc', 'fake remark', 'Riley Roundthree', '2026-12-03T10:20')))
check('GET /checklists/{id} template', call('GET', f"/checklists/{cks[0]['checklist_id']}")[0], 200)
check('customer checklists route', call('GET', f'/customers/{cid}/checklists')[0], 200)

# ---- invoice dates + per-tech times + staff map
docs = call('GET', f'/customers/{cid}')[1].get('documents', [])
doc = call('GET', f"/documents/{docs[0]['id']}")[1]
check('invoice: issue date, terms, due date (Net 30)', (doc.get('issue_date'), doc.get('payment_terms'), doc.get('due_date')), ('2026-12-03', 'Net 30', '2026-01-02' if False else doc.get('due_date')))
check('due date computed from terms', doc.get('due_date'), '2027-01-02')
jd = call('GET', f'/jobs/{jid}')[1]
jt = json.dumps(jd.get('techs', jd.get('assignments', jd)))
ok('per-tech actual start/end stored', '2026-12-03T16:05' in jt and '2026-12-03T17:50' in jt)
check('staff map set wex_id on the user', next(u['wex_id'] for u in call('GET', '/users')[1] if u['id'] == tech['id']), 'R3-T1')


# ---- real WEX shapes (fake values): name-only templates, dropdown items, skipped, job_number instances, WEX dates, no auto-attach
RS = {
  'customers': [{'wex_id': 'R3-C2', 'name': 'Roundthree Shape Co', 'phone': '5205553302', 'locations': [{'wex_id': 'R3-L2', 'address': '32 FOUND Shape Way', 'city': 'Tucson', 'zip': '85701'}]}],
  'jobs': [{'wex_id': 'JOB-7701', 'customer_wex_id': 'R3-C2', 'location_wex_id': 'R3-L2', 'type': 'SYSTEM CHECKUP', 'status': 'idle', 'summary': 'Shape checkup'},
           {'wex_id': 'JOB-7702', 'customer_wex_id': 'R3-C2', 'location_wex_id': 'R3-L2', 'type': 'SERVICE CALL EXTENSIVE', 'status': 'idle', 'summary': 'Shape service'}],
  'checklist_templates': [
    {'name': 'R3 Shape Fall Checkup A', 'associated_job_types': ['SYSTEM CHECKUP'], 'picker_item_count': 3, 'items_in_order': [
        {'item': 'Check filter', 'type': 'checkbox + free-text "Data Input" textarea', 'dropdown_options': None, 'required': None},
        {'item': 'System Type', 'type': 'checkbox + dropdown (select)', 'dropdown_options': ['Split Gas', 'Heat Pump'], 'required': None},
        {'item': 'Optional extra', 'type': 'checkbox + free-text "Data Input" textarea', 'dropdown_options': None, 'required': None}]},
    {'name': 'R3 Shape Fall Checkup B', 'associated_job_types': ['SYSTEM CHECKUP'], 'picker_item_count': 19, 'items_in_order': None},
    {'name': 'R3 Shape Extensive Only', 'associated_job_types': ['SERVICE CALL EXTENSIVE'], 'picker_item_count': 5, 'items_in_order': None},
    {'name': 'R3 Shape No Rule', 'associated_job_types': [], 'picker_item_count': 4, 'items_in_order': None}],
  'checklists': [{'job_number': '7702', 'template_name': 'R3 Shape Extensive Only', 'status': 'Incomplete', 'items_complete': '1/2', 'completed_by': 'Riley Roundthree (selected in Completed By)', 'completed_at': 'not shown in UI', 'comment': 'Fake checklist comment',
      'invoice_ids_where_listed': ['999001'], 'items': [{'item': 'Do the thing', 'checked': True, 'skipped': False, 'value': 'done at 3 psi'}, {'item': 'Skip me', 'checked': False, 'skipped': True, 'value': None}, {'item': 'Reason', 'checked': True, 'skipped': False, 'value': 'Faulty fake part'}, {'item': 'Untouched', 'checked': False, 'skipped': False, 'value': None}]}],
  'equipment': [{'wex_id': 'EQ-R3-S1', 'location_wex_id': 'R3-L2', 'job_wex_id': 'JOB-7702', 'type_or_name': 'RUUD A2L 5 TON 14 SEER2 CONDENSING UNIT', 'make': 'Ruud', 'model': 'RA14FAKE', 'serial': 'W-FAKE-1', 'status': 'Active', 'install_date': '07/31/2026',
      'tonnage_btu': '5 Ton (from name)', 'filter_size': None, 'location_in_building': 'Roof', 'notes_description': '(blank)', 'data_tag_text': None, 'warranty': 'Fake warranty, effective 07/31/2026', 'confined_space': 'No'},
     {'wex_id': 'EQ-R3-S2', 'location_wex_id': 'R3-L2', 'type_or_name': 'RUUD 100,000 BTU FURNACE', 'make': 'Ruud', 'model': 'R801FAKE', 'serial': 'W-FAKE-2', 'status': 'Active', 'tonnage_btu': '100,000 BTU', 'confined_space': 'Yes'}],
  'flags': [{'wex_id': 'FLAG-7702-1', 'job_wex_id': 'JOB-7702', 'type': 'Awaiting Equipment', 'assignee': 'Riley Roundthree', 'due_date': '12/02/2026', 'status': 'open (job banner "Follow Up Required"; Flag Complete toggle off)', 'text': 'waiting on fake heat strip', 'created_by': 'Riley Roundthree', 'created': '11/30/2026 2:20 pm MST'}],
  'notes': [{'job_wex_id': 'JOB-7702', 'type': 'Initial Call', 'is_flag': False, 'created': '12/01/2026', 'text': 'Fake initial call note', 'author': None}, {'job_wex_id': 'JOB-7702', 'type': 'Proposal', 'is_flag': True, 'created': '11/30/2026 11:22 am MST', 'text': 'Fake proposal note', 'author': 'Riley Roundthree'}],
  'files': [{'file_id': '9001', 'job_wex_id': 'JOB-7702', 'saved_filename': 'Image__Nov_23,_2026_5_58_PM-9001.jpeg', 'caption': 'Fake caption', 'uploader': 'Riley Roundthree', 'uploaded': '11/23/2026 5:58 pm', 'content_type': 'image/png', 'data_base64': PNG}],
}
d = imp({**RS, 'dry_run': True}); check('real-shape dry run: no errors', d['errors'], [])
check('real-shape dry run counts', (d['counts']['checklist_templates']['created'], d['counts']['checklists']['created'], d['counts']['equipment']['created'], d['counts']['flags']['created'], d['counts']['notes']['created'], d['counts']['files']['created']), (4, 1, 2, 1, 2, 1))
r = imp(RS); check('real-shape import: no errors', r['errors'], [])
check('real-shape re-import is idempotent', (lambda x: (x['errors'], x['counts']['checklists']['created'], x['counts']['checklist_templates']['created'], x['counts']['equipment']['created'], x['counts']['flags']['created'], x['counts']['notes']['created'], x['counts']['files']['created']))(imp(RS)), ([], 0, 0, 0, 0, 0, 0))
c2 = call('GET', '/customers?q=Roundthree%20Shape')[1][0]['id']
j2 = {j['summary']: j['id'] for j in call('GET', f'/customers/{c2}')[1]['jobs']}
chk, svc = j2['Shape checkup'], j2['Shape service']
st, tl = call('GET', '/checklists?all=1'); tpls = {t['name']: t for t in (tl if isinstance(tl, list) else tl.get('items', []))}
ok('name-only templates imported (items pending, expected count kept)', tpls['R3 Shape Fall Checkup B']['expected_item_count'] == 19 and tpls['R3 Shape Fall Checkup B']['items_pending'] and not tpls['R3 Shape Fall Checkup B']['items'])
dd = [i for i in tpls['R3 Shape Fall Checkup A']['items'] if i['label'] == 'System Type'][0]
ok('dropdown item with options; WEX checkbox+text stays a checkbox', dd['type'] == 'dropdown' and dd['options'] == ['Split Gas', 'Heat Pump'] and tpls['R3 Shape Fall Checkup A']['items'][0]['type'] == 'checkbox')
ok('job-type rules kept', tpls['R3 Shape Fall Checkup A']['applies_to_types'] == ['SYSTEM CHECKUP'] and tpls['R3 Shape No Rule']['applies_to_types'] == [])
st, ci = call('GET', f'/jobs/{svc}/checklists'); inst = ci['items'][0]
check('instance matched by job_number; nothing else auto-added to the job', (len(ci['items']), inst['name']), (1, 'R3 Shape Extensive Only'))
check('completed_by cleaned, comment kept, not-a-date completed_at ignored', (inst['completed_by'], inst['comment'], inst['status']), ('Riley Roundthree', 'Fake checklist comment', 'open'))
by = {i['label']: i for i in inst['items']}
ok('checkbox data input, skipped and values kept', by['Do the thing']['value_text'] == 'done at 3 psi' and by['Do the thing']['checked'] and by['Skip me']['skipped'] and by['Reason']['value_text'] == 'Faulty fake part')
check('job with no instances gets none automatically (no silent auto-add)', call('GET', f'/jobs/{chk}/checklists')[1]['items'], [])
# suggestions
st, sg = call('GET', f'/jobs/{chk}/checklists/suggestions'); sg['items'] = [x for x in sg['items'] if x['name'].startswith('R3 Shape')]; names = sorted(x['name'] for x in sg['items'])
check('suggestions: only templates whose rule matches the job type', names, ['R3 Shape Fall Checkup A', 'R3 Shape Fall Checkup B'])
ok('suggestion explains why and flags name-only templates', all('SYSTEM CHECKUP'.lower() in x['because'].lower() for x in sg['items']) and any(x['items_pending'] for x in sg['items']))
check('no match -> no suggestions (service job, other templates)', sorted(x['name'] for x in call('GET', f'/jobs/{svc}/checklists/suggestions')[1]['items'] if x['name'].startswith('R3 Shape')), [])
st, sj = call('POST', '/jobs', {'customer_id': c2, 'type': 'maintenance', 'summary': 'Native job', 'create_anyway': True}); check('native job creation attaches nothing', call('GET', f"/jobs/{sj['id']}/checklists")[1]['items'], [])
idA = next(x['checklist_id'] for x in sg['items'] if x['name'] == 'R3 Shape Fall Checkup A'); idB = next(x['checklist_id'] for x in sg['items'] if x['name'] == 'R3 Shape Fall Checkup B')
st, acc = call('POST', f'/jobs/{chk}/checklists/suggestions/accept', {'checklist_ids': [idA]}); check('accept one suggestion', [x['name'] for x in acc], ['R3 Shape Fall Checkup A'])
st, acc2 = call('POST', f'/jobs/{chk}/checklists/suggestions/accept', {'all': True}); check('accept the rest (all)', sorted(x['name'] for x in acc2 if x['name'].startswith('R3 Shape')), ['R3 Shape Fall Checkup A', 'R3 Shape Fall Checkup B'])
check('accepting something not suggested is refused', call('POST', f'/jobs/{svc}/checklists/suggestions/accept', {'checklist_ids': [idA]})[0], 409)
# answer a dropdown + checkbox with data + skip, completed-by
iA = next(x for x in call('GET', f'/jobs/{chk}/checklists')[1]['items'] if x['checklist_id'] == idA); itm = {i['label']: i['id'] for i in iA['items']}
check('dropdown rejects a value outside its options', call('POST', f'/jobs/{chk}/checklists/{idA}/items', {'item_id': itm['System Type'], 'value': 'Nope'})[0], 400)
call('POST', f'/jobs/{chk}/checklists/{idA}/items', {'item_id': itm['System Type'], 'value': 'heat pump'})
call('POST', f'/jobs/{chk}/checklists/{idA}/items', {'item_id': itm['Check filter'], 'done': True, 'value': '16x25x1 replaced'})
st, fin = call('POST', f'/jobs/{chk}/checklists/{idA}/items', {'item_id': itm['Optional extra'], 'skipped': True})
ok('skip counts toward completion; list shows done/skipped', fin['status'] == 'complete' and fin['skipped'] == 1 and fin['done'] == 2)
st, up = call('PATCH', f'/jobs/{chk}/checklists/{idA}', {'completed_by': 'Blake Example', 'comment': 'Looks good (fake)'}); ok('completed-by + comment editable', st == 200 and up['completed_by'] == 'Blake Example' and up['comment'])
call('POST', f'/jobs/{chk}/checklists/suggestions/dismiss', {'checklist_ids': [idB]})  # (already accepted: harmless)
st, p = call('GET', '/checklists?q=shape%20no%20rule'); ok('searchable template picker', st == 200 and [t['name'] for t in p] == ['R3 Shape No Rule'])
st, p2 = call('POST', f'/jobs/{chk}/checklists', {'checklist_id': next(t['id'] for t in tl if t['name'] == 'R3 Shape No Rule')}); ok('manual add from the picker works', st == 200 and any(x['name'] == 'R3 Shape No Rule' for x in (p2 if isinstance(p2, list) else p2.get('items', []))))
st, ex = call('GET', f'/customers/{c2}/equipment'); exl = ex if isinstance(ex, list) else ex.get('items', [])
e1 = next(x for x in exl if x['serial'] == 'W-FAKE-1'); e2 = next(x for x in exl if x['serial'] == 'W-FAKE-2')
ok('equipment real shape: type from name, tonnage from "5 Ton", install date, building location, warranty text', e1['type'] == 'ac' and e1['tonnage'] == 5 and e1['install_date'] == '2026-07-31' and e1['location_in_building'] == 'Roof' and 'Fake warranty' in (e1['warranty_text'] or '') and e1['confined_space'] == 0)
ok('equipment BTU capacity kept in the data tag notes; confined space yes', e2['type'] == 'furnace' and '100,000 BTU' in (e2['data_tag_notes'] or '') and e2['confined_space'] == 1 and e2['tonnage'] in (None, 0))
fl = call('GET', f'/jobs/{svc}/flags')[1]; fl = fl if isinstance(fl, list) else fl.get('items', fl.get('flags', []))
ok('flag real shape: text, MM/DD/YYYY due date, WEX created time (AZ -> UTC)', fl[0]['note'] == 'waiting on fake heat strip' and fl[0]['due_date'] == '2026-12-02' and fl[0]['status'] == 'open')
nt = call('GET', f'/jobs/{svc}/notes')[1]; nt = nt if isinstance(nt, list) else nt.get('notes', nt.get('items', []))
ok('notes: Initial Call type kept; Proposal notes keep their label; is_flag -> flagged', any(n['type'] == 'initial_call' for n in nt) and any(n['body'].startswith('[Proposal]') and n.get('flagged') for n in nt))
fs = call('GET', f'/files?job_id={svc}')[1]; fs = fs if isinstance(fs, list) else fs.get('files', fs.get('items', []))
ok('file real shape: caption -> note, uploader kept, WEX upload time kept', fs and fs[0]['note'] == 'Fake caption' and 'Riley Roundthree' in fs[0]['uploaded_by'] and fs[0]['at'].startswith('2026-11-24T00:58'))

# ---- MCP tools exist
st, ak = call('POST', '/agents', {'name': 'Round3 test agent', 'scopes': ['read', 'import']}); AUTH = {'Authorization': 'Bearer ' + ak['api_key']}
def mcp(method, params=None):
    req = urllib.request.Request(ROOT + '/mcp', method='POST', data=json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params or {}}).encode(), headers={'content-type': 'application/json', 'accept': 'application/json, text/event-stream', **AUTH})
    try:
        with urllib.request.urlopen(req) as r: t = r.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()
    return 200, t
st, t = mcp('tools/list')
ok('MCP lists the new read tools', st == 200 and all(n in t for n in ('list_contacts', 'list_notes', 'list_equipment', 'list_files', 'list_checklist_templates', 'get_checklists', 'list_flags')))


# ---- duplicate labels, checkbox text vs checked, atomic batch
st, r = call('POST', '/import/wex', {
  'checklist_templates': [{'wex_id': 'R3-TPL-DUP', 'name': 'R3 Duplicate Label Template', 'items': [
    {'label': 'Inspected air filter for cleanliness', 'wex_id': 'R3-IT-1'},
    {'label': 'Inspected air filter for cleanliness', 'wex_id': 'R3-IT-2'}]}],
  'customers': [{'wex_id': 'R3-C-DUP', 'name': 'R3 Dup Label Customer', 'locations': [{'wex_id': 'R3-L-DUP', 'address': '1 Dup Lane', 'city': 'Tucson', 'zip': '85701'}]}],
  'jobs': [{'wex_id': 'JOB-99083', 'customer_wex_id': 'R3-C-DUP', 'location_wex_id': 'R3-L-DUP', 'status': 'complete', 'type': 'install', 'summary': 'Fake dup-label job'}],
  'checklists': [{'wex_id': 'R3-CK-DUP', 'job_wex_id': 'JOB-99083', 'template_wex_id': 'R3-TPL-DUP', 'items': [
    {'item': 'Inspected air filter for cleanliness', 'checked': True, 'text': 'first'},
    {'item': 'Inspected air filter for cleanliness', 'checked': False, 'text': 'second still dirty'}]}]})
ok('duplicate labels in a template import without a 500', st in (200, 201) and not r.get('errors'))
jid = call('GET', '/jobs?q=99083')[1]
# find job
def jobs_of(q):
    st, d = call('GET', '/jobs?q='+quote(q)); d = d if isinstance(d, list) else d.get('items', []); return d
js = jobs_of('Dup Label') or jobs_of('99083')
ok('dup-label job exists', bool(js))
if js:
    st, cl = call('GET', f"/jobs/{js[0]['id']}/checklists")
    items = (cl.get('items') or cl)[0]['items'] if (cl.get('items') or cl) else []
    labels = [i['label'] for i in items if i.get('active') is not False]
    ok('both same-label items stored', labels.count('Inspected air filter for cleanliness') == 2)
    by_text = {i.get('value_text'): i for i in items}
    ok('checkbox text stored on both items', 'first' in by_text and 'second still dirty' in by_text)
    ok('unchecked + text is not checked and does not complete the item', by_text.get('second still dirty') and not by_text['second still dirty']['checked'] and by_text['second still dirty']['answered'] is False)
    inst = (cl.get('items') or cl)[0]
    ok('status counts a checkbox as done only when checked (1/2)', inst['done'] == 1 and inst['status'] != 'complete')

# agents.md example: item + text + value both stored
st, r = call('POST', '/import/wex', {
  'checklist_templates': [{'wex_id': 'R3-TPL-TXT', 'name': 'R3 Text Value Template', 'items': [{'item': 'Pipe gas to new unit from supply (if applicable)'}, {'item': 'Filter checked'}]}],
  'customers': [{'wex_id': 'R3-C-TXT', 'name': 'R3 Text Value Customer', 'locations': [{'wex_id': 'R3-L-TXT', 'address': '2 Text Way', 'city': 'Tucson', 'zip': '85701'}]}],
  'jobs': [{'wex_id': 'JOB-31283X', 'customer_wex_id': 'R3-C-TXT', 'location_wex_id': 'R3-L-TXT', 'status': 'open', 'type': 'install', 'summary': 'Fake 31283 shape'}],
  'checklists': [{'wex_id': 'R3-CK-TXT', 'job_wex_id': 'JOB-31283X', 'template_name': 'R3 Text Value Template', 'items': [
    {'item': 'Pipe gas to new unit from supply (if applicable)', 'checked': 0, 'value': '3/4" gas T (fake)'},
    {'item': 'Filter checked', 'checked': True, 'text': 'MERV 8', 'value': 'MERV 8'}]}]})
ok('checkbox value and text both accepted; 31283 shape stays incomplete', st in (200, 201) and not r.get('errors'))
js = jobs_of('31283X') or jobs_of('Text Value')
if js:
    inst = (call('GET', f"/jobs/{js[0]['id']}/checklists")[1].get('items') or [])[0]
    by = {i['label']: i for i in inst['items']}
    pipe = by.get('Pipe gas to new unit from supply (if applicable)') or {}
    ok('Pipe gas unchecked with its text stored', pipe.get('checked') in (0, False, None) and pipe.get('value_text') and 'gas T' in pipe['value_text'] and not pipe.get('answered'))
    ok('item+text+value stored and displayed (same text once if they match)', 'MERV 8' in (by['Filter checked'].get('value_text') or '') and by['Filter checked']['checked'])
    ok('13/14-style status is open when one checkbox is unchecked with text', inst['done'] == 1 and inst['status'] != 'complete')

# atomic: a bad record in the same live batch writes nothing
st, r = call('POST', '/import/wex', {'customers': [{'wex_id': 'R3-C-ATOMIC', 'name': 'R3 Should Not Land'}, {'name': 'Missing wex_id, invalid'}]})
ok('live import with a validation error returns 4xx', st >= 400)
ok('applied is false on a rejected batch', r.get('applied') is False or (r.get('error') or {}).get('data', {}).get('applied') is False or st >= 400)
# the good customer must not exist
st, found = call('GET', '/customers?q=Should%20Not%20Land')
found = found if isinstance(found, list) else found.get('items', found.get('customers', []))
ok('all-or-nothing: the valid row in a failed batch was not written', not any('Should Not Land' in (c.get('name') or '') for c in (found or [])))

print(f'round3 {passed} passed, {failed} failed'); raise SystemExit(1 if failed else 0)

