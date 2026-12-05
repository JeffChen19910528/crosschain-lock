---
name: blockchain-crosschain-lab
description: 建置區塊鏈跨鏈交易實驗環境。當使用者要求建立區塊鏈測試環境、跨鏈交易測試、Solidity 智能合約開發、Hardhat 測試鏈、Oracle 設計、lock 序列化併發測試、TOD（Transaction Order Dependence）分析、或吞吐量效能實驗記錄時，使用此 skill。此 skill 涵蓋完整的雙向（A↔B）兩條測試鏈環境建置、智能合約、Node.js Oracle、Web3 使用者介面、以及自動化壓力測試（含 TOD 分析）+ Excel 報表產出。
---

# Blockchain Cross-Chain Lab Skill

此 skill 指導 Claude 建置一個完整的雙向跨鏈交易測試實驗環境：
- 兩條 Hardhat 本地測試鏈（A↔B 雙向橋接）
- Solidity 智能合約，每條鏈部署 LockBridge + ReleaseBridge（共 4 個）
- Node.js + Web3 v4 雙向 Oracle 中繼層
- 方向切換 UI（A→B / B→A）
- 壓力測試：一般吞吐量模式 + TOD 分析模式
- Excel 報表：摘要、交易明細、TPS 統計、每分鐘交易量（附折線圖）、TOD 批次分析

---

## ⚠️ 目前實作以本 repo 原始碼與 README.md 為準

下方範例是重構前的版本，**不要照抄**以下做法（皆為已修正的弱點或瓶頸）：

- UI 通用 RPC 代理、監聽所有網卡 → 只綁 127.0.0.1，僅提供白名單 API
- Oracle 以 `fromBlock: "latest"` 訂閱、逐筆序列處理、失敗即丟棄 → log 回補 + checkpoint、批次釋放、退避重試
- `recipient.transfer()` → 限 gas 推送，失敗改為提領
- web3.js → ethers v6；啟動腳本不得依埠號或名稱砍掉他人行程

---

## 已知關鍵問題（必須遵守）

| 問題 | 原因 | 解法 |
|------|------|------|
| **不可用 Truffle migrate 部署** | Truffle 與 Node.js v24 不相容，migrate 靜默跳過 | 改用 `scripts/deploy.js`（Hardhat + ethers.js） |
| **Web3 v4 事件訂閱須加 await** | v4 API 改為 async，不加 await 則 `.on()` 報 undefined | `const sub = await contract.events.EventName(...)` |
| **p-limit 必須用 v3.x** | v4+ 為 ESM only，CommonJS require 會失敗 | `"p-limit": "^3.1.0"` |
| **Hardhat node chainId 實際為 31337** | 無論 hardhat.config.js 如何設定，net_version 回傳 31337 | build artifact networkId 以實際回傳值為準 |
| **瀏覽器無法直接連 Hardhat** | Hardhat CORS preflight 不允許 POST | ui/server.js 加 RPC 代理 `/rpc/chainA`, `/rpc/chainB` |
| **Oracle 需 WebSocket 訂閱事件** | HTTP 無法訂閱合約事件 | 兩條鏈都用 `ws://`（WebSocket Provider） |
| **TOD 測試需關閉 automine** | Hardhat 預設每筆 tx 立刻出塊，mempool 永遠只有 1 筆，gasPrice 不影響順序 | `hardhat_setAutomine(false)` → 送批次 → `hardhat_mine` |
| **npm install 後 .bin 可能為空** | 部分環境 symlink 未建立，`npx hardhat` 報 not found | 重跑 `npm install` 補回 symlink |
| **壓力測試 getGasPrice 連線錯誤** | Hardhat 高負載下 ECONNRESET，未 retry 直接 crash | 用 `getGasPriceWithRetry()` + 主迴圈 try/catch 跳批次 |

---

## 架構說明

```
Chain A (port 8545)                      Chain B (port 8546)
  LockBridge    ← A→B 鎖定端               ReleaseBridge ← A→B 釋放端
  ReleaseBridge ← B→A 釋放端               LockBridge    ← B→A 鎖定端

  [用戶] lockAndBridge(target) + ETH
       → CrossChainRequest 事件
            │
            ▼ WebSocket 訂閱
  Oracle (Node.js)
    queueAtoB (FIFO) → processReleaseOnB() → Chain B ReleaseBridge.release()
    queueBtoA (FIFO) → processReleaseOnA() → Chain A ReleaseBridge.release()
    兩佇列獨立，互不阻塞
            │
            ▼ confirmRelease() 回呼來源鏈 LockBridge
```

---

## 專案結構

```
crosschain-project/
├── contracts/
│   ├── ChainA/
│   │   ├── LockBridge.sol        # 鎖定合約（通用，兩鏈都部署）
│   │   └── Migrations.sol
│   └── ChainB/
│       ├── ReleaseBridge.sol     # 釋放合約（通用，兩鏈都部署）
│       └── Migrations.sol
├── oracle/
│   ├── oracle.js                 # 雙向 Oracle
│   ├── lockQueue.js              # FIFO 序列化佇列
│   └── .env
├── ui/
│   ├── index.html                # 方向切換 UI
│   ├── app.js                    # 前端邏輯
│   └── server.js                 # Express + RPC 代理
├── scripts/
│   ├── deploy.js                 # 部署 4 個合約
│   ├── start-chains.sh
│   ├── start-ui.sh
│   ├── auto-stress-test.sh
│   ├── status.sh
│   ├── monitor.sh
│   ├── monitor.js
│   └── check-env.sh
├── stress-test/
│   ├── sender.js                 # 一般模式 + TOD 分析模式
│   └── report-generator.js       # Excel 報表（5 sheets）
├── hardhat.config.js
├── package.json
├── logs/
└── reports/
```

---

## Step 0：環境檢測

### scripts/check-env.sh

```bash
#!/bin/bash
set -e
NEED_NODE_UPGRADE=false
echo "=========================================="
echo " Environment Check & Auto-Install"
echo "=========================================="

echo "[Step 1] Updating apt..."
sudo apt-get update -qq

echo "[Step 2] Basic tools..."
for pkg in curl wget git build-essential python3; do
  dpkg -s "$pkg" &>/dev/null && echo "[OK]  $pkg" || { echo "[INSTALL] $pkg"; sudo apt-get install -y "$pkg"; }
done

echo "[Step 3] Node.js..."
if command -v node &>/dev/null; then
  NODE_VER=$(node -e "process.stdout.write(process.version)" | sed 's/v//' | cut -d. -f1)
  [ "$NODE_VER" -lt 18 ] && NEED_NODE_UPGRADE=true && echo "[UPGRADE] Node.js $(node --version) < 18" || echo "[OK]  Node.js $(node --version)"
else
  NEED_NODE_UPGRADE=true
fi
if [ "$NEED_NODE_UPGRADE" = true ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "[Step 4] npm..." && command -v npm &>/dev/null && echo "[OK]  npm $(npm --version)" || sudo apt-get install -y npm
echo "[Step 5] jq, lsof..."
command -v jq   &>/dev/null || sudo apt-get install -y jq
command -v lsof &>/dev/null || sudo apt-get install -y lsof

echo "[Step 6] npm packages..."
PACKAGES=(hardhat web3 express ws dotenv axios exceljs dayjs)
for pkg in "${PACKAGES[@]}"; do
  node -e "require('$pkg')" 2>/dev/null && echo "[OK]  $pkg" || npm install "$pkg"
done
node -e "require('@nomicfoundation/hardhat-toolbox')" 2>/dev/null || npm install --save-dev @nomicfoundation/hardhat-toolbox

echo "=========================================="
echo " Node.js : $(node --version) | npm: $(npm --version)"
echo " All dependencies satisfied."
echo "=========================================="
```

---

## Step 1：初始化專案

```bash
mkdir -p crosschain-project/{contracts/{ChainA,ChainB},scripts,oracle,ui,stress-test,logs,reports}
cd crosschain-project
npm init -y
npm install web3 express ws dotenv axios exceljs dayjs
npm install "p-limit@^3.1.0"
npm install --save-dev hardhat @nomicfoundation/hardhat-toolbox
```

### package.json

```json
{
  "name": "crosschain-lab",
  "version": "1.0.0",
  "scripts": {
    "start:chains": "bash scripts/start-chains.sh",
    "start:ui":    "bash scripts/start-ui.sh",
    "stress-test": "bash scripts/auto-stress-test.sh",
    "oracle":      "node oracle/oracle.js"
  },
  "dependencies": {
    "axios":   "^1.6.0",
    "dayjs":   "^1.11.10",
    "dotenv":  "^16.3.1",
    "exceljs": "^4.4.0",
    "express": "^4.18.2",
    "p-limit": "^3.1.0",
    "web3":    "^4.3.0",
    "ws":      "^8.16.0"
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
module.exports = {
  solidity: "0.8.20",
  networks: {
    chainA: { url: "http://127.0.0.1:8545", chainId: 1337 },
    chainB: { url: "http://127.0.0.1:8546", chainId: 1338 },
  },
};
```

