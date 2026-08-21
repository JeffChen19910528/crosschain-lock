/**
 * stress-test/sender.js — 跨鏈壓力測試 + TOD 分析（CLI 入口）
 *
 * 一般模式：持續發送批次交易，量測 TPS
 * TOD 模式 (--tod-mode true)：
 *   每批 CONCURRENCY 筆，暫停 automine → 同時送入 mempool，
 *   各筆 gasPrice 不同（遞增） → hardhat_mine 強制出塊，
 *   礦工依 gasPrice 由高到低排序 → 產生 TOD 重排，
 *   比對「提交順序 vs 上鏈順序」，驗證 lock 序列化是否正確。
 *
 * 用法：
 *   node stress-test/sender.js --duration 60 --concurrency 10 --amount 0.001
 *   node stress-test/sender.js --tod-mode true --duration 30 --concurrency 10 --gas-step 2
 *
 * 批次送單策略見 stress-test/lib/batchRunner.js，RPC/重試輔助見 stress-test/lib/rpcClient.js。
 */
const { Web3 } = require("web3");
const path = require("path");
const { loadContract } = require("../scripts/lib/artifacts");
const { isConnErr } = require("./lib/rpcClient");
const { runTodBatch, runNormalBatch } = require("./lib/batchRunner");
const ReportGenerator = require("./report-generator");
const { CHAIN_A, CHAIN_B, STRESS } = require("../config/network");

// ── 連線錯誤：不 crash，讓 retry 處理 ───────────────────────────────────────
process.on("uncaughtException", (err) => {
  const msg = err.message || "";
  if (isConnErr(err)) return;
  console.error("[Stress] Uncaught exception:", msg);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  if (isConnErr(reason)) return;
  console.error("[Stress] Unhandled rejection:", reason?.message || String(reason));
});

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { args[argv[i].slice(2)] = argv[i + 1]; i++; }
  }
  return args;
}

function parseConfig(argv) {
  const args = parseArgs(argv);
  return {
    durationMs:  (parseInt(args.duration) || STRESS.DEFAULT_DURATION_SEC) * 1000,
    concurrency: parseInt(args.concurrency) || STRESS.DEFAULT_CONCURRENCY,
    amountEth:   args.amount || STRESS.DEFAULT_AMOUNT_ETH,
    reportDir:   args["report-dir"] || "./reports",
    direction:   args.direction || "AtoB",
    todMode:     args["tod-mode"] === "true" || args["tod-mode"] === "1",
    gasStepGwei: parseInt(args["gas-step"] || String(STRESS.DEFAULT_GAS_STEP_GWEI)),
  };
}

