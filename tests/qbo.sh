#!/usr/bin/env bash
# QuickBooks Online direct sync against the local mock (tests/qbo-mock.mjs). Real Intuit is never contacted.
set -u
B=${BASE:-http://127.0.0.1:8799}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
echo "== QuickBooks Online sync (mock)"
check "configured but not connected" "$(curl -s $A/qb/status | j 'str(d["configured"])+"|"+str(d["connected"])')" "True|False"
check "sync before connect stops with a clear message" "$(curl -s -X POST $A/qb/sync | j 'd["stopped"][:31]')" "QuickBooks Online is not connec"
URL=$(curl -s -X POST -H "$H" -d '{}' $A/qb/connect | j 'd["url"]')
check "connect URL points at Intuit" "$(echo "$URL" | cut -c1-48)" "https://appcenter.intuit.com/connect/oauth2?clie"
STATE=$(echo "$URL" | sed 's/.*state=//')
check "callback with wrong state refused" "$(code "$B/api/qb/callback?code=abc&realmId=123&state=bad")" 400
check "callback connects" "$(code "$B/api/qb/callback?code=abc&realmId=123&state=$STATE")" 302
check "now connected" "$(curl -s $A/qb/status | j 'd["connected"]')" True
check "draft refused even for office" "$(code -X POST $A/documents/1/qb-sync)" 409
R=$(curl -s -X POST $A/documents/3/qb-sync)
check "finalized invoice pushed (QBO id stored)" "$(echo "$R" | j 'bool(d["qb_id"])')" True
check "second push is skipped (idempotent)" "$(curl -s -X POST $A/documents/3/qb-sync | j 'd["skipped"]')" "already synced"
check "invoice created exactly once in QBO" "$(grep -c 'POST /v3/company/123/invoice' /tmp/qbo-calls.txt)" 1
S=$(curl -s -X POST $A/qb/sync)
check "sync all: remaining finalized invoices, none errored" "$(echo "$S" | j 'len(d["errors"])')" 0
check "payment pushed for the paid invoice" "$(echo "$S" | j 'len(d["payments"])')" 5
check "re-run pushes nothing new" "$(curl -s -X POST $A/qb/sync | j 'len(d["invoices"])+len(d["payments"])')" 0
check "customers/items mapped once (no dupes)" "$(grep -c 'POST /v3/company/123/customer' /tmp/qbo-calls.txt)" 8
check "sync log has entries" "$(curl -s $A/qb/status | j 'len(d["log"])>5')" True
check "status: nothing pending" "$(curl -s $A/qb/status | j 'd["pending"]["invoices"]')" 0
echo "---- final: $pass passed, $fail failed"
