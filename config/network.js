/**
 * config/network.js — 單一事實來源 (single source of truth)
 * 所有 node 腳本（deploy/oracle/monitor/stress-test/ui server）與
 * hardhat.config.js 皆從這裡讀取埠號、RPC URL、build 路徑與共用常數。
 * 埠號可用環境變數覆蓋（CHAIN_A_PORT / CHAIN_B_PORT / UI_PORT），
 * shell 端的對應預設值見 scripts/lib/env.sh。
 */
const path = require("path");

const ROOT_DIR = path.join(__dirname, "..");

function chain(name, envPrefix, defaultPort, chainId) {
  const port = Number(process.env[`${envPrefix}_PORT`] || defaultPort);
  return {
    name,
    port,
    httpUrl: process.env[`${envPrefix}_URL`] || `http://127.0.0.1:${port}`,
    chainId,
    buildDir: path.join(ROOT_DIR, "build", name),
  };
}

const CHAIN_A = chain("chainA", "CHAIN_A", 8545, 1337);
const CHAIN_B = chain("chainB", "CHAIN_B", 8546, 1338);

const UI = {
  host: "127.0.0.1", // 僅限本機；測試鏈帳號為解鎖狀態，不可對外開放
  port: Number(process.env.UI_PORT || 3000),
  maxAmountEth: "10",
};

// Oracle 使用專屬帳號（Hardhat 預設 20 個帳號中的最後一個），使用者／壓測帳號一律排除它
const ORACLE_ACCOUNT_INDEX = 19;

const CONTRACT = {
  LOCK_GAS_LIMIT: 120000,
  // releaseBatch / confirmReleaseBatch 的 gas 上限 = BASE + n * PER_ITEM
  BATCH_BASE_GAS: 150000,
  RELEASE_GAS_PER_ITEM: 150000, // 涵蓋最壞情況：收款合約耗盡 PUSH_GAS_LIMIT
  CONFIRM_GAS_PER_ITEM: 40000,
  BRIDGE_FUNDING_ETH: "100",
};

const ORACLE = {
  POLL_INTERVAL_MS: 50,
  // BATCH_BASE_GAS + MAX_BATCH * RELEASE_GAS_PER_ITEM 需低於單筆交易 gas 上限 (2^24)
  MAX_BATCH: 100,
  LOG_CHUNK_BLOCKS: 2000,
  CONFIRMATIONS: Number(process.env.ORACLE_CONFIRMATIONS || 0),
  RETRY_BASE_MS: 500,
  RETRY_MAX_MS: 5000,
  STATE_DIR: path.join(ROOT_DIR, "build", "state"),
};

const STRESS = {
  DEFAULT_DURATION_SEC: 60,
  DEFAULT_CONCURRENCY: 10,
  DEFAULT_AMOUNT_ETH: "0.001",
  DEFAULT_GAS_STEP_GWEI: 1,
  MAX_CONCURRENCY: 500,
  BATCH_INTERVAL_MS: 50, // 僅 TOD 模式的批次間隔
  DRAIN_IDLE_TIMEOUT_MS: 15000,
  SUCCESS_RATE_WARN_THRESHOLD_PCT: 80,
};

const MONITOR = {
  POLL_INTERVAL_MS: 200,
  BALANCE_SNAPSHOT_INTERVAL_MS: 10000,
};

module.exports = { ROOT_DIR, CHAIN_A, CHAIN_B, UI, ORACLE_ACCOUNT_INDEX, CONTRACT, ORACLE, STRESS, MONITOR };
