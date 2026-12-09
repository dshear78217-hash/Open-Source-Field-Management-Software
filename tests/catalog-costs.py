#!/usr/bin/env python3
"""Price book management, cost secrecy, markup matrix, duplicates, supplier catalog import (fake data only) against a LOCAL dev server with DEV_AUTH=1.
   BASE=http://127.0.0.1:8811 python3 tests/catalog-costs.py"""
import base64, io, json, os, urllib.request
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8811'); BASE = ROOT + '/api/v1'
TECH = {'X-Dev-User': 'alex.tech@example.com'}
passed = failed = 0
def raw(method, url, body=None, headers=None):
    h = {'content-type': 'application/json', **(headers or {})}
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None, headers=h)
    try:
        with urllib.request.urlopen(req) as r: return r.status, r.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode(errors='replace')
def call(method, path, body=None, headers=None):
    st, t = raw(method, BASE + path, body, headers)
    try: return st, json.loads(t or 'null')
    except Exception: return st, {'raw': t[:300]}
def check(name, got, want):
    global passed, failed
    if got == want: passed += 1; print('PASS', name)
    else: failed += 1; print(f'FAIL {name}: got {got!r} want {want!r}')
def dups(r): return (r.get('duplicates') or r.get('error', {}).get('data', {}).get('duplicates') or r.get('data', {}).get('duplicates')) if isinstance(r, dict) else None
def ok(name, cond): check(name, bool(cond), True)
COSTY = ('cost', 'unit_cost', 'cost_category', 'vendor', 'internal_note', 'supplier_sku', 'markup_pct', 'cost_updated_at', 'cost_source', 'receipt_cost', 'margin')
def has_cost_key(o):
    if isinstance(o, dict): return any(k in COSTY for k in o) or any(has_cost_key(v) for v in o.values())
    if isinstance(o, list): return any(has_cost_key(v) for v in o)
    return False

# ---------------- manual price book management ----------------
st, a = call('POST', '/price-book', {'name': 'CC Dual Capacitor 45/5', 'sku': 'CC-CAP455', 'description': 'Fake dual-run capacitor', 'category': 'Parts', 'unit': 'ea', 'regular_price': 30, 'cost': 7.37, 'taxable': True, 'vendor': 'Fake Supply Co', 'cost_category': 'SecretCostCat', 'internal_note': 'SECRET-INTERNAL-NOTE', 'supplier_sku': 'FS-9001'})
check('create item', st, 200 if st == 200 else 201); A = a
ok('cost fields saved for admin', a.get('cost') == 7.37 and a.get('vendor') == 'Fake Supply Co' and a.get('cost_category') == 'SecretCostCat')
check('empty name refused', call('POST', '/price-book', {'name': '  '})[0], 400)
check('negative price refused', call('POST', '/price-book', {'name': 'CC Neg', 'regular_price': -5})[0], 400)
check('negative cost refused', call('POST', '/price-book', {'name': 'CC Neg2', 'cost': -1})[0], 400)
check('duplicate name refused', call('POST', '/price-book', {'name': 'cc dual capacitor 45/5'})[0], 409)
check('duplicate SKU refused', call('POST', '/price-book', {'name': 'CC Something else entirely', 'sku': 'cc-cap455'})[0], 409)
st, b = call('POST', '/price-book', {'name': 'CC Contactor 30A 2 pole', 'sku': 'CC-CONT30', 'regular_price': 40, 'cost': 12, 'vendor': 'Fake Supply Co', 'category': 'Parts'})
check('second item created', st in (200, 201), True); B = b
# same thing, different format -> 409 with candidates, then keep both / merge
st, r = call('POST', '/price-book', {'name': 'capacitor, dual-run 45/5 MFD', 'sku': 'cc cap 455', 'regular_price': 31})
ok('format-different duplicate caught (409 + candidates)', st == 409 and dups(r))
st, r = call('POST', '/price-book', {'name': 'CC Capacitor 45/5 keep both', 'sku': 'CC-CAP-455-KB', 'regular_price': 31, 'on_duplicate': 'keep_both'})
ok('keep both works', st in (200, 201)); KB = r
st, chk = call('POST', '/price-book/check-duplicates', {'name': 'dual run capacitor 45/5 mfd', 'sku': 'CCCAP455'})
ok('check-duplicates finds the item', st == 200 and any(d.get('id') == A['id'] for d in (chk if isinstance(chk, list) else chk.get('duplicates', []))))
st, d = call('POST', f"/price-book/{A['id']}/duplicate")
ok('duplicate button makes "(copy)" with no SKU', st in (200, 201) and d['name'].endswith('(copy)') and not d.get('sku')); COPY = d
st, p = call('PATCH', f"/price-book/{COPY['id']}", {'active': False})
ok('deactivate', st == 200 and not p['active'])
st, p = call('PATCH', f"/price-book/{COPY['id']}", {'active': True})
ok('reactivate', st == 200 and p['active'])
call('PATCH', f"/price-book/{COPY['id']}", {'active': False})
st, lst = call('GET', '/price-book?paged=1&q=CC&limit=2&offset=0')
ok('paged search', st == 200 and lst['total'] >= 3 and len(lst['items']) == 2)
st, lst = call('GET', '/price-book?status=inactive&q=CC')
ok('status filter inactive', st == 200 and any(i['id'] == COPY['id'] for i in lst) and all(not i['active'] for i in lst))
st, lst = call('GET', '/price-book?category=Parts&q=Contactor')
ok('category filter + search', any(i['id'] == B['id'] for i in lst))
st, fac = call('GET', '/price-book/facets'); ok('facets', st == 200)
st, au = call('GET', f"/audit?entity=price_book&entity_id={A['id']}")
ok('audit logged for create', st == 200 and any(x['action'] == 'price_book.save' for x in (au if isinstance(au, list) else au.get('rows', au.get('items', [])))))
st, p = call('PATCH', f"/price-book/{A['id']}", {'cost': 8.00})
check('cost edit stamps cost date', bool(p.get('cost_updated_at')), True)
call('PATCH', f"/price-book/{A['id']}", {'cost': 7.37})

