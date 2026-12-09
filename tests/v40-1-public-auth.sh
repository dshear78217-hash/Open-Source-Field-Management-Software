#!/usr/bin/env bash
# Isolated local server with DEV_AUTH=0 (prod auth) for public invoice tests.
# Usage: PORT=8870 bash tests/v40-1-public-auth.sh
# Kills only the pages dev process on $PORT.
set -e
cd "$(dirname "$0")/.."
PORT=${PORT:-8870}
STATE=${PUBLIC_AUTH_STATE:-/tmp/fsm-v40-1-auth-$PORT}
W=${WRANGLER:-./node_modules/wrangler/bin/wrangler.js}
export WRANGLER_SEND_METRICS=false
# Do not touch other agents' servers.
pkill -f "pages dev public --port $PORT" 2>/dev/null || true
sleep 1
rm -rf "$STATE"
node $W d1 migrations apply DB --local --persist-to "$STATE" >/dev/null
node $W d1 execute DB --local --persist-to "$STATE" --file seed/demo.sql >/dev/null
(node $W pages dev public --port $PORT --ip 127.0.0.1 --persist-to "$STATE" \
  --binding GEOCODER_URL=${GEOCODER_URL:-http://127.0.0.1:8793/geo} \
  --binding DEV_AUTH=0 \
  > /tmp/fsm-dev-$PORT.log 2>&1 &)
ok=0
for i in $(seq 1 90); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT/ || true)
  if [ "$code" = "200" ]; then ok=1; break; fi
  sleep 1
done
if [ "$ok" != 1 ]; then
  echo "DEV_AUTH=0 server failed to start on :$PORT"
  tail -40 /tmp/fsm-dev-$PORT.log
  pkill -f "pages dev public --port $PORT" 2>/dev/null || true
  exit 1
fi
echo "DEV_AUTH=0 local server on :$PORT (state $STATE)"
set +e
BASE=http://127.0.0.1:$PORT STATE=$STATE WRANGLER=$W python3 tests/v40-1-public-auth.py
rc=$?
pkill -f "pages dev public --port $PORT" 2>/dev/null || true
exit $rc
