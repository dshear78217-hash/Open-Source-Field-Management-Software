#!/usr/bin/env bash
# Unique sequential J- / INV- / EST- numbers from the server-side counter.
set -u
B=${BASE:-http://127.0.0.1:8799}
A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }

CUST=$(post '{"name":"Numbering Test Co","phone":"5205550199","address":"1 Test Ave","city":"Tucson"}' $A/customers)
CID=$(echo "$CUST" | j 'd.get("id") or d.get("customer_id") or (d.get("error") and "")')
if [ -z "$CID" ]; then echo "FAIL could not create customer: $CUST"; exit 1; fi
# Duplicate warning may 409 if rerun; try force
if echo "$CUST" | grep -q customer_id; then CID=$(echo "$CUST" | j 'd.get("id") or d["customer_id"]'); fi

J1=$(post "{\"customer_id\":$CID,\"summary\":\"First numbering job\",\"type\":\"repair\",\"create_anyway\":true}" $A/jobs)
N1=$(echo "$J1" | j 'd.get("job_no") or d.get("job_number") or ""')
ID1=$(echo "$J1" | j 'd.get("id") or ""')
check "first job has J- prefix" "$(echo "$N1" | python3 -c 'import sys;s=sys.stdin.read().strip();print("yes" if s.startswith("J-") else s)')" yes

J2=$(post "{\"customer_id\":$CID,\"summary\":\"Second numbering job\",\"type\":\"repair\",\"create_anyway\":true}" $A/jobs)
N2=$(echo "$J2" | j 'd.get("job_no") or ""')
ID2=$(echo "$J2" | j 'd.get("id") or ""')
SEQ=$(python3 -c "a='$N1';b='$N2';print(int(b.split('-')[1])==int(a.split('-')[1])+1)")
check "second job is next in sequence" "$SEQ" True
check "numbers are unique" "$(python3 -c "print('yes' if '$N1'!='$N2' else 'no')")" yes

# Search by number
S=$(curl -s "$A/jobs?q=$N1")
check "search finds job by J-number" "$(echo "$S" | j "any(x.get('job_no')=='$N1' or x.get('id')==$ID1 for x in (d if isinstance(d,list) else d.get('items') or d.get('jobs') or []))")" True

INV1=$(post "{\"kind\":\"invoice\",\"job_id\":$ID1}" $A/documents)
NUM1=$(echo "$INV1" | j 'd.get("number") or ""')
SEQN=$(echo "$N1" | sed 's/^J-//')
check "first invoice labeled from job" "$NUM1" "INV-$SEQN"

INV2=$(post "{\"kind\":\"invoice\",\"job_id\":$ID1}" $A/documents)
NUM2=$(echo "$INV2" | j 'd.get("number") or ""')
check "second invoice gets -2 suffix" "$NUM2" "INV-$SEQN-2"

EST1=$(post "{\"kind\":\"estimate\",\"job_id\":$ID1}" $A/documents)
ENUM=$(echo "$EST1" | j 'd.get("number") or ""')
check "estimate labeled EST- from job" "$ENUM" "EST-$SEQN"

# link back
check "invoice links to job" "$(echo "$INV1" | j "str(d.get('job_id'))+'|'+str(d.get('job_no') or '')")" "$ID1|$N1"
check "invoice links to customer" "$(echo "$INV1" | j 'str(d.get("customer_id"))')" "$CID"

echo "numbers.sh $pass passed, $fail failed"
[ "$fail" = 0 ]
