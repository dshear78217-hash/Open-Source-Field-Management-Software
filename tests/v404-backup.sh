#!/usr/bin/env bash
# v40.4 full data backup: admin-only zip with CSV per table, data.json, manifest; no secrets; export logged. Needs a DEV_AUTH server (default :8799).
set -u
B=${BASE:-http://127.0.0.1:8799}; A="$B/api/v1"
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
ALEX='X-Dev-User: alex.tech@example.com'; T=$(mktemp -d)
check "tech cannot download (403)" "$(code -H "$ALEX" $A/admin/backup)" 403
AGK=$(curl -s -H 'content-type: application/json' -d '{"name":"v404 agent","scopes":["read","admin"]}' $A/agents | python3 -c "import sys,json;print(json.load(sys.stdin).get('api_key',''))")
[ -n "$AGK" ] && check "API key cannot download (403)" "$(code -H "Authorization: Bearer $AGK" $A/admin/backup)" 403
check "admin download (200)" "$(curl -s -D $T/h -o $T/b.zip -w '%{http_code}' $A/admin/backup)" 200
check "zip content type" "$(grep -i '^content-type' $T/h | tr -d '\r' | awk '{print $2}')" application/zip
python3 - "$T/b.zip" > $T/out <<'PY'
import sys, zipfile, json, csv, io, re
ver = re.search(r"APP_VERSION = '([^']+)'", open('functions/lib/backup.js').read()).group(1)
z = zipfile.ZipFile(sys.argv[1]); n = z.namelist(); print('testzip', z.testzip())
m = json.loads(z.read('manifest.json')); d = json.loads(z.read('data.json'))
need = ['customers', 'locations', 'jobs', 'documents', 'users', 'agreements', 'notes']
print('csvs', all(f'csv/{t}.csv' in n for t in need if t in d['tables']), all(t in d['tables'] for t in ['customers', 'jobs', 'users', 'agreements']))
print('counts', all(m['row_counts'][t] == len(d['tables'][t]['rows']) for t in m['row_counts']))
blob = z.read('data.json').decode() + ''.join(z.read(f).decode('utf-8-sig') for f in n if f.endswith('.csv'))
cols = set(c for t in d['tables'].values() for r in t['rows'][:1] for c in r)
print('nosecret', not any(k in c.lower() for c in cols for k in ['password', 'token', 'secret', 'key_hash', 'api_key']))
print('meta', bool(m['schema_version']) and m['app_version'] == ver and 'Arizona' in m['exported_at_phoenix'])
print('csvrows', len(list(csv.reader(io.StringIO(z.read('csv/customers.csv').decode('utf-8-sig'))))) - 1 == m['row_counts']['customers'])
PY
check "zip valid" "$(grep testzip $T/out)" "testzip None"
check "csv per key table + json tables" "$(grep '^csvs' $T/out)" "csvs True True"
check "manifest counts match" "$(grep '^counts' $T/out)" "counts True"
check "no secret columns" "$(grep '^nosecret' $T/out)" "nosecret True"
check "manifest schema/app version/AZ time" "$(grep '^meta' $T/out)" "meta True"
check "customers.csv rows match" "$(grep '^csvrows' $T/out)" "csvrows True"
check "export logged in audit" "$(curl -s "$A/audit?limit=20" | python3 -c "import sys,json;d=json.load(sys.stdin);print(any(r.get('action')=='backup.download' for r in (d.get('rows') if isinstance(d,dict) else d)))")" True
rm -rf $T
echo "v404-backup: $pass passed, $fail failed"
[ "$fail" = 0 ]
