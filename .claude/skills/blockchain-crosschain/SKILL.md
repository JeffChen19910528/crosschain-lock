---
name: blockchain-crosschain-lab
description: 建置區塊鏈跨鏈交易實驗環境。當使用者要求建立區塊鏈測試環境、跨鏈交易測試、Solidity 智能合約開發、Hardhat 測試鏈、Oracle 設計、lock 序列化併發測試、或吞吐量效能實驗記錄時，使用此 skill。此 skill 涵蓋完整的兩條測試鏈環境建置、智能合約、Node.js Oracle、Web3 使用者介面、以及自動化壓力測試 + Excel 報表產出。
---

# Blockchain Cross-Chain Lab Skill

此 skill 指導 Claude 建置一個完整的跨鏈交易測試實驗環境，包含兩條 Hardhat 本地測試鏈、Solidity 智能合約（Hardhat + ethers.js 部署）、Node.js + Web3 v4 Oracle 中繼層、使用者介面、以及自動化壓力測試腳本。

## 已知關鍵問題（必須遵守）

| 問題 | 原因 | 解法 |
|------|------|------|
| **不可用 Truffle migrate 部署** | Truffle 與 Node.js v24 不相容，migrate 會靜默跳過 | 改用 `scripts/deploy.js`（Hardhat + ethers.js） |
| **Web3 v4 事件訂閱須加 await** | v4 API 改為 async，不加 await 則 `.on()` 報 undefined | `const sub = await contract.events.EventName(...)` |
| **p-limit 必須用 v3.x** | v4+ 為 ESM only，Node.js CommonJS require 會失敗 | `"p-limit": "^3.1.0"` |
| **Hardhat node chainId 實際為 31337** | `npx hardhat node` 不管設定如何 net_version 回傳 31337 | build artifact 的 networkId 以實際回傳值為準，hardhat.config.js 的 chainId 設定不影響部署 |
| **瀏覽器無法直接連 Hardhat** | Hardhat CORS preflight 不允許 POST，瀏覽器會被擋 | ui/server.js 加 RPC 代理路由 `/rpc/chainA`, `/rpc/chainB` |
| **Oracle 連 Chain A 需 WebSocket** | 事件訂閱需 ws:// 協定 | `CHAIN_A_URL.replace("http://", "ws://")` |

---

## 專案結構總覽

```
crosschain-project/
├── contracts/
│   ├── ChainA/LockBridge.sol       # 鎖定合約
│   └── ChainB/ReleaseBridge.sol    # 釋放合約
├── scripts/
│   ├── deploy.js                   # Hardhat + ethers.js 部署（取代 Truffle）
│   ├── start-chains.sh             # 啟動鏈 + 部署 + Oracle
│   ├── start-ui.sh                 # 啟動 UI
│   ├── auto-stress-test.sh         # 壓力測試入口
│   ├── monitor.sh                  # 即時監控入口
│   ├── monitor.js                  # 即時監控實作
│   ├── status.sh                   # 查看所有服務狀態
│   └── check-env.sh                # 環境依賴檢測與安裝
├── oracle/
│   ├── oracle.js                   # Oracle 主程式（Web3 v4）
│   ├── lockQueue.js                # FIFO 序列化佇列
│   └── .env                        # CHAIN_A_URL, CHAIN_B_URL
├── ui/
│   ├── index.html                  # 使用者介面
│   ├── app.js                      # 前端邏輯
│   └── server.js                   # Express + RPC 代理
├── stress-test/
│   ├── sender.js                   # 併發交易發送器（含 retry + process.exit）
│   └── report-generator.js         # Excel 報表產生器
├── hardhat.config.js
├── package.json
├── logs/                           # 執行期間 log
└── reports/                        # 產出的 Excel 報表
```

---

## Step 0：環境檢測與安裝

### scripts/check-env.sh

```bash
#!/bin/bash
set -e

NEED_NODE_UPGRADE=false

echo "=========================================="
echo " Environment Check & Auto-Install"
echo "=========================================="

# ---- 1. apt 更新 ----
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
    echo "[UPGRADE] Node.js $(node --version) < 18, upgrading..."
    NEED_NODE_UPGRADE=true
  else
    echo "[OK]  Node.js $(node --version)"
  fi
else
  echo "[INSTALL] Node.js not found, installing..."
  NEED_NODE_UPGRADE=true
fi

if [ "$NEED_NODE_UPGRADE" = true ]; then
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
  sudo apt-get install -y npm
fi

# ---- 5. jq / lsof ----
echo ""
echo "[Step 5] Checking jq, lsof..."
command -v jq   &>/dev/null || sudo apt-get install -y jq
command -v lsof &>/dev/null || sudo apt-get install -y lsof
echo "[OK]  jq, lsof"

# ---- 6. npm 本地依賴 ----
echo ""
echo "[Step 6] Checking/installing npm packages..."
PACKAGES=(hardhat web3 express ws dotenv axios exceljs dayjs p-limit)
for pkg in "${PACKAGES[@]}"; do
  node -e "require('$pkg')" 2>/dev/null && echo "[OK]  npm:$pkg" || { echo "[INSTALL] $pkg"; npm install "$pkg"; }
done
node -e "require('@nomicfoundation/hardhat-toolbox')" 2>/dev/null \
  || npm install --save-dev @nomicfoundation/hardhat-toolbox

echo ""
echo "=========================================="
echo " Node.js : $(node --version)"
echo " npm     : $(npm --version)"
echo " All dependencies satisfied."
echo "=========================================="
```

### 執行環境檢測

```bash
mkdir -p scripts logs reports
chmod +x scripts/check-env.sh
bash scripts/check-env.sh
```

---

## Step 1：初始化專案

```bash
mkdir -p crosschain-project/{contracts/{ChainA,ChainB},scripts,oracle,ui,stress-test,logs,reports}
cd crosschain-project
npm init -y
npm install web3 express ws dotenv axios exceljs dayjs
npm install "p-limit@^3.1.0"   # 必須 v3.x，v4+ 為 ESM only
npm install --save-dev hardhat @nomicfoundation/hardhat-toolbox
```

### package.json（dependencies 參考）

```json
{
  "name": "crosschain-lab",
  "version": "1.0.0",
  "scripts": {
    "start:chains": "bash scripts/start-chains.sh",
    "start:ui": "bash scripts/start-ui.sh",
    "stress-test": "bash scripts/auto-stress-test.sh",
    "oracle": "node oracle/oracle.js"
  },
  "dependencies": {
    "axios": "^1.6.0",
    "dayjs": "^1.11.10",
    "dotenv": "^16.3.1",
    "exceljs": "^4.4.0",
    "express": "^4.18.2",
    "p-limit": "^3.1.0",
    "web3": "^4.3.0",
    "ws": "^8.16.0"
  },
  "devDependencies": {
    "@nomicfoundation/hardhat-toolbox": "^4.0.0",
    "hardhat": "^2.19.0"
  }
}
```

---

## Step 2：Hardhat 設定

### hardhat.config.js

```javascript
require("@nomicfoundation/hardhat-toolbox");

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: "0.8.20",
  networks: {
    chainA: {
      url: "http://127.0.0.1:8545",
      chainId: 1337,
    },
    chainB: {
      url: "http://127.0.0.1:8546",
      chainId: 1338,
    },
  },
};
```

---

## Step 3：Solidity 智能合約