---

## Step 3：Solidity 智能合約

兩個合約都是通用的，每條鏈各部署一份 LockBridge + ReleaseBridge，共 4 個合約。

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

    modifier onlyOwner()   { require(msg.sender == owner, "Not owner"); _; }
    modifier noReentrant() { require(!locked, "Reentrant call"); locked = true; _; locked = false; }

    constructor() { owner = msg.sender; }

    function lockAndBridge(address targetAddress) external payable noReentrant {
        require(msg.value > 0, "Amount must be > 0");
        require(targetAddress != address(0), "Invalid target");

        uint256 currentNonce = nextNonce++;
        bytes32 requestId = keccak256(
            abi.encodePacked(msg.sender, msg.value, currentNonce, block.timestamp)
        );

        require(!processedRequests[requestId], "Duplicate request");
        processedRequests[requestId] = true;

        lockRecords[requestId] = LockRecord({
            sender: msg.sender, amount: msg.value,
            nonce: currentNonce, timestamp: block.timestamp, released: false
        });

        emit CrossChainRequest(requestId, msg.sender, msg.value, currentNonce, targetAddress);
        emit LockConfirmed(requestId);
    }

    function confirmRelease(bytes32 requestId) external onlyOwner {
        require(lockRecords[requestId].sender != address(0), "Request not found");
        lockRecords[requestId].released = true;
    }

    function getBalance() external view returns (uint256) { return address(this).balance; }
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

    modifier onlyOracle() { require(msg.sender == oracle, "Not oracle"); _; }

    constructor(address _oracle) { oracle = _oracle; }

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
    function getBalance() external view returns (uint256) { return address(this).balance; }
    receive() external payable {}
}
```

### contracts/ChainA/Migrations.sol 與 contracts/ChainB/Migrations.sol（相同內容）

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Migrations {
    address public owner;
    uint public last_completed_migration;
    constructor() { owner = msg.sender; }
    function setCompleted(uint completed) public { last_completed_migration = completed; }
}
```

---

## Step 4：部署腳本

### scripts/deploy.js

> **重要**：不使用 Truffle。`deployTo` 接受 `artifactDir` 參數，讓同一份合約可部署到不同鏈。

```javascript
/**
 * deploy.js — 部署四個合約（雙向橋接）
 * Chain A: LockBridge (A→B 鎖定) + ReleaseBridge (B→A 釋放)
 * Chain B: ReleaseBridge (A→B 釋放) + LockBridge (B→A 鎖定)
 */
const { ethers } = require("hardhat");
const fs   = require("fs");
const path = require("path");

function buildArtifact(contractName, abi, bytecode, networkId, address, txHash) {
  return {
    contractName, abi, bytecode,
    networks: { [networkId]: { address, transactionHash: txHash } },
  };
}

async function deployTo(rpcUrl, networkId, contractName, artifactDir, constructorArgs = []) {
  console.log(`\n[Deploy] ${contractName} → ${rpcUrl} (networkId ${networkId})`);
  const artifactPath = path.join(
    __dirname, "../artifacts/contracts",
    artifactDir, `${contractName}.sol`, `${contractName}.json`
  );
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const signer   = await provider.getSigner();
  const factory  = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
  const contract = await factory.deploy(...constructorArgs);
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  const txHash  = contract.deploymentTransaction()?.hash ?? "";
  console.log(`[Deploy] ${contractName} at: ${address}`);
  return { address, txHash, abi: artifact.abi, bytecode: artifact.bytecode };
}

async function fundReleaseBridge(rpcUrl, address, amountEth) {
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const signer   = await provider.getSigner();
  const tx = await signer.sendTransaction({ to: address, value: ethers.parseEther(amountEth) });
  await tx.wait();
  const bal = await provider.getBalance(address);
  console.log(`[Deploy] ReleaseBridge balance: ${ethers.formatEther(bal)} ETH`);
}

async function main() {
  const CHAIN_A_URL = "http://127.0.0.1:8545";
  const CHAIN_B_URL = "http://127.0.0.1:8546";
  const BUILD_A = path.join(__dirname, "../build/chainA");
  const BUILD_B = path.join(__dirname, "../build/chainB");
  fs.mkdirSync(BUILD_A, { recursive: true });
  fs.mkdirSync(BUILD_B, { recursive: true });

  const provA  = new ethers.JsonRpcProvider(CHAIN_A_URL);
  const provB  = new ethers.JsonRpcProvider(CHAIN_B_URL);
  const netIdA = (await provA.getNetwork()).chainId.toString();
  const netIdB = (await provB.getNetwork()).chainId.toString();
  console.log(`[Deploy] Chain A networkId: ${netIdA}`);
  console.log(`[Deploy] Chain B networkId: ${netIdB}`);

  const oracleAddrA = await (await provA.getSigner()).getAddress();
  const oracleAddrB = await (await provB.getSigner()).getAddress();

  // Chain A: LockBridge (A→B 鎖定) + ReleaseBridge (B→A 釋放, oracle=A account[0])
  const lockA = await deployTo(CHAIN_A_URL, netIdA, "LockBridge", "ChainA");
  fs.writeFileSync(path.join(BUILD_A, "LockBridge.json"),
    JSON.stringify(buildArtifact("LockBridge", lockA.abi, lockA.bytecode, netIdA, lockA.address, lockA.txHash), null, 2));

  const releaseA = await deployTo(CHAIN_A_URL, netIdA, "ReleaseBridge", "ChainB", [oracleAddrA]);
  fs.writeFileSync(path.join(BUILD_A, "ReleaseBridge.json"),
    JSON.stringify(buildArtifact("ReleaseBridge", releaseA.abi, releaseA.bytecode, netIdA, releaseA.address, releaseA.txHash), null, 2));

  // Chain B: ReleaseBridge (A→B 釋放, oracle=B account[0]) + LockBridge (B→A 鎖定)
  const releaseB = await deployTo(CHAIN_B_URL, netIdB, "ReleaseBridge", "ChainB", [oracleAddrB]);
  fs.writeFileSync(path.join(BUILD_B, "ReleaseBridge.json"),
    JSON.stringify(buildArtifact("ReleaseBridge", releaseB.abi, releaseB.bytecode, netIdB, releaseB.address, releaseB.txHash), null, 2));

  const lockB = await deployTo(CHAIN_B_URL, netIdB, "LockBridge", "ChainA");
  fs.writeFileSync(path.join(BUILD_B, "LockBridge.json"),
    JSON.stringify(buildArtifact("LockBridge", lockB.abi, lockB.bytecode, netIdB, lockB.address, lockB.txHash), null, 2));

  // 各預存 100 ETH
  console.log(`\n[Deploy] Funding ReleaseBridge on Chain B with 100 ETH...`);
  await fundReleaseBridge(CHAIN_B_URL, releaseB.address, "100");
  console.log(`\n[Deploy] Funding ReleaseBridge on Chain A with 100 ETH...`);
  await fundReleaseBridge(CHAIN_A_URL, releaseA.address, "100");

  console.log("\n==========================================");
  console.log(` LockBridge    (Chain A): ${lockA.address}   ← A→B 鎖定`);
  console.log(` ReleaseBridge (Chain A): ${releaseA.address}   ← B→A 釋放`);
  console.log(` ReleaseBridge (Chain B): ${releaseB.address}   ← A→B 釋放`);
  console.log(` LockBridge    (Chain B): ${lockB.address}   ← B→A 鎖定`);
  console.log("==========================================\n");
}

main().catch(err => { console.error("[Deploy] Error:", err.message); process.exit(1); });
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
class LockQueue {
  constructor() { this.queue = []; this.processing = false; }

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
    try { resolve(await task()); }
    catch (err) { reject(err); }
    finally { this.processing = false; this._processNext(); }
  }

  get pendingCount() { return this.queue.length; }
}
module.exports = LockQueue;
```

### oracle/oracle.js

> **重要**：兩條鏈都用 WebSocket（訂閱事件 + 發送交易）。兩個獨立佇列互不阻塞。

