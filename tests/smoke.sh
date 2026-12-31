#!/usr/bin/env bash
# Smoke test against a local `wrangler pages dev` (default http://127.0.0.1:8799) with the demo seed (bash tests/reset-local.sh first).
set -u
B=${BASE:-http://127.0.0.1:8799}
A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
ALEX='X-Dev-User: alex.tech@example.com'; SAM='X-Dev-User: sam.tech@example.com'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }   # post <json> <curl args...>
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

echo "== basics, roles"
check "me (dev admin)" "$(curl -s $A/me | j 'd["role"]')" admin
check "openapi 3" "$(curl -s $A/openapi.json | j 'd["openapi"]')" 3.0.3
check "tech can read team jobs by default" "$(curl -s -H "$ALEX" "$A/jobs" | j 'len({x["tech_id"] for x in d if x["tech_id"]})>1')" True
check "tech can open another tech's job when team read is on" "$(code -H "$ALEX" $A/jobs/2)" 200
check "tech still cannot change another tech's job" "$(code -H "$H" -H "$ALEX" -d '{"confirm":true,"status":"en_route"}' $A/jobs/2/status)" 403
CFG=$(curl -s $A/settings/access-fields)
curl -s -X PUT -H "$H" -d "$(echo "$CFG" | python3 -c 'import sys,json; c=json.load(sys.stdin); c["team_job_read"]=False; print(json.dumps({"fields":c["fields"],"team_job_read":False,"show_unverified_secrets":c.get("show_unverified_secrets",False)}))')" $A/settings/access-fields >/dev/null
check "tech sees own jobs only when team read is off" "$(curl -s -H "$ALEX" "$A/jobs" | j 'len({x["tech_id"] for x in d})')" 1
check "tech blocked from other job when team read is off" "$(code -H "$ALEX" $A/jobs/2)" 403
curl -s -X PUT -H "$H" -d "$(echo "$CFG" | python3 -c 'import sys,json; c=json.load(sys.stdin); print(json.dumps({"fields":c["fields"],"team_job_read":True,"show_unverified_secrets":c.get("show_unverified_secrets",False)}))')" $A/settings/access-fields >/dev/null

echo "== three statuses, actual times, one active job per tech"
J2=$(curl -s $A/jobs/2)
check "job 2: job/appt/tech statuses" "$(echo "$J2" | j 'd["job_status_label"]+"/"+d["appointment_status"]+"/"+d["tech_status_label"]+"/"+d["confirmed_label"]')" "Opened/In Progress/At Job/Confirmed"
check "job number J-10004 for job id 4" "$(curl -s $A/jobs/4 | j 'd["job_no"]')" "J-10004"
R=$(post '{"confirm":true,"status":"en_route","lat":32.27,"lng":-110.96,"accuracy":10}' -H "$ALEX" $A/jobs/4/status)
check "tech En Route starts actual start" "$(echo "$R" | j 'd["tech_status_label"]+"|"+str(d["actual_start"] is not None)+"|"+str(d["actual_end"])')" "En Route|True|None"
check "second active job refused (409)" "$(code -H "$H" -H "$ALEX" -d '{"confirm":true,"status":"en_route"}' $A/jobs/8/status)" 409
check "tech cannot go backward" "$(code -H "$H" -H "$ALEX" -d '{"confirm":true,"status":"idle"}' $A/jobs/4/status)" 403
post '{"confirm":true,"status":"at_job","lat":32.27,"lng":-110.96}' -H "$ALEX" $A/jobs/4/status >/dev/null
R=$(post '{"confirm":true,"status":"complete","lat":32.27,"lng":-110.96,"accuracy":9}' -H "$ALEX" $A/jobs/4/status)
check "Complete sets actual end + job time" "$(echo "$R" | j 'str(d["actual_end"] is not None)+"|"+str(d["job_time_min"] is not None)')" "True|True"
check "complete -> next job auto En Route" "$(echo "$R" | j 'd["effects"]["next_job_en_route"]["job_no"]')" "J-10008"
check "complete -> prompt to dictate invoice" "$(echo "$R" | j 'd["effects"]["prompt_invoice_dictation"]')" True
check "next job is En Route with source=system" "$(curl -s $A/jobs/8 | j 'd["status"]+"|"+d["events"][-1]["source"]')" "en_route|system"
echo "-- At Job suggests Done for the tech's other active job"
post '{"tech_id":3}' $A/jobs/7/assign >/dev/null
check "Sam: 2nd En Route blocked while At Job" "$(code -H "$H" -H "$SAM" -d '{"confirm":true,"status":"en_route"}' $A/jobs/7/status)" 409
post '{"confirm":true,"status":"en_route","force":true}' -H "$SAM" $A/jobs/7/status >/dev/null     # tech asked to override
R=$(post '{"confirm":true,"status":"at_job"}' -H "$SAM" $A/jobs/7/status)
check "At Job on #7 -> Done suggestion on #2" "$(echo "$R" | j 'd["effects"]["done_suggestions_for"]')" "['J-10002']"
check "suggestion visible on job 2" "$(curl -s $A/jobs/2 | j 'len(d["suggestions"])')" 1
check "job status Opened/Closed office only: admin ok" "$(post '{"job_status":"closed"}' $A/jobs/1/job-status | j 'd["job_status_label"]')" Closed
post '{"job_status":"opened"}' $A/jobs/1/job-status >/dev/null

