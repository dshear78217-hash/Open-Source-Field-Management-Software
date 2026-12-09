#!/usr/bin/env bash
# Runs the new tests on a fresh isolated local server: invoice math, invoicing end to end, full WEX import. Fake data only.
cd "$(dirname "$0")/.."
export PORT=${PORT:-8811}
node tests/invoice-math.test.mjs || exit 1
node tests/duration-parse.test.mjs || exit 1
node tests/markup-dedupe.test.mjs || exit 1
node tests/mailto.test.mjs || exit 1
bash tests/local-server-fresh.sh || exit 1
BASE=http://127.0.0.1:$PORT python3 tests/invoicing.py; a=$?
BASE=http://127.0.0.1:$PORT python3 tests/import-wex-full.py; b=$?
BASE=http://127.0.0.1:$PORT python3 tests/catalog-costs.py; c=$?
BASE=http://127.0.0.1:$PORT python3 tests/round3.py; d=$?
BASE=http://127.0.0.1:$PORT python3 tests/duration.py; e=$?
BASE=http://127.0.0.1:$PORT python3 tests/visits.py; f=$?
BASE=http://127.0.0.1:$PORT python3 tests/schedule-place.py; g=$?
BASE=http://127.0.0.1:$PORT python3 tests/visit-types.py; h=$?
BASE=http://127.0.0.1:$PORT python3 tests/schedule-tech-order.py; i=$?
BASE=http://127.0.0.1:$PORT STATE=${STATE:-/tmp/fsm-wex-state-$PORT} python3 tests/on-call.py; k=$?
BASE=http://127.0.0.1:$PORT python3 tests/glance-unbilled.py; m=$?
BASE=http://127.0.0.1:$PORT python3 tests/return-to-queue.py; n=$?
BASE=http://127.0.0.1:$PORT STATE=${STATE:-/tmp/fsm-wex-state-$PORT} python3 tests/v40-invoice-email.py; o=$?
PORT=${PUBLIC_AUTH_PORT:-8870} bash tests/v40-1-public-auth.sh; p=$?
pkill -f "pages dev public --port $PORT"
[ $a = 0 ] && [ $b = 0 ] && [ $c = 0 ] && [ $d = 0 ] && [ $e = 0 ] && [ $f = 0 ] && [ $g = 0 ] && [ $h = 0 ] && [ $i = 0 ] && [ $k = 0 ] && [ $m = 0 ] && [ $n = 0 ] && [ $o = 0 ] && [ $p = 0 ]