```javascript
require("dotenv").config({ path: __dirname + "/.env" });
const { Web3 } = require("web3");
const LockQueue = require("./lockQueue");
const fs   = require("fs");
const path = require("path");

const CHAIN_A_URL    = process.env.CHAIN_A_URL || "http://127.0.0.1:8545";
const CHAIN_B_URL    = process.env.CHAIN_B_URL || "http://127.0.0.1:8546";
const WS_CHAIN_A_URL = CHAIN_A_URL.replace("http://", "ws://").replace("https://", "wss://");
const WS_CHAIN_B_URL = CHAIN_B_URL.replace("http://", "ws://").replace("https://", "wss://");

const webA = new Web3(new Web3.providers.WebsocketProvider(WS_CHAIN_A_URL));
const webB = new Web3(new Web3.providers.WebsocketProvider(WS_CHAIN_B_URL));

function loadContract(buildPath, web3Instance) {
  const artifact  = JSON.parse(fs.readFileSync(buildPath, "utf8"));
  const networkIds = Object.keys(artifact.networks);
  if (networkIds.length === 0) throw new Error(`No deployed network in ${buildPath}`);
  const address = artifact.networks[networkIds[networkIds.length - 1]].address;
  return new web3Instance.eth.Contract(artifact.abi, address);
}

let lockBridgeA, releaseBridgeA, lockBridgeB, releaseBridgeB;
let oracleAccountA, oracleAccountB;
const queueAtoB = new LockQueue();
const queueBtoA = new LockQueue();

async function init() {
  console.log("[Oracle] Initializing bidirectional oracle...");

  lockBridgeA    = loadContract(path.join(__dirname, "../build/chainA/LockBridge.json"),    webA);
  releaseBridgeA = loadContract(path.join(__dirname, "../build/chainA/ReleaseBridge.json"), webA);
  lockBridgeB    = loadContract(path.join(__dirname, "../build/chainB/LockBridge.json"),    webB);
  releaseBridgeB = loadContract(path.join(__dirname, "../build/chainB/ReleaseBridge.json"), webB);

  oracleAccountA = (await webA.eth.getAccounts())[0];
  oracleAccountB = (await webB.eth.getAccounts())[0];
  console.log(`[Oracle] Oracle A: ${oracleAccountA}`);
  console.log(`[Oracle] Oracle B: ${oracleAccountB}`);

  // A→B：訂閱 Chain A，釋放到 Chain B
  const subA = await lockBridgeA.events.CrossChainRequest({ fromBlock: "latest" });
  subA.on("data", (event) => {
    const { requestId, amount, nonce, targetAddress } = event.returnValues;
    console.log(`[Oracle A→B] CrossChainRequest | nonce=${nonce} requestId=${requestId.slice(0, 10)}...`);
    queueAtoB.enqueue(() => processReleaseOnB(requestId, targetAddress, amount, nonce))
      .catch(err => console.error("[Oracle A→B] Queue error:", err.message));
  });
  subA.on("error", (err) => console.error("[Oracle A→B] Event error:", err.message));

  // B→A：訂閱 Chain B，釋放到 Chain A
  const subB = await lockBridgeB.events.CrossChainRequest({ fromBlock: "latest" });
  subB.on("data", (event) => {
    const { requestId, amount, nonce, targetAddress } = event.returnValues;
    console.log(`[Oracle B→A] CrossChainRequest | nonce=${nonce} requestId=${requestId.slice(0, 10)}...`);
    queueBtoA.enqueue(() => processReleaseOnA(requestId, targetAddress, amount, nonce))
      .catch(err => console.error("[Oracle B→A] Queue error:", err.message));
  });
  subB.on("error", (err) => console.error("[Oracle B→A] Event error:", err.message));

  console.log("[Oracle] Listening on both chains...");
}

async function processReleaseOnB(requestId, recipient, amount, nonce) {
  console.log(`[Oracle A→B] Releasing on Chain B | nonce=${nonce} to=${recipient}`);
  try {
    const gas = await releaseBridgeB.methods.release(requestId, recipient, amount, nonce)
      .estimateGas({ from: oracleAccountB });
    const tx = await releaseBridgeB.methods.release(requestId, recipient, amount, nonce)
      .send({ from: oracleAccountB, gas: Math.ceil(Number(gas) * 1.2) });
    console.log(`[Oracle A→B] Released | txHash=${tx.transactionHash}`);
    await lockBridgeA.methods.confirmRelease(requestId).send({ from: oracleAccountA, gas: 100000 });
    return tx;
  } catch (err) {
    console.error(`[Oracle A→B] Release failed | nonce=${nonce}:`, err.message);
    throw err;
  }
}

async function processReleaseOnA(requestId, recipient, amount, nonce) {
  console.log(`[Oracle B→A] Releasing on Chain A | nonce=${nonce} to=${recipient}`);
  try {
    const gas = await releaseBridgeA.methods.release(requestId, recipient, amount, nonce)
      .estimateGas({ from: oracleAccountA });
    const tx = await releaseBridgeA.methods.release(requestId, recipient, amount, nonce)
      .send({ from: oracleAccountA, gas: Math.ceil(Number(gas) * 1.2) });
    console.log(`[Oracle B→A] Released | txHash=${tx.transactionHash}`);
    await lockBridgeB.methods.confirmRelease(requestId).send({ from: oracleAccountB, gas: 100000 });
    return tx;
  } catch (err) {
    console.error(`[Oracle B→A] Release failed | nonce=${nonce}:`, err.message);
    throw err;
  }
}

init().catch(console.error);
```

---

## Step 6：使用者介面

### ui/server.js

