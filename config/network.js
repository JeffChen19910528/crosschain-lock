/**
 * config/network.js — 單一事實來源 (single source of truth)
 * 所有 node 腳本（deploy/oracle/monitor/stress-test/ui server）與
 * hardhat.config.js 皆從這裡讀取埠號、RPC URL、build 路徑與共用常數，
 * 避免同一組數值散落在十幾個檔案裡各自硬編碼。
 */
const path = require("path");

const ROOT_DIR = path.join(__dirname, "..");

const CHAIN_A = {
  name: "chainA",
  port: 8545,
  httpUrl: "http://127.0.0.1:8545",
  wsUrl: "ws://127.0.0.1:8545",
  chainId: 1337,
  buildDir: path.join(ROOT_DIR, "build/chainA"),
};

const CHAIN_B = {
  name: "chainB",
  port: 8546,
  httpUrl: "http://127.0.0.1:8546",
  wsUrl: "ws://127.0.0.1:8546",
  chainId: 1338,
  buildDir: path.join(ROOT_DIR, "build/chainB"),
};

const UI = {
  port: 3000,
};

// 合約互動用的共用常數（原本散落在 oracle.js / app.js / sender.js 各處的魔術數字）
const CONTRACT = {
  LOCK_GAS_LIMIT: 200000,
  CONFIRM_GAS_LIMIT: 100000,
  RELEASE_GAS_BUFFER_MULTIPLIER: 1.2, // estimateGas 結果加 20% 緩衝
  BRIDGE_FUNDING_ETH: "100",
};

// 壓力測試 / RPC 重試相關常數
const STRESS = {
  DEFAULT_DURATION_SEC: 60,
  DEFAULT_CONCURRENCY: 10,
  DEFAULT_AMOUNT_ETH: "0.001",
  DEFAULT_GAS_STEP_GWEI: 1,
  GAS_PRICE_RETRY_MAX: 5,
  GAS_PRICE_RETRY_BACKOFF_MS: 200,
  CONN_ERROR_RETRY_DELAY_MS: 500,
  BATCH_INTERVAL_MS: 50,
  SUCCESS_RATE_WARN_THRESHOLD_PCT: 80,
};

const MONITOR = {
  BALANCE_SNAPSHOT_INTERVAL_MS: 10000,
};

module.exports = { ROOT_DIR, CHAIN_A, CHAIN_B, UI, CONTRACT, STRESS, MONITOR };
