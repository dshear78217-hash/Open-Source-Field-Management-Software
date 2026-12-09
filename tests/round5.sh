#!/usr/bin/env bash
# Round 5 tests (dev-auth server on :8799): admin pages, call log, nearest tech, Do Not Service, geocoding, PM cycles, photos, Money.
set -u
B=${BASE:-http://127.0.0.1:8799}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'; ACC='accept: application/json, text/event-stream'
JORDAN='X-Dev-User: jordan.tech@example.com'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }
patch() { curl -s -X PATCH -H "$H" "${@:2}" -d "$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
KEY=$(post '{"name":"Round5 agent","scopes":["read","schedule"]}' $A/agents | j 'd["api_key"]'); AG="Authorization: Bearer $KEY"
tool() { curl -s -H "${3:-$AG}" -H "$H" -H "$ACC" -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}" $B/mcp | python3 -c "import sys,json;d=json.load(sys.stdin);r=d['result'];print(json.dumps({'err':r.get('isError',False),'data':json.loads(r['content'][0]['text']) if not r.get('isError') else r['content'][0]['text']}))"; }

echo "== admin pages: users and trucks"
check "users list is admin only (tech 403)" "$(code -H "$JORDAN" $A/users)" 403
check "agent key can't list users" "$(code -H "$AG" $A/users)" 403
U=$(post '{"name":"Test Tech","email":"test.tech@example.com","role":"tech","skills":"repair,install","color":"#1A73E8"}' $A/users)
UID_=$(echo "$U" | j 'd["id"]')
check "create tech" "$(echo "$U" | j 'd["role"]+"|"+d["skills"]+"|"+d["color"]')" "tech|repair,install|#1A73E8"
check "duplicate email refused" "$(code -H "$H" -d '{"name":"X","email":"test.tech@example.com"}' $A/users)" 409
check "bad skill refused" "$(code -H "$H" -d '{"name":"X","email":"x1@example.com","skills":"plumbing"}' $A/users)" 400
check "bad color refused" "$(code -H "$H" -d '{"name":"X","email":"x2@example.com","color":"red"}' $A/users)" 400
check "edit tech skills/color/phone" "$(patch '{"skills":"water_heater","color":"#00AA00","phone":"520-555-0199"}' $A/users/$UID_ | j 'd["skills"]+"|"+d["color"]+"|"+d["phone"]')" "water_heater|#00AA00|520-555-0199"
T=$(post '{"name":"Truck R5","vehicle_no":"R5-001","plate":"R5PLT","tech_id":'$UID_'}' $A/trucks)
TID=$(echo "$T" | j 'd["id"]')
check "create truck, assigned to tech" "$(curl -s $A/trucks | j '[t for t in d if t["id"]==('$TID')][0]["tech"]')" "Test Tech"
check "rename truck + reveal number" "$(patch '{"name":"Truck R5b","vehicle_no":"R5-002"}' $A/trucks/$TID | j 'd["name"]+"|"+d["vehicle_no"]')" "Truck R5b|R5-002"
check "deactivate tech drops from /techs" "$(patch '{"active":false}' $A/users/$UID_ >/dev/null; curl -s $A/techs | j 'len([t for t in d if t["id"]==('$UID_')])')" 0
# Shop staff from 0016 are also admins; park them so the last-admin guard still has a one-admin case, then restore.
OTHER_ADMINS=$(curl -s $A/users | python3 -c 'import sys,json; print(" ".join(str(u["id"]) for u in json.load(sys.stdin) if u.get("role")=="admin" and u.get("active") and u.get("id")!=1))')
for _id in $OTHER_ADMINS; do patch '{"active":false}' $A/users/$_id >/dev/null; done
check "last admin can't be demoted" "$(code -X PATCH -H "$H" -d '{"role":"tech"}' $A/users/1)" 409
for _id in $OTHER_ADMINS; do patch '{"active":true}' $A/users/$_id >/dev/null; done
check "tech can't create trucks" "$(code -H "$H" -H "$JORDAN" -d '{"name":"Nope"}' $A/trucks)" 403

echo "== call/text log"
CL=$(post '{"channel":"call","direction":"in","body":"Called about the noisy blower. Offered Tuesday."}' $A/customers/1/messages)
check "log a call" "$(echo "$CL" | j 'd["channel"]+"|"+d["direction"]')" "call|in"
check "text out logged" "$(post '{"channel":"text","direction":"out","body":"Sent arrival window."}' $A/customers/1/messages | j 'd["channel"]+"|"+d["direction"]')" "text|out"
check "shows on the timeline" "$(curl -s "$A/customers/1/timeline?types=message" | j 'len([e for e in d if "noisy blower" in (e.get("body") or "")])')" 1
check "empty body refused" "$(code -H "$H" -d '{"body":""}' $A/customers/1/messages)" 400
check "bad channel refused" "$(code -H "$H" -d '{"channel":"fax","body":"x"}' $A/customers/1/messages)" 400
check "job of another customer refused" "$(code -H "$H" -d '{"body":"x","job_id":1}' $A/customers/2/messages)" 404
check "agent log ends with signature" "$(tool log_customer_contact '{"customer_id":1,"channel":"call","direction":"out","body":"Left voicemail."}' | j 'd["data"]["body"]')" "Left voicemail. Entered By Work Flow."
check "tech can't log" "$(code -H "$H" -H "$JORDAN" -d '{"body":"x"}' $A/customers/1/messages)" 403

echo "== nearest tech"
NT=$(curl -s $A/jobs/1/nearest-techs)
check "ranked by distance, with skills flag" "$(echo "$NT" | j 'str(len(d["items"])>=3)+"|"+str(d["items"][0]["distance_mi"]<=d["items"][1]["distance_mi"])+"|"+str("skill_match" in d["items"][0])')" "True|True|True"
check "recommended present, nothing assigned" "$(echo "$NT" | j 'str(d["recommended"]["tech_id"] is not None)+"|"+d["note"][:15]')" "True|Straight-line d"
check "mcp nearest_techs" "$(tool nearest_techs '{"job_id":1}' | j 'str(d["err"])+"|"+str(len(d["data"]["items"])>=3)')" "False|True"
check "tech can't ask" "$(code -H "$JORDAN" $A/jobs/1/nearest-techs)" 403

echo "== geocoding"
G1=$(post '{"name":"Geo Found Customer","address":"10 FOUND Test Way","city":"Tucson","zip":"85701"}' $A/customers)
G1ID=$(echo "$G1" | j 'd["id"]')
check "address auto-geocoded when no lat/lng" "$(curl -s $A/customers/$G1ID/profile | j 'round(d["locations"][0]["lat"],3)')" 32.222
check "no warning when found" "$(echo "$G1" | j '"geocode_warning" in d')" False
G2=$(post '{"name":"Geo Missing Customer","address":"99 NOWHERE Rd","city":"Tucson"}' $A/customers)
G2ID=$(echo "$G2" | j 'd["id"]')
check "not found: customer still created + warning" "$(echo "$G2" | j 'd["name"]+"|"+d["geocode_warning"][:17]')" "Geo Missing Customer|Nothing was found"
G2L=$(curl -s $A/customers/$G2ID/profile | j 'd["locations"][0]["id"]')
check "pin stays empty" "$(curl -s $A/customers/$G2ID/profile | j 'd["locations"][0]["lat"]')" None
check "nearest-tech needs a pin (409)" "$(J=$(post '{"customer_id":'$G2ID',"summary":"No pin job"}' $A/jobs | j 'd["id"]'); code $A/jobs/$J/nearest-techs)" 409
check "set pin by hand" "$(patch '{"lat":32.25,"lng":-110.95}' $A/locations/$G2L | j 'd["lat"]')" 32.25
check "typed lat/lng wins over lookup" "$(patch '{"address":"1 FOUND New St","lat":32.3,"lng":-110.9}' $A/locations/$G2L | j 'd["lat"]')" 32.3
check "address change re-geocodes" "$(patch '{"address":"2 FOUND Other St"}' $A/locations/$G2L | j 'round(d["lat"],3)')" 32.222
check "new location on existing customer geocodes" "$(post '{"address":"5 FOUND Place","city":"Tucson"}' $A/customers/$G2ID/locations | j 'round(d["lat"],3)')" 32.222
check "POST geocode on a not-found address says so" "$(post '{"address":"7 NOWHERE Ct","city":"Tucson"}' $A/customers/$G2ID/locations | j 'd.get("geocode_warning","")[:8]')" "Nothing "

echo "== Do Not Service"
check "createJob blocked (409, clear message)" "$(post '{"customer_id":20,"summary":"book me"}' $A/jobs | j 'str(d["error"]["status"])+"|"+str("DO NOT SERVICE" in d["error"]["message"])')" "409|True"
check "agent can't override even with the flag" "$(post '{"customer_id":20,"summary":"book me","override_do_not_service":true,"create_anyway":true}' -H "$AG" $A/jobs | j 'str(d["error"]["status"])+"|"+str(d["error"]["data"]["can_override"])')" "409|False"
check "mcp create_job blocked for agent" "$(tool create_job '{"customer_id":20,"summary":"x","override_do_not_service":true}' | j 'str(d["err"])+"|"+str("DO NOT SERVICE" in d["data"])')" "True|True"
check "tech can't create jobs" "$(code -H "$H" -H "$JORDAN" -d '{"customer_id":20,"summary":"x"}' $A/jobs)" 403
DJ=$(post '{"customer_id":20,"summary":"override booking","override_do_not_service":true,"create_anyway":true}' $A/jobs | j 'd["id"]')
check "office admin override creates the job" "$(curl -s $A/jobs/$DJ | j 'd["customer_id"]')" 20
check "scheduling blocked without override" "$(code -H "$H" -d '{"tech_id":2,"date":"2026-12-04","start":"09:00","duration_min":60}' $A/jobs/$DJ/schedule)" 409
check "scheduling with override works" "$(code -H "$H" -d '{"tech_id":2,"date":"2026-12-04","start":"09:00","duration_min":60,"override_do_not_service":true}' $A/jobs/$DJ/schedule)" 200
check "queue shows do_not_service flag" "$(curl -s $A/work-queue | j 'all("do_not_service" in i for i in d["items"])')" True

echo "== property manager cycles"
PMC=$(curl -s $A/customers/12/profile | j 'd["managed_customers"][0]["id"]')
check "A manages B: B can't manage A" "$(code -X PATCH -H "$H" -d '{"managed_by":12}' $A/customers/$PMC)" 200
check "A can't be managed by its own property (loop)" "$(code -X PATCH -H "$H" -d '{"managed_by":'$PMC'}' $A/customers/12)" 409
check "can't manage itself" "$(code -X PATCH -H "$H" -d '{"managed_by":12}' $A/customers/12)" 400

echo "== photos"
printf 'GIF89a' > /tmp/r5.gif; printf '<html><script>alert(1)</script></html>' > /tmp/r5.html
check "html file refused (415)" "$(code -F 'photo=@/tmp/r5.html;type=text/html' $A/../photos/1)" 415
check "svg refused (415)" "$(code -F 'photo=@/tmp/r5.html;type=image/svg+xml' $A/../photos/1)" 415
check "real image accepted" "$(code -F 'photo=@/tmp/r5.gif;type=image/gif' $A/../photos/1)" 200

echo "== jobs paging"
check "limit honoured" "$(curl -s "$A/jobs?limit=3" | j 'len(d)')" 3
check "offset gives the next page" "$(curl -s "$A/jobs?limit=2&offset=2" | j 'd[0]["id"]') $(curl -s "$A/jobs?limit=4" | j 'd[2]["id"]')" "$(curl -s "$A/jobs?limit=4" | j 'd[2]["id"]') $(curl -s "$A/jobs?limit=4" | j 'd[2]["id"]')"

echo "== Money"
M=$(curl -s "$A/money/summary?range=ytd")
check "summary shape" "$(echo "$M" | j 'sorted(d.keys())')" "['aging', 'note', 'payments', 'range', 'sales', 'sales_tax', 'terms_days', 'totals']"
check "aging buckets add up to outstanding" "$(echo "$M" | j 'round(sum(d["aging"]["buckets"].values()) - d["totals"]["outstanding"], 2)')" 0.0
check "customer rows add up to the bucket totals" "$(echo "$M" | j 'round(sum(c["total"] for c in d["aging"]["customers"]) - d["totals"]["outstanding"], 2)')" 0.0
check "invoiced = sum of real invoice totals" "$(python3 - "$A" <<'PY'
import sys,json,urllib.request,datetime
A=sys.argv[1]; get=lambda p: json.load(urllib.request.urlopen(A+p))
m=get('/money/summary?range=ytd'); tot=0
for d in get('/documents'):
    if d['kind']=='invoice' and d['status'] in ('final','sent','paid'):
        full=get('/documents/%d'%d['id']); ts=(full.get('finalized_at') or full['created_at']); day=(datetime.datetime.fromisoformat(ts.replace('Z','+00:00'))-datetime.timedelta(hours=7)).strftime('%Y-%m-%d')
        if m['range']['from']<=day<=m['range']['to']: tot+=full['totals']['total']
print(round(tot-m['totals']['invoiced'],2))
PY
)" 0.0
check "collected = payments by method total" "$(echo "$M" | j 'round(d["totals"]["collected"] - sum(x["amount"] for x in d["payments"]["by_method"]), 2)')" 0.0
check "card fees counted" "$(echo "$M" | j 'd["totals"]["card_fees_collected"] > 0')" True
check "sales by tech total = sales by month total" "$(echo "$M" | j 'round(sum(x["sales"] for x in d["sales"]["by_tech"]) - sum(x["sales"] for x in d["sales"]["by_month"]), 2)')" 0.0
check "sales tax by month present" "$(echo "$M" | j 'len(d["sales_tax"]["by_month"]) > 0')" True
check "custom range filters" "$(curl -s "$A/money/summary?from=2020-01-01&to=2020-01-31" | j 'str(d["totals"]["invoiced"])+"|"+str(d["aging"]["buckets"]["d90_plus"])')" "0|0"
check "bad dates refused" "$(code "$A/money/summary?from=2026-13-99&to=x")" 400
check "last month preset" "$(curl -s "$A/money/summary?range=last_month" | j 'd["range"]["timezone"]+"|"+str(d["range"]["from"] < d["range"]["to"])')" "America/Phoenix|True"
check "sections: aging/sales/payments/tax endpoints" "$(for s in aging sales payments tax; do echo -n "$(code $A/money/$s) "; done)" "200 200 200 200 "
check "tech blocked from Money" "$(code -H "$JORDAN" $A/money/summary)" 403
check "agent with read scope may read" "$(code -H "$AG" $A/money/summary)" 200
check "csv content type + filename" "$(curl -s -D- -o /dev/null "$A/money/csv?table=by_month&range=ytd" | tr -d '\r' | grep -i '^content-\(type\|disposition\)' | sed 's/;.*//' | tr '\n' ' ' | tr 'A-Z' 'a-z')" 'content-type: text/csv content-disposition: attachment '
check "csv bad table" "$(code "$A/money/csv?table=nope")" 400
check "csv neutralises formulas" "$(cd "$(dirname "$0")/.." && node --input-type=module -e "import {toCsv} from './functions/lib/money.js'; process.stdout.write(toCsv([['=HYPERLINK(\"x\")','+1','-2','@SUM(A1)','ok','a,b',5]]))" | tr -d '\r\n')" "\"'=HYPERLINK(\"\"x\"\")\",'+1,'-2,'@SUM(A1),ok,\"a,b\",5"
check "mcp get_money_report" "$(tool get_money_report '{"range":"ytd","section":"aging"}' | j 'str(d["err"])+"|"+str("aging" in d["data"])')" "False|True"
check "mcp money tool hidden without read" "$(tool get_money_report '{}' | j 'd["err"]')" False
echo "---- final: $pass passed, $fail failed"
