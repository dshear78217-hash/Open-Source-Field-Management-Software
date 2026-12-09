#!/usr/bin/env bash
# Rebuild the LOCAL D1 database with demo data (never touches Cloudflare).
set -e
cd "$(dirname "$0")/.."
rm -rf .wrangler/state/v3/d1
npx wrangler d1 migrations apply DB --local >/dev/null
npx wrangler d1 execute DB --local --file seed/demo.sql >/dev/null
echo "Local D1 reset with demo data."
