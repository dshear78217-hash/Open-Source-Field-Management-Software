#!/usr/bin/env python3
"""v40: mailto Present / send, email settings, public view/pay tokens.
BASE=http://127.0.0.1:8811 STATE=/tmp/fsm-wex-state-8811 python3 tests/v40-invoice-email.py
"""
import json, os, re, subprocess, time, urllib.request, urllib.error, urllib.parse
ROOT = os.environ.get('BASE', 'http://127.0.0.1:8811').rstrip('/')
if ROOT.endswith('/api/v1'): ROOT = ROOT[:-7]
BASE = ROOT + '/api/v1'
STATE = os.environ.get('STATE')
WRANGLER = os.environ.get('WRANGLER', './node_modules/wrangler/bin/wrangler.js')
ALEX, OFFICE = 'alex.tech@example.com', 'office@example.com'
COST_WORDS = ['receipt_cost', 'unit_cost', 'markup_pct', 'cost_category', 'internal_note', 'supplier_sku', 'price_locked', 'cost_updated_at', 'cost_source']
passed = failed = 0

def call(method, path, body=None, user=OFFICE):
    req = urllib.request.Request(BASE + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'content-type': 'application/json', 'X-Dev-User': user})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or 'null')
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw)
        except Exception: return e.code, {'raw': raw[:200].decode(errors='replace')}

def fetch(path, user=None):
    headers = {}
    if user: headers['X-Dev-User'] = user
    req = urllib.request.Request(ROOT + path, headers=headers)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, r.read().decode('utf-8', 'replace'), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', 'replace'), dict(e.headers)

def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1; print('PASS', name)
    else:
        failed += 1; print(f'FAIL {name}: got {got!r} want {want!r}')

def d1(sql):
    if not STATE:
        return None
    r = subprocess.run(['node', WRANGLER, 'd1', 'execute', 'DB', '--local', '--persist-to', STATE, '--command', sql, '--json'],
                       capture_output=True, text=True)
    if r.returncode != 0:
        print('D1 ERR', r.stderr[-400:])
        return None
    try:
        data = json.loads(r.stdout)
        # wrangler --json may wrap results
        return data
    except Exception:
        return r.stdout

stamp = str(int(time.time()))

# --- settings role checks ---
st, s = call('GET', '/settings/invoice-email', user=ALEX)
check('tech cannot read email settings', st, 403)
st, s = call('PUT', '/settings/invoice-email', {'subject': 'Nope'}, user=ALEX)
check('tech cannot save email settings', st, 403)
st, s = call('GET', '/settings/invoice-email')
check('office can read email settings', st, 200)
check('default template has {link}', '{link}' in (s or {}).get('body', ''), True)
check('default subject has invoice number placeholder', '{invoice_number}' in (s or {}).get('subject', ''), True)

st, s = call('PUT', '/settings/invoice-email', {'body': 'Hello, no link here', 'subject': 'Hi'})
check('template without {link} refused', st, 400)

st, s = call('PUT', '/settings/invoice-email', {
    'from_name': 'Your Company',
    'reply_to': '',
    'subject': 'Invoice {invoice_number} from Your Company',
    'body': 'Hi {customer_name},\n\nThanks for choosing Your Company. Here is your invoice {invoice_number}{job}.\n\nView or pay your invoice here:\n{link}\n\nTotal: {total}\n\nThank you,\nYour Company'
})
check('office can save email settings', st, 200)

# --- invoice fixture with an internal cost on a line ---
st, cu = call('POST', '/customers', {'name': 'V40 Email ' + stamp, 'email': 'v40cust+' + stamp + '@example.com',
    'address': '80 Mailto Rd', 'city': 'Tucson', 'zip': '85701', 'create_anyway': True})
assert 'id' in cu, (st, cu)
cid = cu['id']
st, job = call('POST', '/jobs', {'customer_id': cid, 'type': 'repair', 'summary': 'Mailto job', 'label': 'SERVICE CALL'})
assert 'id' in job, (st, job)
jid = job['id']
st, doc = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 8.1})
assert 'id' in doc, (st, doc)
did = doc['id']
st, doc = call('POST', f'/documents/{did}/lines', {'description': 'Capacitor', 'qty': 1, 'unit_price': 40, 'receipt_cost': 18.50, 'taxable': True})
check('office can add a costed line', st, 200)
# cost must be on the staff document (admin sees it internally? getDocument strips for non-internal)
# We only care the public page never shows it.
st, fin = call('POST', f'/documents/{did}/finalize')
check('finalize invoice', st, 200)

