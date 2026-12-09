#!/usr/bin/env bash
# Prove anonymous requests are blocked on every API route, photos, CSV export, and MCP.
set -u
B=${BASE:-http://127.0.0.1:8801}; A="$B/api/v1"
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
echo "== lockdown: anonymous blocked on every route"

# Known public exceptions
check "POST /api/login is public (401 invalid, not a redirect/missing route)" "$(code -H "$H" -d '{"username":"x","password":"x"}' $B/api/login)" 401
check "POST /api/v1/auth/login is public" "$(code -H "$H" -d '{"username":"x","password":"x"}' $A/auth/login)" 401
check "POST /api/logout is public" "$(code -X POST $B/api/logout)" 200
check "POST /api/v1/auth/logout is public" "$(code -X POST $A/auth/logout)" 200
check "GET / is the public shell" "$(code $B/)" 200
check "GET /signin is the public shell" "$(code $B/signin)" 200
check "GET /robots.txt is public" "$(code $B/robots.txt)" 200
check "robots.txt body is not a sign-in error" "$(curl -s $B/robots.txt | grep -c 'Sign in required' || true)" "0"
check "GET /app.js is public" "$(code $B/app.js)" 200
check "GET /app.css is public" "$(code $B/app.css)" 200
check "Reveal webhook without secret is 401 (not 404)" "$(code -H "$H" -d '{}' $B/api/reveal/webhook)" 401

# Sweep routes from the OpenAPI-less list (server would 401 openapi too). Drive them from a static list
# that covers every tag: jobs, customers, money, users, docs, photos, qb export, audit, schedule, mcp.
while IFS= read -r line; do
  [ -z "$line" ] && continue
  method=${line%% *}; url=${line#* }
  got=$(code -X "$method" -H "$H" -d '{}' "$url")
  # 401 is required; 404 would mean the lockdown missed a path that doesn't exist (also fail); 405 still means unauthenticated reached a method check — treat 405 as fail unless it's login
  check "anon $method $url" "$got" 401
done <<PATHS
GET $A/openapi.json
GET $A/me
GET $A/jobs
GET $A/jobs/1
GET $A/customers
GET $A/customers/1
GET $A/customers/1/profile
GET $A/customers/1/timeline
GET $A/schedule
GET $A/techs
GET $A/work-queue
GET $A/documents
GET $A/documents/1
GET $A/money/summary
GET $A/money/aging
GET $A/money/csv
GET $A/users
GET $A/trucks
GET $A/audit
GET $A/agents
GET $A/webhooks
GET $A/qb/status
GET $A/qb/export
GET $A/qb/export-preview
GET $A/flags
GET $A/price-book
GET $A/settings
GET $A/automation
GET $A/chat/threads
GET $A/payments
GET $A/time/status
GET $B/api/photos/1
GET $B/api/photos/1/1
GET $B/api/photos/user/1
POST $A/jobs
POST $A/customers
POST $A/documents
POST $A/users
PATCH $A/users/1
POST $A/qb/sync
POST $A/qb/connect
GET $A/jobs/1/attachments
POST $A/import/wex
POST $B/mcp
PATHS

echo "---- final: $pass passed, $fail failed"
[ "$fail" = 0 ]
