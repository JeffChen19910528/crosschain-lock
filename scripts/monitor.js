/**
 * monitor.js — 即時監控跨鏈交易流程（雙向）
 * 輪詢兩條鏈的 CrossChainRequest 與目標鏈的釋放事件，以 requestId 對帳。
 */
const { formatEther } = require("ethers");
const { createRpc, sleep } = require("./lib/rpc");
const { loadDeployment } = require("./lib/artifacts");
const { CHAIN_A, CHAIN_B, MONITOR } = require("../config/network");

const C = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", green: "\x1b[32m",
  cyan: "\x1b[36m", yellow: "\x1b[33m", red: "\x1b[31m", purple: "\x1b[35m",
};

const stats = { locked: 0, released: 0, startTime: Date.now() };
const pending = new Map(); // requestId → lockedAt

const ts = () => new Date().toLocaleTimeString("zh-TW", { hour12: false });
const shortAddr = (a) => `${a.slice(0, 6)}...${a.slice(-4)}`;
const eth = (wei) => Number(formatEther(wei)).toFixed(4) + " ETH";

/** 追蹤單一合約的新事件 */
async function follow(chain, contractName, eventNames, handle) {
  const rpc = createRpc(chain.httpUrl);
  const contract = loadDeployment(chain, contractName);
  const topics = [eventNames.map(n => contract.iface.getEvent(n).topicHash)];
  let scanned = await rpc.blockNumber();
  return async function poll() {
    const head = await rpc.blockNumber();
    if (head <= scanned) return;
    const logs = await rpc.getLogs({ address: contract.address, topics, fromBlock: scanned + 1, toBlock: head });
    for (const log of logs) handle(contract.iface.parseLog(log), Number(log.blockNumber));
    scanned = head;
  };
}

function onLock(label) {
  return ({ args }, block) => {
    stats.locked++;
    pending.set(args.requestId, Date.now());
    console.log(`${C.yellow}[LOCK  ↓]${C.reset} ${ts()} ${label} nonce=${C.bold}${args.nonce}${C.reset} ` +
      `from=${C.cyan}${shortAddr(args.sender)}${C.reset} → ${C.purple}${shortAddr(args.targetAddress)}${C.reset} ` +
      `amount=${C.green}${eth(args.amount)}${C.reset} block=${block}`);
  };
}

function onRelease(label) {
  return ({ name, args }, block) => {
    stats.released++;
    const lockedAt = pending.get(args.requestId);
    pending.delete(args.requestId);
    const tag = name === "ReleaseDeferred" ? `${C.red}[DEFERRED]${C.reset}` : `${C.green}[RELEASE↑]${C.reset}`;
    console.log(`${tag} ${ts()} ${label} nonce=${C.bold}${args.nonce}${C.reset} ` +
      `→ ${C.cyan}${shortAddr(args.recipient)}${C.reset} amount=${C.green}${eth(args.amount)}${C.reset} ` +
      `latency=${C.yellow}${lockedAt ? Date.now() - lockedAt + "ms" : "—"}${C.reset} block=${block}`);
  };
}

function printStats() {
  const elapsed = (Date.now() - stats.startTime) / 1000;
  console.log(`${C.dim}[統計]${C.reset} 鎖定:${stats.locked} 釋放:${stats.released} ` +
    `待處理:${pending.size} TPS:${(stats.released / elapsed).toFixed(2)} 執行:${elapsed.toFixed(0)}s`);
}

async function main() {
  const released = ["CrossChainReleased", "ReleaseDeferred"];
  // 順序重要：同一輪先讀鎖定再讀釋放，才能配對延遲
  const pollers = [
    await follow(CHAIN_A, "LockBridge", ["CrossChainRequest"], onLock("A→B")),
    await follow(CHAIN_B, "LockBridge", ["CrossChainRequest"], onLock("B→A")),
    await follow(CHAIN_B, "ReleaseBridge", released, onRelease("A→B")),
    await follow(CHAIN_A, "ReleaseBridge", released, onRelease("B→A")),
  ];
  console.log(`${C.green}[監控中]${C.reset} 等待跨鏈交易...（Ctrl+C 停止）\n`);

  process.on("SIGINT", () => {
    console.log(`\n${C.bold}=== 監控結束 ===${C.reset}`);
    printStats();
    process.exit(0);
  });

  let lastStats = Date.now(), lastCount = 0;
  for (;;) {
    try {
      for (const poll of pollers) await poll();
    } catch (err) {
      console.error(`${C.red}[監控錯誤]${C.reset}`, err.message);
      await sleep(1000);
    }
    if (Date.now() - lastStats >= MONITOR.BALANCE_SNAPSHOT_INTERVAL_MS && stats.locked + stats.released !== lastCount) {
      printStats();
      lastStats = Date.now();
      lastCount = stats.locked + stats.released;
    }
    await sleep(MONITOR.POLL_INTERVAL_MS);
  }
}

main().catch(err => {
  console.error(`${C.red}[Monitor 啟動失敗]${C.reset}`, err.message);
  console.error("請先執行 bash scripts/start-chains.sh");
  process.exit(1);
});