### contracts/ChainA/LockBridge.sol

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract LockBridge {
    address public owner;
    bool private locked;
    uint256 public nextNonce;

    mapping(bytes32 => bool) public processedRequests;

    struct LockRecord {
        address sender;
        uint256 amount;
        uint256 nonce;
        uint256 timestamp;
        bool released;
    }

    mapping(bytes32 => LockRecord) public lockRecords;

    event CrossChainRequest(
        bytes32 indexed requestId,
        address indexed sender,
        uint256 amount,
        uint256 nonce,
        address targetAddress
    );

    event LockConfirmed(bytes32 indexed requestId);

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    modifier noReentrant() {
        require(!locked, "Reentrant call");
        locked = true;
        _;
        locked = false;
    }

    constructor() {
        owner = msg.sender;
    }

    function lockAndBridge(address targetAddress)
        external
        payable
        noReentrant
    {
        require(msg.value > 0, "Amount must be > 0");
        require(targetAddress != address(0), "Invalid target");

        uint256 currentNonce = nextNonce++;
        bytes32 requestId = keccak256(
            abi.encodePacked(msg.sender, msg.value, currentNonce, block.timestamp)
        );

        require(!processedRequests[requestId], "Duplicate request");
        processedRequests[requestId] = true;

        lockRecords[requestId] = LockRecord({
            sender: msg.sender,
            amount: msg.value,
            nonce: currentNonce,
            timestamp: block.timestamp,
            released: false
        });

        emit CrossChainRequest(requestId, msg.sender, msg.value, currentNonce, targetAddress);
        emit LockConfirmed(requestId);
    }

    function confirmRelease(bytes32 requestId) external onlyOwner {
        require(lockRecords[requestId].sender != address(0), "Request not found");
        lockRecords[requestId].released = true;
    }

    function getBalance() external view returns (uint256) {
        return address(this).balance;
    }

    receive() external payable {}
}
```

### contracts/ChainB/ReleaseBridge.sol

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract ReleaseBridge {
    address public oracle;
    mapping(bytes32 => bool) public processedRequests;

    event CrossChainReleased(
        bytes32 indexed requestId,
        address indexed recipient,
        uint256 amount,
        uint256 nonce
    );

    modifier onlyOracle() {
        require(msg.sender == oracle, "Not oracle");
        _;
    }

    constructor(address _oracle) {
        oracle = _oracle;
    }

    function release(
        bytes32 requestId,
        address payable recipient,
        uint256 amount,
        uint256 nonce
    ) external onlyOracle {
        require(!processedRequests[requestId], "Already processed");
        require(address(this).balance >= amount, "Insufficient bridge funds");

        processedRequests[requestId] = true;
        recipient.transfer(amount);

        emit CrossChainReleased(requestId, recipient, amount, nonce);
    }

    function deposit() external payable {}

    function getBalance() external view returns (uint256) {
        return address(this).balance;
    }

    receive() external payable {}
}
```

---

## Step 4：部署腳本（取代 Truffle）

### scripts/deploy.js

> **重要**：不使用 Truffle migrate。改用此 Hardhat + ethers.js 腳本，相容 Node.js v24。

```javascript
/**
 * deploy.js — 使用 Hardhat + ethers.js 部署兩條鏈的合約
 * 用法：npx hardhat run scripts/deploy.js
 * 產出：build/chainA/LockBridge.json, build/chainB/ReleaseBridge.json
 */
const { ethers } = require("hardhat");
const fs   = require("fs");
const path = require("path");

function buildArtifact(contractName, abi, bytecode, networkId, address, txHash) {
  return {
    contractName,
    abi,
    bytecode,
    networks: {
      [networkId]: { address, transactionHash: txHash },
    },
  };
}

async function deployTo(rpcUrl, networkId, contractName, constructorArgs = []) {
  console.log(`\n[Deploy] ${contractName} → ${rpcUrl} (networkId ${networkId})`);

  const artifactPath = path.join(
    __dirname, "../artifacts/contracts",
    contractName === "LockBridge" ? "ChainA" : "ChainB",
    `${contractName}.sol`,
    `${contractName}.json`
  );
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const signer   = await provider.getSigner();

  const factory  = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
  const contract = await factory.deploy(...constructorArgs);
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  const txHash  = contract.deploymentTransaction()?.hash ?? "";
  console.log(`[Deploy] ${contractName} deployed at: ${address}`);
  console.log(`[Deploy] TxHash: ${txHash}`);

  return { address, txHash, abi: artifact.abi, bytecode: artifact.bytecode };
}

async function main() {
  const CHAIN_A_URL = "http://127.0.0.1:8545";
  const CHAIN_B_URL = "http://127.0.0.1:8546";
  const BUILD_A     = path.join(__dirname, "../build/chainA");
  const BUILD_B     = path.join(__dirname, "../build/chainB");

  fs.mkdirSync(BUILD_A, { recursive: true });
  fs.mkdirSync(BUILD_B, { recursive: true });

  // 取得實際 networkId（Hardhat node 回傳 31337）
  const provA  = new ethers.JsonRpcProvider(CHAIN_A_URL);
  const provB  = new ethers.JsonRpcProvider(CHAIN_B_URL);
  const netIdA = (await provA.getNetwork()).chainId.toString();
  const netIdB = (await provB.getNetwork()).chainId.toString();
  console.log(`[Deploy] Chain A networkId: ${netIdA}`);
  console.log(`[Deploy] Chain B networkId: ${netIdB}`);

  const signerB    = await provB.getSigner();
  const oracleAddr = await signerB.getAddress();
  console.log(`[Deploy] Oracle address (Chain B account[0]): ${oracleAddr}`);

  // 部署 LockBridge → Chain A
  const lockResult    = await deployTo(CHAIN_A_URL, netIdA, "LockBridge");
  fs.writeFileSync(
    path.join(BUILD_A, "LockBridge.json"),
    JSON.stringify(buildArtifact("LockBridge", lockResult.abi, lockResult.bytecode,
      netIdA, lockResult.address, lockResult.txHash), null, 2)
  );

  // 部署 ReleaseBridge → Chain B
  const releaseResult = await deployTo(CHAIN_B_URL, netIdB, "ReleaseBridge", [oracleAddr]);
  fs.writeFileSync(
    path.join(BUILD_B, "ReleaseBridge.json"),
    JSON.stringify(buildArtifact("ReleaseBridge", releaseResult.abi, releaseResult.bytecode,
      netIdB, releaseResult.address, releaseResult.txHash), null, 2)
  );

  // 預存 100 ETH 到 ReleaseBridge
  console.log(`\n[Deploy] Funding ReleaseBridge with 100 ETH...`);
  const fundTx = await signerB.sendTransaction({
    to: releaseResult.address,
    value: ethers.parseEther("100"),
  });
  await fundTx.wait();
  const bal = await provB.getBalance(releaseResult.address);
  console.log(`[Deploy] ReleaseBridge balance: ${ethers.formatEther(bal)} ETH`);

  console.log("\n==========================================");
  console.log(" Deployment Complete!");
  console.log(` LockBridge    (Chain A): ${lockResult.address}`);
  console.log(` ReleaseBridge (Chain B): ${releaseResult.address}`);
  console.log("==========================================\n");
}

main().catch(err => {
  console.error("[Deploy] Error:", err.message);
  process.exit(1);
});
```

---

## Step 5：Oracle 中繼層

### oracle/.env

```
CHAIN_A_URL=http://127.0.0.1:8545
CHAIN_B_URL=http://127.0.0.1:8546
```

### oracle/lockQueue.js

```javascript
/**
 * LockQueue：FIFO 序列化佇列，確保 CrossChainRequest 依序處理
 */
class LockQueue {
  constructor() {
    this.queue = [];
    this.processing = false;
  }

  enqueue(task) {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this._processNext();
    });
  }

  async _processNext() {
    if (this.processing || this.queue.length === 0) return;
    this.processing = true;
    const { task, resolve, reject } = this.queue.shift();
    try {
      resolve(await task());
    } catch (err) {
      reject(err);
    } finally {
      this.processing = false;
      this._processNext();
    }
  }

  get pendingCount() {
    return this.queue.length;
  }
}

module.exports = LockQueue;
```