```javascript
const express = require("express");
const path    = require("path");
const http    = require("http");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname)));
app.use("/build", express.static(path.join(__dirname, "../build")));

app.get("/web3.min.js", (req, res) => {
  res.sendFile(path.join(__dirname, "../node_modules/web3/dist/web3.min.js"));
});

function rpcProxy(targetPort) {
  return (req, res) => {
    const body = JSON.stringify(req.body);
    const proxyReq = http.request(
      { hostname: "127.0.0.1", port: targetPort, path: "/", method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } },
      (proxyRes) => { res.status(proxyRes.statusCode); res.set("Content-Type", "application/json"); proxyRes.pipe(res); }
    );
    proxyReq.on("error", (err) => res.status(502).json({ error: `Chain proxy error: ${err.message}` }));
    proxyReq.write(body);
    proxyReq.end();
  };
}

app.post("/rpc/chainA", rpcProxy(8545));
app.post("/rpc/chainB", rpcProxy(8546));

app.listen(3000, () => {
  console.log("[UI] Server running at http://localhost:3000");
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
    header { background: linear-gradient(135deg, #1e40af, #7c3aed); padding: 20px 40px; display: flex; align-items: center; gap: 16px; }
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
    .info-row .balance-release { color: #fb923c; font-weight: 600; }
    .divider { border: none; border-top: 1px solid #334155; margin: 10px 0; }
    .form-card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px; margin-bottom: 28px; }
    .form-card h2 { font-size: 1rem; font-weight: 600; color: #94a3b8; margin-bottom: 18px; text-transform: uppercase; }
    .direction-row { display: flex; align-items: center; gap: 12px; margin-bottom: 20px; padding: 14px 16px; background: #0f172a; border-radius: 8px; border: 1px solid #334155; }
    .direction-label { font-size: 0.85rem; color: #64748b; white-space: nowrap; }
    .dir-btn { padding: 8px 20px; border: 2px solid transparent; border-radius: 6px; font-size: 0.88rem; font-weight: 600; cursor: pointer; transition: all 0.2s; background: #1e293b; color: #94a3b8; }
    .dir-btn.active-a { background: #1d4ed8; color: #bfdbfe; border-color: #3b82f6; }
    .dir-btn.active-b { background: #6d28d9; color: #ddd6fe; border-color: #a78bfa; }
    .dir-arrow { font-size: 1.2rem; color: #475569; }
    .dir-chain-label { font-size: 0.9rem; font-weight: 700; }
    .dir-chain-a { color: #60a5fa; }
    .dir-chain-b { color: #a78bfa; }
    .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 16px; }
    label { display: block; font-size: 0.82rem; color: #94a3b8; margin-bottom: 6px; }
    input, select { width: 100%; padding: 10px 14px; background: #0f172a; border: 1px solid #334155; border-radius: 8px; color: #e2e8f0; font-size: 0.9rem; outline: none; transition: border-color 0.2s; }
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
    .pill-pending { background: #1e3a5f; color: #93c5fd; }
    .pill-success { background: #14532d; color: #86efac; }
    .pill-failed  { background: #450a0a; color: #fca5a5; }
    .dir-pill-atob { background: #1d4ed8; color: #bfdbfe; padding: 2px 8px; border-radius: 99px; font-size: 0.72rem; font-weight: 600; }
    .dir-pill-btoa { background: #6d28d9; color: #ddd6fe; padding: 2px 8px; border-radius: 99px; font-size: 0.72rem; font-weight: 600; }
    .hash { font-family: monospace; color: #a5f3fc; }
    .empty-state { text-align: center; padding: 40px; color: #475569; }
    .refresh-btn { float: right; padding: 6px 14px; font-size: 0.8rem; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>⛓ Cross-Chain Lab</h1>
      <div class="subtitle">雙向跨鏈交易測試實驗環境 — Chain A (8545) ↔ Chain B (8546)</div>
    </div>
  </header>
  <div class="container">
    <div class="grid">
      <div class="card">
        <h2>Chain A <span class="badge badge-a">port 8545</span></h2>
        <div class="info-row"><span class="label">合約地址 (LockBridge)</span><span class="value" id="addrLockA">載入中...</span></div>
        <div class="info-row"><span class="label">LockBridge 鎖定餘額</span><span class="value balance" id="balLockA">—</span></div>
        <div class="info-row"><span class="label">LockBridge Nonce</span><span class="value" id="nonceA">—</span></div>
        <hr class="divider" />
        <div class="info-row"><span class="label">合約地址 (ReleaseBridge)</span><span class="value" id="addrReleaseA">載入中...</span></div>
        <div class="info-row"><span class="label">ReleaseBridge 可用餘額</span><span class="value balance-release" id="balReleaseA">—</span></div>
        <hr class="divider" />
        <div class="info-row"><span class="label">帳號餘額 (account[0])</span><span class="value balance" id="accBalA">—</span></div>
      </div>
      <div class="card">
        <h2>Chain B <span class="badge badge-b">port 8546</span></h2>
        <div class="info-row"><span class="label">合約地址 (ReleaseBridge)</span><span class="value" id="addrReleaseB">載入中...</span></div>
        <div class="info-row"><span class="label">ReleaseBridge 可用餘額</span><span class="value balance-release" id="balReleaseB">—</span></div>
        <hr class="divider" />
        <div class="info-row"><span class="label">合約地址 (LockBridge)</span><span class="value" id="addrLockB">載入中...</span></div>
        <div class="info-row"><span class="label">LockBridge 鎖定餘額</span><span class="value balance" id="balLockB">—</span></div>
        <div class="info-row"><span class="label">LockBridge Nonce</span><span class="value" id="nonceB">—</span></div>
        <hr class="divider" />
        <div class="info-row"><span class="label">帳號餘額 (account[0])</span><span class="value balance" id="accBalB">—</span></div>
      </div>
    </div>

    <div class="form-card">
      <h2>發送跨鏈交易</h2>
      <div class="direction-row">
        <span class="direction-label">交易方向：</span>
        <span class="dir-chain-label dir-chain-a">Chain A</span>
        <span class="dir-arrow">→</span>
        <span class="dir-chain-label dir-chain-b">Chain B</span>
        <button class="dir-btn active-a" id="dirBtnAtoB" onclick="setDirection('AtoB')">A → B</button>
        <button class="dir-btn" id="dirBtnBtoA" onclick="setDirection('BtoA')">B → A</button>
      </div>
      <div class="form-row">
        <div>
          <label id="labelSender">發送帳號 (Chain A)</label>
          <select id="senderSelect"></select>
        </div>
        <div>
          <label id="labelTarget">目標地址 (Chain B)</label>
          <select id="targetSelect"></select>
        </div>
      </div>
      <div class="form-row">
        <div>
          <label>金額 (ETH)</label>
          <input type="number" id="amountInput" value="0.01" min="0.001" step="0.001" />
        </div>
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
      <h2>交易記錄<button class="btn btn-secondary refresh-btn" onclick="renderTable()">刷新</button></h2>
      <div style="overflow-x:auto; margin-top:16px;">
        <table>
          <thead>
            <tr><th>#</th><th>方向</th><th>Nonce</th><th>狀態</th><th>發送地址</th><th>目標地址</th><th>金額 (ETH)</th><th>TxHash</th><th>時間</th></tr>
          </thead>
          <tbody id="txTableBody">
            <tr><td colspan="9" class="empty-state">尚無交易記錄</td></tr>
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
let lockBridgeA, releaseBridgeA, lockBridgeB, releaseBridgeB;
let accountsA = [], accountsB = [];
const txHistory = [];
let direction = "AtoB";

async function init() {
  try {
    web3A = new Web3("http://localhost:3000/rpc/chainA");
    web3B = new Web3("http://localhost:3000/rpc/chainB");

    const [abiLockA, abiReleaseA, abiReleaseB, abiLockB] = await Promise.all([
      fetch("/build/chainA/LockBridge.json").then(r => r.json()),
      fetch("/build/chainA/ReleaseBridge.json").then(r => r.json()),
      fetch("/build/chainB/ReleaseBridge.json").then(r => r.json()),
      fetch("/build/chainB/LockBridge.json").then(r => r.json()),
    ]);

    function getAddr(artifact) {
      const ids = Object.keys(artifact.networks);
      if (!ids.length) throw new Error("合約尚未部署，請先執行 start-chains.sh");
      return artifact.networks[ids[ids.length - 1]].address;
    }

    lockBridgeA    = new web3A.eth.Contract(abiLockA.abi,    getAddr(abiLockA));
    releaseBridgeA = new web3A.eth.Contract(abiReleaseA.abi, getAddr(abiReleaseA));
    releaseBridgeB = new web3B.eth.Contract(abiReleaseB.abi, getAddr(abiReleaseB));
    lockBridgeB    = new web3B.eth.Contract(abiLockB.abi,    getAddr(abiLockB));

    document.getElementById("addrLockA").textContent    = getAddr(abiLockA);
    document.getElementById("addrReleaseA").textContent = getAddr(abiReleaseA);
    document.getElementById("addrReleaseB").textContent = getAddr(abiReleaseB);
    document.getElementById("addrLockB").textContent    = getAddr(abiLockB);

    accountsA = await web3A.eth.getAccounts();
    accountsB = await web3B.eth.getAccounts();
    populateSelects();
    await refreshBalances();
    setStatus("idle", "就緒，等待操作...");
  } catch (err) {
    setStatus("error", `初始化失敗：${err.message}`);
    ["addrLockA","addrReleaseA","addrReleaseB","addrLockB"].forEach(id => {
      document.getElementById(id).textContent = "連線失敗";
    });
  }
}

function setDirection(dir) {
  direction = dir;
  document.getElementById("dirBtnAtoB").className = dir === "AtoB" ? "dir-btn active-a" : "dir-btn";
  document.getElementById("dirBtnBtoA").className = dir === "BtoA" ? "dir-btn active-b" : "dir-btn";
  populateSelects();
}

function populateSelects() {
  const senderSel   = document.getElementById("senderSelect");
  const targetSel   = document.getElementById("targetSelect");
  const labelSender = document.getElementById("labelSender");
  const labelTarget = document.getElementById("labelTarget");
  if (direction === "AtoB") {
    labelSender.textContent = "發送帳號 (Chain A)";
    labelTarget.textContent = "目標地址 (Chain B)";
    senderSel.innerHTML = accountsA.map((a,i) => `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`).join("");
    targetSel.innerHTML = accountsB.map((a,i) => `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`).join("");
  } else {
    labelSender.textContent = "發送帳號 (Chain B)";
    labelTarget.textContent = "目標地址 (Chain A)";
    senderSel.innerHTML = accountsB.map((a,i) => `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`).join("");
    targetSel.innerHTML = accountsA.map((a,i) => `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`).join("");
  }
}

async function refreshBalances() {
  try {
    const [balLockA, balReleaseA, nonceA, balReleaseB, balLockB, nonceB, accBalA, accBalB] =
      await Promise.all([
        lockBridgeA.methods.getBalance().call(),
        releaseBridgeA.methods.getBalance().call(),
        lockBridgeA.methods.nextNonce().call(),
        releaseBridgeB.methods.getBalance().call(),
        lockBridgeB.methods.getBalance().call(),
        lockBridgeB.methods.nextNonce().call(),
        accountsA.length ? web3A.eth.getBalance(accountsA[0]) : Promise.resolve("0"),
        accountsB.length ? web3B.eth.getBalance(accountsB[0]) : Promise.resolve("0"),
      ]);
    const fmt = (v, w) => parseFloat(w.utils.fromWei(v.toString(), "ether")).toFixed(4) + " ETH";
    document.getElementById("balLockA").textContent    = fmt(balLockA, web3A);
    document.getElementById("balReleaseA").textContent = fmt(balReleaseA, web3A);
    document.getElementById("nonceA").textContent      = nonceA.toString();
    document.getElementById("balReleaseB").textContent = fmt(balReleaseB, web3B);
    document.getElementById("balLockB").textContent    = fmt(balLockB, web3B);
    document.getElementById("nonceB").textContent      = nonceB.toString();
    document.getElementById("accBalA").textContent     = fmt(accBalA, web3A);
    document.getElementById("accBalB").textContent     = fmt(accBalB, web3B);
  } catch (err) { console.error("[UI] refreshBalances error:", err.message); }
}

async function sendTx() {
  const sender    = document.getElementById("senderSelect").value;
  const target    = document.getElementById("targetSelect").value;
  const amountEth = document.getElementById("amountInput").value;
  if (!sender || !target || !amountEth) { setStatus("error", "請填寫所有欄位"); return; }

  const btn = document.getElementById("sendBtn");
  btn.disabled = true;
  const isAtoB     = direction === "AtoB";
  const web3Src    = isAtoB ? web3A : web3B;
  const lockBridge = isAtoB ? lockBridgeA : lockBridgeB;
  setStatus("pending", `<span class="spinner"></span> 正在發送交易至 ${isAtoB ? "Chain A" : "Chain B"}...`);

  const t0 = Date.now();
  try {
    const tx = await lockBridge.methods.lockAndBridge(target)
      .send({ from: sender, value: web3Src.utils.toWei(amountEth, "ether"), gas: 200000 });
    const latency = Date.now() - t0;
    const logs = tx.events?.CrossChainRequest?.returnValues;
    txHistory.unshift({
      index: txHistory.length + 1, direction,
      nonce:  logs?.nonce?.toString() || "—",
      status: "success", sender, target, amount: amountEth,
      txHash: tx.transactionHash,
      timestamp: new Date().toLocaleString("zh-TW"), latency,
    });
    setStatus("success", `交易成功！[${isAtoB ? "A→B" : "B→A"}] TxHash: ${tx.transactionHash.slice(0,16)}... | 延遲: ${latency}ms`);
    renderTable();
    await refreshBalances();
  } catch (err) {
    txHistory.unshift({
      index: txHistory.length + 1, direction, nonce: "—", status: "failed",
      sender, target, amount: amountEth, txHash: "—",
      timestamp: new Date().toLocaleString("zh-TW"), latency: Date.now() - t0,
    });
    setStatus("error", `交易失敗：${err.message.slice(0, 100)}`);
    renderTable();
  } finally { btn.disabled = false; }
}

function renderTable() {
  const tbody = document.getElementById("txTableBody");
  if (!txHistory.length) { tbody.innerHTML = '<tr><td colspan="9" class="empty-state">尚無交易記錄</td></tr>'; return; }
  tbody.innerHTML = txHistory.map(r => {
    const dirPill = r.direction === "AtoB"
      ? '<span class="dir-pill-atob">A→B</span>'
      : '<span class="dir-pill-btoa">B→A</span>';
    return `<tr>
      <td>${r.index}</td><td>${dirPill}</td><td>${r.nonce}</td>
      <td><span class="status-pill pill-${r.status}">${r.status}</span></td>
      <td class="hash">${r.sender.slice(0,8)}...${r.sender.slice(-4)}</td>
      <td class="hash">${r.target.slice(0,8)}...${r.target.slice(-4)}</td>
      <td>${r.amount} ETH</td>
      <td class="hash">${r.txHash !== "—" ? r.txHash.slice(0,16) + "..." : "—"}</td>
      <td>${r.timestamp}</td>
    </tr>`;
  }).join("");
}

function setStatus(type, html) {
  document.getElementById("statusBar").className = `status-bar status-${type}`;
  document.getElementById("statusText").innerHTML = html;
}

window.addEventListener("DOMContentLoaded", init);
```

