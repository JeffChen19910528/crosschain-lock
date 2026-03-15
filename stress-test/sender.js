const { Web3 } = require("web3");
const fs = require("fs");
const path = require("path");
const pLimit = require("p-limit");
const ReportGenerator = require("./report-generator");

// Web3 內部 HTTP polling 拋出的 ECONNRESET 不應 crash 整個 process
process.on("uncaughtException", (err) => {
  if (
    err.code === "ECONNRESET" ||
    err.message?.includes("socket hang up") ||
    err.message?.includes("ECONNRESET") ||
    err.message?.includes("ECONNREFUSED") ||
    err.type === "system"
  ) {
    // 連線錯誤：記錄但不退出，retry 邏輯會處理
    return;
  }
  console.error("[Stress] Uncaught exception:", err.message);
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  const msg = reason?.message || String(reason);
  if (
    msg.includes("ECONNRESET") ||
    msg.includes("socket hang up") ||
    msg.includes("ECONNREFUSED")
  ) {
    return;
  }
  console.error("[Stress] Unhandled rejection:", msg);
});

const args = parseArgs(process.argv.slice(2));
const DURATION_MS  = (parseInt(args.duration)    || 600) * 1000;
const CONCURRENCY  = parseInt(args.concurrency)  || 10;
const AMOUNT_ETH   = args.amount                 || "0.001";
const REPORT_DIR   = args["report-dir"]          || "./reports";

async function main() {
  const web3A = new Web3("http://127.0.0.1:8545");
  const web3B = new Web3("http://127.0.0.1:8546");
  const accountsA = await web3A.eth.getAccounts();
  const accountsB = await web3B.eth.getAccounts();

  const artifact = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../build/chainA/LockBridge.json"), "utf8")
  );
  const networkIds = Object.keys(artifact.networks);
  const lockAddr = artifact.networks[networkIds[networkIds.length - 1]].address;
  const lockBridge = new web3A.eth.Contract(artifact.abi, lockAddr);

  const limit = pLimit(CONCURRENCY);
  const results = [];
  const startTime = Date.now();
  let txCount = 0;
  let successCount = 0;
  let failCount = 0;

  console.log(`[Stress] Start  : ${new Date(startTime).toISOString()}`);
  console.log(`[Stress] Duration  : ${DURATION_MS / 1000}s | Concurrency: ${CONCURRENCY} | Amount: ${AMOUNT_ETH} ETH`);
  console.log(`[Stress] LockBridge: ${lockAddr}`);
  console.log(`[Stress] Accounts A: ${accountsA.length} | Accounts B: ${accountsB.length}`);
  console.log("");

  const pendingTasks = [];
  const MAX_RETRY = 3;
  const RETRY_BASE_MS = 200;

  // ECONNRESET / socket hang up 時重試，最多 MAX_RETRY 次
  async function sendWithRetry(sender, target, amount, attempt = 0) {
    try {
      return await lockBridge.methods
        .lockAndBridge(target)
        .send({ from: sender, value: amount, gas: 200000 });
    } catch (err) {
      const isConnErr = err.message && (
        err.message.includes("ECONNRESET") ||
        err.message.includes("socket hang up") ||
        err.message.includes("ECONNREFUSED")
      );
      if (isConnErr && attempt < MAX_RETRY) {
        const wait = RETRY_BASE_MS * Math.pow(2, attempt);
        await new Promise(r => setTimeout(r, wait));
        return sendWithRetry(sender, target, amount, attempt + 1);
      }
      throw err;
    }
  }

  while (Date.now() - startTime < DURATION_MS) {
    const sender  = accountsA[txCount % accountsA.length];
    const target  = accountsB[txCount % accountsB.length];
    const amount  = web3A.utils.toWei(AMOUNT_ETH, "ether");
    const idx     = txCount++;

    const task = limit(async () => {
      const t0 = Date.now();
      try {
        const tx = await sendWithRetry(sender, target, amount);
        const latency = Date.now() - t0;
        successCount++;
        results.push({
          index: idx,
          status: "success",
          txHash: tx.transactionHash,
          sender,
          target,
          amount: AMOUNT_ETH,
          latency,
          timestamp: new Date(t0).toISOString(),
        });
        if (idx % 50 === 0 || successCount % 20 === 0) {
          const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
          const tps     = (successCount / parseFloat(elapsed)).toFixed(2);
          console.log(
            `[Stress] tx=${String(idx).padStart(4)} success=${String(successCount).padStart(4)} ` +
            `fail=${String(failCount).padStart(3)} elapsed=${elapsed}s tps=${tps}`
          );
        }
      } catch (err) {
        failCount++;
        results.push({
          index: idx,
          status: "failed",
          error: err.message.slice(0, 200),
          sender,
          target,
          amount: AMOUNT_ETH,
          latency: Date.now() - t0,
          timestamp: new Date(t0).toISOString(),
        });
      }
    });

    pendingTasks.push(task);

    // 每 CONCURRENCY*5 個任務才清一批，避免過度堆積
    if (pendingTasks.length >= CONCURRENCY * 5) {
      await Promise.allSettled(pendingTasks.splice(0, CONCURRENCY));
    }

    // 讓步給 Hardhat 喘息（從 5ms 增加到 50ms）
    if (txCount % CONCURRENCY === 0) {
      await new Promise(r => setTimeout(r, 50));
    }
  }

  // 等待所有剩餘任務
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

  // 產出 Excel 報表
  const generator = new ReportGenerator();
  await generator.generate(results, {
    totalTx: txCount,
    success: successCount,
    fail: failCount,
    durationMs: totalMs,
    tps: parseFloat(tps),
    concurrency: CONCURRENCY,
    amountEth: AMOUNT_ETH,
    reportDir: REPORT_DIR,
  });

  // 強制終止 web3 內部 polling timer，避免 750s timeout 雜訊
  process.exit(0);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      args[argv[i].slice(2)] = argv[i + 1];
      i++;
    }
  }
  return args;
}

main().catch(err => {
  console.error("[Stress] Fatal error:", err.message);
  process.exit(1);
});