### oracle/oracle.js

> **重要**：Web3 v4 事件訂閱必須加 `await`，否則 `.on()` 報 undefined。

```javascript
require("dotenv").config({ path: __dirname + "/.env" });
const { Web3 } = require("web3");
const LockQueue = require("./lockQueue");
const fs   = require("fs");
const path = require("path");

const CHAIN_A_URL    = process.env.CHAIN_A_URL || "http://127.0.0.1:8545";
const CHAIN_B_URL    = process.env.CHAIN_B_URL || "http://127.0.0.1:8546";
const WS_CHAIN_A_URL = CHAIN_A_URL.replace("http://", "ws://").replace("https://", "wss://");

// Chain A 需 WebSocket（事件訂閱），Chain B 用 HTTP 即可
const webA = new Web3(new Web3.providers.WebsocketProvider(WS_CHAIN_A_URL));
const webB = new Web3(CHAIN_B_URL);

function loadContract(buildPath, web3Instance) {
  const artifact  = JSON.parse(fs.readFileSync(buildPath, "utf8"));
  const networkIds = Object.keys(artifact.networks);
  if (networkIds.length === 0) throw new Error(`No deployed network in ${buildPath}`);
  const address = artifact.networks[networkIds[networkIds.length - 1]].address;
  return new web3Instance.eth.Contract(artifact.abi, address);
}

let lockBridge, releaseBridge, oracleAccount;
const lockQueue = new LockQueue();

async function init() {
  console.log("[Oracle] Initializing...");

  lockBridge    = loadContract(path.join(__dirname, "../build/chainA/LockBridge.json"), webA);
  releaseBridge = loadContract(path.join(__dirname, "../build/chainB/ReleaseBridge.json"), webB);

  const accountsB = await webB.eth.getAccounts();
  oracleAccount = accountsB[0];
  console.log(`[Oracle] Oracle account: ${oracleAccount}`);

  // Web3 v4：事件訂閱須 await
  const subscription = await lockBridge.events.CrossChainRequest({ fromBlock: "latest" });
  subscription.on("data", (event) => {
    const { requestId, sender, amount, nonce, targetAddress } = event.returnValues;
    console.log(`[Oracle] Received CrossChainRequest | nonce=${nonce} requestId=${requestId.slice(0, 10)}...`);
    lockQueue.enqueue(() =>
      processRelease(requestId, targetAddress, amount, nonce)
    ).catch(err => console.error("[Oracle] Queue error:", err.message));
  });
  subscription.on("error", (err) => console.error("[Oracle] Event error:", err.message));

  console.log("[Oracle] Listening for CrossChainRequest events on Chain A...");
  console.log(`[Oracle] Chain A WS: ${WS_CHAIN_A_URL}`);
  console.log(`[Oracle] Chain B RPC: ${CHAIN_B_URL}`);
}

async function processRelease(requestId, recipient, amount, nonce) {
  console.log(`[Oracle] Processing release | nonce=${nonce} to=${recipient} amount=${amount}`);
  try {
    const gas = await releaseBridge.methods
      .release(requestId, recipient, amount, nonce)
      .estimateGas({ from: oracleAccount });

    const tx = await releaseBridge.methods
      .release(requestId, recipient, amount, nonce)
      .send({ from: oracleAccount, gas: Math.ceil(Number(gas) * 1.2) });

    console.log(`[Oracle] Released | txHash=${tx.transactionHash} nonce=${nonce}`);

    const accountsA = await webA.eth.getAccounts();
    await lockBridge.methods
      .confirmRelease(requestId)
      .send({ from: accountsA[0], gas: 100000 });

    return tx;
  } catch (err) {
    console.error(`[Oracle] Release failed | nonce=${nonce}:`, err.message);
    throw err;
  }
}

init().catch(console.error);
```

---

## Step 6：使用者介面

### ui/server.js

> **重要**：需包含 RPC 代理解決 Hardhat CORS 問題，並提供本地 web3.min.js。

```javascript
const express = require("express");
const path    = require("path");
const http    = require("http");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname)));
app.use("/build", express.static(path.join(__dirname, "../build")));

// 本地提供 Web3，不依賴 CDN
app.get("/web3.min.js", (req, res) => {
  res.sendFile(path.join(__dirname, "../node_modules/web3/dist/web3.min.js"));
});

// RPC 代理：瀏覽器 → localhost:3000/rpc/chainX → 127.0.0.1:854X
function rpcProxy(targetPort) {
  return (req, res) => {
    const body = JSON.stringify(req.body);
    const options = {
      hostname: "127.0.0.1",
      port: targetPort,
      path: "/",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    };
    const proxyReq = http.request(options, (proxyRes) => {
      res.status(proxyRes.statusCode);
      res.set("Content-Type", "application/json");
      proxyRes.pipe(res);
    });
    proxyReq.on("error", (err) => {
      res.status(502).json({ error: `Chain proxy error: ${err.message}` });
    });
    proxyReq.write(body);
    proxyReq.end();
  };
}

app.post("/rpc/chainA", rpcProxy(8545));
app.post("/rpc/chainB", rpcProxy(8546));

app.listen(3000, () => {
  console.log("[UI] Server running at http://localhost:3000");
  console.log("[UI] RPC proxy: /rpc/chainA → :8545 | /rpc/chainB → :8546");
});
```

### ui/index.html

