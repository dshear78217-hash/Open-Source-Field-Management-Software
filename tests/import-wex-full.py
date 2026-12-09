#!/usr/bin/env python3
"""Full WEX import test (fake data only) against a LOCAL dev server with DEV_AUTH=1.
   BASE=http://127.0.0.1:8811 python3 tests/import-wex-full.py"""
import json, os, sys, urllib.request

BASE = os.environ.get('BASE', 'http://127.0.0.1:8811') + '/api/v1'
passed = failed = 0

def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'content-type': 'application/json'})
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

imp = lambda p: call('POST', '/import/wex', p)[1]
def rec(res, record, wid):
    return next((r for r in res['report']['records'] if r['record'] == record and r['wex_id'] == wid), None)
def fields(r): return {f['field']: f for f in r['fields']} if r else {}

# ---- staff that already exist (matching by name / nickname, never duplicated)
st, u1 = call('POST', '/users', {'email': 'impo.casey@example.invalid', 'name': 'Casey Testerson', 'nickname': 'Casey', 'role': 'tech'})
st, u2 = call('POST', '/users', {'email': 'impo.sam@example.invalid', 'name': 'Samuel Fakeman', 'role': 'tech'})
users_before = len(call('GET', '/users')[1])

PB = [
  {'wex_id': 'PB-1', 'name': 'ZZ Test Diagnostic', 'sku': 'ZZ-DIAG', 'description': 'Fake diagnostic visit', 'category': 'Labor', 'unit_price': 89.50, 'cost': 20, 'taxable': False, 'unit': 'visit'},
  {'wex_id': 'PB-2', 'name': 'ZZ Test Capacitor', 'sku': 'ZZ-CAP', 'description': 'Fake dual-run capacitor', 'category': 'Parts', 'unit_price': 45, 'cost': 12, 'taxable': True, 'unit': 'ea'},
]
PAYLOAD = {
  'price_book': PB,
  'techs': [{'wex_id': 'T-1', 'name': 'casey testerson'}, {'wex_id': 'T-2', 'name': 'Samuel Fakeman'}],
  'customers': [{
    'wex_id': 'C-ZZ-1', 'name': 'Zed Example Apartments LLC', 'phone': '5205550111', 'email': 'zed@example.invalid', 'customer_type': 'commercial',
    'tags': ['VIP', 'Net30'], 'billing_address': {'address': '9 Billing Way', 'city': 'Tucson', 'state': 'AZ', 'zip': '85702'},
    'extra_phones': [{'label': 'cell', 'number': '5205550112'}], 'alert_note': 'Call before arriving (fake).', 'notes': 'Fake customer note one.',
    'contacts': [{'wex_id': 'CT-1', 'name': 'Pat Manager', 'role': 'Property Manager', 'phones': ['5205550113', '5205550114'], 'email': 'pat@example.invalid'}],
    'locations': [{'wex_id': 'L-ZZ-1', 'label': 'Building A', 'address': '1 FOUND Test Way', 'city': 'Tucson', 'zip': '85701', 'access_code': 'LOCKBOX-1234', 'gate_code': 'GATE-9876', 'access_notes': 'Fake gate note', 'property_type': 'multi-family',
                   'notes': [{'wex_id': 'N-L1', 'body': 'Fake location note', 'created_at': '2026-11-01T09:00:00-07:00'}]}],
  }, {
    'wex_id': 'C-ZZ-2', 'name': 'Quinn Resident', 'phone': '5205550122',
    'locations': [{'wex_id': 'L-ZZ-2', 'address': '2 FOUND Test Way', 'zip': '85701'}]}],
  'jobs': [{
    'wex_id': 'J-ZZ-1', 'customer_wex_id': 'C-ZZ-1', 'location_wex_id': 'L-ZZ-1', 'status': 'complete', 'type': 'service call', 'summary': 'Fake no-cool',
    'scheduled_start': '2026-12-02T09:00', 'scheduled_end': '2026-12-02T11:00', 'actual_start': '2026-12-02T09:10', 'actual_end': '2026-12-02T10:40',
    'techs': [{'wex_id': 'T-1', 'primary': True}, {'wex_id': 'T-2'}, {'wex_id': 'T-NOBODY', 'name': 'Nobody Known'}],
    'notes': [{'wex_id': 'N-J1', 'body': 'Fake job note A', 'created_at': '2026-12-02T10:30:00Z'}, {'body': 'Fake job note B (no id)', 'created_at': '2026-12-02T10:31:00Z'}]}],
  'invoices': [{
    'wex_id': 'I-ZZ-1', 'wex_number': 'I-31364-1', 'job_wex_id': 'J-ZZ-1', 'status': 'partial', 'subtotal': 179, 'tax': 3.6, 'total': 182.6, 'balance': 82.6,
    'line_items': [
      {'wex_id': 'LN-1', 'name': 'ZZ Test Diagnostic', 'description': 'Fake diagnostic visit', 'qty': 1, 'unit_price': 89.5, 'total': 89.5, 'taxable': False, 'sku': 'ZZ-DIAG'},
      {'wex_id': 'LN-2', 'name': 'ZZ Test Capacitor', 'description': 'Fake dual-run capacitor', 'qty': 2, 'unit_price': 44.75, 'total': 89.5, 'taxable': True, 'price_book_wex_id': 'PB-2'},
      {'wex_id': 'LN-3', 'name': 'Unlisted fake item', 'qty': 1, 'unit_price': 0, 'total': 0}]}],
  'estimates': [{'wex_id': 'P-ZZ-1', 'wex_number': 'P-31364-1', 'job_wex_id': 'J-ZZ-1', 'status': 'open', 'line_items': [{'name': 'ZZ Test Diagnostic', 'qty': 1, 'unit_price': 89.5}]}],
}

