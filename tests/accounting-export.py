#!/usr/bin/env python3
"""Accounting CSV presets: header row, totals match the invoice, drafts excluded.
   BASE=http://127.0.0.1:8872 python3 tests/accounting-export.py"""
import csv, io, json, os, sys, time, urllib.request, urllib.error

BASE = os.environ.get('BASE', 'http://127.0.0.1:8872') + '/api/v1'
passed = failed = 0

def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            if 'csv' in (r.headers.get('content-type') or '') or path.startswith('/qb/export'):
                return r.status, raw.decode(), r.headers
            return r.status, json.loads(raw or b'null'), r.headers
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw), e.headers
        except Exception:
            return e.code, raw.decode(errors='replace')[:400], e.headers

def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
        print('PASS', name)
    else:
        failed += 1
        print(f'FAIL {name}: got {got!r} want {want!r}')

def parse_csv(text):
    return list(csv.reader(io.StringIO(text)))

HEADERS = {
    'xero': ['*ContactName', 'EmailAddress', 'POAddressLine1', 'POAddressLine2', 'POAddressLine3', 'POAddressLine4', 'POCity', 'PORegion', 'POPostalCode', 'POCountry', '*InvoiceNumber', 'Reference', '*InvoiceDate', '*DueDate', 'InventoryItemCode', '*Description', '*Quantity', '*UnitAmount', 'Discount', '*AccountCode', '*TaxType', 'TrackingName1', 'TrackingOption1', 'TrackingName2', 'TrackingOption2', 'Currency', 'BrandingTheme'],
    'wave': ['Customer', 'Email', 'Invoice Number', 'Invoice Date', 'Due Date', 'Item', 'Description', 'Quantity', 'Unit Price', 'Tax Amount', 'Currency'],
    'freshbooks': ['Invoice Number', 'Client', 'Email', 'Invoice Date', 'Due Date', 'Terms', 'Item Name', 'Description', 'Quantity', 'Unit Cost', 'Tax 1 Amount', 'Notes', 'Currency'],
    'sage': ['Type', 'Customer Reference', 'Date', 'Customer Name', 'Reference', 'Ledger Account', 'Details', 'Net', 'Tax Rate', 'Tax', 'Total', 'Analysis Type 1', 'Analysis Type 2', 'Analysis Type 3'],
    'generic': ['InvoiceNumber', 'Status', 'Customer', 'CustomerEmail', 'CustomerPhone', 'BillingStreet', 'BillingCity', 'BillingState', 'BillingZIP', 'InvoiceDate', 'DueDate', 'Terms', 'Item', 'Description', 'Quantity', 'Rate', 'LineAmount', 'Taxable', 'TaxRate', 'LineTaxAmount', 'InvoiceSubtotal', 'InvoiceTax', 'InvoiceCardSurcharge', 'InvoiceTotal', 'InvoiceBalance', 'Notes', 'JobNumber'],
}

# Known invoice: $200 taxable + $50 not taxable, 8% tax, no card fee.
tag = str(int(__import__("time").time()))[-6:]
st, cu, _ = call('POST', '/customers', {'name': f'Acct Export Test {tag}', 'email': f'acct-export-{tag}@example.com', 'address': f'{tag} Export Way', 'city': 'Tucson', 'zip': '85701'})
if st != 200:
    raise SystemExit(f'customer create failed {st}: {cu}')
cid = cu['id']
st, job, _ = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'summary': 'Accounting export test'})
if st != 200:
    raise SystemExit(f'job create failed {st}: {job}')
jid = job['id']
st, inv, _ = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 8, 'pay_method': 'check',
    'lines': [
        {'description': 'Taxable labor', 'qty': 2, 'unit_price': 100, 'taxable': True},
        {'description': 'Nontaxable fee', 'qty': 1, 'unit_price': 50, 'taxable': False},
    ]})
check('draft invoice created', inv['status'], 'draft')
draft_no = inv['number']
st, fin, _ = call('POST', f"/documents/{inv['id']}/finalize")
check('invoice finalized', fin.get('status') in ('final', 'sent', 'paid', 'partial') or fin.get('status') == 'final' or (fin.get('status') not in (None, 'draft')), True)
inv = call('GET', f"/documents/{inv['id']}")[1]
number = inv['number']
t = inv['totals']
check('fixture totals', (t['subtotal'], t['tax'], t['card_surcharge'], t['total']), (250.0, 16.0, 0.0, 266.0))

