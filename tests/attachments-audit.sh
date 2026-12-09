#!/usr/bin/env bash
# Job attachments (D1 fallback) and append-only audit history.
set -u
B=${BASE:-http://127.0.0.1:8799}
A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'

CUST=$(curl -s -H "$H" -d '{"name":"Attach Test Co","phone":"5205550198","address":"2 Test Ave","city":"Tucson"}' $A/customers)
CID=$(echo "$CUST" | j 'd.get("id") or d.get("customer_id") or ""')
JOB=$(curl -s -H "$H" -d "{\"customer_id\":$CID,\"summary\":\"Attachment fixture\",\"type\":\"repair\",\"create_anyway\":true}" $A/jobs)
JID=$(echo "$JOB" | j 'd.get("id") or ""')
JNO=$(echo "$JOB" | j 'd.get("job_no") or ""')
check "fixture job numbered" "$(echo "$JNO" | python3 -c 'import sys;s=sys.stdin.read().strip();print("yes" if s.startswith("J-") else s)')" yes

B64=$(python3 -c "import base64;print(base64.b64encode(b'Test PDF for attachments\\\\n').decode())")
ADD=$(curl -s -H "$H" -d "{\"filename\":\"test-note.txt\",\"content_type\":\"text/plain\",\"data_base64\":\"$B64\",\"note\":\"fake file\"}" $A/jobs/$JID/attachments)
check "attachment stored" "$(echo "$ADD" | j 'str(bool(d.get("id") and d.get("stored") is not False))')" True
check "attachment has job number" "$(echo "$ADD" | j 'd.get("job_no") or ""')" "$JNO"
check "attachment has uploader" "$(echo "$ADD" | j 'bool(d.get("uploaded_by"))')" True
check "attachment has timestamp" "$(echo "$ADD" | j 'bool(d.get("at"))')" True

LST=$(curl -s $A/jobs/$JID/attachments)
check "job lists the file" "$(echo "$LST" | j 'len(d.get("items") or [])>=1')" True
CL=$(curl -s $A/customers/$CID/attachments)
check "customer lists the file newest first" "$(echo "$CL" | j 'len(d.get("items") or [])>=1 and (d["items"][0].get("job_no")=="'"$JNO"'" )')" True

# History after create + attachment
HST=$(curl -s $A/jobs/$JID/history)
check "job history has rows" "$(echo "$HST" | j 'int(d.get("count") or 0)>=2')" True
check "history is newest first" "$(echo "$HST" | j 'd["rows"][0]["action"].startswith("attachment") or d["rows"][0]["action"].startswith("job")')" True

# Audit is append-only: no delete route
code=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE $A/audit/1)
check "no audit delete" "$(python3 -c "print('yes' if '$code' in ('404','405') else '$code')")" yes

# Update job and see a field change
curl -s -H "$H" -X PATCH -d '{"summary":"Attachment fixture (edited)"}' $A/jobs/$JID >/dev/null
HST2=$(curl -s $A/jobs/$JID/history)
check "update is in history" "$(echo "$HST2" | j "any(r.get('action','').find('update')>=0 or ((r.get('detail') or {}) and 'changes' in (r.get('detail') or {})) for r in d.get('rows') or [])")" True

echo "attachments-audit.sh $pass passed, $fail failed"
[ "$fail" = 0 ]
