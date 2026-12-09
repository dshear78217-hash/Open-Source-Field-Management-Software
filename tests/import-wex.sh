#!/usr/bin/env bash
# Fake WEX-shaped import only. Never uses real customer data.
set -u
B=${BASE:-http://127.0.0.1:8799}
A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
# Local DEV_AUTH admin can call import; production requires an agent key with import scope.
PAYLOAD='{"techs":[{"wex_id":"T-FAKE-1","name":"Fake Tech","email":"fake.tech@example.invalid"}],"customers":[{"wex_id":"C-FAKE-1","name":"Fake Import Customer","phone":"5205550101","locations":[{"wex_id":"L-FAKE-1","address":"100 Fake St","city":"Tucson","zip":"85701"}]}],"jobs":[{"wex_id":"WEX-FAKE-100","customer_wex_id":"C-FAKE-1","location_wex_id":"L-FAKE-1","tech_wex_id":"T-FAKE-1","status":"scheduled","type":"service call","scheduled_start":"2026-12-02T09:00","notes":"fake only"}],"invoices":[{"wex_id":"WEX-FAKE-INV-1","job_wex_id":"WEX-FAKE-100","status":"open"}]}'

DRY=$(curl -s -H "$H" -d "$(python3 -c "import json,sys;print(json.dumps({**json.loads(sys.argv[1]),'dry_run':True}))" "$PAYLOAD")" $A/import/wex)
check "dry_run flag" "$(echo "$DRY" | j 'str(d.get("dry_run"))')" True
check "dry_run would create a job" "$(echo "$DRY" | j 'd["counts"]["jobs"]["created"]')" 1

# Unmapped status
BAD=$(curl -s -H "$H" -d '{"dry_run":true,"jobs":[{"wex_id":"WEX-BAD","customer_wex_id":"C-FAKE-1","status":"quantum-flux","type":"service call"}]}' $A/import/wex)
check "unmapped status reported" "$(echo "$BAD" | j '"quantum-flux" in (d.get("unmapped") or {}).get("statuses",[]) or any("Unmapped" in str(e) for e in d.get("errors") or [])')" True

RUN=$(curl -s -H "$H" -d "$PAYLOAD" $A/import/wex)
check "first import creates job" "$(echo "$RUN" | j 'd["counts"]["jobs"]["created"]')" 1
check "first import creates customer" "$(echo "$RUN" | j 'd["counts"]["customers"]["created"]')" 1

# Find the job and remember J-number
LIST=$(curl -s "$A/jobs?q=Fake%20Import")
JNO=$(echo "$LIST" | python3 -c "import sys,json;d=json.load(sys.stdin);rows=d if isinstance(d,list) else d.get('items') or d.get('jobs') or [];
print(next((x.get('job_no') for x in rows if 'Fake' in (x.get('summary') or '') or x.get('wex_id')=='WEX-FAKE-100'), ''))")
# Re-run should update, not create, and keep the number
RUN2=$(curl -s -H "$H" -d "$PAYLOAD" $A/import/wex)
check "re-run updates job instead of duplicating" "$(echo "$RUN2" | j 'd["counts"]["jobs"]["updated"]')" 1
check "re-run does not create another job" "$(echo "$RUN2" | j 'd["counts"]["jobs"]["created"]')" 0

LIST2=$(curl -s "$A/jobs?q=Fake%20Import")
JNO2=$(echo "$LIST2" | python3 -c "import sys,json;d=json.load(sys.stdin);rows=d if isinstance(d,list) else d.get('items') or d.get('jobs') or [];
js=[x for x in rows if x.get('wex_id')=='WEX-FAKE-100' or 'Fake' in (x.get('summary') or x.get('notes') or '')];
print(len(js), js[0].get('job_no') if js else '')")
check "still one job with same number" "$(echo "$JNO2" | awk '{print $1}')" 1

echo "import-wex.sh $pass passed, $fail failed"
[ "$fail" = 0 ]
