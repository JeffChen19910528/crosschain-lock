# Cross-Chain Lab — 跨鏈交易測試實驗環境

## 環境需求

- Node.js >= 18.x（實測 v24.13.1，需支援內建 `fetch`）
- npm >= 9.x
- Linux（Ubuntu 20.04+ / Debian 11+）

---

## 架構說明

### 雙向橋接架構（A↔B）

```
Chain A (port 8545)
  ├─ LockBridge.sol    ← A→B 鎖定端：lockAndBridge() 鎖定 ETH，發出 CrossChainRequest
  └─ ReleaseBridge.sol ← B→A 釋放端：Oracle 呼叫 release() 釋放給接收者

                │ Oracle 監聽 Chain A CrossChainRequest（WebSocket）
                │ Oracle 監聽 Chain B CrossChainRequest（WebSocket）
                ▼

Oracle (Node.js + Web3.js v4)
  ├─ queueAtoB — FIFO 序列化佇列（A→B 請求）
  └─ queueBtoA — FIFO 序列化佇列（B→A 請求）
     兩個佇列獨立運作，互不阻塞

                │ 呼叫目標鏈 release()
                ▼

Chain B (port 8546)
  ├─ ReleaseBridge.sol ← A→B 釋放端：Oracle 呼叫 release() 釋放給接收者
  └─ LockBridge.sol    ← B→A 鎖定端：lockAndBridge() 鎖定 ETH，發出 CrossChainRequest
```

埠號、RPC URL、build 路徑與 gas 相關常數統一定義於 `config/network.js`，
`hardhat.config.js`、`scripts/deploy.js`、`oracle/oracle.js`、`scripts/monitor.js`、
`ui/server.js`、`stress-test/` 皆從此讀取，避免同一組數值散落各檔各自硬編碼。

### 合約部署對照

| 合約 | Chain A | Chain B |
|------|---------|---------|
| `LockBridge` | A→B 鎖定端 | B→A 鎖定端 |
| `ReleaseBridge` | B→A 釋放端（預存 100 ETH） | A→B 釋放端（預存 100 ETH） |

### 安全機制

- **合約層**：`noReentrant` modifier + `nextNonce` + `processedRequests` 三重保護
- **Oracle 層**：`LockQueue` FIFO 序列化，大量併發與 TOD 重排下仍安全

### UI 連鏈方式

瀏覽器不直接連 8545/8546（Hardhat CORS preflight 不允許 POST）。
改由 Express 伺服器代理：

```
瀏覽器 → localhost:3000/rpc/chainA → 127.0.0.1:8545
瀏覽器 → localhost:3000/rpc/chainB → 127.0.0.1:8546
```

---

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
- 編譯並部署四個合約（每條鏈各 LockBridge + ReleaseBridge）
- 各自預存 100 ETH 到 ReleaseBridge
- 啟動 Oracle 雙向中繼服務

### 3. 啟動使用者介面

```bash
bash scripts/start-ui.sh
```

開啟瀏覽器：http://localhost:3000

UI 功能：
- 切換交易方向（A→B / B→A）
- 顯示四個合約的即時餘額
- 發送跨鏈交易並查看交易記錄

### 4. 壓力測試

#### 一般模式（持續吞吐量測試）

```bash
# 預設：60 秒、10 筆/批、每筆 0.001 ETH、A→B 方向
bash scripts/auto-stress-test.sh

# 自訂：[秒數] [批次併發數] [每筆ETH] [tod-mode] [gas-step Gwei] [方向]
bash scripts/auto-stress-test.sh 300 20 0.001 false 1 AtoB
bash scripts/auto-stress-test.sh 120 10 0.001 false 1 BtoA
```

#### TOD 分析模式（驗證 lock 序列化正確性）

```bash
# 60 秒、10 筆/批、gas 步距 2 Gwei
bash scripts/auto-stress-test.sh 60 10 0.001 true 2 AtoB
```

TOD 模式原理：
1. 每批暫停 `automine`，所有 tx 同時進入 mempool
2. 批次內每筆 gasPrice 遞增（tx[0] 最低、tx[N-1] 最高）
3. `hardhat_mine` 強制出塊，礦工依 gasPrice 降序排列
4. 上鏈順序 = 提交順序的反轉 → 模擬真實 TOD 重排
5. 若所有重排筆皆成功完成釋放 → lock 序列化正確

批次送單策略（`runNormalBatch` / `runTodBatch`）見 `stress-test/lib/batchRunner.js`，
RPC 直呼與重試邏輯見 `stress-test/lib/rpcClient.js`。

---

## 報表說明

測試結束後在 `reports/` 目錄產出 Excel 檔，共含以下 Sheet：

| Sheet | 內容 |
|-------|------|
| 摘要 Summary | TPS、成功率、P50/P95/P99 延遲、TOD 統計（TOD 模式才有） |
| 交易明細 Detail | 每筆交易記錄，含 gasPrice、區塊號、txIndex、TOD 重排標記 |
| TPS 統計 | 每秒吞吐量時序資料 |
| 每分鐘交易量 | 每分鐘成功/失敗筆數、成功率、平均延遲、累計量（可直接用資料在 Excel 中插入折線圖） |
| TOD 批次分析 | 各批次重排情況、是否在同一區塊競爭（僅 TOD 模式） |

