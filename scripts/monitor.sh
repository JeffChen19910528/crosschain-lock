#!/bin/bash
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$PROJECT_ROOT/scripts/lib/env.sh"

# 確認兩條鏈都在線
for PORT in $CHAIN_A_PORT $CHAIN_B_PORT; do
  rpc_alive "http://127.0.0.1:$PORT" \
    || { echo "ERROR: Chain on port $PORT not running. Run start-chains.sh first."; exit 1; }
done

exec node "$PROJECT_ROOT/scripts/monitor.js"