```html
<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Cross-Chain Lab — 跨鏈交易測試</title>
  <script src="/web3.min.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Segoe UI', Arial, sans-serif; background: #0f172a; color: #e2e8f0; min-height: 100vh; }
    header {
      background: linear-gradient(135deg, #1e40af, #7c3aed);
      padding: 20px 40px; display: flex; align-items: center; gap: 16px;
    }
    header h1 { font-size: 1.6rem; font-weight: 700; }
    header .subtitle { font-size: 0.85rem; opacity: 0.8; }
    .container { max-width: 1100px; margin: 0 auto; padding: 32px 24px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 28px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; }
    .card h2 { font-size: 1rem; font-weight: 600; color: #94a3b8; margin-bottom: 14px; text-transform: uppercase; letter-spacing: 0.05em; }
    .badge { display: inline-block; padding: 2px 10px; border-radius: 99px; font-size: 0.75rem; font-weight: 600; margin-left: 8px; }
    .badge-a { background: #1d4ed8; color: #bfdbfe; }
    .badge-b { background: #6d28d9; color: #ddd6fe; }
    .info-row { display: flex; justify-content: space-between; margin-bottom: 8px; font-size: 0.88rem; }
    .info-row .label { color: #64748b; }
    .info-row .value { font-family: monospace; color: #a5f3fc; word-break: break-all; max-width: 240px; text-align: right; }
    .info-row .balance { color: #34d399; font-weight: 600; }
    .form-card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px; margin-bottom: 28px; }
    .form-card h2 { font-size: 1rem; font-weight: 600; color: #94a3b8; margin-bottom: 18px; text-transform: uppercase; letter-spacing: 0.05em; }
    .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 16px; }
    label { display: block; font-size: 0.82rem; color: #94a3b8; margin-bottom: 6px; }
    input, select {
      width: 100%; padding: 10px 14px; background: #0f172a; border: 1px solid #334155;
      border-radius: 8px; color: #e2e8f0; font-size: 0.9rem; outline: none; transition: border-color 0.2s;
    }
    input:focus, select:focus { border-color: #3b82f6; }
    .btn { padding: 12px 28px; border: none; border-radius: 8px; font-size: 0.95rem; font-weight: 600; cursor: pointer; transition: all 0.2s; }
    .btn-primary { background: linear-gradient(135deg, #2563eb, #7c3aed); color: white; }
    .btn-primary:hover { opacity: 0.9; transform: translateY(-1px); }
    .btn-primary:disabled { opacity: 0.4; cursor: not-allowed; transform: none; }
    .btn-secondary { background: #334155; color: #94a3b8; margin-left: 12px; }
    .btn-secondary:hover { background: #475569; }
    .status-bar { padding: 12px 16px; border-radius: 8px; margin-bottom: 16px; font-size: 0.88rem; display: flex; align-items: center; gap: 10px; }
    .status-idle    { background: #1e293b; border: 1px solid #334155; color: #64748b; }
    .status-pending { background: #1e3a5f; border: 1px solid #3b82f6; color: #93c5fd; }
    .status-success { background: #14532d; border: 1px solid #22c55e; color: #86efac; }
    .status-error   { background: #450a0a; border: 1px solid #ef4444; color: #fca5a5; }
    .spinner { width: 16px; height: 16px; border: 2px solid currentColor; border-top-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; display: inline-block; }
    @keyframes spin { to { transform: rotate(360deg); } }
    table { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
    th { background: #0f172a; padding: 10px 12px; text-align: left; color: #64748b; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; border-bottom: 1px solid #334155; }
    td { padding: 10px 12px; border-bottom: 1px solid #1e293b; color: #cbd5e1; }
    tr:hover td { background: #1e293b; }
    .status-pill { padding: 2px 8px; border-radius: 99px; font-size: 0.75rem; font-weight: 600; }
    .pill-success  { background: #14532d; color: #86efac; }
    .pill-failed   { background: #450a0a; color: #fca5a5; }
    .hash { font-family: monospace; color: #a5f3fc; }
    .empty-state { text-align: center; padding: 40px; color: #475569; }
    .refresh-btn { float: right; padding: 6px 14px; font-size: 0.8rem; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>⛓ Cross-Chain Lab</h1>
      <div class="subtitle">跨鏈交易測試實驗環境 — Chain A (8545) ↔ Chain B (8546)</div>
    </div>
  </header>
  <div class="container">
    <div class="grid">
      <div class="card">
        <h2>Chain A <span class="badge badge-a">port 8545 · chainId 31337</span></h2>
        <div class="info-row"><span class="label">合約地址</span><span class="value" id="addrA">載入中...</span></div>
        <div class="info-row"><span class="label">橋接鎖定餘額</span><span class="value balance" id="balA">—</span></div>
        <div class="info-row"><span class="label">已處理 Nonce</span><span class="value" id="nonceA">—</span></div>
        <div class="info-row"><span class="label">帳號餘額 (account[0])</span><span class="value balance" id="accBalA">—</span></div>
      </div>
      <div class="card">
        <h2>Chain B <span class="badge badge-b">port 8546 · chainId 31337</span></h2>
        <div class="info-row"><span class="label">合約地址</span><span class="value" id="addrB">載入中...</span></div>
        <div class="info-row"><span class="label">橋接可用餘額</span><span class="value balance" id="balB">—</span></div>
        <div class="info-row"><span class="label">帳號餘額 (account[0])</span><span class="value balance" id="accBalB">—</span></div>
      </div>
    </div>
    <div class="form-card">
      <h2>發送跨鏈交易</h2>
      <div class="form-row">
        <div><label>Chain A 發送帳號</label><select id="senderSelect"></select></div>
        <div><label>Chain B 目標地址</label><select id="targetSelect"></select></div>
      </div>
      <div class="form-row">
        <div><label>金額 (ETH)</label><input type="number" id="amountInput" value="0.01" min="0.001" step="0.001" /></div>
        <div style="display:flex; align-items:flex-end;">
          <button class="btn btn-primary" id="sendBtn" onclick="sendTx()">發送跨鏈交易</button>
          <button class="btn btn-secondary" onclick="refreshBalances()">刷新餘額</button>
        </div>
      </div>
      <div class="status-bar status-idle" id="statusBar">
        <span id="statusText">就緒，等待操作...</span>
      </div>
    </div>
    <div class="card">
      <h2>交易記錄 <button class="btn btn-secondary refresh-btn" onclick="renderTable()">刷新</button></h2>
      <div style="overflow-x:auto; margin-top:16px;">
        <table>
          <thead>
            <tr><th>#</th><th>Nonce</th><th>狀態</th><th>發送地址</th><th>目標地址</th><th>金額 (ETH)</th><th>Chain A TxHash</th><th>時間</th></tr>
          </thead>
          <tbody id="txTableBody">
            <tr><td colspan="8" class="empty-state">尚無交易記錄</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
  <script src="app.js"></script>
</body>
</html>
```

### ui/app.js

```javascript
let web3A, web3B;
let lockBridgeContract, releaseBridgeContract;
let accountsA = [], accountsB = [];
const txHistory = [];

async function init() {
  try {
    // 透過 Express 代理連鏈，避免 Hardhat CORS 問題
    web3A = new Web3("http://localhost:3000/rpc/chainA");
    web3B = new Web3("http://localhost:3000/rpc/chainB");

    const [abiA, abiB] = await Promise.all([
      fetch("/build/chainA/LockBridge.json").then(r => r.json()),
      fetch("/build/chainB/ReleaseBridge.json").then(r => r.json()),
    ]);

    const netIdsA = Object.keys(abiA.networks);
    const netIdsB = Object.keys(abiB.networks);
    if (!netIdsA.length || !netIdsB.length) throw new Error("合約尚未部署，請先執行 start-chains.sh");

    const addrA = abiA.networks[netIdsA[netIdsA.length - 1]].address;
    const addrB = abiB.networks[netIdsB[netIdsB.length - 1]].address;

    lockBridgeContract    = new web3A.eth.Contract(abiA.abi, addrA);
    releaseBridgeContract = new web3B.eth.Contract(abiB.abi, addrB);

    document.getElementById("addrA").textContent = addrA;
    document.getElementById("addrB").textContent = addrB;

    accountsA = await web3A.eth.getAccounts();
    accountsB = await web3B.eth.getAccounts();
    populateSelects();
    await refreshBalances();
    setStatus("idle", "就緒，等待操作...");
  } catch (err) {
    setStatus("error", `初始化失敗：${err.message}`);
    document.getElementById("addrA").textContent = "連線失敗";
    document.getElementById("addrB").textContent = "連線失敗";
  }
}

function populateSelects() {
  const senderSel = document.getElementById("senderSelect");
  const targetSel = document.getElementById("targetSelect");
  senderSel.innerHTML = accountsA.map((a, i) => `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`).join("");
  targetSel.innerHTML = accountsB.map((a, i) => `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`).join("");
}

async function refreshBalances() {
  try {
    const [balA, balB, nextNonce, accBalA, accBalB] = await Promise.all([
      lockBridgeContract.methods.getBalance().call(),
      releaseBridgeContract.methods.getBalance().call(),
      lockBridgeContract.methods.nextNonce().call(),
      accountsA.length ? web3A.eth.getBalance(accountsA[0]) : Promise.resolve("0"),
      accountsB.length ? web3B.eth.getBalance(accountsB[0]) : Promise.resolve("0"),
    ]);
    document.getElementById("balA").textContent    = parseFloat(web3A.utils.fromWei(balA.toString(), "ether")).toFixed(4) + " ETH";
    document.getElementById("balB").textContent    = parseFloat(web3B.utils.fromWei(balB.toString(), "ether")).toFixed(4) + " ETH";
    document.getElementById("nonceA").textContent  = nextNonce.toString();
    document.getElementById("accBalA").textContent = parseFloat(web3A.utils.fromWei(accBalA.toString(), "ether")).toFixed(4) + " ETH";
    document.getElementById("accBalB").textContent = parseFloat(web3B.utils.fromWei(accBalB.toString(), "ether")).toFixed(4) + " ETH";
  } catch (err) {
    console.error("[UI] refreshBalances error:", err.message);
  }
}

async function sendTx() {
  const sender    = document.getElementById("senderSelect").value;
  const target    = document.getElementById("targetSelect").value;
  const amountEth = document.getElementById("amountInput").value;
  if (!sender || !target || !amountEth) { setStatus("error", "請填寫所有欄位"); return; }

  const btn = document.getElementById("sendBtn");
  btn.disabled = true;
  setStatus("pending", '<span class="spinner"></span> 正在發送交易至 Chain A...');

  const amount = web3A.utils.toWei(amountEth, "ether");
  const t0 = Date.now();
  try {
    const tx = await lockBridgeContract.methods.lockAndBridge(target).send({ from: sender, value: amount, gas: 200000 });
    const latency = Date.now() - t0;
    const logs = tx.events?.CrossChainRequest?.returnValues;
    txHistory.unshift({
      index: txHistory.length + 1,
      nonce: logs?.nonce?.toString() || "—",
      status: "success",
      sender, target, amount: amountEth,
      txHash: tx.transactionHash,
      timestamp: new Date().toLocaleString("zh-TW"),
      latency,
    });
    setStatus("success", `交易成功！TxHash: ${tx.transactionHash.slice(0,16)}... | 延遲: ${latency}ms`);
    renderTable();
    await refreshBalances();
  } catch (err) {
    txHistory.unshift({
      index: txHistory.length + 1, nonce: "—", status: "failed",
      sender, target, amount: amountEth, txHash: "—",
      timestamp: new Date().toLocaleString("zh-TW"), latency: Date.now() - t0, error: err.message,
    });
    setStatus("error", `交易失敗：${err.message.slice(0, 100)}`);
    renderTable();
  } finally {
    btn.disabled = false;
  }
}

function renderTable() {
  const tbody = document.getElementById("txTableBody");
  if (!txHistory.length) { tbody.innerHTML = '<tr><td colspan="8" class="empty-state">尚無交易記錄</td></tr>'; return; }
  tbody.innerHTML = txHistory.map(r => `
    <tr>
      <td>${r.index}</td><td>${r.nonce}</td>
      <td><span class="status-pill pill-${r.status}">${r.status}</span></td>
      <td class="hash">${r.sender.slice(0,8)}...${r.sender.slice(-4)}</td>
      <td class="hash">${r.target.slice(0,8)}...${r.target.slice(-4)}</td>
      <td>${r.amount} ETH</td>
      <td class="hash">${r.txHash !== "—" ? r.txHash.slice(0,16) + "..." : "—"}</td>
      <td>${r.timestamp}</td>
    </tr>
  `).join("");
}

function setStatus(type, html) {
  document.getElementById("statusBar").className = `status-bar status-${type}`;
  document.getElementById("statusText").innerHTML = html;
}

window.addEventListener("DOMContentLoaded", init);
```