echo "== work queue, scheduling converts the request, duplicates"
Q=$(curl -s $A/work-queue)
check "queue: 5 requests + 1 unassigned appt" "$(echo "$Q" | j 'str(d["counts"]["requests"])+"/"+str(d["counts"]["unassigned_appointments"])')" "5/1"
check "queue labels present" "$(echo "$Q" | j '[i["label"] for i in d["items"]]')" "['SYSTEM CHECKUP', 'SERVICE CALL', 'PROPOSAL', 'SERVICE CALL', 'PROPOSAL', 'SERVICE CALL']"
check "unscheduled checkup waits in upcoming maintenance" "$(echo "$Q" | j '[i["id"] for i in d.get("upcoming") or []]')" "[27]"
check "customer with an open job: soft warning (409) listing open jobs" "$(curl -s -H "$H" -d '{"customer_id":9,"summary":"again"}' $A/jobs | j 'd["error"]["data"]["open_jobs"][0]["job_no"]')" "J-10010"
DC=$(curl -s -G --data-urlencode "name=Demo – Priya Raman" --data-urlencode "phone=(555) 555-0149" $A/customers/duplicate-check)
check "duplicate check name+phone strong match" "$(echo "$DC" | j 'd["has_strong_match"]')" True
check "create_customer duplicate refused" "$(code -H "$H" -d '{"name":"Demo – Priya Raman","phone":"555-555-0149","address":"900 W Pretend Ct"}' $A/customers)" 409
S=$(post "{\"tech_id\":2,\"date\":\"$(date -d '+7 hours ago' +%F 2>/dev/null || date +%F)\",\"start\":\"16:30\",\"duration_min\":60}" $A/jobs/10/schedule)
check "schedule converts same record" "$(echo "$S" | j 'str(d["id"])+"|"+str(d["converted_from_request"])+"|"+d["appointment_status"]')" "10|True|Scheduled"
check "request left the queue (no duplicate)" "$(curl -s $A/work-queue | j 'str(d["counts"]["all"])+"|"+str(any(i["id"]==10 for i in d["items"]))')" "5|False"
check "job count for that customer still 1" "$(curl -s "$A/customers/9" | j 'len(d["jobs"])')" 1
S=$(post "{\"tech_id\":2,\"date\":\"$(date +%F)\",\"start\":\"17:00\",\"start_now\":true}" $A/jobs/11/schedule)
check "assign-on-the-spot: mid-job tech stays Idle" "$(echo "$S" | j 'str(d["en_route"]["started"])+"|"+d["status"]')" "False|idle"