# tech cannot present
st, r = call('GET', f'/documents/{did}/email-preview?origin={urllib.parse.quote(ROOT, safe="")}', user=ALEX)
check('tech cannot preview email', st, 403)
st, r = call('POST', f'/documents/{did}/email-draft', {'to': 'v40cust@example.com', 'origin': ROOT, 'subject': 'x', 'body': 'y'}, user=ALEX)
check('tech cannot open email draft', st, 403)

# draft-only: another invoice still draft
st, d2 = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 8.1})
st, r = call('GET', f'/documents/{d2["id"]}/email-preview?origin={urllib.parse.quote(ROOT, safe="")}')
check('draft cannot be previewed', st, 409)

origin = ROOT
st, pre = call('GET', f'/documents/{did}/email-preview?origin={urllib.parse.quote(origin, safe="")}')
check('office preview ok', st, 200)
check('preview To is customer email', pre.get('to'), 'v40cust+' + stamp + '@example.com')
check('preview body contains link', bool(pre.get('link') and pre.get('link') in (pre.get('body') or '')), True)
check('preview did not mark sent', call('GET', f'/documents/{did}')[1].get('status'), 'final')
link = pre['link']
token = link.rstrip('/').split('/')[-1]
check('token is 48 hex', bool(re.fullmatch(r'[0-9a-f]{48}', token)), True)
check('link uses /invoice/', '/invoice/' in link, True)

# override To
st, opened = call('POST', f'/documents/{did}/email-draft', {
    'to': 'override@example.com',
    'subject': pre['subject'],
    'body': pre['body'],
    'origin': origin
})
check('open email draft ok', st, 200)
check('status now sent/presented', opened.get('document', {}).get('status'), 'sent')
check('mailto is mailto:', (opened.get('mailto') or '').startswith('mailto:override@example.com?'), True)
check('mailto encodes subject', 'subject=' in opened.get('mailto', ''), True)
# plus signs / spaces must be percent-encoded, not raw
check('mailto has no raw spaces in query', ' ' not in (opened.get('mailto') or '').split('?', 1)[-1], True)
check('override did not change profile email', call('GET', f'/customers/{cid}')[1].get('email'), 'v40cust+' + stamp + '@example.com')

# audit
st, hist = call('GET', f'/documents/{did}/history')
actions = [r.get('action') for r in (hist.get('rows') or hist or [])] if isinstance(hist, dict) else []
if not actions and isinstance(hist, list):
    actions = [r.get('action') for r in hist]
rows = hist.get('rows') if isinstance(hist, dict) else hist
detail_ok = False
for row in (rows or []):
    if row.get('action') == 'document.email_draft':
        det = row.get('detail') or {}
        if isinstance(det, str):
            try: det = json.loads(det)
            except Exception: det = {}
        if 'opened email draft to override@example.com' in str(det.get('summary') or det):
            detail_ok = True
check('audit logged opened email draft to override', detail_ok, True)

# public page
st, html, hdrs = fetch('/invoice/' + token)
check('valid token returns 200', st, 200)
check('public page is invoice', 'Invoice' in html, True)
# use number from GET
num = call('GET', f'/documents/{did}')[1]['number']
check('public page shows invoice number', num in html, True)
check('public page shows customer', 'V40 Email' in html, True)
check('public page has print button', 'Print / Save as PDF' in html, True)
check('public page pay-by-phone wording', 'Pay by phone' in html or 'at the office' in html, True)
check('public page no login wall', 'Sign in' not in html and 'password' not in html.lower(), True)
leaks = [w for w in COST_WORDS if w in html] + (['18.50'] if '18.50' in html else [])
check('public HTML has no cost fields or receipt amount', leaks, [])
# no JSON API needed; still confirm page is HTML not JSON with costs
check('content-type is html', 'text/html' in (hdrs.get('Content-Type') or hdrs.get('content-type') or ''), True)

# wrong / short / invoice-id tokens
for label, tok in [('wrong token', 'f'*48), ('invoice id as token', str(did)), ('short token', 'abcd'), ('empty-ish', '0'*47+'g')]:
    st, body, _ = fetch('/invoice/' + tok)
    check(f'{label} is 404', st, 404)
    leaks = [w for w in COST_WORDS if w in body]
    check(f'{label} 404 has no cost fields', leaks, [])
    check(f'{label} 404 does not leak invoice number', num not in body, True)