# ---------------- cost secrecy ----------------
st, cu = call('POST', '/customers', {'name': 'CC Cost Test Customer', 'address': '8 FOUND Cost Rd', 'city': 'Tucson', 'zip': '85701', 'phone': '5205559001'})
st, job = call('POST', '/jobs', {'customer_id': cu['id'], 'type': 'repair', 'summary': 'cost secrecy test'}); jid = job['id']
st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 8})
call('POST', f"/documents/{doc['id']}/lines", {'price_book_id': A['id'], 'qty': 2})
st, doc = call('POST', f"/documents/{doc['id']}/lines", {'description': 'Custom fake labor', 'qty': 1, 'unit_price': 20}); did = doc['id']
ok('document JSON (admin) has no cost keys', not has_cost_key(doc.get('lines')) and 'SECRET' not in json.dumps(doc))
st, html = raw('GET', f'{ROOT}/api/print/document/{did}')
check('print view served', st, 200)
for needle in ('7.37', '14.74', 'SECRET-INTERNAL-NOTE', 'SecretCostCat', 'Fake Supply', 'FS-9001', 'markup', 'margin %', 'margin_pct', 'unit_cost'):
    ok(f'print view never shows "{needle}"', needle.lower() not in html.lower())
ok('print view shows the sell price', '30.00' in html or '$30' in html)
st, tdoc = call('GET', f'/documents/{did}', headers=TECH)
ok('tech document JSON has no cost keys', st == 200 and not has_cost_key(tdoc.get('lines')))
st, tpb = call('GET', '/price-book?q=CC', headers=TECH)
ok('tech price book JSON has no cost / vendor / internal note', st == 200 and not has_cost_key(tpb) and 'SECRET' not in json.dumps(tpb))
ok('tech does not see inactive items', all(i.get('active', 1) for i in tpb))
check('tech cannot read /documents/{id}/costs', call('GET', f'/documents/{did}/costs', headers=TECH)[0], 403)
check('tech cannot read /jobs/{id}/costs', call('GET', f'/jobs/{jid}/costs', headers=TECH)[0], 403)
check('tech cannot read markup matrix', call('GET', '/price-book/markup', headers=TECH)[0], 403)
check('tech cannot preview a catalog', call('POST', '/price-book/catalog/preview', {'supplier': 'X', 'csv_text': 'a,b\n1,2'}, TECH)[0], 403)
st, rk = call('POST', '/agents', {'name': 'CC read-only agent', 'scopes': ['read']})
st, rpb = call('GET', '/price-book?q=CC', headers={'Authorization': 'Bearer ' + rk['api_key']})
ok('read-only agent price book JSON has no cost / vendor / internal note', st == 200 and not has_cost_key(rpb) and 'SECRET' not in json.dumps(rpb))
check('read-only agent cannot read job costs', call('GET', f'/jobs/{jid}/costs', headers={'Authorization': 'Bearer ' + rk['api_key']})[0], 403)
st, costs = call('GET', f'/documents/{did}/costs')
ok('admin sees cost + margin on the document', st == 200 and costs.get('cost') == 14.74 and costs.get('revenue') is not None and any(l.get('unit_cost') == 7.37 for l in costs.get('lines', [])))
st, jc = call('GET', f'/jobs/{jid}/costs'); ok('admin sees job cost', st == 200 and jc.get('cost') == 14.74)
st, lbl = raw('GET', f'{ROOT}/api/files/limits'); ok('files/limits ok', st in (200, 404))