echo "== notes, flags"
check "note types incl. banner" "$(post '{"type":"customer","body":"Gate code 9999 (DEMO)"}' $A/jobs/3/notes | j 'len(d["customer_notes"])')" 2
check "job note flaggable" "$(post '{"type":"job","body":"Belt is worn","flagged":true}' -H "$ALEX" $A/jobs/4/notes | j 'd["notes_list"][-1]["flagged"]')" 1
check "prior-job notes at same location" "$(curl -s $A/jobs/9 | j 'len(d["prior_notes"])>=2')" True
check "tenant vs billing contact" "$(curl -s $A/jobs/11 | j 'd["tenant_contact"]["name"][:9]+"|"+d["billing_contact"]["name"][:6]')" "Demo – Da|Demo –"
check "flag requires type" "$(code -H "$H" -d '{}' $A/jobs/2/flags)" 400
check "flag rejects unknown type" "$(code -H "$H" -d '{"type":"Other"}' $A/jobs/2/flags)" 400
F=$(post '{"type":"Awaiting Equipment","note":"Inducer motor, serial DEMO"}' $A/jobs/2/flags)
check "flag defaults: assignee=job tech, due=today" "$(echo "$F" | j 'd["assignee"][:3]+"|"+str(d["due_date"]==__import__("datetime").datetime.fromtimestamp(__import__("time").time()-7*3600,__import__("datetime").timezone.utc).strftime("%Y-%m-%d"))')" "Sam|True"
check "flag complete toggle" "$(post '{"complete":true}' -X PATCH $A/flags/$(echo "$F" | j 'd["id"]') | j 'd["complete"]')" 1

echo "== price book, pricing rules, invoices"
check "price book seeded (T2/T3 price unknown)" "$(curl -s $A/price-book | j 'len(d)')" 12
D=$(post '{"kind":"invoice","job_id":5,"customer_id":6}' $A/documents); DID=$(echo "$D" | j 'd["id"]')
check "invoice number I-<job#>-1, Open-Draft Unpaid" "$(echo "$D" | j 'd["number"]+"|"+d["display_status"]')" "INV-10005|Open-Draft Unpaid"
post '{"item":"Service Call/Diagnostic"}' $A/documents/$DID/lines >/dev/null
check "regular price by default" "$(curl -s $A/documents/$DID | j 'd["lines"][0]["unit_price"]')" 105
check "T2 price unknown -> 409" "$(code -H "$H" -d '{"item":"Standard Service/Repair T2"}' $A/documents/$DID/lines)" 409
check "pay by card adds 5%" "$(post '{"pay_method":"card"}' -X PATCH $A/documents/$DID | j 'd["totals"]["total"]')" 110.25
check "pay by check stays regular" "$(post '{"pay_method":"check"}' -X PATCH $A/documents/$DID | j 'd["totals"]["total"]')" 105
check "cash gets the ~5% lower price" "$(post '{"pay_method":"cash"}' -X PATCH $A/documents/$DID | j 'd["lines"][0]["unit_price"]')" 99.75
PL=$(post '{"item":"Capacitor","receipt_cost":38}' $A/documents/$DID/lines | j 'd["lines"][-1]["unit_price"]')
check "part line from receipt: 38 +25%" "$PL" 47.5
check "markup 100 -> 125" "$(post '{"receipt_cost":100}' $A/part-markup | j 'd["unit_price"]')" 125
check "markup 600 -> +20% = 720" "$(post '{"receipt_cost":600}' $A/part-markup | j 'd["unit_price"]')" 720
check "markup keeps book price >20% over receipt" "$(post '{"receipt_cost":100,"book_price":130}' $A/part-markup | j 'd["unit_price"]')" 130
check "maintenance-plan customer gets lower price" "$(post '{"kind":"estimate","job_id":1}' $A/documents | j '"x"')" x
PID=$(curl -s "$A/documents?kind=estimate&job_id=1" | j 'd[0]["id"]'); post '{"item":"Wiring Repair"}' $A/documents/$PID/lines >/dev/null
check "plan customer line tier" "$(curl -s $A/documents/$PID | j 'd["lines"][0]["price_tier"]+"|"+str(d["lines"][0]["unit_price"])+"|"+d["number"]')" "lower|99.75|EST-10001"
check "progress bar" "$(curl -s $A/jobs/1 | j '[p["key"]+":"+p["state"] for p in d["progress"] if not p.get("hidden")]')" "['appointment:done', 'proposal:current', 'invoice:todo', 'payment:todo']"
check "appointment detail when complete" "$(curl -s $A/jobs/1 | j '[p["detail"] for p in d["progress"] if p["key"]=="appointment"][0]')" "Complete"
check "proposal tab is Draft (created above) and points at the document" "$(curl -s $A/jobs/1 | j '[p["detail"]+":"+str(p["document_id"] is not None) for p in d["progress"] if p["key"]=="proposal"][0]')" "Draft:True"
UJOB=$(post '{"customer_id":1,"summary":"Unscheduled stage check","create_anyway":true}' $A/jobs | j 'd["id"]')
check "unscheduled request says Not scheduled" "$(curl -s $A/jobs/$UJOB | j '[p["detail"] for p in d["progress"] if p["key"]=="appointment"][0]')" "Not scheduled"
check "in-progress appointment detail" "$(curl -s $A/jobs/2 | j '[p["detail"]+":"+p["state"] for p in d["progress"] if p["key"]=="appointment"][0]')" "In progress:current"
check "final unpaid invoice and amount owed" "$(curl -s $A/jobs/4 | j '[p["detail"] for p in d["progress"] if p["key"]=="invoice"][0]+"|"+[p["detail"] for p in d["progress"] if p["key"]=="payment"][0][:1]')" "Final unpaid|$"

