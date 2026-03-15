/**
 * monitor.js — 即時監控跨鏈交易流程
 * 訂閱 Chain A CrossChainRequest + Chain B CrossChainReleased
 * 顯示每筆交易的完整生命週期與即時統計
 */
const { Web3 } = require("web3");
const fs   = require("fs");
const path = require("path");

const CHAIN_A_WS  = "ws://127.0.0.1:8545";
const CHAIN_B_URL = "http://127.0.0.1:8546";

// ANSI 顏色
const C = {
  reset:  "\x1b[0m",
  bold:   "\x1b[1m",
  dim:    "\x1b[2m",
  green:  "\x1b[32m",
  cyan:   "\x1b[36m",
  yellow: "\x1b[33m",
  red:    "\x1b[31m",
  purple: "\x1b[35m",
  blue:   "\x1b[34m",
  white:  "\x1b[37m",
};

const stats = {
  locked:   0,   // Chain A CrossChainRequest 收到
  released: 0,   // Chain B CrossChainReleased 收到
  pending:  0,   // locked - released
  startTime: Date.now(),
};

// requestId → { nonce, amount, sender, target, lockedAt }
const pendingMap = {};

function ts() {
  return new Date().toLocaleTimeString("zh-TW", { hour12: false });
}

function shortAddr(addr) {
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function formatEth(wei) {
  return (Number(wei) / 1e18).toFixed(4) + " ETH";
}

function printHeader() {
  console.clear();
  console.log(`${C.bold}${C.cyan}╔═══════════════════════════════════════════════════════════╗${C.reset}`);
  console.log(`${C.bold}${C.cyan}║       Cross-Chain Lab — 即時監控 Monitor                  ║${C.reset}`);
  console.log(`${C.bold}${C.cyan}╚═══════════════════════════════════════════════════════════╝${C.reset}`);
  console.log(`${C.dim}  Chain A ws://127.0.0.1:8545  ←→  Chain B http://127.0.0.1:8546${C.reset}`);
  console.log(`${C.dim}  按 Ctrl+C 停止監控${C.reset}\n`);
}

function printStats() {
  const elapsed = ((Date.now() - stats.startTime) / 1000).toFixed(0);
  const tps = stats.released > 0
    ? (stats.released / parseFloat(elapsed)).toFixed(3)
    : "0.000";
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
  printHeader();

  // 載入 ABI
  const artA = JSON.parse(fs.readFileSync(path.join(__dirname, "../build/chainA/LockBridge.json")));
  const artB = JSON.parse(fs.readFileSync(path.join(__dirname, "../build/chainB/ReleaseBridge.json")));
  const netA = Object.keys(artA.networks).pop();
  const netB = Object.keys(artB.networks).pop();
  const addrA = artA.networks[netA].address;
  const addrB = artB.networks[netB].address;

  console.log(`${C.blue}[合約]${C.reset} LockBridge    (A): ${C.cyan}${addrA}${C.reset}`);
  console.log(`${C.blue}[合約]${C.reset} ReleaseBridge (B): ${C.cyan}${addrB}${C.reset}\n`);

  // Web3 實例
  const webA = new Web3(new Web3.providers.WebsocketProvider(CHAIN_A_WS));
  const webB = new Web3(CHAIN_B_URL);

  const lockBridge    = new webA.eth.Contract(artA.abi, addrA);
  const releaseBridge = new webB.eth.Contract(artB.abi, addrB);

  // ---- 訂閱 Chain A: CrossChainRequest ----
  const subA = await lockBridge.events.CrossChainRequest({ fromBlock: "latest" });
  subA.on("data", (event) => {
    const { requestId, sender, amount, nonce, targetAddress } = event.returnValues;
    stats.locked++;
    stats.pending++;
    pendingMap[requestId] = {
      nonce: nonce.toString(),
      amount,
      sender,
      target: targetAddress,
      lockedAt: Date.now(),
    };
    console.log(
      `\n${C.yellow}[LOCK  ↓]${C.reset} ${ts()} ` +
      `nonce=${C.bold}${nonce}${C.reset} ` +
      `from=${C.cyan}${shortAddr(sender)}${C.reset} ` +
      `→ ${C.purple}${shortAddr(targetAddress)}${C.reset} ` +
      `amount=${C.green}${formatEth(amount)}${C.reset} ` +
      `txBlock=${event.blockNumber}`
    );
    printStats();
  });
  subA.on("error", (err) => {
    console.error(`\n${C.red}[Chain A 事件錯誤]${C.reset}`, err.message);
  });

  // ---- 訂閱 Chain B: CrossChainReleased ----
  const subB = await releaseBridge.events.CrossChainReleased({ fromBlock: "latest" });
  subB.on("data", (event) => {
    const { requestId, recipient, amount, nonce } = event.returnValues;
    stats.released++;
    if (stats.pending > 0) stats.pending--;

    const locked = pendingMap[requestId];
    const latency = locked ? `${Date.now() - locked.lockedAt}ms` : "—";
    delete pendingMap[requestId];

    console.log(
      `\n${C.green}[RELEASE↑]${C.reset} ${ts()} ` +
      `nonce=${C.bold}${nonce}${C.reset} ` +
      `→ ${C.cyan}${shortAddr(recipient)}${C.reset} ` +
      `amount=${C.green}${formatEth(amount)}${C.reset} ` +
      `latency=${C.yellow}${latency}${C.reset} ` +
      `txBlock=${event.blockNumber}`
    );
    printStats();
  });
  subB.on("error", (err) => {
    console.error(`\n${C.red}[Chain B 事件錯誤]${C.reset}`, err.message);
  });

  console.log(`${C.green}[監控中]${C.reset} 等待跨鏈交易...\n`);
  printStats();

  // 每 10 秒印一次餘額快照
  setInterval(async () => {
    try {
      const [balA, balB] = await Promise.all([
        webA.eth.getBalance(addrA),
        webB.eth.getBalance(addrB),
      ]);
      console.log(
        `\n${C.dim}[快照]${C.reset} ${ts()} ` +
        `LockBridge(A)=${C.yellow}${formatEth(balA)}${C.reset} ` +
        `ReleaseBridge(B)=${C.green}${formatEth(balB)}${C.reset}`
      );
      printStats();
    } catch (_) {}
  }, 10000);

  // 保持執行
  process.on("SIGINT", () => {
    const elapsed = ((Date.now() - stats.startTime) / 1000).toFixed(1);
    console.log(`\n\n${C.bold}=== 監控結束 ===${C.reset}`);
    console.log(`執行時間 : ${elapsed}s`);
    console.log(`總鎖定   : ${stats.locked}`);
    console.log(`總釋放   : ${stats.released}`);
    console.log(`未完成   : ${stats.pending}`);
    process.exit(0);
  });
}

main().catch(err => {
  console.error(`${C.red}[Monitor 啟動失敗]${C.reset}`, err.message);
  console.error("請先執行 bash scripts/start-chains.sh");
  process.exit(1);
});