# A second invoice left as a draft must never appear
st, draft, _ = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 8,
    'lines': [{'description': 'Draft only — do not export', 'qty': 1, 'unit_price': 999}]})
draft_no = draft['number']
check('second invoice stays draft', draft['status'], 'draft')

def export_csv(fmt, mark=False):
    if mark:
        st, body, hdrs = call('POST', '/qb/export', {'type': 'invoices', 'format': fmt, 'mark': False})
        # call() may return parsed json if content-type isn't csv... handle both
    path = f'/qb/export?type=invoices&format={fmt}'
    req = urllib.request.Request(BASE + path, method='GET', headers={'content-type': 'application/json'})
    with urllib.request.urlopen(req) as r:
        text = r.read().decode()
        rows_hdr = r.headers.get('x-export-rows')
        return text, rows_hdr

def money(s):
    return round(float(s or 0), 2)

for fmt, head in HEADERS.items():
    text, _ = export_csv(fmt)
    rows = parse_csv(text)
    check(f'{fmt} header row', rows[0] if rows else None, head)
    body = rows[1:]
    nums = {fmt: {'xero': 10, 'wave': 2, 'freshbooks': 0, 'sage': 4, 'generic': 0}[fmt]}
    col = nums[fmt]
    exported_numbers = {r[col] for r in body if r}
    check(f'{fmt} includes finalized invoice', number in exported_numbers, True)
    check(f'{fmt} excludes draft', draft_no not in exported_numbers, True)
    mine = [r for r in body if r and r[col] == number]
    check(f'{fmt} has two line rows', len(mine), 2)
    if fmt == 'xero':
        line_sum = round(sum(money(r[16]) * money(r[17]) for r in mine), 2)
        check(f'{fmt} line amounts match subtotal', line_sum, t['subtotal'])
    elif fmt == 'wave':
        line_sum = round(sum(money(r[7]) * money(r[8]) for r in mine), 2)
        tax_sum = round(sum(money(r[9]) for r in mine), 2)
        check(f'{fmt} line amounts match subtotal', line_sum, t['subtotal'])
        check(f'{fmt} tax amounts match invoice tax', tax_sum, t['tax'])
    elif fmt == 'freshbooks':
        line_sum = round(sum(money(r[8]) * money(r[9]) for r in mine), 2)
        tax_sum = round(sum(money(r[10]) for r in mine), 2)
        check(f'{fmt} line amounts match subtotal', line_sum, t['subtotal'])
        check(f'{fmt} tax amounts match invoice tax', tax_sum, t['tax'])
    elif fmt == 'sage':
        check(f'{fmt} Type is Bill', all(r[0] == 'Bill' for r in mine), True)
        net = round(sum(money(r[7]) for r in mine), 2)
        tax_sum = round(sum(money(r[9]) for r in mine), 2)
        tot = round(sum(money(r[10]) for r in mine), 2)
        check(f'{fmt} Net matches subtotal', net, t['subtotal'])
        check(f'{fmt} Tax matches invoice tax', tax_sum, t['tax'])
        check(f'{fmt} Total matches invoice total', tot, t['total'])
    elif fmt == 'generic':
        line_sum = round(sum(money(r[16]) for r in mine), 2)
        tax_sum = round(sum(money(r[19]) for r in mine), 2)
        check(f'{fmt} LineAmount matches subtotal', line_sum, t['subtotal'])
        check(f'{fmt} LineTaxAmount matches invoice tax', tax_sum, t['tax'])
        check(f'{fmt} InvoiceTotal on each row', {money(r[23]) for r in mine}, {t['total']})

# Existing QuickBooks CSV still works and also excludes the draft
text, _ = export_csv('qbo_csv')
rows = parse_csv(text)
check('qbo_csv still starts with *InvoiceNo', rows[0][0] if rows else None, '*InvoiceNo')
qbo_nos = {r[0] for r in rows[1:] if r}
check('qbo_csv includes finalized, excludes draft', (number in qbo_nos, draft_no not in qbo_nos), (True, True))

# Other formats reject payments/customers
st, err, _ = call('GET', '/qb/export?type=payments&format=xero')
# GET may return json error
if isinstance(err, str) and err.startswith('{'):
    err = json.loads(err)
msg = err.get('error', {}).get('message', err) if isinstance(err, dict) else err
check('xero payments rejected', st, 400)

print(f'---- accounting-export: {passed} passed, {failed} failed')
sys.exit(1 if failed else 0)