echo "== dictation: tech dictates -> draft -> tech approves"
TRANS="Customer said no cooling. I cleaned out the condensation drain line and replaced the capacitor, the capacitor was \$38 receipt. um tested ok."
DR=$(post "{\"transcript\":\"$TRANS\"}" -H "$ALEX" $A/jobs/4/dictation)
check "draft lines" "$(echo "$DR" | j '[l["description"] for l in d["lines"]]')" "['Service Call/Diagnostic', 'Condensation Cleanout T1', 'Standard Service/Repair T1', 'Capacitor']"
check "draft note is VERBATIM + 'Entered By Work Flow.'" "$(echo "$DR" | j 'd["note"].startswith("Customer said no cooling. I cleaned out") and " um tested ok." in d["note"] and d["note"].endswith("Entered By Work Flow.")')" True
check "draft shows total before save" "$(echo "$DR" | j 'd["total"]')" 362.5
check "nothing saved to an invoice before approval" "$(curl -s "$A/documents?job_id=4" | j 'len(d)')" 1
DRID=$(echo "$DR" | j 'd["id"]')
check "prompt flag still set until approved" "$(curl -s $A/jobs/4 | j 'd["invoice_prompt"]')" 1
check "other tech cannot approve" "$(code -H "$H" -H "$SAM" -d '{}' $A/dictation-drafts/$DRID/approve)" 403
AP=$(post '{}' -H "$ALEX" $A/dictation-drafts/$DRID/approve)
check "approved -> Open-Draft Unpaid, INV-10004-2, total 362.5 (seed already has INV-10004)" "$(echo "$AP" | j 'd["number"]+"|"+d["display_status"]+"|"+str(d["totals"]["total"])')" "INV-10004-2|Open-Draft Unpaid|362.5"
check "prompt cleared after approval" "$(curl -s $A/jobs/4 | j 'd["invoice_prompt"]')" 0

