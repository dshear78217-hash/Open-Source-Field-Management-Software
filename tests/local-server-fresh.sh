#!/usr/bin/env bash
# Fresh isolated local DB + dev server (DEV_AUTH=1) on PORT (default 8811), separate from run-all.sh so it never fights other servers.
# Usage: PORT=8811 bash tests/local-server-fresh.sh ; then run tests ; then: pkill -f "pages dev public --port $PORT"
cd "$(dirname "$0")/.."
PORT=${PORT:-8811}; STATE=${STATE:-/tmp/fsm-wex-state-$PORT}
W=${WRANGLER:-./node_modules/wrangler/bin/wrangler.js}
export WRANGLER_SEND_METRICS=false
# Geocode mock (Nominatim stand-in) so import tests can pin addresses.
pgrep -f "tests/geo-mock.mjs" >/dev/null || node tests/geo-mock.mjs >/tmp/fsm-geo-mock.log 2>&1 &
pgrep -f "tests/geo-suggest-mock.mjs" >/dev/null || node tests/geo-suggest-mock.mjs >/tmp/fsm-geo-suggest-mock.log 2>&1 &
pkill -f "pages dev public --port $PORT" 2>/dev/null; sleep 1
rm -rf "$STATE"
node $W d1 migrations apply DB --local --persist-to "$STATE" >/dev/null || exit 1
node $W d1 execute DB --local --persist-to "$STATE" --file seed/demo.sql >/dev/null || exit 1
(node $W pages dev public --port $PORT --ip 127.0.0.1 --persist-to "$STATE" --binding GEOCODER_URL=${GEOCODER_URL:-http://127.0.0.1:8793/geo} --binding GEO_SUGGEST_URL=${GEO_SUGGEST_URL:-http://127.0.0.1:8794/api} --binding DEV_AUTH=1 "$@" > /tmp/fsm-dev-$PORT.log 2>&1 &)
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:$PORT/api/v1/openapi.json && break; sleep 1; done
echo "local server on :$PORT (state $STATE)"