---

## Step 7：壓力測試

### stress-test/sender.js

> **重要**：
> - TOD 模式需 `hardhat_setAutomine` + `hardhat_mine`，需 Node.js v18+ 內建 `fetch`
> - `getGasPriceWithRetry()` 防止 ECONNRESET crash
> - 主迴圈 try/catch 跳過連線錯誤批次，不中斷整個測試

```javascript
const { Web3 } = require("web3");
const fs   = require("fs");
const path = require("path");
const ReportGenerator = require("./report-generator");

process.on("uncaughtException", (err) => {
  const msg = err.message || "";
  if (err.code === "ECONNRESET" || msg.includes("socket hang up") ||
      msg.includes("ECONNRESET") || msg.includes("ECONNREFUSED") || err.type === "system") return;
  console.error("[Stress] Uncaught exception:", msg);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  const msg = reason?.message || String(reason);
  if (msg.includes("ECONNRESET") || msg.includes("socket hang up") || msg.includes("ECONNREFUSED")) return;
  console.error("[Stress] Unhandled rejection:", msg);
});

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { args[argv[i].slice(2)] = argv[i + 1]; i++; }
  }
  return args;
}
const args        = parseArgs(process.argv.slice(2));
const DURATION_MS = (parseInt(args.duration)   || 60)    * 1000;
const CONCURRENCY = parseInt(args.concurrency) || 10;
const AMOUNT_ETH  = args.amount               || "0.001";
const REPORT_DIR  = args["report-dir"]        || "./reports";
const DIRECTION   = args.direction            || "AtoB";
const TOD_MODE    = args["tod-mode"] === "true" || args["tod-mode"] === "1";
const GAS_STEP    = parseInt(args["gas-step"] || "1");

async function hardhatRpc(url, method, params = []) {
  const res  = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(`hardhatRpc(${method}): ${json.error.message}`);
  return json.result;
}

function isConnErr(err) {
  const msg = err?.message || "";
  return err?.code === "ECONNRESET" || err?.type === "system" ||
    msg.includes("ECONNRESET") || msg.includes("socket hang up") || msg.includes("ECONNREFUSED");
}

async function getGasPriceWithRetry(web3Src, maxRetry = 5) {
  for (let i = 0; i < maxRetry; i++) {
    try { return BigInt(await web3Src.eth.getGasPrice()); }
    catch (err) {
      if (isConnErr(err) && i < maxRetry - 1) {
        await new Promise(r => setTimeout(r, 200 * (i + 1)));
        continue;
      }
      throw err;
    }
  }
}

async function main() {
  const web3A = new Web3("http://127.0.0.1:8545");
  const web3B = new Web3("http://127.0.0.1:8546");
  const accountsA = await web3A.eth.getAccounts();
  const accountsB = await web3B.eth.getAccounts();

  const isAtoB  = DIRECTION !== "BtoA";
  const srcUrl  = isAtoB ? "http://127.0.0.1:8545" : "http://127.0.0.1:8546";
  const web3Src = isAtoB ? web3A : web3B;
  const senders = isAtoB ? accountsA : accountsB;
  const targets = isAtoB ? accountsB : accountsA;

  const lockPath = isAtoB
    ? path.join(__dirname, "../build/chainA/LockBridge.json")
    : path.join(__dirname, "../build/chainB/LockBridge.json");
  const artifact   = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const netIds     = Object.keys(artifact.networks);
  const lockAddr   = artifact.networks[netIds[netIds.length - 1]].address;
  const lockBridge = new web3Src.eth.Contract(artifact.abi, lockAddr);

  console.log("==========================================");
  console.log(` 跨鏈壓力測試 ${TOD_MODE ? "[TOD Analysis Mode]" : "[Normal Mode]"}`);
  console.log(`  方向: ${isAtoB ? "A→B" : "B→A"} | Duration: ${DURATION_MS/1000}s | Concurrency: ${CONCURRENCY}`);
  if (TOD_MODE) console.log(`  Gas Step: +${GAS_STEP} Gwei/筆（批內遞增，模擬 TOD 重排）`);
  console.log("==========================================\n");

  const allResults = [];
  const startTime  = Date.now();
  let batchId = 0, totalSuccess = 0, totalFail = 0, todReorderCount = 0;

  while (Date.now() - startTime < DURATION_MS) {
    let batchResults;
    try {
      batchResults = TOD_MODE
        ? await runTodBatch(batchId, web3Src, srcUrl, lockBridge, senders, targets)
        : await runNormalBatch(batchId, web3Src, lockBridge, senders, targets);
    } catch (err) {
      if (isConnErr(err)) {
        console.warn(`[Stress] batch=${batchId} conn error, skipping: ${err.message.slice(0,80)}`);
        batchId++;
        await new Promise(r => setTimeout(r, 500));
        continue;
      }
      throw err;
    }

    const ok      = batchResults.filter(r => r.status === "success").length;
    const reorder = batchResults.filter(r => r.todReordered === true).length;
    totalSuccess += ok;
    totalFail    += batchResults.length - ok;
    todReorderCount += reorder;
    allResults.push(...batchResults);

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    const tps     = (totalSuccess / parseFloat(elapsed)).toFixed(2);
    console.log(`[Stress] batch=${String(batchId).padStart(3)} ok=${String(totalSuccess).padStart(4)} fail=${String(totalFail).padStart(3)}${TOD_MODE ? ` reorder=${String(todReorderCount).padStart(4)}` : ""} elapsed=${elapsed}s tps=${tps}`);

    batchId++;
    await new Promise(r => setTimeout(r, 50));
  }

  const totalMs = Date.now() - startTime;
  const totalTx = allResults.length;
  const tps     = (totalSuccess / (totalMs / 1000)).toFixed(3);

  console.log("\n========== Stress Test Summary ==========");
  console.log(`Mode: ${TOD_MODE ? "TOD Analysis" : "Normal"} | Direction: ${isAtoB ? "A→B" : "B→A"}`);
  console.log(`Total: ${totalTx} | Success: ${totalSuccess} | Failed: ${totalFail}`);
  if (TOD_MODE) console.log(`TOD Reordered: ${todReorderCount}/${totalSuccess} (${totalSuccess ? ((todReorderCount/totalSuccess)*100).toFixed(1) : 0}%)`);
  console.log(`TPS: ${tps} | Duration: ${(totalMs/1000).toFixed(2)}s`);
  console.log("=========================================\n");

  await new ReportGenerator().generate(allResults, {
    totalTx, success: totalSuccess, fail: totalFail, durationMs: totalMs,
    tps: parseFloat(tps), concurrency: CONCURRENCY, amountEth: AMOUNT_ETH,
    direction: DIRECTION, todMode: TOD_MODE, gasStep: GAS_STEP,
    todReorderCount, reportDir: REPORT_DIR,
  });
  process.exit(0);
}

async function runTodBatch(batchId, web3Src, srcUrl, lockBridge, senders, targets) {
  const N      = CONCURRENCY;
  const amount = web3Src.utils.toWei(AMOUNT_ETH, "ether");
  const baseGas = await getGasPriceWithRetry(web3Src);
  const stepWei = BigInt(GAS_STEP) * 10n ** 9n;
  const batchT0 = Date.now();

  // tx[0]=最低 gas（提交最早，上鏈最晚），tx[N-1]=最高 gas（上鏈最早）
  const subs = Array.from({ length: N }, (_, i) => ({
    positionInBatch: i,
    gasPrice:     (baseGas + BigInt(i + 1) * stepWei).toString(),
    gasPriceGwei: Number(baseGas / 10n ** 9n) + (i + 1) * GAS_STEP,
    sender: senders[i % senders.length],
    target: targets[i % targets.length],
  }));

  await hardhatRpc(srcUrl, "hardhat_setAutomine", [false]);

  const promiEvents = subs.map(sub =>
    lockBridge.methods.lockAndBridge(sub.target).send({
      from: sub.sender, value: amount, gas: 200000, gasPrice: sub.gasPrice,
    })
  );

  const hashResults = await Promise.allSettled(
    promiEvents.map(pe => new Promise((resolve, reject) => {
      pe.on("transactionHash", resolve);
      pe.on("error", reject);
    }))
  );

  await hardhatRpc(srcUrl, "hardhat_mine", ["0x1"]);
  await hardhatRpc(srcUrl, "hardhat_setAutomine", [true]);

  const receiptResults = await Promise.allSettled(promiEvents);

  const results = subs.map((sub, i) => {
    const hashRes    = hashResults[i];
    const receiptRes = receiptResults[i];
    const receipt    = receiptRes.status === "fulfilled" ? receiptRes.value : null;
    if (hashRes.status === "rejected") {
      return {
        index: batchId * N + i, batchId, positionInBatch: sub.positionInBatch,
        gasPrice: sub.gasPrice, gasPriceGwei: sub.gasPriceGwei,
        status: "failed", error: hashRes.reason?.message?.slice(0, 200) || "Submit failed",
        sender: sub.sender, target: sub.target, amount: AMOUNT_ETH, direction: DIRECTION,
        txHash: null, blockNumber: null, txIndexInBlock: null,
        miningOrder: null, todReordered: null, latency: Date.now() - batchT0,
        timestamp: new Date(batchT0).toISOString(),
      };
    }
    return {
      index: batchId * N + i, batchId, positionInBatch: sub.positionInBatch,
      gasPrice: sub.gasPrice, gasPriceGwei: sub.gasPriceGwei,
      status: receipt ? "success" : "failed",
      error: receiptRes.status === "rejected" ? receiptRes.reason?.message?.slice(0, 200) : null,
      sender: sub.sender, target: sub.target, amount: AMOUNT_ETH, direction: DIRECTION,
      txHash: hashRes.value,
      blockNumber:    receipt ? Number(receipt.blockNumber) : null,
      txIndexInBlock: receipt ? Number(receipt.transactionIndex) : null,
      miningOrder: null, todReordered: null, latency: Date.now() - batchT0,
      timestamp: new Date(batchT0).toISOString(),
    };
  });

  // 分析 TOD 重排：txIndexInBlock 排序 → miningOrder，預期為 positionInBatch 反轉
  const successful = results.filter(r => r.txIndexInBlock !== null)
    .sort((a, b) => a.txIndexInBlock - b.txIndexInBlock);
  successful.forEach((r, miningOrder) => {
    r.miningOrder  = miningOrder;
    r.todReordered = r.positionInBatch !== (N - 1 - miningOrder);
  });

  return results;
}

async function runNormalBatch(batchId, web3Src, lockBridge, senders, targets) {
  const N       = CONCURRENCY;
  const amount  = web3Src.utils.toWei(AMOUNT_ETH, "ether");
  const baseGas = await getGasPriceWithRetry(web3Src);
  const stepWei = BigInt(GAS_STEP) * 10n ** 9n;
  const batchT0 = Date.now();

  const subs = Array.from({ length: N }, (_, i) => ({
    positionInBatch: i,
    gasPrice:     (baseGas + BigInt(i + 1) * stepWei).toString(),
    gasPriceGwei: Number(baseGas / 10n ** 9n) + (i + 1) * GAS_STEP,
    sender: senders[i % senders.length],
    target: targets[i % targets.length],
  }));

  const receiptResults = await Promise.allSettled(
    subs.map(sub => lockBridge.methods.lockAndBridge(sub.target)
      .send({ from: sub.sender, value: amount, gas: 200000, gasPrice: sub.gasPrice }))
  );

  return subs.map((sub, i) => {
    const res     = receiptResults[i];
    const receipt = res.status === "fulfilled" ? res.value : null;
    return {
      index: batchId * N + i, batchId, positionInBatch: sub.positionInBatch,
      gasPrice: sub.gasPrice, gasPriceGwei: sub.gasPriceGwei,
      status: receipt ? "success" : "failed",
      error: res.status === "rejected" ? res.reason?.message?.slice(0, 200) : null,
      sender: sub.sender, target: sub.target, amount: AMOUNT_ETH, direction: DIRECTION,
      txHash:         receipt?.transactionHash ?? null,
      blockNumber:    receipt ? Number(receipt.blockNumber) : null,
      txIndexInBlock: receipt ? Number(receipt.transactionIndex) : null,
      miningOrder: null, todReordered: null, latency: Date.now() - batchT0,
      timestamp: new Date(batchT0).toISOString(),
    };
  });
}

main().catch(err => {
  if (isConnErr(err)) console.error("[Stress] Fatal connection error:", err.message);
  else console.error("[Stress] Fatal error:", err.message);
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

    this._addSummarySheet(workbook, results, summary);
    this._addDetailSheet(workbook, results, summary);
    this._addTpsSheet(workbook, results);
    this._addMinuteSheet(workbook, results);
    if (summary.todMode) this._addTodSheet(workbook, results, summary);

    fs.mkdirSync(summary.reportDir, { recursive: true });
    const filename = `crosschain-report-${dayjs().format("YYYYMMDD-HHmmss")}.xlsx`;
    const filepath = path.join(summary.reportDir, filename);
    await workbook.xlsx.writeFile(filepath);
    console.log(`[Report] Excel saved: ${filepath}`);
    return filepath;
  }

  _addSummarySheet(workbook, results, summary) {
    const sheet = workbook.addWorksheet("摘要 Summary");
    sheet.columns = [
      { header: "項目", key: "key", width: 36 },
      { header: "數值", key: "value", width: 32 },
    ];
    const rows = [
      { key: "測試開始時間",              value: dayjs().format("YYYY-MM-DD HH:mm:ss") },
      { key: "測試模式",                  value: summary.todMode ? "TOD Analysis（暫停 automine）" : "Normal" },
      { key: "交易方向",                  value: summary.direction === "BtoA" ? "B→A" : "A→B" },
      { key: "測試持續時間 (秒)",         value: (summary.durationMs / 1000).toFixed(2) },
      { key: "批次並發數 (CONCURRENCY)",  value: summary.concurrency },
      { key: "Gas Price 遞增步距 (Gwei)", value: summary.gasStep ?? 1 },
      { key: "每筆交易金額 (ETH)",        value: summary.amountEth },
      { key: "總批次數",                  value: Math.ceil(summary.totalTx / summary.concurrency) },
      { key: "總發送交易數",              value: summary.totalTx },
      { key: "成功數",                   value: summary.success },
      { key: "失敗數",                   value: summary.fail },
      { key: "成功率 (%)",               value: ((summary.success / Math.max(summary.totalTx, 1)) * 100).toFixed(2) },
      { key: "平均吞吐量 (TPS)",          value: summary.tps },
      { key: "平均延遲 (ms)",             value: this._avgLatency(results) },
      { key: "最小延遲 (ms)",             value: this._minLatency(results) },
      { key: "最大延遲 (ms)",             value: this._maxLatency(results) },
      { key: "P50 延遲 (ms)",            value: this._percentile(results, 50) },
      { key: "P95 延遲 (ms)",            value: this._percentile(results, 95) },
      { key: "P99 延遲 (ms)",            value: this._percentile(results, 99) },
    ];
    if (summary.todMode) {
      const pct = summary.success ? ((summary.todReorderCount / summary.success) * 100).toFixed(1) : "0.0";
      rows.push(
        { key: "── TOD 分析 ──", value: "" },
        { key: "TOD 重排筆數",   value: summary.todReorderCount },
        { key: "TOD 重排率 (%)", value: pct },
      );
    }
    sheet.addRows(rows);
    this._styleHeader(sheet);
    sheet.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      if (String(row.getCell("key").value || "").startsWith("──")) {
        row.eachCell(cell => {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF334155" } };
          cell.font = { bold: true, color: { argb: "FFFBBF24" } };
        });
      }
    });
  }

  _addDetailSheet(workbook, results, summary) {
    const sheet = workbook.addWorksheet("交易明細 Detail");
    sheet.columns = [
      { header: "#",                  key: "index",           width: 8  },
      { header: "批次 ID",            key: "batchId",         width: 10 },
      { header: "批次內提交序",       key: "positionInBatch", width: 14 },
      { header: "方向",               key: "direction",       width: 8  },
      { header: "時間戳",             key: "timestamp",       width: 24 },
      { header: "狀態",               key: "status",          width: 10 },
      { header: "Gas Price (Gwei)",   key: "gasPriceGwei",    width: 18 },
      { header: "區塊號",             key: "blockNumber",     width: 12 },
      { header: "區塊內 txIndex",     key: "txIndexInBlock",  width: 14 },
      { header: "上鏈順序 (批次內)",  key: "miningOrder",     width: 16 },
      { header: "TOD 重排",           key: "todReordered",    width: 12 },
      { header: "發送地址",           key: "sender",          width: 44 },
      { header: "目標地址",           key: "target",          width: 44 },
      { header: "金額 (ETH)",         key: "amount",          width: 12 },
      { header: "延遲 (ms)",          key: "latency",         width: 12 },
      { header: "TxHash",             key: "txHash",          width: 68 },
      { header: "錯誤訊息",           key: "error",           width: 50 },
    ];
    results.forEach(r => {
      sheet.addRow({
        ...r,
        direction:    r.direction === "BtoA" ? "B→A" : "A→B",
        todReordered: r.todReordered === null ? "N/A" : r.todReordered ? "YES (重排)" : "NO",
      });
    });
    this._styleHeader(sheet);
    sheet.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      const status  = row.getCell("status").value;
      const todCell = row.getCell("todReordered");
      row.getCell("status").fill = {
        type: "pattern", pattern: "solid",
        fgColor: { argb: status === "success" ? "FF90EE90" : "FFFF6B6B" },
      };
      if (String(todCell.value).includes("YES")) {
        todCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFBBF24" } };
        todCell.font = { bold: true, color: { argb: "FF1E293B" } };
      }
    });
  }

  _addTpsSheet(workbook, results) {
    const sheet = workbook.addWorksheet("TPS 統計");
    sheet.columns = [
      { header: "秒數 (Elapsed)", key: "second", width: 16 },
      { header: "成功 TPS",       key: "tps",    width: 14 },
      { header: "該秒總交易",     key: "total",  width: 14 },
      { header: "該秒失敗",       key: "failed", width: 12 },
    ];
    this._calcTpsBySecond(results).forEach(r => sheet.addRow(r));
    this._styleHeader(sheet);
  }

  _addMinuteSheet(workbook, results) {
    const sheet = workbook.addWorksheet("每分鐘交易量");
    sheet.columns = [
      { header: "分鐘 (Elapsed min)", key: "minute",      width: 20 },
      { header: "成功筆數",           key: "success",     width: 14 },
      { header: "失敗筆數",           key: "failed",      width: 14 },
      { header: "總筆數",             key: "total",       width: 12 },
      { header: "成功率 (%)",         key: "successRate", width: 14 },
      { header: "平均延遲 (ms)",      key: "avgLatency",  width: 16 },
      { header: "累計成功",           key: "cumSuccess",  width: 14 },
      { header: "累計總計",           key: "cumTotal",    width: 14 },
    ];
    this._styleHeader(sheet);

    const data = this._calcByMinute(results);
    let cumSuccess = 0, cumTotal = 0;
    data.forEach(r => {
      cumSuccess += r.success;
      cumTotal   += r.total;
      const row = sheet.addRow({
        minute:      r.minute,
        success:     r.success,
        failed:      r.failed,
        total:       r.total,
        successRate: r.total ? ((r.success / r.total) * 100).toFixed(1) : "0.0",
        avgLatency:  r.avgLatency,
        cumSuccess,
        cumTotal,
      });
      const rateVal = parseFloat(row.getCell("successRate").value);
      if (rateVal < 80) {
        row.getCell("successRate").fill = {
          type: "pattern", pattern: "solid", fgColor: { argb: "FFFBBF24" },
        };
      }
    });

    const lastRow = data.length + 1;
    sheet.addChart("line", {
      title:  { name: "每分鐘交易量" },
      series: [
        { name: { sheetName: "每分鐘交易量", address: "B1" },
          xValues: { sheetName: "每分鐘交易量", address: `A2:A${lastRow}` },
          yValues: { sheetName: "每分鐘交易量", address: `B2:B${lastRow}` } },
        { name: { sheetName: "每分鐘交易量", address: "C1" },
          xValues: { sheetName: "每分鐘交易量", address: `A2:A${lastRow}` },
          yValues: { sheetName: "每分鐘交易量", address: `C2:C${lastRow}` } },
      ],
      plotArea: { catAxis: { title: "分鐘" }, valAxis: { title: "筆數" } },
      tl: { col: 9, row: 1 }, br: { col: 18, row: 20 },
    });
    sheet.addChart("line", {
      title:  { name: "累計成功交易量" },
      series: [
        { name: { sheetName: "每分鐘交易量", address: "G1" },
          xValues: { sheetName: "每分鐘交易量", address: `A2:A${lastRow}` },
          yValues: { sheetName: "每分鐘交易量", address: `G2:G${lastRow}` } },
      ],
      plotArea: { catAxis: { title: "分鐘" }, valAxis: { title: "累計筆數" } },
      tl: { col: 9, row: 22 }, br: { col: 18, row: 41 },
    });
  }

  _addTodSheet(workbook, results, summary) {
    const sheet = workbook.addWorksheet("TOD 批次分析");
    [
      ["TOD（Transaction Order Dependence）批次分析"],
      [""],
      ["測試原理："],
      [`  批次內 ${summary.concurrency} 筆 gasPrice 遞增 ${summary.gasStep} Gwei，礦工依 gasPrice 降序排列`],
      ["  提交順序（positionInBatch 小→先送）與上鏈順序（miningOrder 小→先上鏈）應反轉"],
      ["  若所有重排筆皆成功釋放 → lock 序列化正確，未因 TOD 產生重放或遺漏"],
      [""],
    ].forEach(r => sheet.addRow(r));
    sheet.getRow(1).font = { bold: true, size: 13, color: { argb: "FFFBBF24" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };

    sheet.addRow(["批次 ID", "總筆數", "成功", "TOD 重排", "同一區塊", "區塊號(s)"]);
    const headerRow = sheet.lastRow;
    headerRow.eachCell(cell => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2C5F8A" } };
      cell.alignment = { horizontal: "center" };
    });

    const batchMap = {};
    results.forEach(r => {
      if (!batchMap[r.batchId]) batchMap[r.batchId] = { total: 0, success: 0, reordered: 0, blockNums: new Set() };
      const b = batchMap[r.batchId];
      b.total++;
      if (r.status === "success") b.success++;
      if (r.todReordered === true) b.reordered++;
      if (r.blockNumber !== null) b.blockNums.add(r.blockNumber);
    });

    Object.entries(batchMap).sort(([a],[b]) => parseInt(a)-parseInt(b)).forEach(([batchId, b]) => {
      const sameBlock = b.blockNums.size === 1;
      const row = sheet.addRow([parseInt(batchId), b.total, b.success, b.reordered,
        sameBlock ? "YES" : "NO", [...b.blockNums].join(", ")]);
      if (b.reordered > 0) {
        row.getCell(4).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFBBF24" } };
        row.getCell(4).font = { bold: true, color: { argb: "FF1E293B" } };
      }
      if (sameBlock) {
        row.getCell(5).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF86EFAC" } };
        row.getCell(5).font = { bold: true, color: { argb: "FF14532D" } };
      }
    });

    [10, 10, 10, 12, 12, 24].forEach((w, i) => { sheet.getColumn(i + 1).width = w; });

    const totalBatches     = Object.keys(batchMap).length;
    const reorderBatches   = Object.values(batchMap).filter(b => b.reordered > 0).length;
    const sameBlockBatches = Object.values(batchMap).filter(b => b.blockNums.size === 1).length;
    sheet.addRow([]);
    sheet.addRow([`總計：${totalBatches} 批，${reorderBatches} 批出現 TOD 重排，${sameBlockBatches} 批同一區塊競爭`]);
    sheet.lastRow.getCell(1).font = { bold: true, color: { argb: "FF60A5FA" } };
  }

  _avgLatency(results) {
    const ok = results.filter(r => r.status === "success");
    return ok.length ? Math.round(ok.reduce((s,r) => s + r.latency, 0) / ok.length) : 0;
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
    const sorted = results.filter(r => r.status === "success").map(r => r.latency).sort((a,b) => a-b);
    return sorted.length ? sorted[Math.max(0, Math.ceil((p/100) * sorted.length) - 1)] : 0;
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
    return Object.entries(buckets).sort(([a],[b]) => parseInt(a)-parseInt(b))
      .map(([sec, v]) => ({ second: parseInt(sec), tps: v.success, total: v.total, failed: v.failed }));
  }
  _calcByMinute(results) {
    if (!results.length) return [];
    const sorted = [...results].sort((a,b) => new Date(a.timestamp) - new Date(b.timestamp));
    const t0 = new Date(sorted[0].timestamp).getTime();
    const buckets = {};
    sorted.forEach(r => {
      const min = Math.floor((new Date(r.timestamp).getTime() - t0) / 60000);
      if (!buckets[min]) buckets[min] = { success: 0, failed: 0, latencies: [] };
      if (r.status === "success") { buckets[min].success++; buckets[min].latencies.push(r.latency); }
      else buckets[min].failed++;
    });
    const maxMin = Math.max(...Object.keys(buckets).map(Number));
    return Array.from({ length: maxMin + 1 }, (_, min) => {
      const b = buckets[min] || { success: 0, failed: 0, latencies: [] };
      return {
        minute: min + 1, success: b.success, failed: b.failed,
        total: b.success + b.failed,
        avgLatency: b.latencies.length ? Math.round(b.latencies.reduce((s,v) => s+v, 0) / b.latencies.length) : 0,
      };
    });
  }
  _styleHeader(sheet) {
    sheet.getRow(1).eachCell(cell => {
      cell.font      = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill      = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2C5F8A" } };
      cell.alignment = { horizontal: "center" };
    });
    sheet.getRow(1).height = 20;
  }
}

module.exports = ReportGenerator;
```

