#!/usr/bin/env bash
# v40.3 maintenance plans (PPP): window math, enroll, office-only upcoming note + alert, schedule star, booking moves to the other window.
# Needs a DEV_AUTH server (default :8799).
set -u
B=${BASE:-http://127.0.0.1:8799}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'; ALEX='X-Dev-User: alex.tech@example.com'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
cd "$(dirname "$0")/.."

echo "== window math (unit)"
W=$(node --input-type=module -e "import {nextWindowDue as n} from './functions/lib/plans.js'; console.log([n('2026-12-05','05','12'), n('2026-12-05','05','11'), n('2026-05-20','05','11'), n('2026-05-20','05','11',true), n('2027-11-01','05','11',true), n('2026-12-05','09','01')].join(' '))")
check "next window dates" "$W" "2026-12-01 2027-05-01 2026-05-01 2026-11-01 2028-05-01 2027-01-01"

echo "== enroll"
CID=$(post '{"name":"Plan Test Customer","phone":"520-555-0136","address":"100 W Demo St","city":"Tucson"}' $A/customers | j 'd["id"]')
check "tech cannot enroll (403)" "$(code -H "$H" -H "$ALEX" -d '{"customer_id":'$CID',"summer_window":"05","winter_window":"11"}' $A/plans/enroll)" 403
check "bad summer window (400)" "$(code -H "$H" -d '{"customer_id":'$CID',"summer_window":"11","winter_window":"11"}' $A/plans/enroll)" 400
TODAY_M=$(TZ=America/Phoenix date +%m)
E=$(post '{"customer_id":'$CID',"summer_window":"05","winter_window":"'$( [ "$TODAY_M" -ge 10 ] || [ "$TODAY_M" -le 3 ] && echo "$TODAY_M" || echo 10 )'","price":189}' $A/plans/enroll)
PID=$(echo "$E" | j 'd["id"]')
check "enrolled with 2 visits/yr" "$(echo "$E" | j 'd["visits_per_year"]')" 2
check "summer window saved" "$(echo "$E" | j 'd["summer_window"]')" 05
check "second active plan refused (409)" "$(code -H "$H" -d '{"customer_id":'$CID',"summer_window":"06","winter_window":"12"}' $A/plans/enroll)" 409
check "profile has PPP member" "$(curl -s $A/customers/$CID/profile | j 'd["member"]["summer_window"]')" 05

echo "== upcoming note + alert (office only)"
check "tech cannot see upcoming (403)" "$(code -H "$ALEX" $A/plans/upcoming)" 403
U=$(curl -s "$A/plans/upcoming?days=60")
check "plan is in upcoming" "$(echo "$U" | j 'any(i["id"]=='$PID' for i in d["items"])')" True
check "alert fires inside lead time" "$(echo "$U" | j '[i["alert"] for i in d["items"] if i["id"]=='$PID'][0]')" True
check "ack (200)" "$(code -X POST -H "$H" -d '{}' $A/plans/$PID/ack)" 200
check "alert cleared after ack" "$(curl -s "$A/plans/upcoming?days=60" | j '[i["alert"] for i in d["items"] if i["id"]=='$PID'][0]')" False

echo "== booking a visit"
DUE=$(echo "$E" | j 'd["next_visit_due"]')
JB=$(post '{}' $A/agreements/$PID/schedule); JID=$(echo "$JB" | j 'd["id"]')
check "booked a maintenance job" "$(echo "$JB" | j 'd["type"]')" maintenance
check "booked plan leaves the upcoming note" "$(curl -s "$A/plans/upcoming?days=60" | j 'any(i["id"]=='$PID' for i in d["items"])')" False
check "next due moved to the summer window" "$(curl -s "$A/agreements" | j '[g["next_visit_due"][5:7] for g in d if g["id"]=='$PID'][0]')" 05
check "job rows carry customer_plan (schedule star)" "$(curl -s $A/jobs/$JID | j 'd.get("customer_plan")')" 1

echo "== change windows / end"
check "tech cannot change (403)" "$(code -H "$H" -H "$ALEX" -d '{"summer_window":"06"}' $A/plans/$PID)" 403
check "office changes summer window" "$(post '{"summer_window":"06"}' $A/plans/$PID | j 'd["summer_window"]')" 06
check "office ends plan" "$(post '{"active":false}' $A/plans/$PID | j 'd["active"]')" 0
echo "v403-plans: $pass passed, $fail failed"
[ "$fail" = 0 ]
