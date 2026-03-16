#!/bin/bash
set -e
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"

DURATION=${1:-600}      # 預設 10 分鐘 (600 秒)
CONCURRENCY=${2:-10}    # 預設同時 10 筆/批
AMOUNT=${3:-"0.001"}    # 每筆交易金額 (ETH)
TOD_MODE=${4:-"false"}  # TOD 分析模式: true / false
GAS_STEP=${5:-"1"}      # TOD 模式 gasPrice 遞增步距 (Gwei)
DIRECTION=${6:-"AtoB"}  # 交易方向: AtoB / BtoA
REPORT_DIR="$PROJECT_ROOT/reports"
mkdir -p "$REPORT_DIR"

echo "=========================================="
echo " Auto Stress Test"
echo " Duration    : ${DURATION}s ($(( DURATION / 60 )) min $(( DURATION % 60 )) sec)"
echo " Concurrency : ${CONCURRENCY} 筆/批"
echo " Amount/tx   : ${AMOUNT} ETH"
echo " Direction   : ${DIRECTION}"
echo " TOD Mode    : ${TOD_MODE}"
if [ "$TOD_MODE" = "true" ]; then
  echo " Gas Step    : +${GAS_STEP} Gwei/筆（批內遞增）"
  echo " TOD 原理    : 暫停 automine → N 筆不同 gasPrice 入 mempool"
  echo "               → hardhat_mine 強制出塊 → 礦工依 gasPrice 重排"
  echo "               → 驗證 lock 序列化是否正確處理 TOD"
fi
echo " Report dir  : $REPORT_DIR"
echo "=========================================="

# ---- 檢查鏈狀態，掛掉則自動重啟 ----
CHAIN_DOWN=false
for PORT in 8545 8546; do
  if ! curl -sf -X POST "http://127.0.0.1:$PORT" \
      -H "Content-Type: application/json" \
      -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' > /dev/null 2>&1; then
    echo "[Warning] Chain on port $PORT is down."
    CHAIN_DOWN=true
  fi
done

if [ "$CHAIN_DOWN" = true ]; then
  echo "[Auto-restart] Restarting chains before stress test..."
  bash "$PROJECT_ROOT/scripts/start-chains.sh"
  echo ""
else
  echo "[OK] Both chains are up."
fi

sleep 2

echo "Starting stress test..."
echo ""

node stress-test/sender.js \
  --duration    "$DURATION"    \
  --concurrency "$CONCURRENCY" \
  --amount      "$AMOUNT"      \
  --direction   "$DIRECTION"   \
  --tod-mode    "$TOD_MODE"    \
  --gas-step    "$GAS_STEP"    \
  --report-dir  "$REPORT_DIR"

echo ""
echo "Stress test complete. Reports saved to: $REPORT_DIR/"
ls -lh "$REPORT_DIR"/*.xlsx 2>/dev/null || echo "(No Excel files generated)"
