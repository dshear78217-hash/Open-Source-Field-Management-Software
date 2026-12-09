#!/usr/bin/env bash
# Adds clearly fake notes, a second visit and invoice notes to the demo data so UI screenshots show every note type. Local DB only.
B=${BASE:-http://127.0.0.1:8811}; A="$B/api/v1"; H='content-type: application/json'
p() { curl -s -H "$H" -d "$2" "$A$1" >/dev/null; }
p /jobs/1/notes '{"type":"initial_call","body":"DEMO: Customer says the heat pump runs but the house will not cool below 80. Started yesterday afternoon."}'
p /jobs/1/notes '{"type":"job","body":"DEMO: Found dirty condenser coil and low charge. Cleaned coil, added 1 lb of refrigerant, recheck in a week."}'
p /jobs/1/notes '{"type":"call","body":"DEMO: Left voicemail to confirm Thursday visit. Customer called back, Thursday morning works."}'
p /jobs/1/notes '{"type":"job","body":"DEMO: Parts needed for second visit: contactor and 2 filters. Tech will bring both on the next visit and test the capacitor again while on site."}'
p /jobs/1/notes '{"type":"customer","body":"DEMO: Call ahead 30 minutes. Dog in the back yard, use the side gate."}'
p /jobs/1/notes '{"type":"customer","body":"DEMO: Prefers text messages. Pays by check."}'
p /documents/1/notes '{"body":"DEMO: Customer asked to split payment: half now, half after the second visit."}'
p /documents/1/notes '{"body":"DEMO: Includes 1-year labor warranty on the coil cleaning."}'
p /documents/11/notes '{"body":"DEMO: Second invoice covers the contactor replacement only."}'
p /jobs/1/visits '{"date":"2026-12-04","start":"09:00","duration_min":90,"tech_ids":[2]}'
p /jobs/19/notes '{"type":"job","body":"DEMO: Capacitor swapped, unit running normally after replacement."}'
echo seeded
