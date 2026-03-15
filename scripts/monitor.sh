#!/bin/bash
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# 確認兩條鏈都在線
for PORT in 8545 8546; do
  curl -sf -X POST "http://127.0.0.1:$PORT" \
    -H "Content-Type: application/json" \
    -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' > /dev/null \
    || { echo "ERROR: Chain on port $PORT not running. Run start-chains.sh first."; exit 1; }
done

exec node "$PROJECT_ROOT/scripts/monitor.js"