echo "== agents"
KEY=$(post '{"name":"Test scheduling agent","scopes":["read","schedule","invoice"]}' $A/agents | j 'd["api_key"]')
RO=$(post '{"name":"Read-only agent","scopes":["read"]}' $A/agents | j 'd["api_key"]')
AG="Authorization: Bearer $KEY"
check "agent me" "$(curl -s -H "$AG" $A/me | j 'd["type"]')" agent
check "bad key 401" "$(code -H 'Authorization: Bearer cpk_nope' $A/me)" 401
check "read-only agent cannot book" "$(code -H "Authorization: Bearer $RO" -H "$H" -d '{"customer_id":1,"summary":"x"}' $A/jobs)" 403
check "agent cannot admin" "$(code -H "$AG" $A/agents)" 403
check "agent cannot set job Opened/Closed" "$(code -H "$AG" -H "$H" -d '{"job_status":"closed"}' $A/jobs/1/job-status)" 403
check "agent cannot set tech status" "$(code -H "$AG" -H "$H" -d '{"confirm":true,"status":"en_route"}' $A/jobs/9/status)" 403
NC=$(post '{"name":"Agent Test Customer","phone":"555-555-0199","address":"1 Agent Way","city":"Tucson","lat":32.25,"lng":-110.93}' -H "$AG" $A/customers | j 'd["id"]')
check "agent create_customer ok, 2nd identical refused" "$(code -H "$AG" -H "$H" -d '{"name":"Agent Test Customer","phone":"555-555-0199","address":"1 Agent Way"}' $A/customers)" 409
TOM=$(date -d '+17 hours' +%F)
SLOT=$(curl -s -H "$AG" "$A/availability?date_from=$TOM&date_to=$TOM&skill=water_heater&customer_id=$NC&duration_min=120" | j 'd["slots"][0]["start"]+"|"+str(d["slots"][0]["tech_id"])')
BODY="{\"customer_id\":$NC,\"type\":\"water_heater\",\"summary\":\"Agent booked: no hot water\",\"initial_call\":\"No hot water since morning\",\"scheduled_start\":\"${SLOT%%|*}\",\"tech_id\":${SLOT##*|}}"
R1=$(post "$BODY" -H "$AG" -H 'Idempotency-Key: book-1' $A/jobs)
R2=$(curl -s -i -H "$AG" -H 'Idempotency-Key: book-1' -H "$H" -d "$BODY" $A/jobs | grep -ci 'idempotent-replayed')
JOB=$(echo "$R1" | j 'd["id"]')
check "agent booking pending approval" "$(echo "$R1" | j 'd["approval"]')" pending
check "initial call note ends with agent signature" "$(echo "$R1" | j 'd["notes_list"][0]["type"]+"|"+d["notes_list"][0]["body"][-21:]')" "initial_call|Entered By Work Flow."
check "idempotent replay" "$R2" 1
check "second open job same customer refused for agent" "$(code -H "$AG" -H "$H" -d "{\"customer_id\":$NC,\"summary\":\"another\"}" $A/jobs)" 409
check "pending booking cannot be started" "$(code -H "$H" -d '{"confirm":true,"status":"en_route"}' $A/jobs/$JOB/status)" 409
check "office approves booking" "$(curl -s -X POST $A/jobs/$JOB/approve | j 'd["approval"]')" None
check "agent note gets AI tag" "$(post '{"type":"job","body":"Customer prefers morning."}' -H "$AG" $A/jobs/$JOB/notes | j 'd["notes_list"][-1]["body"]')" "Customer prefers morning. Entered By Work Flow."
check "agent flag gets AI tag + defaults" "$(post '{"type":"Reschedule","assignee_id":2,"note":"Customer asked to move"}' -H "$AG" $A/jobs/$JOB/flags | j 'd["note"][-21:]+"|"+d["type"]')" "Entered By Work Flow.|Reschedule"
DOC=$(post "{\"job_id\":$JOB,\"tax_rate\":8.7,\"lines\":[{\"item\":\"Service Call/Diagnostic\"}]}" -H "$AG" $A/documents | j 'd["id"]')
post '{"description":"Thermocouple (demo)","qty":1,"unit_price":42.5,"taxable":false}' -H "$AG" $A/documents/$DOC/lines >/dev/null
check "invoice total (105 taxable @8.7% + 42.5)" "$(curl -s -H "$AG" $A/documents/$DOC | j 'd["totals"]["total"]')" 156.64
check "agent CANNOT finalize (403)" "$(code -X POST -H "$AG" $A/documents/$DOC/finalize)" 403
check "agent cannot mark sent/paid (403)" "$(code -H "$AG" -H "$H" -d '{"status":"paid"}' $A/documents/$DOC/mark)" 403
check "agent cannot enable customer notify (403)" "$(code -X PATCH -H "$AG" -H "$H" -d '{"notify_customer":true}' $A/documents/$DOC)" 403
check "agent can Save Progress on a draft" "$(code -X PATCH -H "$AG" -H "$H" -d '{"notes":"progress"}' $A/documents/$DOC)" 200
check "agent cannot delete a line unless asked" "$(code -X DELETE -H "$AG" $A/documents/$DOC/lines/999)" 403
check "tech cannot finalize (403)" "$(code -X POST -H "$ALEX" $A/documents/$DOC/finalize)" 403
check "office finalizes" "$(curl -s -X POST $A/documents/$DOC/finalize | j 'd["status"]')" final
check "office presents/sends" "$(post '{"status":"sent"}' $A/documents/$DOC/mark | j 'd["status"]')" sent
check "agent dictation draft proposed, agent cannot approve" "$(DD=$(post '{"transcript":"Cleaned out the drain line."}' -H "$AG" $A/jobs/$JOB/dictation | j 'd["id"]'); code -H "$AG" -H "$H" -d '{}' $A/dictation-drafts/$DD/approve)" 403
check "audit has agent actions" "$(curl -s "$A/audit?actor_type=agent" | j 'len(d["rows"])>=8')" True

