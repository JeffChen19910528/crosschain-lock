#!/bin/bash
set -e
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"

# 檢查合約是否已部署
if [ ! -f "build/chainA/LockBridge.json" ] || [ ! -f "build/chainB/ReleaseBridge.json" ]; then
  echo "ERROR: Contracts not deployed. Run start-chains.sh first."
  exit 1
fi

echo "=========================================="
echo " Starting Cross-Chain UI"
echo " URL: http://localhost:3000"
echo "=========================================="
node ui/server.js