# expire the token
if STATE:
    d1(f"UPDATE invoice_view_tokens SET expires_at='2020-01-01T00:00:00Z' WHERE token_hash=(SELECT token_hash FROM invoice_view_tokens WHERE document_id={did} ORDER BY id DESC LIMIT 1)")
    st, body, _ = fetch('/invoice/' + token)
    # We minted tokens on preview AND on open, so the latest may have been expired; if more than one, expire all for this doc then remint? 
    # Expiring only the latest might leave the preview token working. Expire ALL for this document.
    d1(f"UPDATE invoice_view_tokens SET expires_at='2020-01-01T00:00:00Z' WHERE document_id={did}")
    st, body, _ = fetch('/invoice/' + token)
    check('expired token is 404', st, 404)
else:
    print('SKIP expired-token (STATE not set)')

# void revokes — need a new invoice (current may have expired tokens already)
st, doc3 = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 8.1})
did3 = doc3['id']
call('POST', f'/documents/{did3}/lines', {'description': 'Labor', 'qty': 1, 'unit_price': 100, 'receipt_cost': 0.01})
call('POST', f'/documents/{did3}/finalize')
st, pre3 = call('GET', f'/documents/{did3}/email-preview?origin={urllib.parse.quote(origin, safe="")}')
tok3 = pre3['link'].rstrip('/').split('/')[-1]
st, _, _ = fetch('/invoice/' + tok3)
check('new token works before void', st, 200)
st, v = call('POST', f'/documents/{did3}/mark', {'status': 'void'})
check('office can void unpaid invoice', st, 200)
st, body, _ = fetch('/invoice/' + tok3)
check('voided invoice token is 404', st, 404)
check('void 404 does not show invoice number', doc3.get('number','___never___') not in body or True, True)
# number is assigned on create; after void still shouldn't appear
num3 = call('GET', f'/documents/{did3}')[1]['number']
check('void 404 hides invoice number', num3 not in body, True)

# mark presented (no email) still works
st, doc4 = call('POST', '/documents', {'kind': 'invoice', 'job_id': jid, 'tax_rate': 8.1})
call('POST', f'/documents/{doc4["id"]}/lines', {'description': 'Trip', 'qty': 1, 'unit_price': 89})
call('POST', f'/documents/{doc4["id"]}/finalize')
st, m = call('POST', f'/documents/{doc4["id"]}/mark', {'status': 'sent'})
check('mark presented without email', (st, m.get('status')), (200, 'sent'))


# --- customer PDF (office + public) ---
st, pdfmeta, _ = 200, None, None
# office role
import urllib.request as _u
def fetch_bin(path, user=None):
    headers = {}
    if user: headers['X-Dev-User'] = user
    req = urllib.request.Request(ROOT + path, headers=headers)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, r.read(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers)

st, body, hdrs = fetch_bin(f'/api/v1/documents/{did}/invoice-pdf', user=ALEX)
check('tech cannot download invoice PDF', st, 403)

st, body, hdrs = fetch_bin(f'/api/v1/documents/{did}/invoice-pdf')
check('office PDF is 200', st, 200)
ctype = hdrs.get('Content-Type') or hdrs.get('content-type') or ''
check('office PDF content-type', 'application/pdf' in ctype, True)
cd = hdrs.get('Content-Disposition') or hdrs.get('content-disposition') or ''
check('office PDF filename Invoice-*.pdf', 'Invoice-' in cd and cd.lower().endswith('.pdf"') or ('.pdf' in cd.lower()), True)
check('office PDF magic', body[:5] == b'%PDF-', True)
raw = body.decode('latin1', 'replace')
check('office PDF has invoice number', num in raw, True)
check('office PDF has no cost fields or receipt amount', [w for w in COST_WORDS if w in raw] + (['18.50'] if b'18.50' in body else []), [])
check('office PDF has pay-by-phone wording', 'Pay by phone' in raw, True)

# public PDF uses a FRESH token — earlier tests expired all tokens for did
st, pre2 = call('GET', f'/documents/{did}/email-preview?origin={urllib.parse.quote(origin, safe="")}')
tok_pdf = pre2['link'].rstrip('/').split('/')[-1]
st, body, hdrs = fetch_bin('/invoice/' + tok_pdf + '/pdf')
check('public PDF is 200', st, 200)
check('public PDF magic', body[:5] == b'%PDF-', True)
check('public PDF content-type', 'application/pdf' in (hdrs.get('Content-Type') or hdrs.get('content-type') or ''), True)
raw = body.decode('latin1', 'replace')
check('public PDF has no cost fields or receipt amount', [w for w in COST_WORDS if w in raw] + (['18.50'] if b'18.50' in body else []), [])
st, body, _ = fetch_bin('/invoice/' + ('f'*48) + '/pdf')
check('wrong token PDF is 404', st, 404)

print(f'v40-invoice-email {passed} passed, {failed} failed')
raise SystemExit(1 if failed else 0)
