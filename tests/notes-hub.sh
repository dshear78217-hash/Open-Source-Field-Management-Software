#!/usr/bin/env bash
# Three separate note kinds (job / customer / invoice), the job timeline and the customer all-notes read. Run on the dev-auth server after profile.sh.
set -u
B=${BASE:-http://127.0.0.1:8799}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'; JORDAN='X-Dev-User: jordan.tech@example.com'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

JOB=1; CUST=$(curl -s $A/jobs/$JOB | j 'd["customer_id"]')
DOC=$(curl -s "$A/documents?job_id=$JOB" | j 'min(x["id"] for x in d)')
post '{"type":"job","body":"NH job note alpha"}' $A/jobs/$JOB/notes >/dev/null
post '{"type":"customer","body":"NH customer note beta"}' $A/jobs/$JOB/notes >/dev/null
check "customer note has no job (travels across jobs)" "$(curl -s "$A/customers/$CUST/notes?scope=customer" | j '[n["job_id"] for n in d["items"] if "NH customer" in n["body"]]')" "[None]"
check "job page lists customer notes read-only" "$(curl -s $A/jobs/$JOB | j 'any("NH customer" in n["body"] for n in d["customer_notes"])')" True
check "customer note NOT in job's own notes_list" "$(curl -s $A/jobs/$JOB | j 'any("NH customer" in n["body"] for n in d["notes_list"])')" False
# invoice notes: filed to one invoice
post '{"body":"NH invoice note gamma"}' $A/documents/$DOC/notes >/dev/null
check "invoice note stored with its document" "$(curl -s $A/documents/$DOC/notes | j '[n["body"] for n in d["items"]]')" "['NH invoice note gamma']"
check "invoice note on getDocument" "$(curl -s $A/documents/$DOC | j 'len(d["invoice_notes"])')" 1
check "invoice note not in job notes kind" "$(curl -s "$A/customers/$CUST/all-notes?kind=job" | j 'any("NH invoice" in n["body"] for n in d["items"])')" False
check "invoice note not in customer notes kind" "$(curl -s "$A/customers/$CUST/all-notes?kind=customer" | j 'any("NH invoice" in n["body"] for n in d["items"])')" False
check "invoice note in all-notes with source invoice" "$(curl -s "$A/customers/$CUST/all-notes?kind=invoice" | j '[(n["type_label"], n["source"]["document_id"]) for n in d["items"] if "NH invoice" in n["body"]]')" "[('Invoice note', $DOC)]"
check "all-notes counts add up" "$(curl -s "$A/customers/$CUST/all-notes" | j 'd["count"]==sum(d["counts"].values()) and all(d["counts"][k]>=1 for k in d["counts"])')" True
check "all-notes job note labeled with job number" "$(curl -s "$A/customers/$CUST/all-notes?kind=job" | j '[n["source"]["label"] for n in d["items"] if "NH job note" in n["body"]]')" "['Job J-10001']"
# another invoice does not show this invoice's note
OTHER=$(post "{\"kind\":\"invoice\",\"job_id\":$JOB}" $A/documents | j 'd["id"]')
check "second invoice has none of the first invoice's notes" "$(curl -s $A/documents/$OTHER/notes | j 'd["count"]')" 0
check "invoice note needs document_id when job has 2 invoices" "$(code -H "$H" -d '{"type":"invoice","body":"which one?"}' $A/jobs/$JOB/notes)" 400
check "invoice note must be on that job's invoice" "$(code -H "$H" -d '{"type":"invoice","body":"x","document_id":999999}' $A/jobs/$JOB/notes)" 400
post "{\"type\":\"invoice\",\"body\":\"NH note for second\",\"document_id\":$OTHER}" $A/jobs/$JOB/notes >/dev/null
check "explicit document_id files to the second invoice only" "$(curl -s $A/documents/$OTHER/notes | j '[n["body"] for n in d["items"]]')|$(curl -s $A/documents/$DOC/notes | j 'd["count"]')" "['NH note for second']|1"
# timeline
check "timeline newest first with kinds" "$(curl -s $A/jobs/$JOB/timeline | j '({"job","document","note"} <= {e["kind"] for e in d["items"]}) and [e["at"] for e in d["items"]]==sorted([e["at"] for e in d["items"]],reverse=True)')" True
check "timeline 404" "$(code $A/jobs/999999/timeline)" 404
check "all-notes 404" "$(code $A/customers/999999/all-notes)" 404
# techs: no invoice notes / money events
check "tech all-notes hides invoice notes" "$(curl -s -H "$JORDAN" "$A/customers/$CUST/all-notes" | j 'd["counts"]["invoice"]')" 0
check "tech cannot read invoice notes" "$(code -H "$JORDAN" $A/documents/$DOC/notes)" 403
TC=$(code -H "$JORDAN" $A/jobs/$JOB/timeline)
check "tech timeline: 403 (not theirs) or no money events" "$([ "$TC" = 403 ] && echo ok || curl -s -H "$JORDAN" $A/jobs/$JOB/timeline | j '"ok" if not any(e["kind"] in ("document","payment") for e in d["items"]) else "bad"')" ok
check "openapi lists the new routes" "$(curl -s $A/openapi.json | j 'all(p in d["paths"] for p in ["/jobs/{id}/timeline","/customers/{id}/all-notes","/documents/{id}/notes"])')" True
echo "---- notes-hub: $pass passed, $fail failed"; [ $fail = 0 ]