---

## Step 7：Shell 腳本

### scripts/start-chains.sh

```bash
#!/bin/bash
set -e
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$PROJECT_ROOT/logs"
BUILD_DIR="$PROJECT_ROOT/build"
mkdir -p "$LOG_DIR" "$BUILD_DIR/chainA" "$BUILD_DIR/chainB"

echo "=========================================="
echo " Cross-Chain Lab - Starting Test Chains"
echo "=========================================="

# 清理佔用 port 的行程
for PORT in 8545 8546; do
  PID=$(lsof -ti tcp:$PORT 2>/dev/null || true)
  if [ -n "$PID" ]; then
    echo "[Setup] Killing process $PID on port $PORT"
    kill -9 $PID 2>/dev/null || true
  fi
done

pkill -f "hardhat node" 2>/dev/null || true
sleep 1

echo "[1/4] Starting Chain A (port 8545)..."
cd "$PROJECT_ROOT"
npx hardhat node --port 8545 > "$LOG_DIR/chainA.log" 2>&1 &
CHAIN_A_PID=$!
echo "      PID: $CHAIN_A_PID"

echo "[2/4] Starting Chain B (port 8546)..."
npx hardhat node --port 8546 > "$LOG_DIR/chainB.log" 2>&1 &
CHAIN_B_PID=$!
echo "      PID: $CHAIN_B_PID"

echo "[3/4] Waiting for chains to be ready..."
for PORT in 8545 8546; do
  echo -n "      Waiting for port $PORT..."
  for i in $(seq 1 30); do
    if curl -sf -X POST "http://127.0.0.1:$PORT" \
       -H "Content-Type: application/json" \
       -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' > /dev/null 2>&1; then
      echo " ready!"; break
    fi
    [ $i -eq 30 ] && { echo " TIMEOUT!"; exit 1; }
    sleep 1; echo -n "."
  done
done

echo "[4/4] Deploying contracts..."
cd "$PROJECT_ROOT"
npx hardhat compile 2>&1 | grep -v "^$"
npx hardhat run scripts/deploy.js 2>&1 | tee "$LOG_DIR/deploy.log"

echo "$CHAIN_A_PID" > "$LOG_DIR/chainA.pid"
echo "$CHAIN_B_PID" > "$LOG_DIR/chainB.pid"

echo ""
echo "=========================================="
echo " Chains & Contracts Ready!"
echo " Chain A : http://127.0.0.1:8545 (chainId 31337)"
echo " Chain B : http://127.0.0.1:8546 (chainId 31337)"
echo "=========================================="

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
```

### scripts/start-ui.sh

```bash
#!/bin/bash
set -e
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"

if [ ! -f "build/chainA/LockBridge.json" ] || [ ! -f "build/chainB/ReleaseBridge.json" ]; then
  echo "ERROR: Contracts not deployed. Run start-chains.sh first."
  exit 1
fi

echo "=========================================="
echo " Starting Cross-Chain UI"
echo " URL: http://localhost:3000"
echo "=========================================="
node ui/server.js
```

### scripts/auto-stress-test.sh

```bash
#!/bin/bash
set -e
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"

DURATION=${1:-600}
CONCURRENCY=${2:-10}
AMOUNT=${3:-"0.001"}
REPORT_DIR="$PROJECT_ROOT/reports"
mkdir -p "$REPORT_DIR"

echo "=========================================="
echo " Auto Stress Test"
echo " Duration   : ${DURATION}s ($(( DURATION / 60 )) min $(( DURATION % 60 )) sec)"
echo " Concurrency: ${CONCURRENCY} parallel txs"
echo " Amount/tx  : ${AMOUNT} ETH"
echo " Report dir : $REPORT_DIR"
echo "=========================================="

# 鏈掛掉則自動重啟
CHAIN_DOWN=false
for PORT in 8545 8546; do
  curl -sf -X POST "http://127.0.0.1:$PORT" \
    -H "Content-Type: application/json" \
    -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' > /dev/null 2>&1 || CHAIN_DOWN=true
done

if [ "$CHAIN_DOWN" = true ]; then
  echo "[Auto-restart] Restarting chains before stress test..."
  bash "$PROJECT_ROOT/scripts/start-chains.sh"
else
  echo "[OK] Both chains are up."
fi

sleep 2
echo "Starting stress test..."
echo ""

node stress-test/sender.js \
  --duration "$DURATION" \
  --concurrency "$CONCURRENCY" \
  --amount "$AMOUNT" \
  --report-dir "$REPORT_DIR"

echo ""
echo "Stress test complete. Reports saved to: $REPORT_DIR/"
ls -lh "$REPORT_DIR"/*.xlsx 2>/dev/null || echo "(No Excel files generated)"
```

### scripts/monitor.sh

```bash
#!/bin/bash
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

for PORT in 8545 8546; do
  curl -sf -X POST "http://127.0.0.1:$PORT" \
    -H "Content-Type: application/json" \
    -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' > /dev/null \
    || { echo "ERROR: Chain on port $PORT not running. Run start-chains.sh first."; exit 1; }
done

exec node "$PROJECT_ROOT/scripts/monitor.js"
```