---

## Step 8：啟動腳本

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

for PORT in 8545 8546; do
  PID=$(lsof -ti tcp:$PORT 2>/dev/null || true)
  [ -n "$PID" ] && kill -9 $PID 2>/dev/null || true
done
pkill -f "hardhat node" 2>/dev/null || true
sleep 1

echo "[1/4] Starting Chain A (port 8545)..."
cd "$PROJECT_ROOT"
npx hardhat node --port 8545 > "$LOG_DIR/chainA.log" 2>&1 &
CHAIN_A_PID=$!

echo "[2/4] Starting Chain B (port 8546)..."
npx hardhat node --port 8546 > "$LOG_DIR/chainB.log" 2>&1 &
CHAIN_B_PID=$!

echo "[3/4] Waiting for chains to be ready..."
for PORT in 8545 8546; do
  echo -n "      Waiting for port $PORT..."
  for i in $(seq 1 30); do
    if curl -sf -X POST "http://127.0.0.1:$PORT" \
       -H "Content-Type: application/json" \
       -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' > /dev/null 2>&1; then
      echo " ready!"; break
    fi
    [ $i -eq 30 ] && echo " TIMEOUT!" && echo "ERROR: Check $LOG_DIR/chainA.log or chainB.log" && exit 1
    sleep 1; echo -n "."
  done
