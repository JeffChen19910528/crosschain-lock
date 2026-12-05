# scripts/lib/env.sh — 共用常數，所有 shell 腳本 source 這裡取得埠號與路徑
# 對應的 Node 端單一事實來源請見 config/network.js（Bash 無法直接 require，故此處手動同步）
# 埠號衝突時可覆蓋： CHAIN_A_PORT=18545 CHAIN_B_PORT=18546 bash scripts/start-chains.sh
export CHAIN_A_PORT="${CHAIN_A_PORT:-8545}"
export CHAIN_B_PORT="${CHAIN_B_PORT:-8546}"
export UI_PORT="${UI_PORT:-3000}"
CHAIN_A_ID=1337
CHAIN_B_ID=1338

CHAIN_A_URL_LOCAL="http://127.0.0.1:${CHAIN_A_PORT}"
CHAIN_B_URL_LOCAL="http://127.0.0.1:${CHAIN_B_PORT}"

rpc_alive() {
  curl -sf -m 3 -X POST "$1" \
    -H "Content-Type: application/json" \
    -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' > /dev/null 2>&1
}

port_in_use() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

# 只停止本專案記錄在 PID 檔中的行程，絕不依埠號或名稱殺掉其他程式
stop_service() {
  local pidfile="$1"
  [ -f "$pidfile" ] || return 0
  local pid
  pid=$(cat "$pidfile")
  case "$pid" in ''|*[!0-9]*) rm -f "$pidfile"; return 0 ;; esac
  kill "$pid" 2>/dev/null || true
  rm -f "$pidfile"
}