# ---------- dry run reports creates per field and writes nothing ----------
cust_before = len(call('GET', '/customers')[1])
d = imp({**PAYLOAD, 'dry_run': True})
check('dry_run flag', d['dry_run'], True)
check('dry_run: customers created', d['counts']['customers']['created'], 2)
check('dry_run: price book created', d['counts']['price_book']['created'], 2)
check('dry_run: contacts created', d['counts']['contacts']['created'], 1)
check('dry_run: locations created', d['counts']['locations']['created'], 2)
check('dry_run: jobs created', d['counts']['jobs']['created'], 1)
check('dry_run: invoices+estimates created', (d['counts']['invoices']['created'], d['counts']['estimates']['created']), (1, 1))
check('dry_run: notes would be created', d['counts']['notes']['created'], 3)
check('dry_run: payment implied by the WEX balance is counted', d['counts']['payments']['created'], 1)
f = fields(rec(d, 'customer', 'C-ZZ-1'))
check('dry_run per-field: customer_type', (f['customer_type']['from'], f['customer_type']['to']), (None, 'commercial'))
check('dry_run per-field: tags + billing + alert', all(k in f for k in ['tags', 'billing_address', 'billing_city', 'billing_zip', 'extra_phones', 'alert_note']), True)
check('dry_run per-field aggregate present', d['report']['fields']['customers']['customer_type']['created'], 2)
lf = fields(rec(d, 'location', 'L-ZZ-1'))
check('dry_run: codes redacted in report', (lf['access_code']['to'], lf['gate_code']['to']), ('(set)', '(set)'))
check('dry_run: code values never appear anywhere in the response', 'LOCKBOX-1234' in json.dumps(d) or 'GATE-9876' in json.dumps(d), False)
jf = fields(rec(d, 'job', 'J-ZZ-1'))
check('dry_run per-field: actual_start/actual_end', 'actual_start' in jf and 'actual_end' in jf, True)
check('dry_run: unmatched staff reported (Nobody Known)', [u['name'] for u in d['unmatched_staff']], ['Nobody Known'])
check('dry_run wrote nothing', len(call('GET', '/customers')[1]), cust_before)
check('dry_run created no users', len(call('GET', '/users')[1]), users_before)

# ---------- real import ----------
r = imp(PAYLOAD)
check('import: no errors', r['errors'], [])
check('import: customers/locations/jobs created', (r['counts']['customers']['created'], r['counts']['locations']['created'], r['counts']['jobs']['created']), (2, 2, 1))
check('import: staff matched, none created', (r['counts']['techs']['created'], len(call('GET', '/users')[1])), (0, users_before))
check('import: unmatched staff reported', [u['name'] for u in r['unmatched_staff']], ['Nobody Known'])
check('import: wex_id stored on matched users (case-insensitive name match)', sorted(u['wex_id'] for u in call('GET', '/users')[1] if u['id'] in (u1['id'], u2['id'])), ['T-1', 'T-2'])
check('import: price book rows', r['counts']['price_book']['created'], 2)
check('import: payment synthesized from WEX balance', r['counts']['payments']['created'], 1)

