#!/usr/bin/env bash
# Derived job stages (lifecycle) and "show on the schedule" for users who work in the field.
set -u
B=${BASE:-http://127.0.0.1:8799}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
FIELD='X-Dev-User: field.newbie@example.com'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }
patch() { curl -s -X PATCH -H "$H" "${@:2}" -d "$1"; }
stg() { curl -s $A/jobs/$1 | j '[p["key"]+":"+p["state"]+":"+p["detail"] for p in d["progress"] if not p.get("hidden")]'; }

echo "== on-schedule users appear in /techs and /schedule"
TECH=$(post '{"name":"Field Newbie","email":"field.newbie@example.com","role":"tech","skills":"repair","color":"#112233"}' $A/users)
TID=$(echo "$TECH" | j 'd["id"]')
check "new tech defaults on_schedule" "$(echo "$TECH" | j 'str(d["on_schedule"])+"|"+d["role"]')" "1|tech"
check "new tech is in /techs immediately" "$(curl -s $A/techs | j 'any(t["id"]=='$TID' and t["color"]=="#112233" for t in d)')" True
check "new tech has a column on today's schedule" "$(curl -s $A/schedule | j 'any(t["id"]=='$TID' for t in d["techs"])')" True

ADM=$(post '{"name":"Dana Field Admin","email":"dana.field@example.com","role":"admin"}' $A/users)
AID=$(echo "$ADM" | j 'd["id"]')
check "new admin defaults off the schedule" "$(echo "$ADM" | j 'str(int(d.get("on_schedule") or 0))')" 0
check "admin is not in /techs until toggled" "$(curl -s $A/techs | j 'any(t["id"]=='$AID' for t in d)')" False
check "toggle admin on_schedule on" "$(patch '{"on_schedule":true}' $A/users/$AID | j 'str(d["on_schedule"])+"|"+d["role"]')" "1|admin"
check "toggled admin appears in /techs and schedule" "$(curl -s $A/techs | j 'any(t["id"]=='$AID' for t in d)')|$(curl -s $A/schedule | j 'any(t["id"]=='$AID' for t in d["techs"])')" "True|True"
check "toggle off removes them from /techs and schedule" "$(patch '{"on_schedule":false}' $A/users/$AID >/dev/null; curl -s $A/techs | j 'any(t["id"]=='$AID' for t in d)')|$(curl -s $A/schedule | j 'any(t["id"]=='$AID' for t in d["techs"])')" "False|False"
check "inactive tech is not listed even if on_schedule" "$(patch '{"active":false}' $A/users/$TID >/dev/null; curl -s $A/techs | j 'any(t["id"]=='$TID' for t in d)')" False
# reactivate so we don't leave junk; not asserted
patch '{"active":true}' $A/users/$TID >/dev/null

echo "== derived stages across a job's lifecycle"
CUST=$(post '{"name":"Stage Lifecycle Customer","address":"10 FOUND Stage St","city":"Tucson"}' $A/customers)
CID=$(echo "$CUST" | j 'd["id"]')
JOB=$(post '{"customer_id":'$CID',"summary":"Lifecycle stage test","create_anyway":true}' $A/jobs)
JID=$(echo "$JOB" | j 'd["id"]')
check "unscheduled: appointment current, proposal skipped/None, invoice not current" "$(stg $JID)" "['appointment:current:Not scheduled', 'proposal:skipped:None', 'invoice:todo:None', 'payment:todo:None']"

# Assign the newly created field tech (idle — seed techs may already have an active job).
post '{"tech_id":'$TID',"date":"2026-12-10","start":"09:00","duration_min":60}' $A/jobs/$JID/schedule >/dev/null
check "scheduled with tech: appointment current (Scheduled …)" "$(curl -s $A/jobs/$JID | j '[p["state"]+":"+p["detail"].split()[0] for p in d["progress"] if p["key"]=="appointment"][0]')" "current:Scheduled"
check "proposal still skipped while appointment is open" "$(curl -s $A/jobs/$JID | j '[p["state"]+":"+p["detail"] for p in d["progress"] if p["key"]=="proposal"][0]')" "skipped:None"