done

echo "[4/4] Deploying contracts..."
npx hardhat compile 2>&1 | grep -v "^$"
npx hardhat run scripts/deploy.js 2>&1 | tee "$LOG_DIR/deploy.log"

echo "$CHAIN_A_PID" > "$LOG_DIR/chainA.pid"
echo "$CHAIN_B_PID" > "$LOG_DIR/chainB.pid"

echo ""
echo "=========================================="
echo " Chains & Contracts Ready! (Bidirectional)"
echo " Chain A : http://127.0.0.1:8545"
echo " Chain B : http://127.0.0.1:8546"
echo "=========================================="

echo ""
echo "Starting Oracle relay..."
pkill -f "oracle/oracle.js" 2>/dev/null || true
sleep 1
node "$PROJECT_ROOT/oracle/oracle.js" > "$LOG_DIR/oracle.log" 2>&1 &
ORACLE_PID=$!
echo "$ORACLE_PID" > "$LOG_DIR/oracle.pid"
echo "Oracle PID: $ORACLE_PID"
echo "All services started."
```

### scripts/start-ui.sh

```bash
#!/bin/bash
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
pkill -f "ui/server.js" 2>/dev/null || true
sleep 1
node "$PROJECT_ROOT/ui/server.js" &
UI_PID=$!
echo "$UI_PID" > "$PROJECT_ROOT/logs/ui.pid"
echo "[UI] Server PID: $UI_PID"
echo "[UI] Open: http://localhost:3000"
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
TOD_MODE=${4:-"false"}
GAS_STEP=${5:-"1"}
DIRECTION=${6:-"AtoB"}
REPORT_DIR="$PROJECT_ROOT/reports"
mkdir -p "$REPORT_DIR"