### scripts/monitor.js

```javascript
/**
 * monitor.js — 即時監控跨鏈交易流程
 * 訂閱 Chain A CrossChainRequest + Chain B CrossChainReleased
 */
const { Web3 } = require("web3");
const fs   = require("fs");
const path = require("path");

const CHAIN_A_WS  = "ws://127.0.0.1:8545";
const CHAIN_B_URL = "http://127.0.0.1:8546";

const C = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m",
  green: "\x1b[32m", cyan: "\x1b[36m", yellow: "\x1b[33m",
  red: "\x1b[31m", purple: "\x1b[35m", blue: "\x1b[34m",
};

const stats = { locked: 0, released: 0, pending: 0, startTime: Date.now() };
const pendingMap = {};

function ts() { return new Date().toLocaleTimeString("zh-TW", { hour12: false }); }
function shortAddr(addr) { return `${addr.slice(0, 6)}...${addr.slice(-4)}`; }
function formatEth(wei) { return (Number(wei) / 1e18).toFixed(4) + " ETH"; }

function printStats() {
  const elapsed = ((Date.now() - stats.startTime) / 1000).toFixed(0);
  const tps = stats.released > 0 ? (stats.released / parseFloat(elapsed)).toFixed(3) : "0.000";
  process.stdout.write(
    `\r${C.dim}[ 統計 ]${C.reset} ` +
    `鎖定:${C.yellow}${stats.locked}${C.reset} ` +
    `釋放:${C.green}${stats.released}${C.reset} ` +
    `待處理:${C.purple}${stats.pending}${C.reset} ` +
    `TPS:${C.cyan}${tps}${C.reset} ` +
    `執行:${C.dim}${elapsed}s${C.reset}   `
  );
}

async function main() {
  console.clear();
  console.log(`${C.bold}${C.cyan}╔═══════════════════════════════════════════╗${C.reset}`);
  console.log(`${C.bold}${C.cyan}║  Cross-Chain Lab — 即時監控 Monitor       ║${C.reset}`);
  console.log(`${C.bold}${C.cyan}╚═══════════════════════════════════════════╝${C.reset}`);
  console.log(`${C.dim}  按 Ctrl+C 停止監控${C.reset}\n`);

  const artA = JSON.parse(fs.readFileSync(path.join(__dirname, "../build/chainA/LockBridge.json")));
  const artB = JSON.parse(fs.readFileSync(path.join(__dirname, "../build/chainB/ReleaseBridge.json")));
  const addrA = artA.networks[Object.keys(artA.networks).pop()].address;
  const addrB = artB.networks[Object.keys(artB.networks).pop()].address;

  console.log(`${C.blue}[合約]${C.reset} LockBridge    (A): ${C.cyan}${addrA}${C.reset}`);
  console.log(`${C.blue}[合約]${C.reset} ReleaseBridge (B): ${C.cyan}${addrB}${C.reset}\n`);

  const webA = new Web3(new Web3.providers.WebsocketProvider(CHAIN_A_WS));
  const webB = new Web3(CHAIN_B_URL);
  const lockBridge    = new webA.eth.Contract(artA.abi, addrA);
  const releaseBridge = new webB.eth.Contract(artB.abi, addrB);

  // Web3 v4 需 await
  const subA = await lockBridge.events.CrossChainRequest({ fromBlock: "latest" });
  subA.on("data", (event) => {
    const { requestId, sender, amount, nonce, targetAddress } = event.returnValues;
    stats.locked++; stats.pending++;
    pendingMap[requestId] = { nonce: nonce.toString(), amount, sender, target: targetAddress, lockedAt: Date.now() };
    console.log(
      `\n${C.yellow}[LOCK  ↓]${C.reset} ${ts()} nonce=${C.bold}${nonce}${C.reset} ` +
      `from=${C.cyan}${shortAddr(sender)}${C.reset} → ${C.purple}${shortAddr(targetAddress)}${C.reset} ` +
      `amount=${C.green}${formatEth(amount)}${C.reset} txBlock=${event.blockNumber}`
    );
    printStats();
  });
  subA.on("error", (err) => console.error(`\n${C.red}[Chain A 事件錯誤]${C.reset}`, err.message));

  const subB = await releaseBridge.events.CrossChainReleased({ fromBlock: "latest" });
  subB.on("data", (event) => {
    const { requestId, recipient, amount, nonce } = event.returnValues;
    stats.released++;
    if (stats.pending > 0) stats.pending--;
    const locked  = pendingMap[requestId];
    const latency = locked ? `${Date.now() - locked.lockedAt}ms` : "—";
    delete pendingMap[requestId];
    console.log(
      `\n${C.green}[RELEASE↑]${C.reset} ${ts()} nonce=${C.bold}${nonce}${C.reset} ` +
      `→ ${C.cyan}${shortAddr(recipient)}${C.reset} amount=${C.green}${formatEth(amount)}${C.reset} ` +
      `latency=${C.yellow}${latency}${C.reset} txBlock=${event.blockNumber}`
    );
    printStats();
  });
  subB.on("error", (err) => console.error(`\n${C.red}[Chain B 事件錯誤]${C.reset}`, err.message));

  console.log(`${C.green}[監控中]${C.reset} 等待跨鏈交易...\n`);
  printStats();

  setInterval(async () => {
    try {
      const [balA, balB] = await Promise.all([webA.eth.getBalance(addrA), webB.eth.getBalance(addrB)]);
      console.log(`\n${C.dim}[快照]${C.reset} ${ts()} LockBridge(A)=${C.yellow}${formatEth(balA)}${C.reset} ReleaseBridge(B)=${C.green}${formatEth(balB)}${C.reset}`);
      printStats();
    } catch (_) {}
  }, 10000);

  process.on("SIGINT", () => {
    const elapsed = ((Date.now() - stats.startTime) / 1000).toFixed(1);
    console.log(`\n\n${C.bold}=== 監控結束 ===${C.reset}`);
    console.log(`執行時間 : ${elapsed}s | 總鎖定 : ${stats.locked} | 總釋放 : ${stats.released} | 未完成 : ${stats.pending}`);
    process.exit(0);
  });
}

main().catch(err => {
  console.error("[Monitor 啟動失敗]", err.message);
  console.error("請先執行 bash scripts/start-chains.sh");
  process.exit(1);
});
```

### scripts/status.sh