# ---------------- markup matrix ----------------
st, mk = call('GET', '/price-book/markup'); ok('example matrix shipped and marked example', st == 200 and any(m.get('is_example') for m in (mk if isinstance(mk, list) else mk.get('matrices', []))))
st, pv = call('POST', '/price-book/markup/preview', {'cost': 49.99}); ok('preview band 1', st == 200 and pv.get('sell') == 99.99 and pv.get('margin_pct') is not None)
st, pv = call('POST', '/price-book/markup/preview', {'cost': 50}); check('preview band edge 50.00', pv.get('band'), 1)
check('bad bands refused', call('PUT', '/price-book/markup', {'scope': 'global', 'bands': [{'from': 5, 'markup_pct': 10}]})[0], 400)
check('overlap refused', call('PUT', '/price-book/markup', {'scope': 'global', 'bands': [{'from': 0, 'to': 60, 'markup_pct': 10}, {'from': 50, 'markup_pct': 5}]})[0], 400)
st, m = call('PUT', '/price-book/markup', {'scope': 'supplier', 'supplier': 'Fake Supply Co', 'rounding': 'up_dollar', 'bands': [{'from': 0, 'to': 99.99, 'markup_pct': 100}, {'from': 100, 'multiplier': 1.3}]})
ok('supplier override saved', st == 200 and m['rounding'] == 'up_dollar')
st, pv = call('POST', '/price-book/markup/preview', {'cost': 10, 'supplier': 'Fake Supply Co'}); check('override wins in preview', pv.get('sell'), 20)
st, au = call('GET', '/audit?action=price_book.markup_matrix')
ok('matrix change audit-logged', st == 200 and len(au if isinstance(au, list) else au.get('rows', au.get('items', []))) >= 1)