async function main() {
  const cfg = parseConfig(process.argv.slice(2));

  const web3A = new Web3(CHAIN_A.httpUrl);
  const web3B = new Web3(CHAIN_B.httpUrl);
  const accountsA = await web3A.eth.getAccounts();
  const accountsB = await web3B.eth.getAccounts();

  const isAtoB  = cfg.direction !== "BtoA";
  const srcChain = isAtoB ? CHAIN_A : CHAIN_B;
  const web3Src = isAtoB ? web3A : web3B;
  const senders = isAtoB ? accountsA : accountsB;
  const targets = isAtoB ? accountsB : accountsA;

  const lockPath = path.join(srcChain.buildDir, "LockBridge.json");
  const lockBridge = loadContract(lockPath, web3Src);

  console.log("==========================================");
  console.log(` 跨鏈壓力測試 ${cfg.todMode ? "[TOD Analysis Mode]" : "[Normal Mode]"}`);
  console.log(`  方向      : ${isAtoB ? "A→B" : "B→A"}`);
  console.log(`  Duration  : ${cfg.durationMs / 1000}s`);
  console.log(`  Concurrency: ${cfg.concurrency} 筆/批`);
  console.log(`  Amount    : ${cfg.amountEth} ETH/筆`);
  if (cfg.todMode) {
    console.log(`  Gas Step  : +${cfg.gasStepGwei} Gwei/筆（批內遞增）`);
    console.log(`  TOD 原理  : 暫停 automine → 各筆不同 gasPrice 送入 mempool`);
    console.log(`              → hardhat_mine 強制出塊，礦工依 gasPrice 降序排列`);
    console.log(`              → 分析提交順序 vs 上鏈順序是否被重排`);
  }
  console.log("==========================================\n");

  const allResults  = [];
  const startTime   = Date.now();
  let batchId       = 0;
  let totalSuccess  = 0;
  let totalFail     = 0;
  let todReorderCount = 0;

  const batchCtx = {
    web3Src, srcUrl: srcChain.httpUrl, lockBridge, senders, targets,
    amountEth: cfg.amountEth, gasStepGwei: cfg.gasStepGwei,
    concurrency: cfg.concurrency, direction: cfg.direction,
  };

  while (Date.now() - startTime < cfg.durationMs) {
    let batchResults;
    try {
      batchResults = cfg.todMode
        ? await runTodBatch(batchId, batchCtx)
        : await runNormalBatch(batchId, batchCtx);
    } catch (err) {
      if (isConnErr(err)) {
        console.warn(`[Stress] batch=${batchId} connection error, skipping: ${err.message.slice(0, 80)}`);
        batchId++;
        await new Promise(r => setTimeout(r, STRESS.CONN_ERROR_RETRY_DELAY_MS));
        continue;
      }
      throw err;
    }

    const ok = batchResults.filter(r => r.status === "success").length;
    totalSuccess += ok;
    totalFail += batchResults.length - ok;
    todReorderCount += batchResults.filter(r => r.todReordered === true).length;
    allResults.push(...batchResults);

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    const tps = (totalSuccess / parseFloat(elapsed)).toFixed(2);
    const line = cfg.todMode
      ? `batch=${String(batchId).padStart(3)} ok=${String(totalSuccess).padStart(4)} fail=${String(totalFail).padStart(3)} reorder=${String(todReorderCount).padStart(4)} elapsed=${elapsed}s tps=${tps}`
      : `batch=${String(batchId).padStart(3)} ok=${String(totalSuccess).padStart(4)} fail=${String(totalFail).padStart(3)} elapsed=${elapsed}s tps=${tps}`;
    console.log(`[Stress] ${line}`);

    batchId++;
    await new Promise(r => setTimeout(r, STRESS.BATCH_INTERVAL_MS));
  }

  const totalMs = Date.now() - startTime;
  const totalTx = allResults.length;
  const tps = (totalSuccess / (totalMs / 1000)).toFixed(3);

  console.log("\n========== Stress Test Summary ==========");
  console.log(`Mode         : ${cfg.todMode ? "TOD Analysis" : "Normal"}`);
  console.log(`Direction    : ${isAtoB ? "A→B" : "B→A"}`);
  console.log(`Total Sent   : ${totalTx} (${batchId} batches × ${cfg.concurrency})`);
  console.log(`Success      : ${totalSuccess}`);
  console.log(`Failed       : ${totalFail}`);
  if (cfg.todMode) {
    const pct = totalSuccess ? ((todReorderCount / totalSuccess) * 100).toFixed(1) : "0.0";
    console.log(`TOD Reordered: ${todReorderCount} / ${totalSuccess} 筆 (${pct}%)`);
  }
  console.log(`Success Rate : ${((totalSuccess / Math.max(totalTx, 1)) * 100).toFixed(2)}%`);
  console.log(`Duration     : ${(totalMs / 1000).toFixed(2)}s`);
  console.log(`Throughput   : ${tps} TPS`);
  console.log("=========================================\n");

  await new ReportGenerator().generate(allResults, {
    totalTx, success: totalSuccess, fail: totalFail, durationMs: totalMs,
    tps: parseFloat(tps), concurrency: cfg.concurrency, amountEth: cfg.amountEth,
    direction: cfg.direction, todMode: cfg.todMode, gasStep: cfg.gasStepGwei,
    todReorderCount, reportDir: cfg.reportDir,
  });

  process.exit(0);
}

main().catch(err => {
  if (isConnErr(err)) {
    console.error("[Stress] Fatal connection error (chain may have stopped):", err.message);
  } else {
    console.error("[Stress] Fatal error:", err.message);
  }
  process.exit(1);
});
