#!/usr/bin/env bash
# Staff nickname on the schedule API (the shop-specific staff seed was removed from the unbranded copy).
set -u
B=${BASE:-http://127.0.0.1:8799}; A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

echo "== staff and nicknames"
USERS=$(curl -s $A/users)
check "no password or hash leaked on /users" "$(echo "$USERS" | j 'any("password_hash" in u or "password" in u for u in d)')" False

N=$(curl -s -H "$H" -d '{"name":"Casey Example","email":"casey.nick@example.com","username":"casey.nick","password":"CaseyPass9","role":"tech","nickname":"Nick","on_schedule":true}' $A/users)
NID=$(echo "$N" | j 'd["id"]')
check "create user keeps nickname, never returns a hash" "$(echo "$N" | j 'd["nickname"]+"|"+str(int(d["has_password"]))+"|"+str("password_hash" in d or "password" in d)')" "Nick|1|False"
check "/techs includes nickname for the schedule" "$(curl -s $A/techs | j 'next(t["nickname"] for t in d if t["id"]=='$NID')')" "Nick"
LONG=$(python3 -c 'print("n"*41)')
check "nickname too long is refused" "$(code -H "$H" -d "{\"name\":\"X\",\"email\":\"long.nick@example.com\",\"username\":\"long.nick\",\"password\":\"LongPass9\",\"role\":\"tech\",\"nickname\":\"$LONG\"}" $A/users)" 400
curl -s -X PATCH -H "$H" -d '{"active":false}' $A/users/$NID >/dev/null

check "no live typo user named sheat" "$(echo "$USERS" | j 'any("sheat" in ((u.get("name") or "")+" "+(u.get("username") or "")).lower() and u.get("active") for u in d)')" False

echo "staff: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