echo "=========================================="
echo " Auto Stress Test"
echo " Duration    : ${DURATION}s"
echo " Concurrency : ${CONCURRENCY} 筆/批"
echo " Amount/tx   : ${AMOUNT} ETH"
echo " Direction   : ${DIRECTION}"
echo " TOD Mode    : ${TOD_MODE}"
[ "$TOD_MODE" = "true" ] && echo " Gas Step    : +${GAS_STEP} Gwei/筆"
echo "=========================================="

CHAIN_DOWN=false
for PORT in 8545 8546; do
  curl -sf -X POST "http://127.0.0.1:$PORT" \
    -H "Content-Type: application/json" \
    -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' > /dev/null 2>&1 \
    || { echo "[Warning] Chain on port $PORT is down."; CHAIN_DOWN=true; }
done
[ "$CHAIN_DOWN" = true ] && bash "$PROJECT_ROOT/scripts/start-chains.sh" && echo ""

sleep 2
echo "Starting stress test..."
node stress-test/sender.js \
  --duration    "$DURATION"    \
  --concurrency "$CONCURRENCY" \
  --amount      "$AMOUNT"      \
  --direction   "$DIRECTION"   \
  --tod-mode    "$TOD_MODE"    \
  --gas-step    "$GAS_STEP"    \
  --report-dir  "$REPORT_DIR"

echo "Stress test complete. Reports saved to: $REPORT_DIR/"
ls -lh "$REPORT_DIR"/*.xlsx 2>/dev/null || echo "(No Excel files generated)"
```

---

## Step 9：啟動順序

```bash
# 1. 環境檢測（新環境才需要）
bash scripts/check-env.sh

# 2. 啟動鏈 + 部署 4 個合約 + 啟動 Oracle
bash scripts/start-chains.sh

# 3. 啟動 UI
bash scripts/start-ui.sh
# 開啟 http://localhost:3000

# 4. 壓力測試（一般模式）
bash scripts/auto-stress-test.sh 60 10 0.001

# 5. 壓力測試（TOD 分析模式）
bash scripts/auto-stress-test.sh 60 10 0.001 true 2 AtoB

# 6. 停止服務
kill $(cat logs/chainA.pid) $(cat logs/chainB.pid) $(cat logs/oracle.pid) 2>/dev/null || true
pkill -f "hardhat node" 2>/dev/null || true
fuser -k 3000/tcp 2>/dev/null || true
```

---

## Excel 報表結構

| Sheet | 內容 |
|-------|------|
| 摘要 Summary | TPS、成功率、P50/P95/P99 延遲、TOD 統計 |
| 交易明細 Detail | 每筆記錄：gasPrice、blockNumber、txIndex、TOD 重排標記 |
| TPS 統計 | 每秒吞吐量時序 |
| 每分鐘交易量 | 每分鐘成功/失敗/成功率/累計量，附折線圖（實驗圖用） |
| TOD 批次分析 | 各批次重排情況、是否同一區塊競爭（僅 TOD 模式） |
