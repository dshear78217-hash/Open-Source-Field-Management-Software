#!/usr/bin/env bash
# Server-side geocode (mock Census/Nominatim), cache, radius, and location pin.
set -u
B=${BASE:-http://127.0.0.1:8799}
A="$B/api/v1"
j() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$1"; }
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: got '$2' want '$3'"; fail=$((fail+1)); fi; }
H='content-type: application/json'
post() { curl -s -H "$H" "${@:2}" -d "$1"; }

G=$(post '{"address":"10 FOUND Test Way","city":"Tucson","zip":"85701"}' $A/geocode)
check "POST /geocode finds a known address" "$(echo "$G" | j 'str(d.get("found")).lower()+"|"+str(round(float(d["lat"]),4))+"|"+str(round(float(d["lng"]),4))')" "true|32.2217|-110.9747"

G2=$(post '{"address":"10 FOUND Test Way","city":"Tucson","zip":"85701"}' $A/geocode)
check "second lookup still hits (cache or mock)" "$(echo "$G2" | j 'str(d.get("found")).lower()')" "true"

M=$(post '{"address":"999 Nowhere Lane","city":"Tucson"}' $A/geocode)
check "miss returns found false" "$(echo "$M" | j 'str(d.get("found")).lower()')" "false"
check "miss has a clear warning" "$(echo "$M" | j '"Nothing was found" in (d.get("warning") or "")')" "True"

C=$(post '{"name":"Geofence Radius Co","address":"11 FOUND Radius Way","city":"Tucson","zip":"85701","geofence_radius_m":200}' $A/customers)
CID=$(echo "$C" | j 'd.get("id") or ""')
if [ -z "$CID" ]; then echo "FAIL could not create customer: $C"; echo "FAIL $fail  PASS $pass"; exit 1; fi
check "create customer with radius auto-geocodes" "$(echo "$C" | j 'round(float((d.get("locations") or [{}])[0].get("lat") or 0),3) if d.get("locations") else "no-loc"')" "32.222"
# profile if locations not on create payload
if echo "$C" | python3 -c 'import sys,json;d=json.load(sys.stdin);sys.exit(0 if d.get("locations") else 1)'; then
  :
else
  PROF=$(curl -s $A/customers/$CID/profile)
  check "profile has geocoded location" "$(echo "$PROF" | j 'round(float(d["locations"][0]["lat"]),3)')" "32.222"
  check "saved geofence radius is 200" "$(echo "$PROF" | j 'd["locations"][0].get("geofence_radius_m")')" "200"
fi
# if locations were on create:
if echo "$C" | python3 -c 'import sys,json;d=json.load(sys.stdin);sys.exit(0 if d.get("locations") else 1)'; then
  check "saved geofence radius is 200" "$(echo "$C" | j 'd["locations"][0].get("geofence_radius_m")')" "200"
  LID=$(echo "$C" | j 'd["locations"][0]["id"]')
else
  LID=$(curl -s $A/customers/$CID/profile | j 'd["locations"][0]["id"]')
fi

RG=$(post '{}' $A/locations/$LID/geocode)
check "POST /locations/id/geocode found" "$(echo "$RG" | j 'str(d.get("found")).lower()')" "true"

# radius via regeocode
RG2=$(post '{"geofence_radius_m":180}' $A/locations/$LID/geocode)
check "regeocode can set radius" "$(echo "$RG2" | j 'd.get("geofence_radius_m")')" "180"

echo "PASS $pass  FAIL $fail"
[ "$fail" = 0 ]
