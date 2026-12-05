# Cross-Chain Lab — 跨鏈交易測試實驗環境

## 環境需求

- Node.js >= 18.x（需支援內建 `fetch`；實測 v22.20.0）
- npm >= 9.x
- bash（Linux，或 Windows 的 Git Bash）

---

## 架構說明

### 雙向橋接架構（A↔B）

```
Chain A (port 8545, chainId 1337)          Chain B (port 8546, chainId 1338)
  LockBridge     A→B 鎖定端                   ReleaseBridge  A→B 釋放端
  ReleaseBridge  B→A 釋放端                   LockBridge     B→A 鎖定端

Oracle (Node.js)：每個方向一條獨立管線（oracle/relayer.js）
  scan    → 輪詢來源鏈 CrossChainRequest（可回補歷史區塊）
  release → FIFO 批次呼叫目標鏈 releaseBatch()（每批最多 100 筆，同方向僅一筆在途）
  confirm → 批次呼叫來源鏈 confirmReleaseBatch()，不阻塞下一批釋放
```

埠號、RPC URL、gas 與重試常數統一定義於 `config/network.js`。

### 可靠性

| 情境 | 行為 |
|------|------|
| Oracle 停機期間有人鎖定 | 重啟後從 checkpoint（`build/state/`）回補，不遺失 |
| 重放同一批請求 | 合約以 `processedRequests` 略過，不重複付款 |
| 目標鏈暫時失敗／流動性不足 | 指數退避重試（上限 5 秒） |
| 收款者是拒收或高耗 gas 的合約 | 只有該筆改記 `pendingWithdrawals`，由收款合約呼叫 `withdraw(to)` 提領 |

### 安全設計

- UI server 只綁定 `127.0.0.1`，**不提供通用 RPC 代理**；僅有 `GET /api/state` 與 `POST /api/bridge`
- 檢查 Host／Origin／Content-Type（防 DNS rebinding 與跨站請求）、設定 CSP 等安全標頭、輸入白名單驗證
- Oracle 使用專屬帳號（index 19），UI 與壓測使用者無法選用
- `requestId` 綁定 chainId、合約地址、發送者、接收者、金額、nonce
- 部署前驗證 chainId 與節點類型；啟停腳本只終止本專案 PID 檔記錄的行程

### 本實驗環境的已知限制（上正式網路前必須處理）

- **單一 Oracle 信任模型**：持有 Oracle 金鑰者可動用 ReleaseBridge 全部資金。正式環境需多簽／多驗證者、限額與暫停機制。
- **解鎖帳號**：依賴 Hardhat 節點代簽；任何本機行程都能直接呼叫 8545/8546。
- **鎖定資金沒有退款／提領路徑**（實驗用途）。
- **最終性**：預設 0 個確認區塊（`ORACLE_CONFIRMATIONS` 可調整），未處理鏈重組。
- Oracle 為單一程序，吞吐量上限受限於單鏈出塊速度。

---

## 快速開始

```bash
npm ci
bash scripts/start-chains.sh     # 編譯、啟動兩條鏈、部署、啟動 Oracle
bash scripts/start-ui.sh         # http://localhost:3000
bash scripts/stop.sh             # 停止鏈與 Oracle（UI 用 Ctrl+C）
```

埠號被其他程式佔用時，腳本會直接報錯（不會幫你砍掉對方），可改用其他埠號：

```bash
export CHAIN_A_PORT=18545 CHAIN_B_PORT=18546 UI_PORT=13000
```

---

## 測試

```bash
npm test      # 合約、Oracle 元件、統計、UI 安全性回歸測試（不需啟動節點）
```

### 壓力測試

```bash
# [秒數] [併發數] [每筆ETH] [tod-mode] [gas-step Gwei] [方向]
bash scripts/auto-stress-test.sh 60 50 0.001 false 1 AtoB
bash scripts/auto-stress-test.sh 60 10 0.001 true  2 BtoA    # TOD 分析
```

壓測同時量測「鎖定」與「端到端（鎖定 → 目標鏈釋放）」的 TPS 與延遲；有未釋放的鎖定時結束碼為 2。
每個 ReleaseBridge 預存 100 ETH，以 0.001 ETH 計約可承受 10 萬筆，長時間測試請調低金額或重新部署。

