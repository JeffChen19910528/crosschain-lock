#!/bin/bash
# check-env.sh — 檢測並安裝所有系統與 npm 依賴
set -e

MISSING=()
NEED_NODE_UPGRADE=false

echo "=========================================="
echo " Environment Check & Auto-Install"
echo "=========================================="

# ---- 工具函式 ----
check_cmd() {
  if command -v "$1" &>/dev/null; then
    echo "[OK]   $1 found: $(command -v $1)"
    return 0
  else
    echo "[MISS]  $1 not found"
    MISSING+=("$1")
    return 1
  fi
}

# ---- 1. 系統套件更新 ----
echo ""
echo "[Step 1] Updating apt package list..."
sudo apt-get update -qq

# ---- 2. 基礎工具 ----
echo ""
echo "[Step 2] Checking basic tools..."
for pkg in curl wget git build-essential python3; do
  if ! dpkg -s "$pkg" &>/dev/null; then
    echo "[INSTALL] $pkg"
    sudo apt-get install -y "$pkg"
  else
    echo "[OK]  $pkg"
  fi
done

# ---- 3. Node.js >= 18 ----
echo ""
echo "[Step 3] Checking Node.js..."
if command -v node &>/dev/null; then
  NODE_VER=$(node -e "process.stdout.write(process.version)" | sed 's/v//' | cut -d. -f1)
  if [ "$NODE_VER" -lt 18 ]; then
    echo "[UPGRADE] Node.js version $(node --version) < 18, upgrading..."
    NEED_NODE_UPGRADE=true
  else
    echo "[OK]  Node.js $(node --version)"
  fi
else
  echo "[INSTALL] Node.js not found, installing..."
  NEED_NODE_UPGRADE=true
fi

if [ "$NEED_NODE_UPGRADE" = true ]; then
  # 使用 NodeSource 安裝 Node.js 20 LTS
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
  echo "[OK]  Node.js $(node --version) installed"
fi

# ---- 4. npm ----
echo ""
echo "[Step 4] Checking npm..."
if command -v npm &>/dev/null; then
  echo "[OK]  npm $(npm --version)"
else
  echo "[INSTALL] npm"
  sudo apt-get install -y npm
fi

# ---- 5. Truffle (global) ----
echo ""
echo "[Step 5] Checking Truffle..."
if command -v truffle &>/dev/null; then
  echo "[OK]  truffle $(truffle version 2>/dev/null | head -1)"
else
  echo "[INSTALL] truffle (global)"
  sudo npm install -g truffle
  echo "[OK]  truffle installed"
fi

# ---- 6. jq (用於解析 JSON artifact) ----
echo ""
echo "[Step 6] Checking jq..."
if command -v jq &>/dev/null; then
  echo "[OK]  jq $(jq --version)"
else
  echo "[INSTALL] jq"
  sudo apt-get install -y jq
fi

# ---- 7. lsof / netstat (用於 port 檢測) ----
echo ""
echo "[Step 7] Checking network tools..."
if ! command -v lsof &>/dev/null; then
  echo "[INSTALL] lsof"
  sudo apt-get install -y lsof
else
  echo "[OK]  lsof"
fi

if ! command -v ss &>/dev/null; then
  sudo apt-get install -y iproute2
fi

# ---- 8. npm 本地依賴 ----
echo ""
echo "[Step 8] Checking/installing npm local packages..."
cd "$(dirname "${BASH_SOURCE[0]}")/.."

PACKAGES=(
  "hardhat"
  "web3"
  "express"
  "ws"
  "dotenv"
  "axios"
  "exceljs"
  "dayjs"
  "p-limit"
)

for pkg in "${PACKAGES[@]}"; do
  if node -e "require('$pkg')" 2>/dev/null; then
    echo "[OK]  npm:$pkg"
  else
    echo "[INSTALL] npm:$pkg"
    npm install "$pkg"
  fi
done

# hardhat-toolbox 需要額外 devDependency
if ! node -e "require('@nomicfoundation/hardhat-toolbox')" 2>/dev/null; then
  echo "[INSTALL] npm:@nomicfoundation/hardhat-toolbox"
  npm install --save-dev @nomicfoundation/hardhat-toolbox
else
  echo "[OK]  npm:@nomicfoundation/hardhat-toolbox"
fi

# ---- 9. 最終報告 ----
echo ""
echo "=========================================="
echo " Environment Check Complete"
echo " Node.js : $(node --version)"
echo " npm     : $(npm --version)"
echo " truffle : $(truffle version 2>/dev/null | head -1 | awk '{print $2}')"
echo "=========================================="
echo " All dependencies satisfied."
echo "=========================================="