```bash
#!/bin/bash
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$PROJECT_ROOT/logs"
GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[1;33m'; NC='\033[0m'
ok()   { echo -e "  ${GREEN}[UP]${NC}   $1"; }
fail() { echo -e "  ${RED}[DOWN]${NC} $1"; }
warn() { echo -e "  ${YELLOW}[WARN]${NC} $1"; }

echo "=========================================="
echo " Cross-Chain Lab — Service Status"
echo "=========================================="

for CHAIN in "A:8545:chainA" "B:8546:chainB"; do
  LABEL=$(echo $CHAIN | cut -d: -f1)
  PORT=$(echo $CHAIN | cut -d: -f2)
  KEY=$(echo $CHAIN | cut -d: -f3)
  echo ""; echo "Chain $LABEL (port $PORT)"
  if curl -sf -X POST "http://127.0.0.1:$PORT" \
       -H "Content-Type: application/json" \
       -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' \
       -o /tmp/_rpc.json 2>/dev/null; then
    BLOCK=$(python3 -c "import json; d=json.load(open('/tmp/_rpc.json')); print(int(d['result'],16))" 2>/dev/null)
    ok "RPC reachable — blockNumber: $BLOCK"
    [ -f "$LOG_DIR/$KEY.pid" ] && PID=$(cat "$LOG_DIR/$KEY.pid") && \
      (kill -0 "$PID" 2>/dev/null && ok "Process running (PID $PID)" || warn "PID $PID not found")
  else
    fail "RPC not reachable at http://127.0.0.1:$PORT"
  fi
done

echo ""; echo "Oracle"
if [ -f "$LOG_DIR/oracle.pid" ]; then
  PID=$(cat "$LOG_DIR/oracle.pid")
  kill -0 "$PID" 2>/dev/null && ok "Process running (PID $PID)" || fail "PID $PID not running"
else
  fail "oracle.pid not found"
fi

echo ""; echo "Contracts"
if [ -f "$PROJECT_ROOT/build/chainA/LockBridge.json" ] && [ -f "$PROJECT_ROOT/build/chainB/ReleaseBridge.json" ]; then
  ADDR_A=$(python3 -c "import json; d=json.load(open('$PROJECT_ROOT/build/chainA/LockBridge.json')); nets=list(d['networks'].values()); print(nets[-1]['address'])" 2>/dev/null)
  ADDR_B=$(python3 -c "import json; d=json.load(open('$PROJECT_ROOT/build/chainB/ReleaseBridge.json')); nets=list(d['networks'].values()); print(nets[-1]['address'])" 2>/dev/null)
  ok "LockBridge    (Chain A): $ADDR_A"
  ok "ReleaseBridge (Chain B): $ADDR_B"
else
  fail "Artifacts not found — run start-chains.sh first"
fi

echo ""; echo "=========================================="
```

---

## Step 8：壓力測試核心程式

### stress-test/sender.js

> **重要**：包含 ECONNRESET retry 邏輯 + 測試結束後 `process.exit(0)` 強制終止 web3 polling timer。

```javascript
const { Web3 } = require("web3");
const fs   = require("fs");
const path = require("path");
const pLimit = require("p-limit");
const ReportGenerator = require("./report-generator");

// web3 內部 HTTP polling 的 ECONNRESET 不應 crash process
process.on("uncaughtException", (err) => {
  if (err.code === "ECONNRESET" || err.message?.includes("socket hang up") ||
      err.message?.includes("ECONNRESET") || err.message?.includes("ECONNREFUSED") ||
      err.type === "system") return;
  console.error("[Stress] Uncaught exception:", err.message);
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  const msg = reason?.message || String(reason);
  if (msg.includes("ECONNRESET") || msg.includes("socket hang up") || msg.includes("ECONNREFUSED")) return;
  console.error("[Stress] Unhandled rejection:", msg);
});

const args        = parseArgs(process.argv.slice(2));
const DURATION_MS = (parseInt(args.duration)   || 600) * 1000;
const CONCURRENCY = parseInt(args.concurrency) || 10;
const AMOUNT_ETH  = args.amount                || "0.001";
const REPORT_DIR  = args["report-dir"]         || "./reports";

async function main() {
  const web3A = new Web3("http://127.0.0.1:8545");
  const web3B = new Web3("http://127.0.0.1:8546");
  const accountsA = await web3A.eth.getAccounts();
  const accountsB = await web3B.eth.getAccounts();

  const artifact  = JSON.parse(fs.readFileSync(path.join(__dirname, "../build/chainA/LockBridge.json"), "utf8"));
  const networkIds = Object.keys(artifact.networks);
  const lockAddr  = artifact.networks[networkIds[networkIds.length - 1]].address;
  const lockBridge = new web3A.eth.Contract(artifact.abi, lockAddr);

  const limit = pLimit(CONCURRENCY);
  const results = [];
  const startTime = Date.now();
  let txCount = 0, successCount = 0, failCount = 0;

  console.log(`[Stress] Start  : ${new Date(startTime).toISOString()}`);
  console.log(`[Stress] Duration: ${DURATION_MS/1000}s | Concurrency: ${CONCURRENCY} | Amount: ${AMOUNT_ETH} ETH`);
  console.log(`[Stress] LockBridge: ${lockAddr}`);

  const pendingTasks = [];
  const MAX_RETRY = 3;
  const RETRY_BASE_MS = 200;

  async function sendWithRetry(sender, target, amount, attempt = 0) {
    try {
      return await lockBridge.methods.lockAndBridge(target).send({ from: sender, value: amount, gas: 200000 });
    } catch (err) {
      const isConnErr = err.message && (
        err.message.includes("ECONNRESET") ||
        err.message.includes("socket hang up") ||
        err.message.includes("ECONNREFUSED")
      );
      if (isConnErr && attempt < MAX_RETRY) {
        await new Promise(r => setTimeout(r, RETRY_BASE_MS * Math.pow(2, attempt)));
        return sendWithRetry(sender, target, amount, attempt + 1);
      }
      throw err;
    }
  }

  while (Date.now() - startTime < DURATION_MS) {
    const sender = accountsA[txCount % accountsA.length];
    const target = accountsB[txCount % accountsB.length];
    const amount = web3A.utils.toWei(AMOUNT_ETH, "ether");
    const idx    = txCount++;

    const task = limit(async () => {
      const t0 = Date.now();
      try {
        const tx = await sendWithRetry(sender, target, amount);
        const latency = Date.now() - t0;
        successCount++;
        results.push({ index: idx, status: "success", txHash: tx.transactionHash, sender, target, amount: AMOUNT_ETH, latency, timestamp: new Date(t0).toISOString() });
        if (idx % 50 === 0 || successCount % 20 === 0) {
          const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
          const tps = (successCount / parseFloat(elapsed)).toFixed(2);
          console.log(`[Stress] tx=${String(idx).padStart(4)} success=${String(successCount).padStart(4)} fail=${String(failCount).padStart(3)} elapsed=${elapsed}s tps=${tps}`);
        }
      } catch (err) {
        failCount++;
        results.push({ index: idx, status: "failed", error: err.message.slice(0, 200), sender, target, amount: AMOUNT_ETH, latency: Date.now() - t0, timestamp: new Date(t0).toISOString() });
      }
    });

    pendingTasks.push(task);

    if (pendingTasks.length >= CONCURRENCY * 5) {
      await Promise.allSettled(pendingTasks.splice(0, CONCURRENCY));
    }

    if (txCount % CONCURRENCY === 0) {
      await new Promise(r => setTimeout(r, 50));
    }
  }

  await Promise.allSettled(pendingTasks);

  const totalMs = Date.now() - startTime;
  const tps     = (successCount / (totalMs / 1000)).toFixed(3);

  console.log("\n========== Stress Test Summary ==========");
  console.log(`Total Sent   : ${txCount}`);
  console.log(`Success      : ${successCount}`);
  console.log(`Failed       : ${failCount}`);
  console.log(`Success Rate : ${((successCount / txCount) * 100).toFixed(2)}%`);
  console.log(`Duration     : ${(totalMs / 1000).toFixed(2)}s`);
  console.log(`Throughput   : ${tps} TPS`);
  console.log("=========================================\n");

  const generator = new ReportGenerator();
  await generator.generate(results, {
    totalTx: txCount, success: successCount, fail: failCount,
    durationMs: totalMs, tps: parseFloat(tps),
    concurrency: CONCURRENCY, amountEth: AMOUNT_ETH, reportDir: REPORT_DIR,
  });

  // 強制終止 web3 內部 polling timer，避免 750s timeout 雜訊
  process.exit(0);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { args[argv[i].slice(2)] = argv[i + 1]; i++; }
  }
  return args;
}

main().catch(err => {
  console.error("[Stress] Fatal error:", err.message);
  process.exit(1);
});
```

### stress-test/report-generator.js

