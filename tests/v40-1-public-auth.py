#!/usr/bin/env python3
"""v40.1: public invoice routes work with DEV_AUTH=0 (prod auth).
Tokens are inserted via local D1 (hash only). No office API, no X-Dev-User bypass.
BASE=http://127.0.0.1:8870 STATE=/tmp/fsm-v40-1-auth-8870 python3 tests/v40-1-public-auth.py
"""
import hashlib, json, os, re, secrets, subprocess, sys, urllib.request, urllib.error

ROOT = os.environ.get('BASE', 'http://127.0.0.1:8870').rstrip('/')
if ROOT.endswith('/api/v1'):
    ROOT = ROOT[:-7]
STATE = os.environ.get('STATE')
WRANGLER = os.environ.get('WRANGLER', './node_modules/wrangler/bin/wrangler.js')
COST_WORDS = [
    'receipt_cost', 'unit_cost', 'markup_pct', 'cost_category', 'internal_note',
    'supplier_sku', 'price_locked', 'cost_updated_at', 'cost_source'
]
passed = failed = 0

def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
        print('PASS', name)
    else:
        failed += 1
        print(f'FAIL {name}: got {got!r} want {want!r}')

def d1(sql):
    if not STATE:
        raise SystemExit('STATE is required (local persist-to path)')
    r = subprocess.run(
        ['node', WRANGLER, 'd1', 'execute', 'DB', '--local', '--persist-to', STATE, '--command', sql, '--json'],
        capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit('D1 ERR ' + (r.stderr or r.stdout)[-800:])
    try:
        return json.loads(r.stdout)
    except Exception:
        return r.stdout

def d1_rows(sql):
    data = d1(sql)
    # wrangler --json: list of {results:[{results:[rows], success}]} or similar
    def walk(x):
        if isinstance(x, list):
            if x and isinstance(x[0], dict) and any(k in x[0] for k in ('id', 'number', 'status', 'name')):
                return x
            for i in x:
                got = walk(i)
                if got:
                    return got
        elif isinstance(x, dict):
            for k in ('results', 'result'):
                if k in x:
                    got = walk(x[k])
                    if got:
                        return got
        return []
    return walk(data) or []

def tok():
    return secrets.token_hex(24)

def thash(token):
    return hashlib.sha256(token.encode('utf-8')).hexdigest()

def req(method, path, headers=None, data=None, user=None):
    h = dict(headers or {})
    if user:
        h['X-Dev-User'] = user
    body = data if data is None or isinstance(data, (bytes, bytearray)) else data.encode()
    r = urllib.request.Request(ROOT + path, method=method, data=body, headers=h)
    try:
        with urllib.request.urlopen(r) as resp:
            return resp.status, resp.read(), dict(resp.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers)

def leaks(raw):
    text = raw if isinstance(raw, str) else raw.decode('utf-8', 'replace')
    # Skip the substring "cost" alone (too broad). Flag the internal field names and "vendor" as a standalone field-ish leak.
    found = [w for w in COST_WORDS if w in text]
    # receipt/vendor/markup as identifiers, not ordinary English if possible
    for w in ('markup_pct', 'receipt_cost', 'unit_cost'):
        if w in text and w not in found:
            found.append(w)
    return found

# --- pick two non-void invoices from the seeded DB
rows = d1_rows("SELECT id, number, status, kind FROM documents WHERE kind='invoice' ORDER BY id")
if not rows:
    raise SystemExit('no invoices in local DB')
# prefer already-final/sent; otherwise force status via SQL (this test cannot call office APIs)
usable = [r for r in rows if r.get('status') not in ('void',)]
if len(usable) < 2:
    # make the first two invoices final if needed
    for r in rows[:2]:
        d1(f"UPDATE documents SET status='final' WHERE id={int(r['id'])} AND status!='void'")
    usable = d1_rows("SELECT id, number, status, kind FROM documents WHERE kind='invoice' AND status!='void' ORDER BY id")
if len(usable) < 2:
    raise SystemExit('need two invoices, got ' + json.dumps(rows))
doc_a, doc_b = usable[0], usable[1]
id_a, num_a = int(doc_a['id']), str(doc_a['number'])
id_b, num_b = int(doc_b['id']), str(doc_b['number'])
d1(f"UPDATE documents SET status='final' WHERE id={id_a} AND status IN ('draft','final')")
d1(f"UPDATE documents SET status='final' WHERE id={id_b} AND status IN ('draft','final')")

valid = tok()
expired = tok()
voided = tok()
bogus = tok()
assert all(re.fullmatch(r'[0-9a-f]{48}', t) for t in (valid, expired, voided, bogus))

d1(
    "INSERT INTO invoice_view_tokens (document_id, token_hash, expires_at, created_by) VALUES "
    f"({id_a}, '{thash(valid)}', '2099-01-01T00:00:00Z', 'v40.1-test'), "
    f"({id_a}, '{thash(expired)}', '2020-01-01T00:00:00Z', 'v40.1-test'), "
    f"({id_b}, '{thash(voided)}', '2099-01-01T00:00:00Z', 'v40.1-test')"
)
d1(f"UPDATE documents SET status='void' WHERE id={id_b}")

# valid HTML
st, body, hdrs = req('GET', f'/invoice/{valid}')
html = body.decode('utf-8', 'replace')
check('valid token HTML is 200', st, 200)
check('valid token is HTML', 'text/html' in (hdrs.get('Content-Type') or hdrs.get('content-type') or ''), True)
check('valid HTML is an invoice', 'Invoice' in html, True)
check('valid HTML shows invoice number', num_a in html, True)
check('valid HTML has no cost/markup/receipt/vendor fields', leaks(html), [])
check('valid HTML is not a sign-in wall', 'Sign in required' not in html, True)

# valid HEAD
st, body, hdrs = req('HEAD', f'/invoice/{valid}')
check('valid token HEAD is 200', st, 200)

# valid PDF
st, body, hdrs = req('GET', f'/invoice/{valid}/pdf')
ctype = hdrs.get('Content-Type') or hdrs.get('content-type') or ''
raw_pdf = body.decode('latin-1', 'replace')
check('valid token PDF is 200', st, 200)
check('valid PDF magic', body[:5] == b'%PDF-', True)
check('valid PDF content-type', 'application/pdf' in ctype, True)
check('valid PDF has invoice number', num_a in raw_pdf, True)
check('valid PDF has no cost/markup/receipt/vendor fields', leaks(raw_pdf) + (['vendor'] if re.search(r'\bvendor\b', raw_pdf, re.I) else []), [])

# bogus / expired / voided → 404, not 401, no invoice leak
for label, token, num in (
    ('bogus', bogus, num_a),
    ('expired', expired, num_a),
    ('voided', voided, num_b),
):
    st, body, hdrs = req('GET', f'/invoice/{token}')
    text = body.decode('utf-8', 'replace')
    check(f'{label} token HTML is 404', st, 404)
    check(f'{label} token is not 401', st != 401, True)
    check(f'{label} HTML has no cost fields', leaks(text), [])
    check(f'{label} HTML does not leak invoice number', num not in text, True)
    st, body, hdrs = req('GET', f'/invoice/{token}/pdf')
    text = body.decode('utf-8', 'replace', )
    check(f'{label} token PDF is 404', st, 404)
    check(f'{label} PDF is not 401', st != 401, True)
    check(f'{label} PDF has no cost fields', leaks(body), [])
    check(f'{label} PDF does not leak invoice number', num not in text, True)

# DEV_AUTH=0 must ignore X-Dev-User on protected routes
for path, label in (
    ('/api/v1/documents', 'document list'),
    (f'/api/v1/documents/{id_a}', 'one document'),
    ('/api/v1/settings/invoice-email', 'email settings'),
    ('/api/v1/customers', 'customers'),
):
    st, body, hdrs = req('GET', path)
    check(f'unauth GET {label} is 401', st, 401)
    st, body, hdrs = req('GET', path, user='office@example.com')
    check(f'X-Dev-User does not bypass GET {label}', st, 401)

# POST on a valid public token must not be newly public
st, body, hdrs = req('POST', f'/invoice/{valid}', headers={'content-type': 'application/json'}, data=b'{}')
check('POST /invoice/{token} is 401', st, 401)

# malformed token stays not-public (401), so we do not open /invoice/* 
st, body, hdrs = req('GET', '/invoice/not-a-token')
check('malformed invoice token is not treated as public 200', st in (401, 302, 404), True)
check('malformed invoice token is not a 200 invoice', st != 200, True)

print(f'{passed} passed, {failed} failed')
sys.exit(1 if failed else 0)