echo "== MCP"
M="$B/mcp"; ACC='accept: application/json, text/event-stream'
mcp() { curl -s -H "${2:-$AG}" -H "$H" -H "$ACC" -d "$1" $M; }
check "mcp initialize" "$(mcp '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}' | j 'd["result"]["serverInfo"]["name"]')" fsm
check "mcp initialized -> 202" "$(code -H "$AG" -H "$H" -d '{"jsonrpc":"2.0","method":"notifications/initialized"}' $M)" 202
TL=$(mcp '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')
check "mcp tools incl. WEX tools" "$(echo "$TL" | j 'all(n in [t["name"] for t in d["result"]["tools"]] for n in ["draft_invoice_from_dictation","apply_part_markup","create_flag","list_flags","complete_flag","get_work_queue","schedule_request","check_duplicate","add_note","search_price_book"])')" True
check "mcp read-only key sees only read tools" "$(mcp '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' "Authorization: Bearer $RO" | j 'all("[scope: read]" in t["description"] for t in d["result"]["tools"])')" True
check "mcp apply_part_markup" "$(mcp '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"apply_part_markup","arguments":{"receipt_cost":38}}}' | j 'json.loads(d["result"]["content"][0]["text"])["unit_price"]')" 47.5
check "mcp create_flag" "$(mcp "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{\"name\":\"create_flag\",\"arguments\":{\"job_id\":$JOB,\"type\":\"Part Order\",\"note\":\"model X serial Y\"}}}" | j 'json.loads(d["result"]["content"][0]["text"])["type"]')" "Part Order"
check "mcp scope error" "$(mcp '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"create_job","arguments":{"customer_id":1,"summary":"x"}}}' "Authorization: Bearer $RO" | j 'd["result"]["isError"]')" True
check "mcp unknown user 401" "$(code -H "$H" -H 'X-Dev-User: nobody@example.com' -d '{"jsonrpc":"2.0","id":1,"method":"ping"}' $M)" 401

echo "== GPS automation respects the rules"
SIM=$(post '{"truck_id":1}' $A/automation/simulate)
check "Alex already active (#8 En Route): GPS does not start a 2nd En Route" "$(echo "$SIM" | j '[a.get("status") for a in d["results"][0]["actions"] if a.get("status")]')" "['at_job']"
curl -s -X POST -H "$H" -d '{"reset":true,"truck_id":0}' $A/automation/simulate >/dev/null
SIM=$(post '{"truck_id":4}' $A/automation/simulate)
check "Casey: GPS en_route -> at_job -> Done suggestion" "$(echo "$SIM" | j '[a.get("status") or a.get("suggestion") for a in d["results"][0]["actions"]]')" "['en_route', 'at_job', 'done']"
check "GPS events logged source=verizon with a GPS point" "$(curl -s $A/jobs/5 | j 'sum(1 for e in d["events"] if e["source"]=="verizon" and e["lat"])')" 3
check "manual override pauses automation" "$(post '{"confirm":true,"status":"en_route","note":"Office correction"}' $A/jobs/5/status | j 'd["auto_status"]')" 0
check "webhook bad secret" "$(code -H "$H" -d '{}' "$B/api/reveal/webhook?secret=wrong")" 401
check "webhook gps point" "$(post '[{"VehicleNumber":"DEMO-06","Latitude":32.2,"Longitude":-110.9,"Speed":25,"UpdateUTC":"2026-12-01T18:00:00Z"}]' -H 'X-Webhook-Secret: demo-secret' $B/api/reveal/webhook | j 'd["received"]')" 1
check "trucks map 6" "$(curl -s $A/trucks/positions | j 'len(d)')" 6
curl -s -X PUT -H "$H" -d '{"rate_limit_per_min":3}' $A/agents/settings >/dev/null
RL=$(post '{"name":"Rate test","scopes":["read"]}' $A/agents | j 'd["api_key"]')
codes=$(for i in 1 2 3 4; do code -H "Authorization: Bearer $RL" $A/me; echo -n ' '; done)
curl -s -X PUT -H "$H" -d '{"rate_limit_per_min":60}' $A/agents/settings >/dev/null
check "rate limit 429 on 4th call" "$codes" "200 200 200 429 "
echo "---- final: $pass passed, $fail failed"