TOD 模式：暫停 `automine` → 批次內 gasPrice 遞增送入 mempool → `hardhat_mine` 出塊（依 gasPrice 降序）。
「TOD 重排」指該筆的上鏈順位 ≠ 提交順位；重排筆全部成功釋放即代表序列化正確。

### 重構前後效能（Windows 11 本機、Hardhat 節點，同一台機器對照）

| 情境 | 重構前端到端 TPS | 重構後端到端 TPS |
|------|------|------|
| A→B，併發 10，30 秒 | 122 | 1086 |
| A→B，併發 50，20 秒 | 129 | 967–1128 |
| 雙向各併發 25，20 秒 | 189 | 1715–1823 |
| A→B，併發 100，60 秒（76,314 筆） | — | 1128，零遺失 |

重構前併發 50 時，停止送單後仍需約 26 秒清積壓；重構後低於 2 秒。
端到端 p95 延遲多在 0.2–0.7 秒，機器同時有其他負載時曾出現一次 2.4 秒。
數字含送單工具本身的改善（併發 10 時舊版受送單端限制）。

---

## 效能與複雜度設計

| 項目 | 重構前 | 重構後 |
|------|--------|--------|
| Oracle 釋放 | 每筆：估 gas + release + 等收據 + confirm | 每批（≤100 筆）一筆 release、一筆 confirm |
| 佇列出列 | `Array.shift()`，積壓時 O(n²) | `Map`，每筆 O(1) |
| LockBridge 每筆 storage | 多個 slot（紀錄 + 去重） | nonce + 一個狀態 slot |
| 延遲統計 | 每個百分位各自過濾排序；`Math.min(...)` 大量資料會堆疊溢位 | 單次彙總 + 排序一次 |
| 時間分桶 | 先全量排序（比較時重複解析日期） | O(n) |
| Excel 報表 | 整本活頁簿留在記憶體 | 串流寫入 |

---

## 報表說明

測試結束後在 `reports/` 產出 Excel：摘要（含端到端指標）、交易明細、TPS 統計、每分鐘交易量、TOD 批次分析（僅 TOD 模式）。

---

## 目錄結構

```
crosschain-lock/
├── config/network.js             # 單一事實來源
├── contracts/
│   ├── ChainA/LockBridge.sol     # 鎖定端（兩鏈都部署）
│   └── ChainB/ReleaseBridge.sol  # 釋放端（兩鏈都部署）
├── oracle/
│   ├── oracle.js                 # 入口：兩個方向的 Relayer
│   ├── relayer.js                # scan / release / confirm 管線
│   ├── workQueue.js              # FIFO + 退避重試
│   └── checkpoint.js             # 進度落盤與回補
├── ui/
│   ├── server.js                 # 靜態頁面 + 最小化 API
│   └── public/                   # index.html、app.js
├── scripts/
│   ├── lib/                      # rpc.js、artifacts.js、env.sh
│   ├── deploy.js
│   ├── start-chains.sh / stop.sh / start-ui.sh / status.sh
│   ├── auto-stress-test.sh / check-env.sh
│   └── monitor.sh / monitor.js
├── stress-test/
│   ├── sender.js                 # CLI 入口
│   ├── report-generator.js
│   └── lib/                      # runners.js、releaseTracker.js、stats.js
└── test/bridge.test.js
```

---

## 相依套件稽核

`npm audit` 仍列出 low／moderate 項目（無 high／critical）：來自 `exceljs → archiver → glob` 與
`hardhat → mocha / elliptic / @sentry`。受影響的功能（glob 的 `ignore`、mocha、舊版簽章套件）本專案未使用，
且目前沒有不破壞相容性的修補版本。

---

## 已知問題與解法

| 問題 | 解法 |
|------|------|
| Hardhat automine 下無法觀察 TOD | `evm_setAutomine(false)` + `hardhat_mine` 手動控制出塊 |
| web3.js 已停止維護且相依套件有未修補弱點 | 改用 ethers v6（僅用於 ABI 編解碼）+ 內建 `fetch` JSON-RPC |
| 改合約或升級後舊部署不相容 | 重新執行 `start-chains.sh` |
| exceljs（開源版）沒有 `addChart` API | 僅輸出資料表，需要圖表可在 Excel 內插入 |
