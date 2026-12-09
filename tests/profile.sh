#!/usr/bin/env bash
# Deep customer profile tests (REST + MCP). Run after smoke.sh/brief.sh on the same seeded DB.
set -u
B=${BASE:-http://127.0.0.1:8799}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'; ACC='accept: application/json, text/event-stream'
JORDAN='X-Dev-User: jordan.tech@example.com'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
KEY=$(post '{"name":"Profile agent","scopes":["read","schedule"]}' $A/agents | j 'd["api_key"]'); AG="Authorization: Bearer $KEY"
RO=$(post '{"name":"Profile read-only","scopes":["read"]}' $A/agents | j 'd["api_key"]'); ROH="Authorization: Bearer $RO"
mcp() { curl -s -H "${2:-$AG}" -H "$H" -H "$ACC" -d "$1" $B/mcp; }
tool() { mcp "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}" "${3:-$AG}" | python3 -c "import sys,json;d=json.load(sys.stdin);r=d['result'];print(json.dumps({'err':r.get('isError',False),'data':json.loads(r['content'][0]['text'])}))" 2>/dev/null || echo '{"err":true,"data":null}'; }

echo "== profile header"
P=$(curl -s $A/customers/12/profile)
check "type + tags + member badge" "$(echo "$P" | j 'd["customer_type"]+"|"+",".join(d["tags"][:2])+"|"+str(bool(d["member"]))')" "property_manager|PM,Priority|False"
check "Maria has plan badge + preferred payment" "$(curl -s $A/customers/1/profile | j 'd["member"]["plan_name"]+"|"+d["preferred_payment"]+"|"+d["pricing_hint"]')" "Comfort Club (demo plan)|check|Lower price tier: plan member"
check "cash payer + plan member pricing hint" "$(curl -s $A/customers/3/profile | j 'd["pricing_hint"]')" "Lower price tier: cash payer, plan member"
check "check payer pays regular, card adds surcharge" "$(curl -s $A/customers/4/profile | j 'd["pricing_hint"]')|$(curl -s $A/customers/6/profile | j 'd["pricing_hint"]')" "Regular prices (check)|Card: +5% surcharge at checkout"
check "lifetime value = payments" "$(curl -s $A/customers/1/profile | j 'd["lifetime_value"]')" 228.27
check "balance owed = unpaid final/sent invoices" "$(curl -s $A/customers/12/profile | j 'd["balance_owed"]')" 1043.52
check "do-not-service alert" "$(curl -s $A/customers/20/profile | j 'str(d["do_not_service"])+"|"+d["alert_note"][:14]')" "1|DO NOT SERVICE"
check "custom fields returned as object" "$(echo "$P" | j 'd["custom_fields"]["Vendor #"]')" V-2290
echo "== locations, contacts, equipment"
check "PM has 3 locations" "$(echo "$P" | j 'len(d["locations"])')" 3
check "access code on location" "$(echo "$P" | j '[l["access_code"] for l in d["locations"] if l["label"]=="Unit 3B"][0]')" "Lockbox 5521 (DEMO)"
check "tenants per location" "$(echo "$P" | j '[c["name"] for l in d["locations"] if l["label"]=="Unit 3B" for c in l["contacts"]]')" "['Marcus Bell (tenant)']"
check "contact preferred method" "$(echo "$P" | j '[c["preferred_contact"] for c in d["contacts"] if c["role"]=="billing"][0]')" email
EQ=$(curl -s $A/customers/1/profile | j 'json.dumps([e for l in d["locations"] for e in l["equipment"] if e["serial"]=="DEMO-SN-1001"][0])')
check "unit fields: warranty, filter, refrigerant" "$(echo "$EQ" | j 'd["warranty_end"]+"|"+d["filter_size"]+"|"+d["refrigerant"]')" "2026-05-12|20x25x1|R-410A"
check "unit age hint: 10-yr heat pump is fine, 14-yr rooftops replace soon" "$(echo "$EQ" | j 'd["health"]["hint"]')|$(curl -s $A/customers/2/profile | j '[e["health"]["hint"] for l in d["locations"] for e in l["equipment"]]')" "ok|['replace_soon', 'replace_soon']"
check "unit service history (3 jobs)" "$(echo "$EQ" | j '[h["job_no"] for h in d["history"]]')" "['J-10019', 'J-10018', 'J-10001']"
check "nameplate photo on unit" "$(echo "$EQ" | j 'd["photos"][0]["kind"]+"|"+d["photos"][0]["filename"]')" "nameplate|daikin-heatpump-nameplate.jpg"
check "R-22 unit is past life" "$(curl -s $A/customers/7/profile | j '[e["health"]["hint"] for l in d["locations"] for e in l["equipment"]]')" "['past_life']"
echo "== open requests, agreements, PM relationships"
check "open requests card lists every open request" "$(echo "$P" | j 'set([13,17,26]) <= set(r["id"] for r in d["open_requests"])')" True
check "agreement next visit" "$(curl -s $A/customers/2/profile | j 'd["agreements"][0]["plan_name"]+"|"+str(bool(d["agreements"][0]["next_visit_due"]))')" "Commercial PM (demo plan)|True"
check "PM manages 3 owners with tenants" "$(echo "$P" | j 'len(d["managed_customers"])')" 3
check "managed property shows tenants + open jobs" "$(echo "$P" | j '[(m["name"][:12], len(m["tenants"]), m["open_jobs"]) for m in d["managed_customers"] if "Ortega" in m["name"]][0]')" "('Demo – Orteg', 2, 1)"
check "owner points to PM + bill-to" "$(curl -s $A/customers/15/profile | j 'd["manager"]["name"][:13]+"|"+str(d["bill_to_managed"])')" "Demo – Summit|1"
check "PM billed-through balance includes owner invoices" "$(echo "$P" | j 'd["billed_through_pm_balance"]')" 342.41
echo "== timeline (filterable)"
check "timeline has all kinds" "$(curl -s $A/customers/12/timeline | j 'sorted(set(e["type"] for e in d))')" "['call', 'invoice', 'job', 'message', 'note', 'photo']"
check "flags appear in timeline" "$(curl -s "$A/customers/7/timeline?types=flag" | j 'len(d)')" 1
check "filter: notes only" "$(curl -s "$A/customers/12/timeline?types=note" | j 'set(e["type"] for e in d)')" "{'note'}"
check "filter: invoice + payment" "$(curl -s "$A/customers/1/timeline?types=invoice,payment" | j 'sorted(set(e["type"] for e in d))')" "['invoice', 'payment']"
check "text filter" "$(curl -s "$A/customers/12/timeline?q=boiler" | j 'len(d)>=3')" True
check "newest first" "$(curl -s $A/customers/12/timeline | j 'd[0]["at"]>=d[-1]["at"]')" True
echo "== search across name/phone/address/serial"
check "by serial" "$(curl -s "$A/customers/../customers?q=DEMO-SN-32A" | j '[c["id"] for c in d]')" "[15]"
check "by phone digits (matches contact phones too)" "$(curl -s "$A/customers?q=5205550188" | j '12 in [c["id"] for c in d]')" True
check "by address" "$(curl -s "$A/customers?q=Imaginary" | j '[c["id"] for c in d]')" "[16]"
check "by tag" "$(curl -s "$A/customers?q=Do%20not%20service" | j '[c["id"] for c in d]')" "[20]"
echo "== edit in place (REST)"
U=$(curl -s -X PATCH -H "$H" -d '{"customer_type":"commercial","tags":"VIP,Test","preferred_payment":"cash","alert_note":"Watch the dog","custom_fields":{"Pet":"Beagle","Vendor":"x"}}' $A/customers/9)
check "PATCH customer fields" "$(echo "$U" | j 'd["customer_type"]+"|"+",".join(d["tags"])+"|"+d["preferred_payment"]+"|"+d["custom_fields"]["Pet"]')" "commercial|VIP,Test|cash|Beagle"
check "custom field removal with null" "$(curl -s -X PATCH -H "$H" -d '{"custom_fields":{"Vendor":null}}' $A/customers/9 | j 'sorted(d["custom_fields"])')" "['Pet']"
check "bad customer_type rejected" "$(code -X PATCH -H "$H" -d '{"customer_type":"alien"}' $A/customers/9)" 400
check "bad payment rejected" "$(code -X PATCH -H "$H" -d '{"preferred_payment":"bitcoin"}' $A/customers/9)" 400
check "cannot manage self" "$(code -X PATCH -H "$H" -d '{"managed_by":9}' $A/customers/9)" 400
check "link owner to PM + bill to PM" "$(curl -s -X PATCH -H "$H" -d '{"managed_by":14,"bill_to_managed":true}' $A/customers/9 | j 'str(d["manager"]["id"])+"|"+str(d["bill_to_managed"])')" "14|1"
check "PATCH location access code" "$(curl -s -X PATCH -H "$H" -d '{"access_code":"Gate 0000","access_notes":"Ring twice"}' $A/locations/9 | j 'd["access_code"]+"|"+d["access_notes"]')" "Gate 0000|Ring twice"
check "PATCH equipment" "$(curl -s -X PATCH -H "$H" -d '{"filter_size":"16x20x1","warranty_end":"2030-01-01","tonnage":2.5}' $A/equipment/1 | j 'd["filter_size"]+"|"+str(d["tonnage"])')" "16x20x1|2.5"
check "add equipment with new fields" "$(post '{"unit_type":"Mini-split","brand":"Fujitsu","model":"ASU12","serial":"DEMO-SN-NEW1","install_date":"2025-01-01","warranty_end":"2035-01-01","filter_size":"washable","refrigerant":"R-32"}' $A/locations/9/equipment | j 'd["refrigerant"]')" R-32
check "add standing contact w/ preferred method" "$(post '{"role":"spouse","name":"Demo – Sam Raman","phone":"520-555-0198","email":"sam@example.com","preferred_contact":"text","location_id":9}' $A/customers/9/contacts | j 'd["preferred_contact"]+"|"+str(d["job_id"])')" "text|None"
check "contact for another customer's location rejected" "$(code -H "$H" -d '{"name":"x","location_id":1}' $A/customers/9/contacts)" 404
check "add customer note" "$(post '{"body":"Prefers morning visits."}' $A/customers/9/notes | j 'd["type"]')" customer
LK=$(post '{"job_id":15}' $A/equipment/1/link | j 'd["history"][0]["job_no"]')
check "link job into unit service history" "$(curl -s $A/customers/1/profile | j '"J-10015" in [h["job_no"] for l in d["locations"] for e in l["equipment"] for h in e["history"]]')" True
check "tech can read profile but gets no money" "$(curl -s -H "$JORDAN" $A/customers/12/profile | j '"balance_owed" in d or "lifetime_value" in d')" False
check "tech timeline hides invoices/payments" "$(curl -s -H "$JORDAN" "$A/customers/1/timeline" | j 'sorted(set(e["type"] for e in d) & {"invoice","payment"})')" "[]"
check "tech cannot edit a customer" "$(code -X PATCH -H "$JORDAN" -H "$H" -d '{"notes":"x"}' $A/customers/9)" 403
echo "== agents: same permissions + audit"
check "read-only agent can read profile" "$(code -H "$ROH" $A/customers/12/profile)" 200
check "read-only agent cannot write" "$(code -X PATCH -H "$ROH" -H "$H" -d '{"notes":"x"}' $A/customers/9)" 403
check "agent cannot flip do-not-service" "$(code -X PATCH -H "$AG" -H "$H" -d '{"do_not_service":true}' $A/customers/9)" 403
check "office can flip do-not-service" "$(curl -s -X PATCH -H "$H" -d '{"do_not_service":true}' $A/customers/9 | j 'd["do_not_service"]')" 1
curl -s -X PATCH -H "$H" -d '{"do_not_service":false}' $A/customers/9 >/dev/null
check "agent note ends with signature" "$(post '{"body":"Customer asked for Thursday."}' -H "$AG" $A/customers/9/notes | j 'd["body"].endswith("Entered By Work Flow.")')" True
check "profile writes audited" "$(curl -s "$A/audit?limit=100" | j 'sorted(set(a["action"] for a in d["rows"] if a["action"] in ("customer.update","location.update","equipment.update","equipment.link","contact.add","note.add")))')" "['contact.add', 'customer.update', 'equipment.link', 'equipment.update', 'location.update', 'note.add']"
echo "== MCP tools"
TL=$(mcp '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | j '[t["name"] for t in d["result"]["tools"]]')
check "profile tools listed" "$(echo "$TL" | python3 -c 'import sys,ast;t=ast.literal_eval(sys.stdin.read());print(all(x in t for x in ["get_customer_profile","add_equipment","add_contact","add_customer_note","search_customers","customer_timeline","update_customer_profile","update_location"]))')" True
check "mcp get_customer_profile" "$(tool get_customer_profile '{"customer_id":12}' | j 'd["data"]["name"][:13]+"|"+str(len(d["data"]["locations"]))')" "Demo – Summit|3"
check "mcp add_equipment" "$(tool add_equipment '{"location_id":9,"unit_type":"Heat pump","brand":"Trane","serial":"DEMO-SN-MCP1","idempotency_key":"eq-1"}' | j 'd["data"]["brand"]')" Trane
check "mcp add_equipment idempotent" "$(tool add_equipment '{"location_id":9,"unit_type":"Heat pump","brand":"Trane","serial":"DEMO-SN-MCP1","idempotency_key":"eq-1"}' >/dev/null; curl -s "$A/customers?q=DEMO-SN-MCP1" | j 'len(d)')" 1
check "mcp add_contact on customer" "$(tool add_contact '{"customer_id":9,"role":"tenant","name":"Demo – MCP Tenant","phone":"520-555-0100","preferred_contact":"call"}' | j 'd["data"]["role"]')" tenant
check "mcp add_contact on job still works" "$(tool add_contact '{"job_id":15,"role":"on_site","name":"Demo – Doorman"}' | j 'd["err"]')" False
check "mcp add_customer_note" "$(tool add_customer_note '{"customer_id":9,"body":"Gate sticks."}' | j 'd["data"]["body"]')" "Gate sticks. Entered By Work Flow."
check "mcp read-only blocked from add_customer_note" "$(tool add_customer_note '{"customer_id":9,"body":"x"}' "$ROH" | j 'd["err"]')" True
check "mcp search_customers by serial" "$(tool search_customers '{"q":"DEMO-SN-MCP1"}' | j 'len(d["data"])')" 1
echo "---- final: $pass passed, $fail failed"
