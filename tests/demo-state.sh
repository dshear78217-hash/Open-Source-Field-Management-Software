#!/usr/bin/env bash
# Builds a tidy LOCAL demo state for screenshots: fresh seed + one AI-agent booking and invoice
# waiting for approval + simulated Verizon tracks for Truck 4 (full visit) and Truck 5 (arrives, stays).
set -e
cd "$(dirname "$0")/.."
A=${BASE:-http://127.0.0.1:8799}/api/v1
H='content-type: application/json'
KEY=$(curl -s -H "$H" -d '{"name":"Phone booking agent (demo)","scopes":["read","schedule","invoice","chat"]}' $A/agents | python3 -c "import sys,json;print(json.load(sys.stdin)['api_key'])")
TOM=$(date -d tomorrow +%F)
curl -s -H "Authorization: Bearer $KEY" -H "$H" -d "{\"customer_id\":7,\"type\":\"repair\",\"summary\":\"Heat pump making grinding noise (booked by AI agent)\",\"scheduled_start\":\"${TOM}T10:00\",\"tech_id\":2}" $A/jobs >/dev/null
DOC=$(curl -s -H "Authorization: Bearer $KEY" -H "$H" -d '{"job_id":2,"tax_rate":0,"lines":[{"description":"Diagnostic visit (demo price)","qty":1,"unit_price":89,"taxable":false},{"description":"Inducer motor (demo price)","qty":1,"unit_price":285}]}' $A/documents | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
curl -s -H "Authorization: Bearer $KEY" "$A/availability?date_from=$TOM&skill=install&duration_min=180" >/dev/null
curl -s -H "$H" -d '{"truck_id":4}' $A/automation/simulate >/dev/null
curl -s -H "$H" -d '{"truck_id":5,"leave":false}' $A/automation/simulate >/dev/null
# office finalizes + records one payment so QuickBooks export/sync has realistic rows; an assistant chat draft waits for approval
curl -s -X POST -H "$H" $A/documents/$DOC/finalize >/dev/null
curl -s -H "Authorization: Bearer $KEY" -H "$H" -d '{"thread_id":2,"body":"Alex, Merritt PM confirmed 2 PM. Want me to tell Sam you are on it?"}' $A/chat/threads/2/messages >/dev/null
echo "Demo state ready."