# walk the tech status to Complete (office, with confirm)
post '{"status":"en_route","confirm":true}' -H "$FIELD" $A/jobs/$JID/status >/dev/null
check "en route: appointment In progress, still current" "$(curl -s $A/jobs/$JID | j '[p["detail"]+":"+p["state"] for p in d["progress"] if p["key"]=="appointment"][0]')" "In progress:current"
post '{"status":"at_job","confirm":true}' -H "$FIELD" $A/jobs/$JID/status >/dev/null
post '{"status":"complete","confirm":true}' -H "$FIELD" $A/jobs/$JID/status >/dev/null
check "complete: appointment checked, proposal skipped, invoice becomes current" "$(stg $JID)" "['appointment:done:Complete', 'proposal:skipped:None', 'invoice:current:None', 'payment:todo:None']"

EST=$(post '{"kind":"estimate","job_id":'$JID'}' $A/documents)
EID=$(echo "$EST" | j 'd["id"]')
check "draft proposal after appointment is done: proposal current" "$(stg $JID)" "['appointment:done:Complete', 'proposal:current:Draft', 'invoice:todo:None', 'payment:todo:None']"
post '{"status":"sent"}' $A/documents/$EID/mark >/dev/null
# sent may 409 if still draft (must finalize first)
if [ "$(curl -s $A/documents/$EID | j 'd["status"]')" = draft ]; then
  # leave as draft — already asserted current Draft
  true
fi

# A second job to test the no-proposal invoice/payment path cleanly
JOB2=$(post '{"customer_id":'$CID',"summary":"Lifecycle invoice path","create_anyway":true}' $A/jobs)
J2=$(echo "$JOB2" | j 'd["id"]')
post '{"tech_id":'$TID',"date":"2026-12-11","start":"10:00","duration_min":60,"override_do_not_service":false}' $A/jobs/$J2/schedule >/dev/null
post '{"status":"en_route","confirm":true}' -H "$FIELD" $A/jobs/$J2/status >/dev/null
post '{"status":"at_job","confirm":true}' -H "$FIELD" $A/jobs/$J2/status >/dev/null
post '{"status":"complete","confirm":true}' -H "$FIELD" $A/jobs/$J2/status >/dev/null
INV=$(post '{"kind":"invoice","job_id":'$J2',"lines":[{"description":"Diagnostic","qty":1,"unit_price":100,"taxable":false}]}' $A/documents)
IID=$(echo "$INV" | j 'd["id"]')
check "invoice draft (no proposal): invoice current Draft, payment None" "$(stg $J2)" "['appointment:done:Complete', 'proposal:skipped:None', 'invoice:current:Draft', 'payment:todo:None']"
post '{}' $A/documents/$IID/finalize >/dev/null
check "finalized unpaid: invoice done, payment current with amount owed" "$(curl -s $A/jobs/$J2 | j '[p["key"]+":"+p["state"]+":"+p["detail"] for p in d["progress"] if not p.get("hidden")]')" "['appointment:done:Complete', 'proposal:skipped:None', 'invoice:done:Final unpaid', 'payment:current:\$100.00 owed']"
# The dollar sign may be escaped differently — compare via python more loosely if needed
PAYDET=$(curl -s $A/jobs/$J2 | j '[p["state"]+"|"+p["detail"] for p in d["progress"] if p["key"]=="payment"][0]')
check "payment detail is dollars owed" "$(echo "$PAYDET" | python3 -c "import sys;s=sys.stdin.read().strip();print('ok' if s.startswith('current|\$') and s.endswith(' owed') else s)")" ok
post '{"status":"paid"}' $A/documents/$IID/mark >/dev/null
check "paid in full: payment checked" "$(curl -s $A/jobs/$J2 | j '[p["state"]+":"+p["detail"] for p in d["progress"] if p["key"]=="payment"][0]')" "done:Paid \$100.00"

# Leave no extra office admin behind (later tests assert the last admin cannot be demoted).
patch '{"active":false}' $A/users/$AID >/dev/null

echo "---- final: $pass passed, $fail failed"
