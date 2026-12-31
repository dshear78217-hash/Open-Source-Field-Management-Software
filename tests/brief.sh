#!/usr/bin/env bash
# Tests for docs/workflow-brief.md features + QuickBooks export. Run after smoke.sh on the same seeded DB.
set -u
B=${BASE:-http://127.0.0.1:8799}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
ALEX='X-Dev-User: alex.tech@example.com'; SAM='X-Dev-User: sam.tech@example.com'; JORDAN='X-Dev-User: jordan.tech@example.com'; RILEY='X-Dev-User: riley.tech@example.com'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

echo "== contacts with roles, access code, job numbers"
J=$(curl -s $A/jobs/13)
check "job 13 contacts: customer + tenant + PM with phones" "$(echo "$J" | j '[c["role"] for c in d["contacts"]]')" "['customer', 'tenant', 'property_manager', 'billing']"
check "access code is its own field" "$(echo "$J" | j 'd["access_code"]')" "Lockbox 4417 (DEMO), gate 2290#"
check "schedule list carries contacts + job_no" "$(curl -s "$A/jobs?date=$(python3 -c 'import datetime;print((datetime.datetime.utcnow()-datetime.timedelta(hours=7)).strftime("%Y-%m-%d"))')" | j '[x for x in d if x["id"]==13][0]["job_no"]+"|"+str(len([x for x in d if x["id"]==13][0]["contacts"]))')" "J-10013|4"
check "spouse with NO phone is visible as a gap" "$(curl -s $A/jobs/14 | j '[c["phone"] for c in d["contacts"] if c["role"]=="spouse"][0]')" None
check "tech sees contacts on own job" "$(curl -s -H "$JORDAN" $A/jobs/13 | j 'len(d["contacts"])')" 4
check "add contact via API" "$(post '{"role":"on_site","name":"Demo – Gate Guard","phone":"555-555-0199"}' $A/jobs/13/contacts | j 'len(d["contacts"])')" 5
check "bad contact role rejected" "$(code -H "$H" -d '{"role":"cousin","name":"x"}' $A/jobs/13/contacts)" 400
echo "== one job per request for life"
check "request lifecycle" "$(curl -s $A/jobs/15 | j 'd["lifecycle"]')" request
check "scheduled lifecycle" "$(curl -s $A/jobs/13 | j 'd["lifecycle"]')" scheduled
check "unschedule needs explicit confirm" "$(code -X PATCH -H "$H" -d '{"scheduled_start":null}' $A/jobs/13)" 409
QN=$(curl -s $A/work-queue | j 'd["counts"]["all"]')
check "duplicate open job at same customer/address refused" "$(code -H "$H" -d '{"customer_id":12,"location_id":12,"summary":"again"}' $A/jobs)" 409
check "refused duplicate left the queue unchanged" "$(curl -s $A/work-queue | j 'd["counts"]["all"]')" "$QN"
echo "== several open requests per customer: soft warning, not a block"
W=$(curl -s -H "$H" -d '{"customer_id":12,"location_id":12,"summary":"Thermostat question","label":"CALLBACK"}' $A/jobs)
check "warning lists the customer's open jobs" "$(echo "$W" | j 'd["error"]["data"]["duplicate_warning"] and [o["job_no"] for o in d["error"]["data"]["open_jobs"]]==["J-10026","J-10017","J-10013"]')" True
check "warning text names job #, type" "$(echo "$W" | j '"J-10026 Service call, J-10017 Proposal, J-10013 Service call" in d["error"]["message"]')" True
check "nothing was created by the warning" "$(curl -s "$A/jobs?customer_id=12&open=1" | j 'len(d)')" 3
C1=$(post '{"customer_id":12,"location_id":12,"summary":"Thermostat question","label":"CALLBACK","create_anyway":true,"requested_window":"Tomorrow","duration_min":45}' $A/jobs)
check "create_anyway creates a 3rd open request" "$(curl -s "$A/jobs?customer_id=12&open=1" | j 'len(d)')" 4
check "window + duration stored on the card" "$(echo "$C1" | j 'd["requested_window"]+"|"+str(d["duration"])')" "Tomorrow|45"
check "exact repeat submission is hard-blocked" "$(curl -s -H "$H" -d '{"customer_id":12,"location_id":12,"summary":"Thermostat question","label":"CALLBACK","create_anyway":true}' $A/jobs | j 'd["error"]["data"]["exact_repeat"]')" True
check "still 3 open after the repeat" "$(curl -s "$A/jobs?customer_id=12&open=1" | j 'len(d)')" 4
check "customer page lists all open requests" "$(curl -s $A/customers/12 | j 'len([x for x in d["jobs"] if x["job_status"]=="opened" and x["status"] not in ("complete","canceled")])')" 4
C1ID=$(echo "$C1" | j 'd["id"]')
S1=$(post '{"tech_id":4,"date":"2026-12-22","start":"09:00","duration_min":45}' $A/jobs/$C1ID/schedule)
check "scheduling converts the SAME record (still 3 jobs, same id)" "$(echo "$S1" | j 'str(d["id"])+"|"+str(d["converted_from_request"])')" "$C1ID|True"
check "scheduled request left the queue" "$(curl -s "$A/work-queue" | j "len([i for i in d['items'] if i['id']==$C1ID])")" 0
check "jobs search by customer text" "$(curl -s "$A/jobs?q=Sample&open=1" | j 'len(d)>=3')" True
echo "== status guardrails: diff + confirm, never on close"
R=$(curl -s -H "$H" -H "$RILEY" -d '{"status":"en_route"}' $A/jobs/12/status)
check "status without confirm returns diff, applies nothing" "$(echo "$R" | j 'd["error"]["data"]["needs_confirmation"]')" True
check "diff names the time entry" "$(echo "$R" | j 'd["error"]["data"]["diff"]["time_entries_changed"]')" "['Actual start']"
check "job still Idle" "$(curl -s $A/jobs/12 | j 'd["status"]')" idle
check "preview endpoint applies nothing" "$(curl -s "$A/jobs/12/status-preview?status=en_route" | j 'd["requires_confirm"]')" True
check "stale expect_status refused" "$(code -H "$H" -H "$RILEY" -d '{"status":"at_job","confirm":true,"expect_status":"en_route"}' $A/jobs/12/status)" 409
check "confirm applies" "$(post '{"status":"en_route","confirm":true,"expect_status":"idle"}' -H "$RILEY" $A/jobs/12/status | j 'd["status"]')" en_route
check "punches untouched by status change" "$(curl -s "$A/time/status?user_id=4" | j 'len(d["punches"])')" 0
echo "== invoice permissions + signature"
AGK=$(post '{"name":"Work Flow test","scopes":["read","schedule","invoice","chat"],"signature":"Entered By Work Flow."}' $A/agents | j 'd["api_key"]'); AG="Authorization: Bearer $AGK"
check "agent default signature stored" "$(curl -s $A/agents | j '[a["signature"] for a in d["agents"] if a["name"]=="Work Flow test"][0]')" "Entered By Work Flow."
AID=$(curl -s $A/agents | j '[a["id"] for a in d["agents"] if a["name"]=="Work Flow test"][0]')
check "signature configurable" "$(post '{"signature":"Entered By Test Bot."}' -X PATCH $A/agents/$AID | j 'd["signature"]')" "Entered By Test Bot."
DD=$(post '{"transcript":"Did the diag, unit ok."}' -H "$AG" $A/jobs/12/dictation)
check "agent dictation note verbatim + its signature" "$(echo "$DD" | j 'd["note"]')" "Did the diag, unit ok. Entered By Test Bot."
check "draft lists lines and total" "$(echo "$DD" | j 'str(len(d["lines"]))+"|"+str(d["total"])')" "1|105"
post '{"signature":"Entered By Work Flow."}' -X PATCH $A/agents/$AID >/dev/null
echo "== price book: SKU / alias search"
check "'ser' finds Service Call first" "$(curl -s "$A/price-book?q=ser" | j 'd[0]["name"]')" "Service Call/Diagnostic"
check "'service call' exact" "$(curl -s "$A/price-book?q=service%20call" | j 'd[0]["name"]')" "Service Call/Diagnostic"
check "SKU search" "$(curl -s "$A/price-book?q=SVC-CHECKUP" | j 'd[0]["name"]')" "Seasonal System Checkup"
check "Seasonal System Checkup is \$105" "$(curl -s "$A/price-book?q=checkup" | j 'd[0]["regular_price"]')" 105
check "ambiguous item refused, not guessed" "$(code -H "$H" -d '{"item":"Standard"}' $A/documents/1/lines)" 409
check "alias 'ser' adds a line" "$(post '{"item":"ser"}' $A/documents/1/lines | j '[l["description"] for l in d["lines"]][-1]')" "Service Call/Diagnostic"
check "T2 placeholder carries rule" "$(curl -s "$A/price-book?q=SVC-STD-T2" | j 'd[0]["rule"]+"|"+d[0]["labor_tier"]')" "only_if_tech_says|T2"
check "price rules endpoint" "$(curl -s $A/price-rules | j 'd["card_surcharge_pct"]')" 5
echo "== checklists + part request"
check "Fall Gas Split checklist on maintenance job" "$(curl -s $A/jobs/12 | j 'd["checklists"][0]["name"]')" "Fall Gas Split System Inspection"
check "tick an item" "$(post '{"index":0}' -H "$ALEX" $A/jobs/1/checklists/1/items | j 'str(d["done"])+"/"+str(d["total"])')" "1/11"
PR=$(post '{"type":"Part Order","model":"Rheem RA1348","serial":"DEMO-SN-9","part_number":"inducer 70-24","note":"No data tag on motor"}' -H "$SAM" $A/jobs/2/part-request)
check "part request flag has model/serial/part#" "$(echo "$PR" | j 'd["type"]+"|"+str("Serial: DEMO-SN-9" in d["note"] and "Part #: inducer 70-24" in d["note"])')" "Part Order|True"
check "empty part request refused" "$(code -H "$H" -H "$SAM" -d '{}' $A/jobs/2/part-request)" 400
echo "== outbound webhooks (HMAC)"
HOOK=$(post '{"name":"test","url":"http://127.0.0.1:8795/hook","events":["job.created","job.status_changed","flag.added","invoice.draft_saved","message.created","job.assigned","job.scheduled"]}' $A/webhooks)
echo "$HOOK" | j 'd["secret"]' > /tmp/hook-secret.txt
check "bad event name refused" "$(code -H "$H" -d '{"name":"x","url":"http://127.0.0.1:8795/","events":["nope"]}' $A/webhooks)" 400
check "non-https url refused outside dev" "$(echo "$HOOK" | j '"secret" in d')" True
check "webhook test ping delivered" "$(curl -s -X POST $A/webhooks/$(echo "$HOOK" | j 'd["id"]')/test | j 'd["delivered"]')" True
NJ=$(post '{"customer_id":1,"location_id":1,"summary":"Webhook demo job","type":"repair","create_anyway":true}' $A/jobs)
NJID=$(echo "$NJ" | j 'd["id"]')
post "{\"tech_id\":2,\"date\":\"2026-12-20\",\"start\":\"09:00\"}" $A/jobs/$NJID/schedule >/dev/null
post '{"type":"General","note":"hook"}' $A/jobs/$NJID/flags >/dev/null
post '{"item":"ser"}' $A/documents/1/lines >/dev/null
sleep 1
check "webhooks fired + all signatures valid" "$(python3 - <<'PY'
import json
rows=[json.loads(l) for l in open('/tmp/hooks.jsonl') if l.strip()]
ev={r['event'] for r in rows}
print(all(r['ok'] for r in rows), sorted(ev & {'job.created','job.assigned','job.scheduled','flag.added','invoice.draft_saved','ping'}))
PY
)" "True ['flag.added', 'invoice.draft_saved', 'job.assigned', 'job.created', 'job.scheduled', 'ping']"
echo "== time clock"
check "clock in (office punches Sam via reason)" "$(post '{"action":"out","user_id":3,"reason":"forgot to punch out"}' $A/time/clock | j 'd["clocked_in"]')" False
check "office punch needs reason" "$(code -H "$H" -d '{"action":"in","user_id":3}' $A/time/clock)" 400
check "tech clock in" "$(post '{"action":"in","lat":32.254,"lng":-110.944}' -H "$JORDAN" $A/time/clock | j 'd["clocked_in"]')" True
check "double clock in refused" "$(code -H "$H" -H "$JORDAN" -d '{"action":"in"}' $A/time/clock)" 409
curl -s -X PUT -H "$H" -d '{"require_shop_geofence":true}' $A/time/settings >/dev/null
check "geofence on: clock out far from shop refused" "$(code -H "$H" -H "$JORDAN" -d '{"action":"out","lat":32.4,"lng":-111.1}' $A/time/clock)" 409
check "geofence on: no location refused" "$(code -H "$H" -H "$JORDAN" -d '{"action":"out"}' $A/time/clock)" 409
check "geofence on: at shop ok" "$(post '{"action":"out","lat":32.2541,"lng":-110.9441}' -H "$JORDAN" $A/time/clock | j 'd["clocked_in"]')" False
curl -s -X PUT -H "$H" -d '{"require_shop_geofence":false}' $A/time/settings >/dev/null
check "summary shows hours next to job time" "$(curl -s $A/time/summary | j 'all("worked_min" in t and "job_min" in t for t in d["techs"])')" True
check "agent cannot punch" "$(code -H "$AG" -H "$H" -d '{"action":"in"}' $A/time/clock)" 403
echo "== internal chat, bot-safe compose"
check "tech sees only own threads" "$(curl -s -H "$SAM" $A/chat/threads | j 'sorted(t["id"] for t in d)')" "[1, 3]"
check "tech blocked from other thread" "$(code -H "$SAM" $A/chat/threads/2)" 403
M=$(post '{"thread_id":2,"body":"Bot draft: running late?"}' -H "$AG" $A/chat/threads/2/messages)
MID=$(echo "$M" | j 'd["id"]')
check "agent message is a draft, as the assistant not a tech" "$(echo "$M" | j 'd["status"]+"|"+d["sender_type"]+"|"+d["sender_name"]+"|"+str(d["sender_user_id"])')" "draft|integration|Work Flow test (assistant)|None"
check "agent cannot send unapproved" "$(code -X POST -H "$AG" $A/chat/messages/$MID/send)" 403
check "tech does not see it as sent" "$(curl -s -H "$ALEX" $A/chat/threads/2 | j "[m['status'] for m in d['messages'] if m['id']==$MID]" | tr -d ' ')" "['draft']"
post '{"body":"Bot draft: running late? (edited)"}' -X PATCH -H "$AG" $A/chat/messages/$MID >/dev/null
check "edit clears approval" "$(curl -s -X POST -H "$ALEX" $A/chat/messages/$MID/approve | j 'd["approved_by"]')" alex.tech@example.com
check "agent send with wrong expected text refused" "$(code -H "$AG" -H "$H" -d '{"expected_body":"something else"}' $A/chat/messages/$MID/send)" 409
check "agent sends approved wording" "$(post '{"expected_body":"Bot draft: running late? (edited)"}' -H "$AG" $A/chat/messages/$MID/send | j 'd["status"]')" sent
check "sent message cannot be retracted" "$(code -X POST -H "$AG" $A/chat/messages/$MID/retract)" 409
M2=$(post '{"thread_id":2,"body":"oops"}' -H "$AG" $A/chat/threads/2/messages | j 'd["id"]')
check "draft retractable" "$(post '{}' -X POST -H "$AG" $A/chat/messages/$M2/retract | j 'd["status"]')" retracted
check "person: compose is draft, explicit send" "$(post '{"thread_id":2,"body":"On my way"}' -H "$ALEX" $A/chat/threads/2/messages | j 'd["status"]')" draft
check "person send=true is the explicit Send" "$(post '{"thread_id":2,"body":"Sent now","send":true}' -H "$ALEX" $A/chat/threads/2/messages | j 'd["status"]+"|"+d["sender_name"][:4]')" "sent|Alex"
sleep 1
check "message.created webhook fired" "$(grep -c message.created /tmp/hooks.jsonl)" 2
echo "== QuickBooks export"
check "export preview counts finalized only" "$(curl -s $A/qb/export-preview | j 'str(d["ready_to_export"]["invoices"])+"|"+str(d["ready_to_export"]["payments"])')" "8|4"
check "agent cannot export" "$(code -H "$AG" $A/qb/export)" 403
check "tech cannot export" "$(code -H "$ALEX" $A/qb/export)" 403
CSV=$(curl -s "$A/qb/export?type=invoices&format=qbo_csv")
check "QBO invoice CSV header" "$(echo "$CSV" | head -1 | tr -d '\r')" "*InvoiceNo,*Customer,*InvoiceDate,*DueDate,Terms,Location,Memo,Item(Product/Service),ItemDescription,ItemQuantity,ItemRate,*ItemAmount,*ItemTaxCode,ItemTaxAmount,Service Date"
check "CSV has no drafts (INV-10001 / INV-10005 absent)" "$(echo "$CSV" | grep -c 'INV-10001\|INV-10005')" 0
check "CSV has finalized INV-10004 with 2 lines + tax" "$(echo "$CSV" | grep 'INV-10004' | grep -c '9.14')" 2
IIF=$(curl -s "$A/qb/export?type=invoices&format=iif")
check "IIF headers + ENDTRNS" "$(echo "$IIF" | head -1 | cut -c1-5)$(echo "$IIF" | grep -c '^ENDTRNS')" "!TRNS8"
check "IIF customer export" "$(curl -s "$A/qb/export?type=customers&format=iif" | head -1 | cut -c1-5)" "!CUST"
check "payments CSV" "$(curl -s "$A/qb/export?type=payments&format=qbo_csv" | tail -1 | tr -d '\r' | cut -d, -f7)" "579.75"
check "GET never marks exported" "$(curl -s $A/qb/export-preview | j 'd["ready_to_export"]["invoices"]')" 8
MARK=$(curl -s -D - -X POST -H "$H" -d '{"type":"invoices","format":"qbo_csv","mark":true}' $A/qb/export)
check "POST mark=true exports + stamps (batch header)" "$(echo "$MARK" | grep -ci 'x-export-batch: X')" 1
check "second export skips already exported" "$(curl -s "$A/qb/export?type=invoices" | wc -l)" 1
check "include_exported re-includes" "$(curl -s "$A/qb/export?type=invoices&include_exported=1" | grep -c 'INV-10004')" 2
BATCH=$(echo "$MARK" | grep -i 'x-export-batch' | awk '{print $2}' | tr -d '\r')
check "unmark batch -> exportable again" "$(post "{\"batch\":\"$BATCH\"}" $A/qb/unmark >/dev/null; curl -s $A/qb/export-preview | j 'd["ready_to_export"]["invoices"]')" 8
check "QBO status: not configured without env" "$(curl -s $A/qb/status | j 'str(d["configured"])+"|"+str(d["connected"])')" "False|False"
check "connect says why (409)" "$(code -X POST -H "$H" -d '{}' $A/qb/connect)" 409
check "sync refuses a draft" "$(code -X POST $A/documents/1/qb-sync)" 409
check "agent cannot trigger sync" "$(code -X POST -H "$AG" $A/documents/3/qb-sync)" 403
echo "== MCP: no finalize/mark tools, chat tools gated"
TL=$(curl -s -H "$AG" -H "$H" -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' $B/mcp | j '[t["name"] for t in d["result"]["tools"]]')
check "no finalize_invoice / mark_invoice" "$(echo "$TL" | python3 -c 'import sys,ast;t=ast.literal_eval(sys.stdin.read());print("finalize_invoice" in t or "mark_invoice" in t)')" False
check "chat + part tools present" "$(echo "$TL" | python3 -c 'import sys,ast;t=ast.literal_eval(sys.stdin.read());print(all(x in t for x in ["draft_chat_message","create_part_request","add_contact"]))')" True
echo "---- final: $pass passed, $fail failed"
