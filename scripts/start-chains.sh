#!/bin/bash
set -e
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$PROJECT_ROOT/logs"
BUILD_DIR="$PROJECT_ROOT/build"
mkdir -p "$LOG_DIR" "$BUILD_DIR/chainA" "$BUILD_DIR/chainB"

echo "=========================================="
echo " Cross-Chain Lab - Starting Test Chains"
echo "=========================================="

# ---- 清理佔用 port 的行程 ----
for PORT in 8545 8546; do
  PID=$(lsof -ti tcp:$PORT 2>/dev/null || true)
  if [ -n "$PID" ]; then
    echo "[Setup] Killing process $PID on port $PORT"
    kill -9 $PID 2>/dev/null || true
  fi
done

# ---- 停止既有 hardhat 實例 ----
pkill -f "hardhat node" 2>/dev/null || true
sleep 1

# ---- 啟動 Chain A (port 8545, chainId 1337) ----
echo "[1/4] Starting Chain A (port 8545)..."
cd "$PROJECT_ROOT"
npx hardhat node --port 8545 > "$LOG_DIR/chainA.log" 2>&1 &
CHAIN_A_PID=$!
echo "      PID: $CHAIN_A_PID"

# ---- 啟動 Chain B (port 8546, chainId 1338) ----
echo "[2/4] Starting Chain B (port 8546)..."
npx hardhat node --port 8546 > "$LOG_DIR/chainB.log" 2>&1 &
CHAIN_B_PID=$!
echo "      PID: $CHAIN_B_PID"

# ---- 等待鏈啟動 ----
echo "[3/4] Waiting for chains to be ready..."
for PORT in 8545 8546; do
  echo -n "      Waiting for port $PORT..."
  for i in $(seq 1 30); do
    if curl -sf -X POST "http://127.0.0.1:$PORT" \
       -H "Content-Type: application/json" \
       -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' > /dev/null 2>&1; then
      echo " ready!"
      break
    fi
    if [ $i -eq 30 ]; then
      echo " TIMEOUT!"
      echo "ERROR: Chain on port $PORT failed to start. Check $LOG_DIR/chainA.log or chainB.log"
      exit 1
    fi
    sleep 1
    echo -n "."
  done
done

# ---- 部署合約（Hardhat deploy script）----
echo "[4/4] Deploying contracts..."
cd "$PROJECT_ROOT"
npx hardhat compile 2>&1 | grep -v "^$"
npx hardhat run scripts/deploy.js 2>&1 | tee "$LOG_DIR/deploy.log"

# ---- 儲存 PID ----
echo "$CHAIN_A_PID" > "$LOG_DIR/chainA.pid"
echo "$CHAIN_B_PID" > "$LOG_DIR/chainB.pid"

echo ""
echo "=========================================="
echo " Chains & Contracts Ready!"
echo " Chain A : http://127.0.0.1:8545 (chainId 31337)"
echo " Chain B : http://127.0.0.1:8546 (chainId 31337)"
echo " Logs    : $LOG_DIR/"
echo " Stop    : kill \$(cat logs/chainA.pid) \$(cat logs/chainB.pid)"
echo "=========================================="

# ---- 啟動 Oracle ----
echo ""
echo "Starting Oracle relay..."
pkill -f "oracle/oracle.js" 2>/dev/null || true
sleep 1
node "$PROJECT_ROOT/oracle/oracle.js" > "$LOG_DIR/oracle.log" 2>&1 &
ORACLE_PID=$!
echo "$ORACLE_PID" > "$LOG_DIR/oracle.pid"
echo "Oracle PID: $ORACLE_PID  (log: $LOG_DIR/oracle.log)"
echo ""
echo "All services started. Ready for cross-chain transactions."
echo ""
echo "Next steps:"
echo "  UI    : bash scripts/start-ui.sh"
echo "  Stress: bash scripts/auto-stress-test.sh [duration] [concurrency] [amount]"
