#!/usr/bin/env bash
# Public-sign isolation. Runs against a server WITHOUT DEV_AUTH (default :8807) that shares the DB of the DEV_AUTH server (:8806, prepared by v402-docs.sh).
set -u
B=${BASE:-http://127.0.0.1:8807}; D=${DEV:-http://127.0.0.1:8806}; H='content-type: application/json'
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
A="$D/api/v1"; j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
post() { curl -s -H "$H" "${@:2}" -d "$1"; }
PID=$(post '{"kind":"estimate","job_id":4}' $A/documents | j 'd["id"]'); post '{"item":"Wiring Repair"}' $A/documents/$PID/lines >/dev/null; post '{}' $A/documents/$PID/finalize >/dev/null
TOK=$(curl -s "$A/documents/$PID/email-preview?origin=$D" | j 'd["link"].split("/")[-1]')
INVID=$(post '{"kind":"invoice","job_id":4}' $A/documents | j 'd["id"]'); post '{"item":"Wiring Repair"}' $A/documents/$INVID/lines >/dev/null; post '{}' $A/documents/$INVID/finalize >/dev/null
TOKI=$(curl -s "$A/documents/$INVID/email-preview?origin=$D" | j 'd["link"].split("/")[-1]')
PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
BODY="{\"name\":\"Pat Customer\",\"agree\":true,\"signature_png\":\"$PNG\"}"
check "no session: API is closed" "$(code $B/api/v1/documents)" 401
check "public sign cannot reach /documents/{id}/sign" "$(code -X POST -H "$H" -d "$BODY" $B/api/v1/documents/$INVID/sign)" 401
check "public sign cannot convert" "$(code -X POST -H "$H" -d '{}' $B/api/v1/documents/$INVID/convert)" 401
check "GET on /sign path not public" "$(code $B/invoice/$TOK/sign)" 401
check "PUT on /sign not public" "$(code -X PUT -H "$H" -d "$BODY" $B/invoice/$TOK/sign)" 401
check "DELETE on /sign not public" "$(code -X DELETE $B/invoice/$TOK/sign)" 401
check "POST on the view page not public" "$(code -X POST -H "$H" -d "$BODY" $B/invoice/$TOK)" 401
check "POST on /pdf not public" "$(code -X POST -H "$H" -d "$BODY" $B/invoice/$TOK/pdf)" 401
check "extra path segment not public" "$(code -X POST -H "$H" -d "$BODY" $B/invoice/$TOK/sign/x)" 401
check "short token not public" "$(code -X POST -H "$H" -d "$BODY" $B/invoice/abc123/sign)" 401
check "uppercase token not public" "$(code -X POST -H "$H" -d "$BODY" $B/invoice/$(echo $TOK | tr a-f A-F)/sign)" 401
check "invoice token cannot sign an invoice (404)" "$(code -X POST -H "$H" -d "$BODY" $B/invoice/$TOKI/sign)" 404
check "cross-site origin refused (403)" "$(code -X POST -H "$H" -H 'Origin: https://evil.example' -d "$BODY" $B/invoice/$TOK/sign)" 403
check "bad json rejected (400)" "$(code -X POST -H "$H" -d '{nope' $B/invoice/$TOK/sign)" 400
check "valid public sign works" "$(code -X POST -H "$H" -d "$BODY" $B/invoice/$TOK/sign)" 200
check "invoice untouched by public sign" "$(curl -s $D/api/v1/documents/$INVID | python3 -c 'import sys,json;print(json.load(sys.stdin)["status"])')" final
check "proposal is Signed after the public sign" "$(curl -s $A/documents/$PID | j 'd["proposal_status"]')" signed
echo "---- public-sign: $pass passed, $fail failed"; [ "$fail" = 0 ]