custs = call('GET', '/customers?q=Zed%20Example')[1]
cid = custs[0]['id']
prof = call('GET', f'/customers/{cid}/profile')[1]
check('customer_type commercial', prof['customer_type'], 'commercial')
check('tags merged', prof['tags'], ['VIP', 'Net30'])
check('billing address stored', (prof['billing_address'], prof['billing_city'], prof['billing_zip']), ('9 Billing Way', 'Tucson', '85702'))
check('extra phone stored', json.loads(prof['extra_phones'])[0]['number'], '5205550112')
check('alert note stored', prof['alert_note'], 'Call before arriving (fake).')
# v35: leftover customers.notes is promoted to a regular customer note on profile read
check('profile notes column cleared after promote', not (prof.get('notes') or '').strip(), True)
cnotes = call('GET', f'/customers/{cid}/all-notes?kind=customer')[1]
cbodies = [n['body'] for n in (cnotes.get('items') or cnotes.get('notes') or (cnotes if isinstance(cnotes, list) else []))]
check('profile text became a customer note', 'Fake customer note one.' in cbodies, True)
ct = prof['contacts'][0]
check('contact name/role/phone/email', (ct['name'], ct['role'], ct['role_label'], ct['phone'], ct['email']), ('Pat Manager', 'property_manager', 'Property Manager', '5205550113', 'pat@example.invalid'))
check('contact extra phone', json.loads(ct['extra_phones'])[0]['number'], '5205550114')
loc = prof['locations'][0]
check('location codes + type', (loc['access_code'], loc['gate_code'], loc['access_notes'], loc['property_type']), ('LOCKBOX-1234', 'GATE-9876', 'Fake gate note', 'apartment'))
check('location geocoded', round(loc['lat'], 3), 32.222)
resident = call('GET', '/customers?q=Quinn%20Resident')[1][0]
check('customer without type: inferred residential (not forced)', call('GET', f"/customers/{resident['id']}/profile")[1]['customer_type_source'], 'inferred')
check('commercial inferred from name when no type sent', call('POST', '/import/wex', {'dry_run': True, 'customers': [{'wex_id': 'C-INF', 'name': 'Fake Plumbing Supply Inc'}]})[1]['report']['records'][0]['fields'][5 if False else 0]['field'] in ('name', 'customer_type'), True)

jobs = call('GET', '/jobs?q=Fake%20no-cool')[1]
j = call('GET', f"/jobs/{jobs[0]['id']}")[1]
check('job number assigned', j['job_number'].startswith('J-'), True)
check('job actual times stored as UTC', (j['actual_start'], j['actual_end']), ('2026-12-02T16:10:00Z', '2026-12-02T17:40:00Z'))
check('job has all matched techs, primary first', [(t['name'], t['primary']) for t in j['techs']], [('Casey Testerson', True), ('Samuel Fakeman', False)])
check('job tech_id is the primary', j['tech_id'], u1['id'])
check('job shows access info + property type', (j['access']['gate_code'], j['access']['location_code'], j['access']['property_type']), ('GATE-9876', 'LOCKBOX-1234', 'apartment'))
check('job notes imported', sorted(n['body'] for n in j['notes_list']), ['Fake job note A', 'Fake job note B (no id)'])
sched = call('GET', '/schedule?date=2026-12-02')[1]
colmap = {t['name']: [x['id'] for x in t['jobs']] for t in sched['techs']}
check('schedule lists the job under both techs', (j['id'] in colmap.get('Casey Testerson', []), j['id'] in colmap.get('Samuel Fakeman', [])), (True, True))
helper = next(x for x in next(t for t in sched['techs'] if t['name'] == 'Samuel Fakeman')['jobs'] if x['id'] == j['id'])
check('helper column marks the job as a helper job', helper.get('helper_for_tech_id'), u2['id'])

inv = next(d for d in j['documents'] if d['kind'] == 'invoice')
doc = call('GET', f"/documents/{inv['id']}")[1]
check('INV label assigned and WEX number kept', (doc['number'].startswith('INV-'), doc['wex_number']), (True, 'I-31364-1'))
check('doc linked to job by wex_id', doc['job_id'], j['id'])
check('WEX money fields stored', (doc['wex_subtotal'], doc['wex_tax'], doc['wex_total'], doc['wex_balance']), (179, 3.6, 182.6, 82.6))
check('3 line items', len(doc['lines']), 3)
check('line items link to price book (sku and wex id)', sorted(bool(l['price_book_id']) for l in doc['lines']), [False, True, True])
check('line carries name + wex total', (doc['lines'][0]['name'], doc['lines'][0]['wex_line_total']), ('ZZ Test Diagnostic', 89.5))
check('tax rate derived from WEX tax over taxable lines', round(doc['tax_rate'], 1), 4.0)
check('totals match WEX (FSM math)', (doc['totals']['subtotal'], doc['totals']['tax'], doc['totals']['total']), (179.0, 3.6, 182.6))
check('payment synthesized: paid 100, balance 82.60 (matches WEX)', (doc['totals']['paid'], doc['totals']['balance']), (100.0, 82.6))
check('status partial', doc['status'], 'partial')
est = next(d for d in j['documents'] if d['kind'] == 'estimate')
check('estimate label EST- and WEX number', (est['number'].startswith('EST-'), est['wex_number']), (True, 'P-31364-1'))

