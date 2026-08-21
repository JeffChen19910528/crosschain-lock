#!/bin/bash
# status.sh — 一鍵查看所有服務狀態
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$PROJECT_ROOT/scripts/lib/env.sh"
LOG_DIR="$PROJECT_ROOT/logs"

# 顏色
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m'

ok()   { echo -e "  ${GREEN}[UP]${NC}   $1"; }
fail() { echo -e "  ${RED}[DOWN]${NC} $1"; }
warn() { echo -e "  ${YELLOW}[WARN]${NC} $1"; }

# JSON 解析一律交給 node（專案本身的硬性依賴），避免額外要求安裝 jq/python3
json_field() {
  node -e "try { const d = JSON.parse(require('fs').readFileSync(0, 'utf8')); const v = $1; if (v !== undefined) console.log(v); } catch (_) {}"
}

check_chain() {
  local label="$1" port="$2" pidfile="$3"
  echo ""
  echo "$label (port $port)"
  local resp
  if resp=$(curl -sf -X POST "http://127.0.0.1:$port" \
       -H "Content-Type: application/json" \
       -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' 2>/dev/null); then
    local block=$(echo "$resp" | json_field "parseInt(d.result, 16)")
    ok "RPC reachable — blockNumber: $block"
    if [ -f "$pidfile" ]; then
      local pid=$(cat "$pidfile")
      kill -0 "$pid" 2>/dev/null && ok "Process running (PID $pid)" || warn "PID file exists but process $pid not found"
    fi
  else
    fail "RPC not reachable at http://127.0.0.1:$port"
  fi
}

echo "=========================================="
echo " Cross-Chain Lab — Service Status"
echo "=========================================="

check_chain "Chain A" "$CHAIN_A_PORT" "$LOG_DIR/chainA.pid"
check_chain "Chain B" "$CHAIN_B_PORT" "$LOG_DIR/chainB.pid"

# ---- Oracle ----
echo ""
echo "Oracle"
if [ -f "$LOG_DIR/oracle.pid" ]; then
  PID=$(cat "$LOG_DIR/oracle.pid")
  if kill -0 "$PID" 2>/dev/null; then
    ok "Process running (PID $PID)"
    LAST=$(tail -1 "$LOG_DIR/oracle.log" 2>/dev/null)
    [ -n "$LAST" ] && echo "         Last log: $LAST"
  else
    fail "PID $PID not running"
  fi
else
  fail "oracle.pid not found — not started yet"
fi

# ---- Contracts ----
echo ""
echo "Contracts"
LOCK_A="$PROJECT_ROOT/build/chainA/LockBridge.json"
RELEASE_B="$PROJECT_ROOT/build/chainB/ReleaseBridge.json"
if [ -f "$LOCK_A" ] && [ -f "$RELEASE_B" ]; then
  ADDR_A=$(json_field "(Object.values(d.networks).pop() || {}).address || 'not deployed'" < "$LOCK_A")
  ADDR_B=$(json_field "(Object.values(d.networks).pop() || {}).address || 'not deployed'" < "$RELEASE_B")
  ok "LockBridge    (Chain A): $ADDR_A"
  ok "ReleaseBridge (Chain B): $ADDR_B"

  BAL_RESP=$(curl -sf -X POST "http://127.0.0.1:$CHAIN_B_PORT" \
       -H "Content-Type: application/json" \
       -d "{\"jsonrpc\":\"2.0\",\"method\":\"eth_getBalance\",\"params\":[\"$ADDR_B\",\"latest\"],\"id\":1}" 2>/dev/null)
  if [ -n "$BAL_RESP" ]; then
    BAL=$(echo "$BAL_RESP" | json_field "(Number(BigInt(d.result)) / 1e18).toFixed(4)")
    [ -n "$BAL" ] && echo "         ReleaseBridge balance: $BAL ETH"
  fi
else
  fail "Artifacts not found — run start-chains.sh first"
fi

echo ""
echo "=========================================="
