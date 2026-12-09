#!/usr/bin/env bash
# Per-user employee accounts + POST /api/login (website Employee Login contract).
set -u
B=${BASE:-http://127.0.0.1:8801}; A="$B/api/v1"; PW=${APP_PASSWORD:-office-test-pw}
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
echo "== employee accounts and /api/login"

# Office break-glass to administer users
OFF=$(curl -s -D- -H "$H" -d "{\"password\":\"$PW\"}" $A/auth/login)
S="Cookie: $(echo "$OFF" | tr -d '\r' | grep -i '^set-cookie:' | sed 's/^[Ss]et-[Cc]ookie: //; s/;.*//')"
check "office can add an employee with username+password" "$(curl -s -H "$H" -H "$S" -d '{"name":"Dana Tech","email":"dana.tech@example.com","username":"dana","password":"DanaPass9","role":"tech","on_schedule":true}' $A/users | j 'd["username"]+"|"+str(int(d["has_password"]))+"|"+d["role"]+"|"+str("password" in d or "password_hash" in d)')" "dana|1|tech|False"
check "password hash is never listed" "$(curl -s -H "$S" $A/users | j 'any("password_hash" in u or "password" in u for u in d)')" False
check "duplicate username refused" "$(code -H "$H" -H "$S" -d '{"name":"X","email":"x-dana@example.com","username":"Dana","password":"Another9","role":"tech"}' $A/users)" 409
ADM=$(curl -s -H "$H" -H "$S" -d '{"name":"Pat Office","email":"pat.office@example.com","username":"pat","password":"PatPass9x","role":"admin"}' $A/users)
PID=$(echo "$ADM" | j 'd["id"]')
check "admin employee created" "$(echo "$ADM" | j 'd["username"]+"|"+d["role"]')" "pat|admin"

# Website contract: POST /api/login
L=$(curl -s -D- -H "$H" -d '{"username":"dana","password":"DanaPass9"}' $B/api/login)
check "POST /api/login 200" "$(echo "$L" | head -1 | tr -d '\r' | awk '{print $2}')" 200
check "POST /api/login body ok:true" "$(echo "$L" | tr -d '\r' | awk 'BEGIN{p=0} /^$/{p=1;next} p' | python3 -c 'import sys,json;d=json.load(sys.stdin);print(bool(d.get("ok")) and d.get("role")=="tech")')" True
LC=$(echo "$L" | tr -d '\r' | grep -i '^set-cookie:')
check "login cookie Path=/ HttpOnly SameSite=Lax name" "$(echo "$LC" | python3 -c 'import sys,re;s=sys.stdin.read().lower();print("ok" if "cpfsm_session=" in s and "httponly" in s and "samesite=lax" in s and "path=/" in s else s.strip()[:200])')" ok
DS="Cookie: $(echo "$LC" | sed 's/^[Ss]et-[Cc]ookie: //; s/;.*//')"
check "tech session /me is dana, role tech" "$(curl -s -H "$DS" $A/me | j 'd["email"]+"|"+d["role"]+"|"+d["auth"]')" "dana.tech@example.com|tech|session"
check "tech cannot list users or Money" "$(code -H "$DS" $A/users) $(code -H "$DS" $A/money/summary)" "403 403"

check "wrong password 401 error.message" "$(curl -s -H "$H" -d '{"username":"dana","password":"nope-nope"}' $B/api/login | j 'str(d["error"]["status"])+"|"+str("ssword" in d["error"]["message"].lower() or "username" in d["error"]["message"].lower())')" "401|True"
check "unknown user 401, same shape (no enumeration)" "$(curl -s -H "$H" -d '{"username":"nobody-here","password":"DanaPass9"}' $B/api/login | j 'd["error"]["status"]')" 401

# Alias /api/v1/auth/login with username
L2=$(curl -s -H "$H" -d '{"username":"pat","password":"PatPass9x"}' $A/auth/login)
check "v1 auth/login username works" "$(echo "$L2" | j 'str(d["ok"])+"|"+d["role"]')" "True|admin"
# reset password
check "admin can reset a password" "$(curl -s -X PATCH -H "$H" -H "$S" -d '{"password":"DanaNew99"}' $A/users/$(curl -s -H "$S" $A/users | j '[u["id"] for u in d if u["username"]=="dana"][0]') | j 'str(int(d["has_password"]))')" 1
check "old password fails after reset" "$(code -H "$H" -d '{"username":"dana","password":"DanaPass9"}' $B/api/login)" 401
check "new password works" "$(curl -s -H "$H" -d '{"username":"dana","password":"DanaNew99"}' $B/api/login | j 'd["ok"]')" True

# deactivate
DID=$(curl -s -H "$S" $A/users | j '[u["id"] for u in d if u["username"]=="dana"][0]')
curl -s -X PATCH -H "$H" -H "$S" -d '{"active":false}' $A/users/$DID >/dev/null
check "deactivated employee cannot sign in" "$(code -H "$H" -d '{"username":"dana","password":"DanaNew99"}' $B/api/login)" 401

# prefix: cookie Path rewritten to /customfsm
PL=$(curl -s -D- -H "$H" -d '{"username":"pat","password":"PatPass9x"}' $B/customfsm/api/login)
check "POST /customfsm/api/login 200" "$(echo "$PL" | head -1 | tr -d '\r' | awk '{print $2}')" 200
check "cookie Path rewritten to /customfsm" "$(echo "$PL" | tr -d '\r' | grep -i '^set-cookie:' | grep -ci 'path=/customfsm')" 1
check "shell under /customfsm/signin is public" "$(code $B/customfsm/signin)" 200

echo "---- final: $pass passed, $fail failed"
[ "$fail" = 0 ]