```javascript
const ExcelJS = require("exceljs");
const dayjs   = require("dayjs");
const path    = require("path");
const fs      = require("fs");

class ReportGenerator {
  async generate(results, summary) {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "CrossChain Lab";
    workbook.created = new Date();

    // Sheet 1: 摘要
    const summarySheet = workbook.addWorksheet("摘要 Summary");
    summarySheet.columns = [
      { header: "項目", key: "key", width: 30 },
      { header: "數值", key: "value", width: 30 },
    ];
    summarySheet.addRows([
      { key: "測試開始時間",        value: dayjs().format("YYYY-MM-DD HH:mm:ss") },
      { key: "測試持續時間 (秒)",   value: (summary.durationMs / 1000).toFixed(2) },
      { key: "最大併發數",          value: summary.concurrency },
      { key: "每筆交易金額 (ETH)",  value: summary.amountEth },
      { key: "總發送交易數",        value: summary.totalTx },
      { key: "成功數",              value: summary.success },
      { key: "失敗數",              value: summary.fail },
      { key: "成功率 (%)",          value: ((summary.success / summary.totalTx) * 100).toFixed(2) },
      { key: "平均吞吐量 (TPS)",    value: summary.tps },
      { key: "平均延遲 (ms)",       value: this._avgLatency(results) },
      { key: "最小延遲 (ms)",       value: this._minLatency(results) },
      { key: "最大延遲 (ms)",       value: this._maxLatency(results) },
      { key: "P50 延遲 (ms)",       value: this._percentile(results, 50) },
      { key: "P95 延遲 (ms)",       value: this._percentile(results, 95) },
      { key: "P99 延遲 (ms)",       value: this._percentile(results, 99) },
    ]);
    this._styleHeader(summarySheet);

    // Sheet 2: 交易明細
    const detailSheet = workbook.addWorksheet("交易明細 Detail");
    detailSheet.columns = [
      { header: "#",        key: "index",     width: 8 },
      { header: "時間戳",   key: "timestamp", width: 26 },
      { header: "狀態",     key: "status",    width: 10 },
      { header: "發送地址", key: "sender",    width: 44 },
      { header: "目標地址", key: "target",    width: 44 },
      { header: "金額 (ETH)", key: "amount",  width: 14 },
      { header: "延遲 (ms)", key: "latency",  width: 14 },
      { header: "TxHash",   key: "txHash",    width: 68 },
      { header: "錯誤訊息", key: "error",     width: 50 },
    ];
    results.forEach(r => detailSheet.addRow(r));
    this._styleHeader(detailSheet);
    detailSheet.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      const status = row.getCell("status").value;
      row.getCell("status").fill = {
        type: "pattern", pattern: "solid",
        fgColor: { argb: status === "success" ? "FF90EE90" : "FFFF6B6B" },
      };
    });

    // Sheet 3: TPS 統計
    const tpsSheet = workbook.addWorksheet("TPS 統計");
    tpsSheet.columns = [
      { header: "秒數 (Elapsed)", key: "second", width: 18 },
      { header: "該秒成功 TPS",   key: "tps",    width: 18 },
      { header: "該秒總交易",     key: "total",  width: 16 },
      { header: "該秒失敗",       key: "failed", width: 14 },
    ];
    this._calcTpsBySecond(results).forEach(r => tpsSheet.addRow(r));
    this._styleHeader(tpsSheet);

    fs.mkdirSync(summary.reportDir, { recursive: true });
    const filename = `crosschain-report-${dayjs().format("YYYYMMDD-HHmmss")}.xlsx`;
    const filepath = path.join(summary.reportDir, filename);
    await workbook.xlsx.writeFile(filepath);
    console.log(`[Report] Excel saved: ${filepath}`);
    return filepath;
  }

  _avgLatency(results) {
    const ok = results.filter(r => r.status === "success");
    return ok.length ? Math.round(ok.reduce((s, r) => s + r.latency, 0) / ok.length) : 0;
  }
  _minLatency(results) {
    const ok = results.filter(r => r.status === "success");
    return ok.length ? Math.min(...ok.map(r => r.latency)) : 0;
  }
  _maxLatency(results) {
    const ok = results.filter(r => r.status === "success");
    return ok.length ? Math.max(...ok.map(r => r.latency)) : 0;
  }
  _percentile(results, p) {
    const ok = results.filter(r => r.status === "success").map(r => r.latency).sort((a, b) => a - b);
    if (!ok.length) return 0;
    return ok[Math.max(0, Math.ceil((p / 100) * ok.length) - 1)];
  }
  _calcTpsBySecond(results) {
    const buckets = {};
    const t0 = results.length ? new Date(results[0].timestamp).getTime() : 0;
    results.forEach(r => {
      const sec = Math.floor((new Date(r.timestamp).getTime() - t0) / 1000);
      if (!buckets[sec]) buckets[sec] = { total: 0, success: 0, failed: 0 };
      buckets[sec].total++;
      if (r.status === "success") buckets[sec].success++;
      else buckets[sec].failed++;
    });
    return Object.entries(buckets)
      .sort(([a], [b]) => parseInt(a) - parseInt(b))
      .map(([sec, v]) => ({ second: parseInt(sec), tps: v.success, total: v.total, failed: v.failed }));
  }
  _styleHeader(sheet) {
    sheet.getRow(1).eachCell(cell => {
      cell.font  = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill  = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2C5F8A" } };
      cell.alignment = { horizontal: "center" };
    });
    sheet.getRow(1).height = 20;
  }
}

module.exports = ReportGenerator;
```

---

## 快速啟動流程（建置完成後）

```bash
# 1. 啟動雙鏈 + 部署合約 + 啟動 Oracle
bash scripts/start-chains.sh

# 2.（選用）即時監控
bash scripts/monitor.sh

# 3. 啟動 UI（另開 terminal）
bash scripts/start-ui.sh
# 開啟瀏覽器：http://localhost:3000

# 4. 壓力測試
bash scripts/auto-stress-test.sh [秒數] [併發] [ETH]
# 預設：600秒 10併發 0.001ETH

# 5. 查看服務狀態
bash scripts/status.sh

# 6. 停止服務
kill $(cat logs/chainA.pid) $(cat logs/chainB.pid) $(cat logs/oracle.pid) 2>/dev/null || true
fuser -k 3000/tcp 2>/dev/null || true
```

---

## 產出清單 Checklist

Claude 建置時需依序確認：

- [ ] `scripts/check-env.sh` 建立並執行成功
- [ ] `npm install` 完成（含 p-limit@^3.1.0）
- [ ] `hardhat.config.js`
- [ ] `contracts/ChainA/LockBridge.sol`
- [ ] `contracts/ChainB/ReleaseBridge.sol`
- [ ] `scripts/deploy.js`（Hardhat + ethers.js，**非 Truffle**）
- [ ] `oracle/lockQueue.js`
- [ ] `oracle/oracle.js`（Web3 v4，事件訂閱須 await）
- [ ] `oracle/.env`（CHAIN_A_URL, CHAIN_B_URL）
- [ ] `ui/server.js`（含 RPC 代理 /rpc/chainA, /rpc/chainB）
- [ ] `ui/index.html`（使用本地 /web3.min.js）
- [ ] `ui/app.js`
- [ ] `scripts/start-chains.sh`（使用 deploy.js，非 truffle migrate）
- [ ] `scripts/start-ui.sh`
- [ ] `scripts/auto-stress-test.sh`
- [ ] `scripts/monitor.sh` + `scripts/monitor.js`
- [ ] `scripts/status.sh`
- [ ] `stress-test/sender.js`（含 retry + process.exit(0)）
- [ ] `stress-test/report-generator.js`
- [ ] `package.json`
- [ ] `README.md`
- [ ] `chmod +x scripts/*.sh`
- [ ] `bash scripts/start-chains.sh` 執行成功
- [ ] Oracle log 顯示 "Listening for CrossChainRequest events"
- [ ] `bash scripts/auto-stress-test.sh 60 5 0.001` 測試通過（success rate 100%）
