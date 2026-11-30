#!/usr/bin/env bash
set -euo pipefail

node --import tsx packages/runner/src/control-server.ts &
node_pid=$!

cleanup() {
  kill "$node_pid" "${nginx_pid:-}" 2>/dev/null || true
}
trap cleanup TERM INT EXIT

nginx -t
nginx -c /app/nginx.conf -g 'daemon off;' &
nginx_pid=$!

wait -n "$node_pid" "$nginx_pid"