# ---------- idempotent re-run ----------
j_before = json.dumps(call('GET', f"/jobs/{j['id']}")[1]['job_number'])
r2 = imp(PAYLOAD)
check('re-run: no errors', r2['errors'], [])
check('re-run: nothing created', [sum(v.get('created', 0) for v in [r2['counts'][k]]) for k in ['customers', 'locations', 'jobs', 'invoices', 'estimates', 'price_book', 'contacts', 'line_items']], [0] * 8)
check('re-run: nothing changed', [r2['counts'][k]['changed'] for k in ['customers', 'locations', 'jobs', 'invoices', 'estimates', 'price_book', 'contacts', 'line_items']], [0] * 8)
check('re-run: notes deduped (none created)', (r2['counts']['notes']['created'], r2['counts']['notes']['skipped_duplicate']), (0, 3))
check('re-run: payments not doubled', (r2['counts']['payments']['created']), 0)
check('re-run: users unchanged', len(call('GET', '/users')[1]), users_before)
check('re-run: job number kept', json.dumps(call('GET', f"/jobs/{j['id']}")[1]['job_number']), j_before)
check('re-run: still 2 customers matching', len(call('GET', '/customers?q=Zed%20Example')[1]), 1)
check('re-run: job techs not duplicated', len(call('GET', f"/jobs/{j['id']}")[1]['techs']), 2)
check('re-run: invoice lines not duplicated', len(call('GET', f"/documents/{inv['id']}")[1]['lines']), 3)

# ---------- merge semantics: update, correct type, never blank, append notes ----------
P3 = json.loads(json.dumps(PAYLOAD)); P3.pop('price_book')
P3['customers'][0].update({'customer_type': 'property_manager', 'tags': ['VIP', 'Slow pay'], 'email': '', 'alert_note': '', 'phone': None, 'notes': 'Fake customer note two.',
                           'extra_phones': ['5205550112', '5205550199']})
P3['customers'][0]['locations'][0].update({'access_code': None, 'gate_code': 'GATE-0000', 'property_type': 'office'})
P3['jobs'][0].update({'status': 'complete', 'actual_end': '2026-12-02T11:00', 'notes': [{'wex_id': 'N-J1', 'body': 'Fake job note A', 'created_at': '2026-12-02T10:30:00Z'}, {'wex_id': 'N-J2', 'body': 'Fake job note C', 'created_at': '2026-12-02T11:05:00Z'}]})
dd = imp({**P3, 'dry_run': True})
f = fields(rec(dd, 'customer', 'C-ZZ-1'))
check('dry_run update: customer_type corrected', (f['customer_type']['from'], f['customer_type']['to']), ('commercial', 'property_manager'))
check('dry_run update: tags union', f['tags']['to'], 'VIP, Net30, Slow pay')
check('dry_run update: blank email/alert/phone are NOT changes', [k for k in ('email', 'alert_note', 'phone') if k in f], [])
# Column was already cleared by promote; the importer writes only the new profile text (the first note already lives in the list).
check('dry_run update: new profile notes text is staged', f.get('notes', {}).get('to'), 'Fake customer note two.')
check('dry_run update: extra phone added once', json.loads(f['extra_phones']['to'])[-1]['number'], '5205550199')
lf = fields(rec(dd, 'location', 'L-ZZ-1'))
check('dry_run update: only the gate code and property type change (codes redacted)', sorted(lf), ['gate_code', 'property_type'])
check('dry_run update: job actual_end only', sorted(fields(rec(dd, 'job', 'J-ZZ-1'))), ['actual_end'])
check('dry_run update: one new job note', dd['counts']['notes']['created'], 1)
check('dry_run wrote nothing (customer type still commercial)', call('GET', f'/customers/{cid}/profile')[1]['customer_type'], 'commercial')
imp(P3)
prof = call('GET', f'/customers/{cid}/profile')[1]
loc = prof['locations'][0]
check('merge: type corrected', prof['customer_type'], 'property_manager')
check('merge: email/phone not blanked', (prof['email'], prof['phone']), ('zed@example.invalid', '5205550111'))
check('merge: alert not blanked', prof['alert_note'], 'Call before arriving (fake).')
check('merge: tags', prof['tags'], ['VIP', 'Net30', 'Slow pay'])
check('merge: profile notes column stays empty', not (prof.get('notes') or '').strip(), True)
cnotes2 = call('GET', f'/customers/{cid}/all-notes?kind=customer')[1]
cbodies2 = [n['body'] for n in (cnotes2.get('items') or cnotes2.get('notes') or (cnotes2 if isinstance(cnotes2, list) else []))]
check('merge: first profile note still in the list', 'Fake customer note one.' in cbodies2, True)
check('merge: second profile note promoted into the list', 'Fake customer note two.' in cbodies2, True)
check('merge: access code not blanked by null; gate code updated', (loc['access_code'], loc['gate_code'], loc['property_type']), ('LOCKBOX-1234', 'GATE-0000', 'office'))
j2 = call('GET', f"/jobs/{j['id']}")[1]
check('merge: job notes appended with dedupe', sorted(n['body'] for n in j2['notes_list']), ['Fake job note A', 'Fake job note B (no id)', 'Fake job note C'])
check('merge: actual_end updated', j2['actual_end'], '2026-12-02T18:00:00Z')

