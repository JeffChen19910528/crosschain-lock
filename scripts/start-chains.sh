#!/bin/bash
set -eo pipefail
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$PROJECT_ROOT/scripts/lib/env.sh"
LOG_DIR="$PROJECT_ROOT/logs"
mkdir -p "$LOG_DIR"
cd "$PROJECT_ROOT"
HARDHAT="node_modules/hardhat/internal/cli/cli.js"

echo "=========================================="
echo " Cross-Chain Lab - Starting Test Chains"
echo "=========================================="

# ---- 停止本專案先前啟動的服務 ----
for NAME in oracle chainA chainB; do stop_service "$LOG_DIR/$NAME.pid"; done
sleep 1

for PORT in $CHAIN_A_PORT $CHAIN_B_PORT; do
  if port_in_use "$PORT"; then
    echo "ERROR: port $PORT is already in use by another program."
    echo "       Stop it yourself, or pick other ports, e.g.:"
    echo "       CHAIN_A_PORT=18545 CHAIN_B_PORT=18546 bash scripts/start-chains.sh"
    exit 1
  fi
done

echo "[1/4] Compiling contracts..."
node "$HARDHAT" compile

start_chain() {
  local name="$1" port="$2" chain_id="$3"
  CHAIN_ID="$chain_id" node "$HARDHAT" node --hostname 127.0.0.1 --port "$port" > "$LOG_DIR/$name.log" 2>&1 &
  local pid=$!
  echo "$pid" > "$LOG_DIR/$name.pid"
  echo -n "      $name (port $port, chainId $chain_id, PID $pid)"
  for _ in $(seq 1 30); do
    kill -0 "$pid" 2>/dev/null || break
    if rpc_alive "http://127.0.0.1:$port"; then echo " ready!"; return 0; fi
    sleep 1
    echo -n "."
  done
  echo " FAILED — check $LOG_DIR/$name.log"
  exit 1
}

echo "[2/4] Starting chains..."
start_chain chainA "$CHAIN_A_PORT" "$CHAIN_A_ID"
start_chain chainB "$CHAIN_B_PORT" "$CHAIN_B_ID"

echo "[3/4] Deploying contracts..."
node scripts/deploy.js | tee "$LOG_DIR/deploy.log"

echo "[4/4] Starting Oracle relay..."
node oracle/oracle.js > "$LOG_DIR/oracle.log" 2>&1 &
echo "$!" > "$LOG_DIR/oracle.pid"
echo "      Oracle PID: $(cat "$LOG_DIR/oracle.pid")  (log: $LOG_DIR/oracle.log)"

echo ""
echo "=========================================="
echo " All services started."
echo " Chain A : $CHAIN_A_URL_LOCAL"
echo " Chain B : $CHAIN_B_URL_LOCAL"
echo " UI      : bash scripts/start-ui.sh"
echo " Stress  : bash scripts/auto-stress-test.sh [duration] [concurrency] [amount]"
echo " Stop    : bash scripts/stop.sh"
echo "=========================================="
