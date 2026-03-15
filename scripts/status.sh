#!/bin/bash
# status.sh — 一鍵查看所有服務狀態
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$PROJECT_ROOT/logs"

# 顏色
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m'

ok()   { echo -e "  ${GREEN}[UP]${NC}   $1"; }
fail() { echo -e "  ${RED}[DOWN]${NC} $1"; }
warn() { echo -e "  ${YELLOW}[WARN]${NC} $1"; }

echo "=========================================="
echo " Cross-Chain Lab — Service Status"
echo "=========================================="

# ---- Chain A ----
echo ""
echo "Chain A (port 8545)"
if curl -sf -X POST "http://127.0.0.1:8545" \
     -H "Content-Type: application/json" \
     -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' \
     -o /tmp/_rpc_a.json 2>/dev/null; then
  BLOCK_A=$(python3 -c "import json; d=json.load(open('/tmp/_rpc_a.json')); print(int(d['result'],16))" 2>/dev/null)
  ok "RPC reachable — blockNumber: $BLOCK_A"
  # PID
  if [ -f "$LOG_DIR/chainA.pid" ]; then
    PID=$(cat "$LOG_DIR/chainA.pid")
    kill -0 "$PID" 2>/dev/null && ok "Process running (PID $PID)" || warn "PID file exists but process $PID not found"
  fi
else
  fail "RPC not reachable at http://127.0.0.1:8545"
fi

# ---- Chain B ----
echo ""
echo "Chain B (port 8546)"
if curl -sf -X POST "http://127.0.0.1:8546" \
     -H "Content-Type: application/json" \
     -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' \
     -o /tmp/_rpc_b.json 2>/dev/null; then
  BLOCK_B=$(python3 -c "import json; d=json.load(open('/tmp/_rpc_b.json')); print(int(d['result'],16))" 2>/dev/null)
  ok "RPC reachable — blockNumber: $BLOCK_B"
  if [ -f "$LOG_DIR/chainB.pid" ]; then
    PID=$(cat "$LOG_DIR/chainB.pid")
    kill -0 "$PID" 2>/dev/null && ok "Process running (PID $PID)" || warn "PID file exists but process $PID not found"
  fi
else
  fail "RPC not reachable at http://127.0.0.1:8546"
fi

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
if [ -f "$PROJECT_ROOT/build/chainA/LockBridge.json" ] && \
   [ -f "$PROJECT_ROOT/build/chainB/ReleaseBridge.json" ]; then
  ADDR_A=$(python3 -c "
import json; d=json.load(open('$PROJECT_ROOT/build/chainA/LockBridge.json'))
nets=list(d['networks'].values())
print(nets[-1]['address'] if nets else 'not deployed')
" 2>/dev/null)
  ADDR_B=$(python3 -c "
import json; d=json.load(open('$PROJECT_ROOT/build/chainB/ReleaseBridge.json'))
nets=list(d['networks'].values())
print(nets[-1]['address'] if nets else 'not deployed')
" 2>/dev/null)
  ok "LockBridge    (Chain A): $ADDR_A"
  ok "ReleaseBridge (Chain B): $ADDR_B"

  # ReleaseBridge 餘額
  if curl -sf -X POST "http://127.0.0.1:8546" \
       -H "Content-Type: application/json" \
       -d "{\"jsonrpc\":\"2.0\",\"method\":\"eth_getBalance\",\"params\":[\"$ADDR_B\",\"latest\"],\"id\":1}" \
       -o /tmp/_bal_b.json 2>/dev/null; then
    BAL=$(python3 -c "
import json; d=json.load(open('/tmp/_bal_b.json'))
wei=int(d['result'],16); print(f'{wei/1e18:.4f} ETH')
" 2>/dev/null)
    echo "         ReleaseBridge balance: $BAL"
  fi
else
  fail "Artifacts not found — run start-chains.sh first"
fi

echo ""
echo "=========================================="