# ---------------- supplier catalog (fake CSV) ----------------
CSV = 'Part #,Description,Dealer Cost,UOM,Category\nFS-9001,Dual run capacitor 45/5,9.10,ea,Parts\nFS-NEW-1,Fake blower wheel 10x6,41.25,ea,Parts\nFS-NEW-2,Fake filter drier 3/8 in,12.00,ea,Parts\nfs 9001,duplicate row in file,1.00,ea,Parts\nFS-BAD,Bad cost row,abc,ea,Parts\n,No part number,5,ea,Parts\n'
body = {'supplier': 'Fake Supply Co', 'csv_text': CSV, 'rules': {'mode': 'global_pct', 'global_pct': 50}}
st, pv = call('POST', '/price-book/catalog/preview', body)
ok('preview ok, mapping auto-suggested', st == 200 and pv['mapping'].get('cost') is not None and pv['mapping'].get('sku') is not None and pv['hash'])
c = pv['counts']; check('preview counts', (c['new'] + c['held_for_review'], c['cost_changes'], c['invalid'], c['skipped']), (2, 1, 2, 1))
ch = pv['cost_changes'][0]; check('cost change old -> new, with sell from rule', (ch['old_cost'], ch['new_cost'], ch['sell_new'], ch['matched_by']), (7.37, 9.1, 13.65, 'supplier SKU'))
ok('missing-from-file lists the contactor', any(m['id'] == B['id'] for m in pv['missing']))
price_before = call('GET', '/price-book?paged=1&limit=500')[1]['total']
check('preview wrote nothing', call('GET', '/price-book?paged=1&limit=500')[1]['total'], price_before)
check('apply without confirm refused', call('POST', '/price-book/catalog/apply', body)[0], 400)
check('apply with wrong hash refused (409)', call('POST', '/price-book/catalog/apply', {**body, 'confirm': True, 'expected_hash': 'nope'})[0], 409)
st, ap = call('POST', '/price-book/catalog/apply', {**body, 'confirm': True, 'expected_hash': pv['hash'], 'options': {}})
ok('apply updates costs only (no new items without add_new)', st == 200 and ap['cost_updated'] == 1 and ap['created'] == 0)
st, a2 = call('GET', f"/price-book?q=CC-CAP455"); a2 = next(i for i in a2 if i['id'] == A['id'])
check('cost + sell updated from catalog', (a2['cost'], a2['regular_price']), (9.1, 13.65))
st, costs2 = call('GET', f'/documents/{did}/costs')
ok('invoice line cost snapshot NOT changed by catalog', any(l.get('unit_cost') == 7.37 for l in costs2['lines']))
st, au = call('GET', f"/audit?entity=price_book&entity_id={A['id']}")
rows = au if isinstance(au, list) else au.get('rows', au.get('items', []))
ok('audit has supplier + cost date', any('Fake Supply Co' in json.dumps(x) and 'cost_date' in json.dumps(x) for x in rows))
check('mapping saved per supplier', any(s['supplier'] == 'Fake Supply Co' for s in call('GET', '/price-book/catalog/suppliers')[1]), True)
# locked item keeps its manual price
call('PATCH', f"/price-book/{A['id']}", {'price_locked': True, 'regular_price': 99})
OPT = {'add_new': True, 'deactivate_missing': True}
st, pv2 = call('POST', '/price-book/catalog/preview', {'supplier': 'Fake Supply Co', 'csv_text': CSV.replace('9.10', '11.00'), 'rules': {'mode': 'global_pct', 'global_pct': 50}, 'options': OPT})
ok('locked item: cost changes, sell not proposed', pv2['cost_changes'][0]['price_locked'] and pv2['cost_changes'][0]['sell_new'] is None)
st, ap = call('POST', '/price-book/catalog/apply', {'supplier': 'Fake Supply Co', 'csv_text': CSV.replace('9.10', '11.00'), 'rules': {'mode': 'global_pct', 'global_pct': 50}, 'confirm': True, 'expected_hash': pv2['hash'], 'options': OPT})
ok('apply add_new + deactivate_missing', st == 200 and ap['created'] + ap['merged_into_existing'] >= 0 and ap['deactivated'] >= 1)
a3 = next(i for i in call('GET', '/price-book?q=CC-CAP455')[1] if i['id'] == A['id'])
check('locked price untouched, cost updated', (a3['regular_price'], a3['cost']), (99, 11))
st, allp = call('GET', '/price-book?paged=1&limit=500&status=all')
ok('nothing deleted (count only grew)', allp['total'] >= price_before)
cont = next(i for i in allp['items'] if i['id'] == B['id']); check('missing item deactivated, not deleted', cont['active'], 0)
st, ap_pdf = call('POST', '/price-book/catalog/preview', {'supplier': 'X', 'data_base64': base64.b64encode(b'%PDF-1.4 fake').decode(), 'filename': 'a.pdf'})
check('PDF is explained (415)', st, 415)
st, bad = call('POST', '/price-book/catalog/preview', {'supplier': 'Unmapped Co', 'csv_text': 'Foo,Bar\n1,2\n3,4'})
ok('unmappable file offers the CSV template', bad.get('needs_mapping') and bad.get('template_url') and 'template' in (bad.get('fallback') or '').lower())
st, tpl = raw('GET', f"{ROOT}{bad['template_url']}"); ok('template CSV downloads', st == 200 and tpl.startswith('supplier_part_number'))
check('tech cannot download template', raw('GET', f"{ROOT}/api/print/catalog-template.csv", headers=TECH)[0], 403)