統計計算（延遲百分位、每秒/每分鐘彙總）獨立於 `stress-test/lib/stats.js`，
與 Excel 樣式/版面邏輯（`stress-test/report-generator.js`）分開維護。

### 每分鐘交易量 Sheet 欄位

| 欄位 | 說明 |
|------|------|
| 分鐘 (Elapsed min) | 從測試開始的第幾分鐘 |
| 成功筆數 | 該分鐘內成功交易數 |
| 失敗筆數 | 該分鐘內失敗交易數 |
| 總筆數 | 成功 + 失敗 |
| 成功率 (%) | 低於 80% 標橘色警示 |
| 平均延遲 (ms) | 該分鐘內成功交易的平均延遲 |
| 累計成功 | 從開始到該分鐘的累計成功總量 |
| 累計總計 | 從開始到該分鐘的累計總量 |

---

## 停止服務

```bash
# 停止鏈、Oracle
kill $(cat logs/chainA.pid) $(cat logs/chainB.pid) $(cat logs/oracle.pid) 2>/dev/null || true
pkill -f "hardhat node" 2>/dev/null || true

# 停止 UI server
fuser -k 3000/tcp 2>/dev/null || true
```

---

## 目錄結構

```
crosschain-lock/
├── config/
│   └── network.js                # 單一事實來源：埠號、RPC URL、build 路徑、gas 常數
├── contracts/
│   ├── ChainA/
│   │   └── LockBridge.sol        # 鎖定合約（A→B 鎖定端 / 可部署到 B 作 B→A 鎖定端）
│   └── ChainB/
│       └── ReleaseBridge.sol     # 釋放合約（可部署到任意鏈）
├── oracle/
│   ├── oracle.js                 # 雙向 Oracle（監聽 A→B 與 B→A 兩條事件流）
│   ├── lockQueue.js              # FIFO 序列化佇列
│   └── .env.example              # 鏈 URL 設定範例（可選，複製為 .env 覆蓋預設值）
├── ui/
│   ├── index.html                # 使用者介面（支援 A↔B 方向切換）
│   ├── app.js                    # 前端邏輯
│   └── server.js                 # Express 伺服器 + RPC 代理
├── scripts/
│   ├── lib/
│   │   ├── artifacts.js          # 共用：讀取已部署合約 artifact / 取得部署地址
│   │   └── env.sh                # 共用：shell 腳本的埠號常數與 RPC 存活檢查
│   ├── deploy.js                 # 部署四個合約（每鏈 Lock + Release）
│   ├── start-chains.sh           # 啟動鏈 + 部署 + Oracle
│   ├── start-ui.sh               # 啟動 UI
│   ├── auto-stress-test.sh       # 壓力測試入口（支援 TOD 模式）
│   ├── check-env.sh              # 環境檢測 / 依 package.json 自動安裝依賴
│   ├── status.sh                 # 查看所有服務狀態
│   ├── monitor.sh / monitor.js   # 即時監控交易流程
├── stress-test/
│   ├── lib/
│   │   ├── rpcClient.js          # Hardhat JSON-RPC 直呼、連線錯誤判斷、gasPrice 重試
│   │   ├── batchRunner.js        # 單一批次送單策略（一般 / TOD 模式）
│   │   └── stats.js              # 純統計計算（延遲百分位、每秒/每分鐘彙總）
│   ├── sender.js                 # CLI 入口：參數解析、批次迴圈、彙總輸出
│   └── report-generator.js       # Excel 報表產生（樣式/版面）
├── hardhat.config.js
├── package.json
├── logs/                         # 執行期間 log（chainA/B/oracle/deploy，git-ignored）
├── build/                        # 部署後的合約 artifact（git-ignored，由 deploy.js 產生）
└── reports/                      # 產出的 Excel 報表（git-ignored）
```

---

## 已知問題與解法

| 問題 | 解法 |
|------|------|
| Truffle + Node.js v24 不相容，migrate 靜默跳過 | 專案已改用 `scripts/deploy.js`（Hardhat + ethers.js）部署；Truffle config / migrations 已移除，不再維護兩套部署流程 |
| Hardhat automine 下無法觀察 TOD | 使用 `evm_setAutomine(false)` + `hardhat_mine` 手動控制出塊（`hardhat_setAutomine` 別名在較新版 Hardhat/EDR 引擎已不支援，統一改用 `evm_setAutomine`） |
| Web3 v4 事件訂閱需 `await` | `await lockBridge.events.EventName()` 才能拿到可 `.on()` 的訂閱物件 |
| 瀏覽器直連 Hardhat 被 CORS 擋 | Express 伺服器在 port 3000 代理所有 RPC 請求 |
| exceljs（開源版）沒有 `Worksheet.addChart` API | 「每分鐘交易量」Sheet 僅輸出資料表，不再呼叫不存在的 API；如需折線圖可在 Excel 內用資料手動插入 |
| p-limit / ws / axios 為未使用的依賴 | 已從 `package.json` 移除，避免安裝不必要的套件 |
