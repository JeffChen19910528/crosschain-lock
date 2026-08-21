# scripts/lib/env.sh — 共用常數，所有 shell 腳本 source 這裡取得埠號與路徑
# 對應的 Node 端單一事實來源請見 config/network.js（Bash 無法直接 require，故此處手動同步）
CHAIN_A_PORT=8545
CHAIN_B_PORT=8546
UI_PORT=3000

CHAIN_A_URL="http://127.0.0.1:${CHAIN_A_PORT}"
CHAIN_B_URL="http://127.0.0.1:${CHAIN_B_PORT}"

rpc_alive() {
  curl -sf -X POST "$1" \
    -H "Content-Type: application/json" \
    -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' > /dev/null 2>&1
}
