#!/usr/bin/env bash
# Server with NO APP_PASSWORD / SESSION_SECRET and no Access: nothing is readable or writable.
set -u
B=${BASE:-http://127.0.0.1:8801}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'; code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
check "reads are refused (401)" "$(code $A/jobs)" 401
check "me is refused (401)" "$(code $A/me)" 401
check "writes refused (401)" "$(code -H "$H" -d '{"customer_id":1,"summary":"x"}' $A/jobs)" 401
check "message says sign in" "$(curl -s $A/jobs | j '"ign in" in d["error"]["message"].lower()')" True
check "sign-in endpoint says not set up (503)" "$(code -H "$H" -d '{"password":"x"}' $A/auth/login)" 503
check "POST /api/login also 503" "$(code -H "$H" -d '{"username":"x","password":"x"}' $B/api/login)" 503
check "agent keys can't be minted" "$(code -H "$H" -d '{"name":"x","scopes":["read"]}' $A/agents)" 401
echo "---- final: $pass passed, $fail failed"
[ "$fail" = 0 ]
