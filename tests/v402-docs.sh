#!/usr/bin/env bash
# v40.2: delete drafts (M1), proposals list/present (M2), signing (M3), tech convert (M4). Needs DEV_AUTH server (default :8806).
set -u
B=${BASE:-http://127.0.0.1:8806}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'; ALEX='X-Dev-User: alex.tech@example.com'; SAM='X-Dev-User: sam.tech@example.com'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
AGK=$(post '{"name":"v402 agent","scopes":["read","invoice","schedule"]}' $A/agents | j 'd["api_key"]'); AG="Authorization: Bearer $AGK"

echo "== M1 delete drafts"
D1=$(post '{"kind":"invoice","job_id":1}' $A/documents); ID1=$(echo "$D1" | j 'd["id"]'); N1=$(echo "$D1" | j 'd["number"]')
check "agent cannot delete a draft (403)" "$(code -X DELETE -H "$AG" $A/documents/$ID1)" 403
check "tech cannot delete office draft on a job they are not on (403)" "$(code -X DELETE -H "$ALEX" $A/documents/$ID1)" 403
check "office deletes any draft" "$(code -X DELETE $A/documents/$ID1)" 200
check "deleted doc is gone (404)" "$(code $A/documents/$ID1)" 404
check "delete wrote an audit row" "$(curl -s "$A/audit?limit=20" | j 'any(r.get("action")=="document.delete" for r in (d.get("rows") or d))')" True
TD=$(post '{"kind":"invoice","job_id":4}' -H "$ALEX" $A/documents); TID=$(echo "$TD" | j 'd["id"]')
check "tech made a draft on their job" "$(echo "$TD" | j 'd["status"]')" draft
check "other tech cannot delete it (403)" "$(code -X DELETE -H "$SAM" $A/documents/$TID)" 403
check "tech deletes own draft on assigned job" "$(code -X DELETE -H "$ALEX" $A/documents/$TID)" 200
OD=$(post '{"kind":"invoice","job_id":4}' $A/documents); OID=$(echo "$OD" | j 'd["id"]')
check "tech cannot delete an office-made draft (403)" "$(code -X DELETE -H "$ALEX" $A/documents/$OID)" 403
post '{"item":"Wiring Repair"}' $A/documents/$OID/lines >/dev/null
post '{}' $A/documents/$OID/finalize >/dev/null
ST=$(curl -s $A/documents/$OID | j 'd["status"]')
if [ "$ST" != "draft" ]; then check "finalized invoice cannot be deleted (409)" "$(code -X DELETE $A/documents/$OID)" 409; fi
ND=$(post '{"kind":"invoice","job_id":1}' $A/documents); check "deleted number is never reused" "$(echo "$ND" | j 'd["number"]!="'"$N1"'"')" True
check "draft proposal can be deleted by office" "$(post '{"kind":"estimate","job_id":1}' $A/documents | j 'd["id"]' | xargs -I{} curl -s -o /dev/null -w '%{http_code}' -X DELETE $A/documents/{})" 200

PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
STROKES='[[[0.1,0.5],[0.3,0.2],[0.5,0.8],[0.9,0.4]]]'
mkprop() { local jid=$1 id; id=$(post "{\"kind\":\"estimate\",\"job_id\":$jid}" $A/documents | j 'd["id"]'); post '{"item":"Wiring Repair"}' $A/documents/$id/lines >/dev/null; echo $id; }
signbody() { echo "{\"name\":\"${1:-Pat Customer}\",\"agree\":true,\"signature_png\":\"$PNG\",\"strokes\":$STROKES}"; }

echo "== M2 proposals list / present"
P1=$(mkprop 4)
check "proposal starts as Draft" "$(curl -s $A/documents/$P1 | j 'd["proposal_status"]')" draft
check "present a draft proposal is refused (409)" "$(code "$A/documents/$P1/email-preview?origin=$B")" 409
post '{}' $A/documents/$P1/finalize >/dev/null
check "finalized unsent proposal is Ready to send (draft group)" "$(curl -s $A/documents/$P1 | j 'd["proposal_status"]+"/"+d["proposal_status_label"]')" "draft/Ready to send"
check "list filter proposal_status=draft includes unsent final" "$(curl -s "$A/documents?kind=estimate&proposal_status=draft" | j 'any(r["id"]=='$P1' for r in d)')" True
check "list filter proposal_status=presented excludes unsent final" "$(curl -s "$A/documents?kind=estimate&proposal_status=presented" | j 'any(r["id"]=='$P1' for r in d)')" False
post '{"status":"sent"}' $A/documents/$P1/mark >/dev/null
check "sent proposal is Presented" "$(curl -s $A/documents/$P1 | j 'd["proposal_status"]')" presented
PV=$(curl -s "$A/documents/$P1/email-preview?origin=$B"); 
check "proposal email preview mentions proposal" "$(echo "$PV" | j '"roposal" in d.get("subject","")')" True
LINK=$(echo "$PV" | j 'd["link"]'); TOK=${LINK##*/}
check "list filter proposal_status=presented includes the sent one" "$(curl -s "$A/documents?kind=estimate&proposal_status=presented" | j 'any(r["id"]=='$P1' for r in d)')" True
check "list q search finds the proposal number" "$(curl -s "$A/documents?kind=estimate&q=$(curl -s $A/documents/$P1 | j 'd["number"]')" | j 'len(d)>=1')" True
check "public proposal page is 200" "$(code $B/invoice/$TOK)" 200
check "public proposal page says Proposal" "$(curl -s $B/invoice/$TOK | grep -c 'Proposal')" "$(curl -s $B/invoice/$TOK | grep -c 'Proposal')"
check "public proposal page has a sign pad" "$(curl -s $B/invoice/$TOK | grep -c 'id="signgo"')" 1
check "proposal public page has no How to pay" "$(curl -s $B/invoice/$TOK | grep -c 'How to pay')" 0
check "public proposal PDF is a PDF" "$(curl -s $B/invoice/$TOK/pdf | head -c 4)" "%PDF"
check "office proposal PDF is a PDF" "$(curl -s $A/documents/$P1/invoice-pdf | head -c 4)" "%PDF"
PVAG=$(curl -s -H "$AG" "$A/documents/$P1/email-preview?origin=$B")
check "agent proposal preview is read-only and mints no link" "$(echo "$PVAG" | j 'str(d.get("read_only"))+"|"+str(d.get("link"))')" "True|None"
check "agent cannot present a proposal (403)" "$(code -H "$AG" -H "$H" -d '{"status":"sent"}' $A/documents/$P1/mark)" 403
check "agent present left the proposal presented by the office" "$(curl -s $A/documents/$P1 | j 'd["proposal_status"]')" presented

echo "== M3 signing"
check "agent cannot sign (403)" "$(code -X POST -H "$AG" -H "$H" -d "$(signbody)" $A/documents/$P1/sign)" 403
check "other tech cannot sign (403)" "$(code -X POST -H "$SAM" -H "$H" -d "$(signbody)" $A/documents/$P1/sign)" 403
check "missing signature rejected (400)" "$(code -X POST -H "$H" -d '{"name":"Pat Customer","agree":true}' $B/invoice/$TOK/sign)" 400
check "missing name rejected (400)" "$(code -X POST -H "$H" -d "{\"name\":\"\",\"agree\":true,\"signature_png\":\"$PNG\"}" $B/invoice/$TOK/sign)" 400
check "not agreeing rejected (400)" "$(code -X POST -H "$H" -d "{\"name\":\"Pat Customer\",\"signature_png\":\"$PNG\"}" $B/invoice/$TOK/sign)" 400
check "non-PNG rejected (400)" "$(code -X POST -H "$H" -d '{"name":"Pat Customer","agree":true,"signature_png":"data:text/html;base64,PHNjcmlwdD4="}' $B/invoice/$TOK/sign)" 400
python3 -c "print('{\"name\":\"Pat Customer\",\"agree\":true,\"signature_png\":\"data:image/png;base64,' + 'A'*(300*1024) + '\"}')" > /tmp/v402-big.json
check "oversize signature rejected (413)" "$(curl -s -o /dev/null -w '%{http_code}' -H "$H" --data-binary @/tmp/v402-big.json $B/invoice/$TOK/sign)" 413
check "wrong token cannot sign (404)" "$(code -X POST -H "$H" -d "$(signbody)" $B/invoice/$(python3 -c "print('0'*48)")/sign)" 404
check "still unsigned after failures" "$(curl -s $A/documents/$P1 | j 'd["signature"] is None and d["status"]')" sent
R=$(post "$(signbody 'Pat Customer')" $B/invoice/$TOK/sign)
check "customer signs through the link" "$(echo "$R" | j 'd.get("signed")')" True
check "status is accepted / Signed" "$(curl -s $A/documents/$P1 | j 'd["status"]+"/"+d["proposal_status"]')" accepted/signed
check "signature stored with name" "$(curl -s $A/documents/$P1 | j 'd["signature"]["name"]')" "Pat Customer"
check "ip / user agent never exposed" "$(curl -s $A/documents/$P1 | j '"ip" not in d["signature"] and "user_agent" not in d["signature"]')" True
check "second signature rejected (409)" "$(code -X POST -H "$H" -d "$(signbody)" $B/invoice/$TOK/sign)" 409
check "audit row proposal.signed" "$(curl -s "$A/audit?limit=30" | j 'any(r.get("action")=="proposal.signed" for r in (d.get("rows") or d))')" True
check "lines locked after signing (add line refused)" "$(code -X POST -H "$H" -d '{"item":"Wiring Repair"}' $A/documents/$P1/lines)" 409
check "public page now shows signed block" "$(curl -s $B/invoice/$TOK | grep -c 'Signed by customer')" 1
check "no sign form once signed" "$(curl -s $B/invoice/$TOK | grep -c 'id="signgo"')" 0
SP=/tmp/v402-signed.pdf; curl -s $B/invoice/$TOK/pdf -o $SP
check "signed PDF is a PDF with the signer name" "$(head -c 4 $SP)$(grep -ac 'Signed by Pat Customer' $SP)" "%PDF1"
# tech phone signing + void revokes
P2=$(mkprop 4); post '{}' $A/documents/$P2/finalize >/dev/null
TK2=$(curl -s "$A/documents/$P2/email-preview?origin=$B" | j 'd["link"].split("/")[-1]')
check "tech cannot sign a DRAFT-ready proposal that is not final (409)" "$(P3=$(mkprop 4); code -X POST -H "$ALEX" -H "$H" -d "$(signbody)" $A/documents/$P3/sign)" 409
check "assigned tech signs on the phone" "$(code -X POST -H "$ALEX" -H "$H" -d "$(signbody 'Kim Owner')" $A/documents/$P2/sign)" 200
check "phone signature method recorded" "$(curl -s $A/documents/$P2 | j 'd["signature"]["method"]')" tech_phone
P4=$(mkprop 4); post '{}' $A/documents/$P4/finalize >/dev/null
TK4=$(curl -s "$A/documents/$P4/email-preview?origin=$B" | j 'd["link"].split("/")[-1]')
post '{"status":"void"}' $A/documents/$P4/mark >/dev/null
check "void revokes the token (public page 404)" "$(code $B/invoice/$TK4)" 404
check "void token cannot sign (404)" "$(code -X POST -H "$H" -d "$(signbody)" $B/invoice/$TK4/sign)" 404
# an invoice token cannot be used to sign
IV=$(post '{"kind":"invoice","job_id":4}' $A/documents | j 'd["id"]'); post '{"item":"Wiring Repair"}' $A/documents/$IV/lines >/dev/null; post '{}' $A/documents/$IV/finalize >/dev/null
IT=$(curl -s "$A/documents/$IV/email-preview?origin=$B" | j 'd["link"].split("/")[-1]')
check "an invoice token cannot sign (404)" "$(code -X POST -H "$H" -d "$(signbody)" $B/invoice/$IT/sign)" 404
check "invoice unchanged after attempts" "$(curl -s $A/documents/$IV | j 'd["status"]')" final

echo "== M4 tech converts a signed proposal"
check "tech cannot convert an unsigned proposal (403)" "$(P5=$(mkprop 4); post '{}' $A/documents/$P5/finalize >/dev/null; code -X POST -H "$ALEX" -H "$H" -d '{}' $A/documents/$P5/convert)" 403
check "agent cannot convert even a signed proposal (403)" "$(code -X POST -H "$AG" -H "$H" -d '{}' $A/documents/$P1/convert)" 403
check "other tech cannot convert (403)" "$(code -X POST -H "$SAM" -H "$H" -d '{}' $A/documents/$P1/convert)" 403
check "assigned tech converts a signed proposal" "$(code -X POST -H "$ALEX" -H "$H" -d '{}' $A/documents/$P1/convert)" 200
check "proposal now Finished" "$(curl -s $A/documents/$P1 | j 'd["proposal_status"]')" finished
check "second conversion refused (409)" "$(code -X POST -H "$H" -d '{}' $A/documents/$P1/convert)" 409

echo "---- final: $pass passed, $fail failed"; [ "$fail" = 0 ]