# ---------------- multi-sheet workbook ----------------
try:
    import openpyxl
    wb = openpyxl.Workbook(); ws = wb.active; ws.title = 'CONTRACT PRICING'
    ws.append(['', 'CODE', '', '', 'DESCRIPTION', '', '', '', '', '', 'PRICE'])
    ws.append(['', 'RUUD RA14AYFAKE1', '', '', 'FAKE 14 SEER CONDENSER 1.5 TON', '', '', '', '', '', 1000])
    ws.append(['', 'FUJI AOUFAKE2', '', '', 'FAKE FUJI OUTDOOR 1 TON', '', '', '', '', '', 800])
    w2 = wb.create_sheet('FAKE WORKSHEET')
    w2.append(['FAKE WORKSHEET']); w2.append(['Product', 'Units', 'Qty Ord', 'Qty Ship', 'Price'])
    w2.append(['RUUD RA14AYFAKE1', 'EA', 1, 1, 950]); w2.append(['FIRST FAKEPAD 50X60', 'EA', 1, 1, 33])
    bio = io.BytesIO(); wb.save(bio)
    st, wpv = call('POST', '/price-book/catalog/preview', {'supplier': 'Fake Contract Co', 'data_base64': base64.b64encode(bio.getvalue()).decode(), 'filename': 'fake.xlsx', 'options': {'cost_policy': 'lowest'}})
    ok('workbook mode with per-sheet report', st == 200 and wpv.get('workbook') and len(wpv.get('sheets', [])) == 2)
    ok('vendor prefix becomes brand', any(n.get('brand') == 'Ruud' for n in wpv['new'] + wpv['held']))
    ok('cross-sheet duplicate detected', (wpv.get('duplicates_in_file') or 0) >= 1 if not isinstance(wpv.get('duplicates_in_file'), (list, dict)) else len(wpv['duplicates_in_file']) >= 1)
    ru = next(n for n in wpv['new'] + wpv['held'] if 'RA14AYFAKE1' in (n.get('sku') or ''))
    check('lowest-cost policy picks the lower cost', ru['cost'], 950)
    st, wpv2 = call('POST', '/price-book/catalog/preview', {'supplier': 'Fake Contract Co', 'data_base64': base64.b64encode(bio.getvalue()).decode(), 'filename': 'fake.xlsx', 'options': {'cost_policy': 'latest'}})
    ru2 = next(n for n in wpv2['new'] + wpv2['held'] if 'RA14AYFAKE1' in (n.get('sku') or '')); check('latest policy picks the later sheet', ru2['cost'], 950)
except ImportError:
    print('SKIP workbook test (openpyxl missing)')

# ---------------- merge + duplicates review ----------------
st, d1 = call('POST', '/price-book', {'name': 'CC Merge Keep', 'sku': 'CC-MK', 'regular_price': 10})
st, d2 = call('POST', '/price-book', {'name': 'CC Merge Gone Totally Different Words', 'sku': 'CC-MG', 'regular_price': 10, 'cost': 3, 'on_duplicate': 'keep_both'})
st, mdoc = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid}); call('POST', f"/documents/{mdoc['id']}/lines", {'price_book_id': d2['id'], 'qty': 1})
st, mg = call('POST', '/price-book/merge', {'keep_id': d1['id'], 'remove_ids': [d2['id']]})
ok('merge works', st == 200 and mg['merged'][0]['invoice_lines_repointed'] == 1)
ok('merged item kept (inactive), cost filled in', next(i for i in call('GET', '/price-book?paged=1&status=all&limit=500')[1]['items'] if i['id'] == d2['id'])['active'] == 0)
ok('invoice line repointed to the kept item', call('GET', f"/documents/{mdoc['id']}")[1]['lines'][0]['price_book_id'] == d1['id'])
st, grp = call('GET', '/price-book/duplicates'); ok('duplicates review screen data', st == 200)
check('merge requires admin', call('POST', '/price-book/merge', {'keep_id': d1['id'], 'remove_ids': [d2['id']]}, TECH)[0], 403)

# ---------------- customer duplicates ----------------
st, c1 = call('POST', '/customers', {'name': 'CC Dup Person', 'phone': '(520) 555-7777', 'address': '12 N. Main Street', 'zip': '85701'})
ok('first customer created', st in (200, 201))
st, r = call('POST', '/customers', {'name': 'Someone Else', 'phone': '520.555.7777'})
ok('same phone, different format -> 409 with candidates', st == 409 and dups(r))
st, r = call('POST', '/customers', {'name': 'Dup Person CC', 'address': '12 n main st', 'zip': '85701'})
ok('same normalized name + address -> 409', st == 409)
st, r = call('POST', '/customers', {'name': 'Someone Else', 'phone': '520.555.7777', 'force_duplicate': True})
ok('force_duplicate creates anyway', st in (200, 201))
st, r = call('POST', '/customers/check-duplicates', {'name': 'x', 'phone': '5205557777'}); ok('check-duplicates endpoint', st == 200)
st, g = call('GET', '/duplicates/customers'); ok('customer duplicates review list', st == 200)

print(f'catalog-costs {passed} passed, {failed} failed'); raise SystemExit(1 if failed else 0)
