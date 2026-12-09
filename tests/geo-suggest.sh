#!/usr/bin/env bash
# Address suggest proxy against a local Photon mock (no public internet).
set -u
B=${BASE:-http://127.0.0.1:8799}
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }

# Unauthenticated should not be an open proxy when DEV_AUTH is off; with DEV_AUTH=1
# (this suite) the request is allowed.
S=$(curl -s "$B/api/geo/suggest?q=1200%20E%20Speedway")
check "Speedway returns Tucson" "$(echo "$S" | python3 -c 'import sys,json;d=json.load(sys.stdin);s=d.get("suggestions") or [];print("1" if s and "Tucson" in (s[0].get("city") or "") and "Speedway" in (s[0].get("street") or "") and (s[0].get("state")=="AZ") else "0")')" "1"
check "Speedway keeps the typed house number" "$(echo "$S" | python3 -c 'import sys,json;d=json.load(sys.stdin);s=(d.get("suggestions") or [{}])[0];print("1" if str(s.get("street","")).startswith("1200 ") else "0")')" "1"

V=$(curl -s "$B/api/geo/suggest?q=Van%20Buren")
check "Van Buren returns Tucson" "$(echo "$V" | python3 -c 'import sys,json;d=json.load(sys.stdin);s=d.get("suggestions") or [];print("1" if s and s[0].get("city")=="Tucson" and "Van Buren" in (s[0].get("street") or "") else "0")')" "1"

E=$(curl -s "$B/api/geo/suggest?q=ab")
check "short query is empty" "$(echo "$E" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(len(d.get("suggestions") or []))')" "0"

M=$(curl -s "$B/api/geo/suggest?q=zzzz-no-such-street-xyz")
check "unknown address is an empty list, not an error status" "$(echo "$M" | python3 -c 'import sys,json;d=json.load(sys.stdin);print("1" if d.get("suggestions")==[] else "0")')" "1"

echo "PASS $pass  FAIL $fail"
[ "$fail" = 0 ]
