# Cross-Chain Lab — 跨鏈交易測試實驗環境

## 環境需求

- Node.js >= 18.x（實測 v24.13.1）
- npm >= 9.x
- Linux（Ubuntu 20.04+ / Debian 11+）

## 架構說明

```
Chain A (port 8545, chainId 31337)
  └─ LockBridge.sol
       用戶呼叫 lockAndBridge() → 鎖定 ETH
       發出 CrossChainRequest 事件
            │
            ▼ Oracle 監聽（WebSocket）
Oracle (Node.js + Web3.js v4)
  └─ LockQueue.js（FIFO 序列化佇列）
       確保請求依序處理，防止重複釋放
            │
            ▼ 呼叫 release()
Chain B (port 8546, chainId 31337)
  └─ ReleaseBridge.sol
       processedRequests mapping 防止重複
       呼叫 recipient.transfer(amount)
```

### 安全機制
- **合約層**：`noReentrant` modifier + `nextNonce` + `processedRequests` 三重保護
- **Oracle 層**：`LockQueue` FIFO 序列化，大量併發下仍安全

### UI 連鏈方式
瀏覽器不直接連 8545/8546（Hardhat CORS preflight 不允許 POST，會被瀏覽器擋住）。
改由 Express 伺服器代理：

```
瀏覽器 → localhost:3000/rpc/chainA → 127.0.0.1:8545
瀏覽器 → localhost:3000/rpc/chainB → 127.0.0.1:8546
```

## 快速開始

### 1. 安裝依賴

```bash
npm install
```

### 2. 啟動測試鏈 + 部署合約 + 啟動 Oracle

```bash
bash scripts/start-chains.sh
```

此步驟會：
- 啟動 Chain A（port 8545）和 Chain B（port 8546）
- 使用 Hardhat 編譯並部署 LockBridge 和 ReleaseBridge（`scripts/deploy.js`）
- 預存 100 ETH 到 ReleaseBridge
- 啟動 Oracle 中繼服務

### 3. （選用）即時監控交易流程

另開一個終端執行：

```bash
bash scripts/monitor.sh
```

### 4. 啟動使用者介面

```bash
bash scripts/start-ui.sh
```

開啟瀏覽器：http://localhost:3000

### 5. 自動壓力測試

```bash
# 預設：600秒、10併發、每筆 0.001 ETH
bash scripts/auto-stress-test.sh

# 自訂：[秒數] [最大併發] [每筆ETH金額]
bash scripts/auto-stress-test.sh 300 20 0.0001
```

## 報表說明

`reports/` 目錄下產出 Excel（含三個 Sheet）：

| Sheet | 內容 |
|-------|------|
| 摘要 Summary | TPS、成功率、P50/P95/P99 延遲 |
| 交易明細 Detail | 每筆交易記錄（含 TxHash、延遲、錯誤訊息） |
| TPS 統計 | 每秒吞吐量時序資料 |

## 即時監控交易流程

```bash
bash scripts/monitor.sh
```

在終端機即時顯示每筆跨鏈交易的生命週期：

```
[LOCK  ↓] 19:18:43 nonce=0 from=0xf39F...→0x7099... amount=0.0100 ETH txBlock=3
[RELEASE↑] 19:18:44 nonce=0 → 0xf39F... amount=0.0100 ETH latency=312ms txBlock=4
[ 統計 ] 鎖定:1 釋放:1 待處理:0 TPS:0.980 執行:5s
```

每 10 秒自動印一次 LockBridge / ReleaseBridge 餘額快照。按 `Ctrl+C` 停止並顯示總統計。

## 查看服務狀態

```bash
bash scripts/status.sh
```

顯示 Chain A、Chain B、Oracle、合約地址與 ReleaseBridge 餘額，每項以 `[UP]` / `[DOWN]` 標示。

## 停止服務

```bash
# 停止鏈、Oracle
kill $(cat logs/chainA.pid) $(cat logs/chainB.pid) $(cat logs/oracle.pid) 2>/dev/null || true
pkill -f "hardhat node" 2>/dev/null || true

# 停止 UI server
fuser -k 3000/tcp 2>/dev/null || true
```

## 目錄結構

```
crosschain-project/
├── contracts/
│   ├── ChainA/LockBridge.sol       # 鎖定合約
│   └── ChainB/ReleaseBridge.sol    # 釋放合約
├── oracle/
│   ├── oracle.js                   # Oracle 主程式
│   ├── lockQueue.js                # FIFO 序列化佇列
│   └── .env                        # 鏈 URL 設定
├── ui/
│   ├── index.html                  # 使用者介面
│   ├── app.js                      # 前端邏輯
│   └── server.js                   # Express 伺服器
├── scripts/
│   ├── deploy.js                   # Hardhat 部署腳本（兩條鏈）
│   ├── start-chains.sh             # 啟動鏈 + 部署 + Oracle
│   ├── start-ui.sh                 # 啟動 UI
│   ├── status.sh                   # 查看所有服務狀態
│   ├── check-env.sh                # 環境依賴檢測與安裝
│   ├── monitor.sh                  # 即時監控（入口腳本）
│   ├── monitor.js                  # 即時監控（訂閱事件 + 統計）
│   └── auto-stress-test.sh         # 壓力測試
├── stress-test/
│   ├── sender.js                   # 併發交易發送器
│   └── report-generator.js         # Excel 報表產生器
├── hardhat.config.js
├── package.json
├── logs/                           # 執行期間 log
└── reports/                        # 產出的 Excel 報表
```
