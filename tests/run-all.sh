#!/usr/bin/env bash
# Fresh local DB + dev server + all tests: smoke, brief, profile, stages, staff, round5 (dev-auth server on :8799), QuickBooks mock sync, then the auth, employee-login and lockdown tests
# on a server with NO DEV_AUTH (:8801). Leaves nothing running except the mocks' cleanup below.
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
GEO="--binding GEOCODER_URL=http://127.0.0.1:8793/geo --binding GEO_SUGGEST_URL=http://127.0.0.1:8794/api"
pkill -f "wrangler pages dev --port 87"; pkill -f "wrangler pages dev --port 88" 2>/dev/null; pkill -f hook-receiver.mjs 2>/dev/null; pkill -f qbo-mock.mjs 2>/dev/null; pkill -f geo-mock.mjs; pkill -f geo-suggest-mock.mjs 2>/dev/null; sleep 1
bash tests/reset-local.sh
node tests/hook-receiver.mjs & node tests/qbo-mock.mjs & node tests/geo-mock.mjs & node tests/geo-suggest-mock.mjs &
start() { local port=$1; shift; (npx wrangler pages dev --port $port --ip 127.0.0.1 $GEO "$@" > /tmp/fsm-dev-$port.log 2>&1 &)
  for i in $(seq 1 40); do curl -s -o /dev/null http://127.0.0.1:$port/api/v1/openapi.json && break; sleep 1; done; }
# SESSION_SECRET is present when login returns 401 (wrong password) rather than 503 (not configured).
wait_login_ready() { local port=$1 c; for i in $(seq 1 30); do
  c=$(curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d '{"password":"not-the-password"}' http://127.0.0.1:$port/api/login)
  [ "$c" = "401" ] && return 0; sleep 1; done; echo "login on :$port never left 503 (got $c)"; return 1; }
start 8799 --binding REVEAL_WEBHOOK_SECRET=demo-secret --binding DEV_AUTH=1
bash tests/smoke.sh || exit 1
bash tests/brief.sh || exit 1
bash tests/profile.sh || exit 1
bash tests/notes-hub.sh || exit 1
bash tests/stages.sh || exit 1
bash tests/staff.sh || exit 1
bash tests/round5.sh || exit 1
bash tests/geocode.sh || exit 1
node tests/geo-suggest.test.mjs || exit 1
bash tests/geo-suggest.sh || exit 1
BASE=http://127.0.0.1:8799 bash tests/v402-docs.sh || exit 1
BASE=http://127.0.0.1:8799 bash tests/v403-plans.sh || exit 1
BASE=http://127.0.0.1:8799 bash tests/v404-backup.sh || exit 1
BASE=http://127.0.0.1:8799 bash tests/v405-invoices.sh || exit 1
# QBO phase: same DB, QBO_* bindings pointing at the local mock (no real Intuit calls)
pkill -f "wrangler pages dev --port 8799"; sleep 2
start 8799 --binding DEV_AUTH=1 --binding QBO_CLIENT_ID=demo-id --binding QBO_CLIENT_SECRET=demo-secret --binding QBO_API_BASE=http://127.0.0.1:8792 --binding QBO_TOKEN_URL=http://127.0.0.1:8792/token --binding QBO_REDIRECT_URI=http://127.0.0.1:8799/api/qb/callback
bash tests/qbo.sh || exit 1
# v40.2 public proposal signing, against a no-DEV_AUTH server (:8802) sharing the DB with the DEV_AUTH one (:8799)
start 8802
BASE=http://127.0.0.1:8802 DEV=http://127.0.0.1:8799 bash tests/v402-public-sign.sh || exit 1
pkill -f "wrangler pages dev --port 8802"; sleep 1
# Auth phase: production-like (DEV_AUTH off from wrangler.toml), sign-in configured
pkill -f "wrangler pages dev --port 8799"; sleep 2
SEC="--binding APP_PASSWORD=office-test-pw --binding SESSION_SECRET=test-session-secret-0123456789"
start 8801 --binding DEMO_OPEN=0 $SEC
wait_login_ready 8801 || exit 1
BASE=http://127.0.0.1:8801 MODE=closed bash tests/auth.sh || exit 1
npx wrangler d1 execute DB --local --command "DELETE FROM rate_limits" >/dev/null
BASE=http://127.0.0.1:8801 bash tests/employees.sh || exit 1
BASE=http://127.0.0.1:8801 bash tests/lockdown.sh || exit 1
# DEMO_OPEN=1 must stay locked (the flag is ignored for access control)
pkill -f "wrangler pages dev --port 8801"; sleep 2
npx wrangler d1 execute DB --local --command "DELETE FROM rate_limits" >/dev/null
start 8801 --binding DEMO_OPEN=1 $SEC
wait_login_ready 8801 || exit 1
BASE=http://127.0.0.1:8801 MODE=open bash tests/auth.sh || exit 1
# Not-configured phase: no APP_PASSWORD / SESSION_SECRET
pkill -f "wrangler pages dev --port 8801"; sleep 2
npx wrangler d1 execute DB --local --command "DELETE FROM rate_limits" >/dev/null
start 8801 --binding DEMO_OPEN=0
BASE=http://127.0.0.1:8801 bash tests/auth-off.sh || exit 1
pkill -f "wrangler pages dev --port 87"; pkill -f "wrangler pages dev --port 88"; pkill -f hook-receiver.mjs; pkill -f qbo-mock.mjs; pkill -f geo-mock.mjs; pkill -f geo-suggest-mock.mjs