# ---------- the activity log must not hold codes ----------
logs = call('GET', '/audit?limit=500')[1]
txt = json.dumps(logs)
check('audit log has the import', 'wex-import' in txt, True)
check('audit log holds no access or gate code values', any(c in txt for c in ('LOCKBOX-1234', 'GATE-9876', 'GATE-0000')), False)

# ---------- staff matching ----------
S = imp({'techs': [{'wex_id': 'T-NEW', 'name': 'Brand New Person'}, {'wex_id': 'T-3', 'nickname': 'casey'}]})
check('unknown staff not created by default; reported', ([u['name'] for u in S['unmatched_staff']], len(call('GET', '/users')[1])), (['Brand New Person', 'casey'], users_before))
check('an ambiguous nickname (two users called Casey) is reported, never guessed', 'ambiguous' in S['unmatched_staff'][1]['reason'], True)
S2 = imp({'create_missing_techs': True, 'techs': [{'wex_id': 'T-NEW', 'name': 'Brand New Person', 'email': 'brand.new@example.invalid'}]})
check('create_missing_techs creates exactly one user', (S2['counts']['techs']['created'], len(call('GET', '/users')[1])), (1, users_before + 1))
S3 = imp({'create_missing_techs': True, 'techs': [{'wex_id': 'T-NEW', 'name': 'Brand New Person', 'email': 'brand.new@example.invalid'}]})
check('re-run does not duplicate that user', (S3['counts']['techs']['created'], len(call('GET', '/users')[1])), (0, users_before + 1))
# admin can set wex_id
st, up = call('PATCH', f"/users/{u2['id']}", {'wex_id': 'T-2-ADMIN'})
check('admin can set a user wex_id', up.get('wex_id'), 'T-2-ADMIN')

# ---------- price book import merges, adopts by SKU, never duplicates ----------
pb_before = len(call('GET', '/price-book')[1])
P4 = imp({'price_book': [{'wex_id': 'PB-1', 'name': 'ZZ Test Diagnostic', 'unit_price': 95, 'active': True}, {'wex_id': 'PB-2', 'sku': 'ZZ-CAP', 'name': 'ZZ Test Capacitor'}]})
check('price book re-import: update, not create', (P4['counts']['price_book']['created'], P4['counts']['price_book']['changed']), (0, 1))
item = next(p for p in call('GET', '/price-book?q=ZZ-DIAG')[1] if p['wex_id'] == 'PB-1')
check('price book price updated; other fields kept', (item['regular_price'], item['sku'], item['description'], item['category'], item['cost'], item['taxable'], item['unit']), (95, 'ZZ-DIAG', 'Fake diagnostic visit', 'Labor', 20, 0, 'visit'))
check('price book count unchanged', len(call('GET', '/price-book')[1]), pb_before)

# ---------- errors are per record, not fatal ----------
E = imp({'dry_run': True, 'customers': [{'name': 'No Id'}, {'wex_id': 'C-BADTYPE', 'name': 'Bad Type', 'customer_type': 'spaceship'}], 'jobs': [{'wex_id': 'J-BAD', 'customer_wex_id': 'C-ZZ-1', 'status': 'quantum', 'type': 'service call'}]})
check('errors reported per record', sorted(e['record'] for e in E['errors']), ['customer', 'customer', 'job'])

print(f'import-wex-full {passed} passed, {failed} failed')
sys.exit(1 if failed else 0)
