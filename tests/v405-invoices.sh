#!/usr/bin/env bash
# v40.5 invoice upgrades: due date + Overdue flag in the list (slice a/b). Needs a DEV_AUTH server (default :8799).
set -u
B=${BASE:-http://127.0.0.1:8799}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }
D=$(post '{"kind":"invoice","job_id":1}' $A/documents); ID=$(echo "$D" | j 'd["id"]')
post '{"item":"Wiring Repair"}' $A/documents/$ID/lines >/dev/null
post '{"due_date":"2026-01-15"}' -X PATCH $A/documents/$ID >/dev/null
post '{}' $A/documents/$ID/finalize >/dev/null
L=$(curl -s "$A/documents?kind=invoice")
check "list rows carry due_date" "$(echo "$L" | j '[r["due_date"] for r in d if r["id"]=='$ID'][0]')" 2026-01-15
check "unpaid past-due invoice is overdue" "$(echo "$L" | j '[r["overdue"] for r in d if r["id"]=='$ID'][0]')" True
check "days_overdue > 0" "$(echo "$L" | j '[r["days_overdue"]>0 for r in d if r["id"]=='$ID'][0]')" True
check "drafts are never overdue" "$(echo "$L" | j 'any(r["overdue"] for r in d if r["status"]=="draft")')" False
D2=$(post '{"kind":"invoice","job_id":1}' $A/documents); ID2=$(echo "$D2" | j 'd["id"]')
post '{"item":"Wiring Repair"}' $A/documents/$ID2/lines >/dev/null
post '{"due_date":"2099-01-01"}' -X PATCH $A/documents/$ID2 >/dev/null
post '{}' $A/documents/$ID2/finalize >/dev/null
check "future due date is not overdue" "$(curl -s "$A/documents?kind=invoice" | j '[r["overdue"] for r in d if r["id"]=='$ID2'][0]')" False
D3=$(post '{"kind":"invoice","job_id":4}' $A/documents); ID3=$(echo "$D3" | j 'd["id"]')
check "invoice name saved on a draft" "$(post '{"invoice_name":"AC repair - made up"}' -X PATCH $A/documents/$ID3 | j 'd["invoice_name"]')" "AC repair - made up"
L3=$(curl -s "$A/documents?kind=invoice")
check "list shows invoice name" "$(echo "$L3" | j '[r["invoice_name"] for r in d if r["id"]=='$ID3'][0]')" "AC repair - made up"
check "list shows the job's tech" "$(echo "$L3" | j '[bool(r["tech"]) for r in d if r["id"]=='$ID3'][0]')" True
check "name survives a later save without it" "$(post '{"notes":"x"}' -X PATCH $A/documents/$ID3 | j 'd["invoice_name"]')" "AC repair - made up"
JS=$(curl -s $A/jobs/1)
check "job has money summary" "$(echo "$JS" | j 'sorted(d["money_summary"].keys())')" "['balance', 'draft_invoices', 'invoiced', 'invoices', 'paid', 'proposed']"
check "summary invoiced matches final invoices" "$(echo "$JS" | j 'round(d["money_summary"]["invoiced"],2)==round(sum(x["totals"]["total"] for x in d["documents"] if x["kind"]=="invoice" and x["status"] not in ("draft","void")),2)')" True
check "balance = invoiced - paid when nothing is overpaid" "$(echo "$JS" | j 'round(d["money_summary"]["balance"],2)==round(d["money_summary"]["invoiced"]-d["money_summary"]["paid"],2)')" True
check "payment stage has fill_pct (0 when nothing paid)" "$(curl -s $A/jobs/4 | j '[p["fill_pct"] for p in d["progress"] if p["key"]=="payment"][0]')" 0
check "fill_pct is 100 only when paid in full" "$(curl -s $A/jobs | j 'all(([p["fill_pct"] for p in x.get("progress",[]) if p["key"]=="payment"] or [0])[0] < 100 or ([p["state"] for p in x["progress"] if p["key"]=="payment"][0]=="done") for x in d)')" True
ALEX='X-Dev-User: alex.tech@example.com'
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
TE=$(post '{"kind":"estimate","job_id":4}' -H "$ALEX" $A/documents); TEID=$(echo "$TE" | j 'd["id"]')
check "tech drafts a proposal on own job" "$(echo "$TE" | j 'd["kind"]+d["status"]')" estimatedraft
check "tech cannot draft a proposal on someone else's job (403)" "$(code -H "$H" -H "$ALEX" -d '{"kind":"estimate","job_id":2}' $A/documents)" 403
check "tech adds a line to own proposal" "$(code -H "$H" -H "$ALEX" -d '{"item":"Wiring Repair"}' $A/documents/$TEID/lines)" 200
check "tech finalizes own proposal (200)" "$(code -X POST -H "$H" -H "$ALEX" -d '{}' $A/documents/$TEID/finalize)" 200
check "proposal is final" "$(curl -s $A/documents/$TEID | j 'd["status"]')" final
TI=$(post '{"kind":"invoice","job_id":4}' -H "$ALEX" $A/documents); TIID=$(echo "$TI" | j 'd["id"]')
post '{"item":"Wiring Repair"}' -H "$ALEX" $A/documents/$TIID/lines >/dev/null
check "tech still cannot finalize an invoice (403)" "$(code -X POST -H "$H" -H "$ALEX" -d '{}' $A/documents/$TIID/finalize)" 403
echo "v405-invoices: $pass passed, $fail failed"
[ "$fail" = 0 ]
