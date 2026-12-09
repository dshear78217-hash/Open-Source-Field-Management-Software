#!/usr/bin/env bash
# Auth tests on a server WITHOUT DEV_AUTH but with APP_PASSWORD + SESSION_SECRET (run-all starts it on :8801).
# The shop is locked: anonymous visitors get 401 on every API route (DEMO_OPEN is ignored).
# APP_PASSWORD with no username is the office break-glass; employees sign in with username + password.
set -u
B=${BASE:-http://127.0.0.1:8801}; A="$B/api/v1"; PW=${APP_PASSWORD:-office-test-pw}
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'; ACC='accept: application/json, text/event-stream'
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
MODE=${MODE:-closed}; JAR=/tmp/auth-jar-$MODE.txt; rm -f $JAR
echo "######## auth tests, mode: $MODE (app is locked in both)"

echo "== anonymous visitors are blocked"
check "GET /me is 401" "$(code $A/me)" 401
check "anonymous cannot read jobs" "$(code $A/jobs)" 401
check "anonymous cannot read customers" "$(code $A/customers)" 401
check "sign-in error shape has message" "$(curl -s $A/jobs | j 'str(d["error"]["message"])')" "Sign in required"
check "sign_in flag is set" "$(curl -s $A/jobs | j 'str((d.get("error") or {}).get("data",{}).get("sign_in") or d["error"].get("status")==401)')" True
for m in POST PATCH DELETE PUT; do check "anonymous $m refused (401)" "$(code -X $m -H "$H" -d '{}' $A/customers/1)" 401; done
check "anonymous create job refused, says sign in" "$(curl -s -H "$H" -d '{"customer_id":1,"summary":"x"}' $A/jobs | j '"ign in" in d["error"]["message"].lower() or "Sign in" in d["error"]["message"]')" True
check "anonymous can't mint agent keys" "$(code -H "$H" -d '{"name":"evil","scopes":["read","schedule","invoice"]}' $A/agents)" 401
check "anonymous can't read agents list" "$(code $A/agents)" 401
check "anonymous can't read audit" "$(code $A/audit)" 401
check "anonymous can't read settings/qb/webhooks" "$(code $A/qb/status) $(code $A/webhooks)" "401 401"
check "anonymous can't see Money" "$(code $A/money/summary)" 401
check "anonymous can't list users" "$(code $A/users)" 401
check "anonymous photo upload refused" "$(printf 'GIF89a' > /tmp/a.gif; code -F 'photo=@/tmp/a.gif;type=image/gif' $B/api/photos/1)" 401
check "anonymous photo GET refused" "$(code $B/api/photos/1/1)" 401
check "X-Dev-User ignored without DEV_AUTH" "$(code -H 'X-Dev-User: alex.tech@example.com' $A/me)" 401
check "?as= ignored too" "$(code "$A/me?as=alex.tech@example.com")" 401
check "X-View-As does not grant access" "$(code -H 'X-View-As: alex.tech@example.com' $A/me) $(code -H "$H" -H 'X-View-As: alex.tech@example.com' -d '{"body":"x"}' $A/customers/1/notes)" "401 401"

echo "== fake Access JWT / MCP"
FAKE='eyJhbGciOiJub25lIn0.eyJlbWFpbCI6Im9mZmljZUBleGFtcGxlLmNvbSJ9.x'
MC='{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_customers","arguments":{"q":"a"}}}'
check "mcp with no credentials 401" "$(code -H "$H" -H "$ACC" -d "$MC" $B/mcp)" 401
check "mcp with fake Cf-Access-Jwt-Assertion rejected" "$(code -H "$H" -H "$ACC" -H "Cf-Access-Jwt-Assertion: $FAKE" -d "$MC" $B/mcp)" 401
check "mcp with fake X-Gate-Email rejected" "$(code -H "$H" -H "$ACC" -H 'X-Gate-Email: office@example.com' -d "$MC" $B/mcp)" 401
check "mcp with bad cpk_ key rejected" "$(code -H "$H" -H "$ACC" -H 'Authorization: Bearer cpk_nope' -d "$MC" $B/mcp)" 401
check "fake JWT on REST doesn't grant writes" "$(code -H "$H" -H "Cf-Access-Jwt-Assertion: $FAKE" -d '{"customer_id":1,"summary":"x"}' $A/jobs)" 401
check "fake JWT on REST doesn't open admin" "$(code -H "Cf-Access-Jwt-Assertion: $FAKE" $A/agents)" 401

echo "== sign in (office break-glass password, no username)"
check "wrong password 401 and error.message" "$(curl -s -H "$H" -d '{"password":"nope"}' $A/auth/login | j 'str(d["error"]["status"])+"|"+d["error"]["message"][:5]')" "401|Wrong"
LOGIN=$(curl -s -D- -c $JAR -H "$H" -d "{\"password\":\"$PW\"}" $A/auth/login)
check "right password 200" "$(echo "$LOGIN" | head -1 | tr -d '\r' | awk '{print $2}')" 200
check "body is ok:true" "$(echo "$LOGIN" | tr -d '\r' | awk 'BEGIN{p=0} /^$/{p=1;next} p' | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d.get("ok") is True)')" True
COOKIE=$(echo "$LOGIN" | tr -d '\r' | grep -i '^set-cookie:')
check "cookie is HttpOnly" "$(echo "$COOKIE" | grep -ci httponly)" 1
check "cookie is Path=/" "$(echo "$COOKIE" | grep -ci 'path=/')" 1
check "cookie is Secure over https (local http omits it so curl/dev work)" "$(cd "$(dirname "$0")/.." && node --input-type=module -e "import {sessionCookie} from './functions/lib/auth.js'; const a=sessionCookie('v', new URL('https://x.example/'), 60), b=sessionCookie('v', new URL('http://127.0.0.1/'), 60); console.log(/; Secure/.test(a), /Secure/.test(b), /HttpOnly/.test(a), /SameSite=Lax/.test(a), /Path=\//.test(a))")" "true false true true true"
check "cookie is SameSite=Lax" "$(echo "$COOKIE" | grep -ci 'samesite=lax')" 1
check "cookie has a max-age" "$(echo "$COOKIE" | grep -ci 'max-age=')" 1
check "cookie doesn't contain the password" "$(echo "$COOKIE" | grep -c "$PW")" 0
check "cookie name is cpfsm_session" "$(echo "$COOKIE" | grep -ci 'cpfsm_session=')" 1
CV=$(echo "$COOKIE" | sed 's/^[Ss]et-[Cc]ookie: //; s/;.*//')
S="Cookie: $CV"
check "signed in: /me is a real user, not read-only" "$(curl -s -H "$S" $A/me | j 'd["auth"]+"|"+str(d["read_only"])+"|"+d["role"]')" "session|False|admin"
check "signed in: write works" "$(code -H "$H" -H "$S" -d '{"body":"Signed-in note","type":"customer"}' $A/customers/1/notes)" 200
check "signed in: agents list allowed" "$(code -H "$S" $A/agents)" 200
check "signed in: money allowed" "$(code -H "$S" $A/money/summary)" 200
check "signed in: users allowed" "$(code -H "$S" $A/users)" 200
check "tampered cookie rejected (401, not a fallback user)" "$(code -H "Cookie: ${CV%?}X" $A/me)" 401
check "garbage cookie = 401" "$(code -H 'Cookie: cpfsm_session=abc.def' $A/me)" 401
check "audit records the signed-in actor" "$(curl -s -H "$S" "$A/audit?limit=20" | j '[a for a in d["rows"] if a["action"]=="note.add" or a["action"]=="customer.note"][0]["actor_name"]')" "office@example.com"
check "audit has the sign-in event" "$(curl -s -H "$S" "$A/audit?limit=50" | j 'any(a["action"]=="auth.login" for a in d["rows"])')" True
check "anonymous attempt is not in audit as a user write" "$(curl -s -H "$S" "$A/audit?limit=100" | j 'not any(a["action"]=="job.create" and a["actor_name"]=="" for a in d["rows"])')" True
check "logout clears the cookie" "$(curl -s -D- -X POST -H "$S" $A/auth/logout | tr -d '\r' | grep -i '^set-cookie' | grep -ci 'max-age=0')" 1

echo "== headers"
check "API 401 responses are no-store" "$(curl -s -D- -o /dev/null $A/jobs | tr -d '\r' | grep -i '^cache-control' | tr 'A-Z' 'a-z')" "cache-control: no-store"
check "versioned static asset is long-cache" "$(curl -s -D- -o /dev/null "$B/app.js?v=9" | tr -d '\r' | grep -i '^cache-control' | grep -c 'max-age=31536000')" 1
check "index.html is no-store" "$(curl -s -D- -o /dev/null "$B/" | tr -d '\r' | grep -i '^cache-control' | grep -ci 'no-store')" 1
check "signin page is public" "$(code -o /dev/null $B/signin)" 200
# robots.txt is public so crawlers can see Disallow: /, but the FSM stays noindex.
check "robots.txt is public" "$(code -o /dev/null $B/robots.txt)" 200
check "robots.txt disallows all" "$(curl -s $B/robots.txt | tr -d '\r' | awk '/^Disallow:/{print; exit}')" "Disallow: /"
check "robots.txt still sends noindex" "$(curl -sI $B/robots.txt | awk 'tolower($1)=="x-robots-tag:"{print tolower($0)}' | tr -d '\r')" "x-robots-tag: noindex, nofollow"
check "signin page does not mention the backup password" "$(curl -s $B/signin | grep -ciE 'leave the username|APP_PASSWORD|backup password' || true)" "0"
check "nosniff present on API 401" "$(curl -s -D- -o /dev/null $A/jobs | grep -ci 'x-content-type-options: nosniff')" 1
check "nosniff present on the shell" "$(curl -s -D- -o /dev/null $B/ | grep -ci 'x-content-type-options: nosniff')" 1

echo "== rate limit (failed sign-ins)"
R=""; for i in 1 2 3 4 5 6 7 8 9 10; do R="$R$(code -H "$H" -d '{"password":"bad'$i'"}' $A/auth/login) "; done
check "wrong passwords hit 429 within 8 tries (one failure already counted)" "$(echo "$R" | awk '{n=0; for(i=1;i<=NF;i++){ if($i==429){print i; exit} }}' | awk '{print ($1>=7 && $1<=9) ? "ok" : "bad:"$1}')" ok
check "correct password is blocked while limited" "$(code -H "$H" -d "{\"password\":\"$PW\"}" $A/auth/login)" 429
echo "---- final: $pass passed, $fail failed"
[ "$fail" = 0 ]
