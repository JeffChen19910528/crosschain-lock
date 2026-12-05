/**
 * stress-test/sender.js — 跨鏈壓力測試 + TOD 分析（CLI 入口）
 *
 * 一般模式：concurrency 個 worker 持續送單，量測鎖定 TPS 與端到端（鎖定→釋放）效能
 * TOD 模式 (--tod-mode true)：見 stress-test/lib/runners.js
 *
 * 用法：
 *   node stress-test/sender.js --duration 60 --concurrency 10 --amount 0.001
 *   node stress-test/sender.js --tod-mode true --duration 30 --concurrency 10 --gas-step 2
 *
 * 需要 Oracle 運行中；若有鎖定未被釋放，結束碼為 2。
 */
const { parseEther } = require("ethers");
const { createRpc } = require("../scripts/lib/rpc");
const { loadDeployment } = require("../scripts/lib/artifacts");
const { runNormal, runTod } = require("./lib/runners");
const { createReleaseTracker } = require("./lib/releaseTracker");
const { latencyStats } = require("./lib/stats");
const ReportGenerator = require("./report-generator");
const { CHAIN_A, CHAIN_B, ORACLE_ACCOUNT_INDEX, STRESS } = require("../config/network");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { args[argv[i].slice(2)] = argv[i + 1]; i++; }
  }
  return args;
}

function positiveInt(value, fallback, name, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`--${name} must be an integer in 1..${max}`);
  return n;
}

function parseConfig(argv) {
  const args = parseArgs(argv);
  const direction = args.direction || "AtoB";
  if (!["AtoB", "BtoA"].includes(direction)) throw new Error("--direction must be AtoB or BtoA");
  const amountEth = args.amount || STRESS.DEFAULT_AMOUNT_ETH;
  const amountWei = parseEther(amountEth);
  if (amountWei <= 0n) throw new Error("--amount must be positive");
  return {
    durationMs:  positiveInt(args.duration, STRESS.DEFAULT_DURATION_SEC, "duration") * 1000,
    concurrency: positiveInt(args.concurrency, STRESS.DEFAULT_CONCURRENCY, "concurrency", STRESS.MAX_CONCURRENCY),
    gasStepGwei: positiveInt(args["gas-step"], STRESS.DEFAULT_GAS_STEP_GWEI, "gas-step", 1000),
    todMode:     args["tod-mode"] === "true" || args["tod-mode"] === "1",
    reportDir:   args["report-dir"] || "./reports",
    direction, amountEth, amountWei,
  };
}

async function main() {
  const cfg = parseConfig(process.argv.slice(2));
  const isAtoB = cfg.direction === "AtoB";
  const [src, dst] = isAtoB ? [CHAIN_A, CHAIN_B] : [CHAIN_B, CHAIN_A];
  const rpc = createRpc(src.httpUrl);
  const dstRpc = createRpc(dst.httpUrl);
  const users = async r => (await r.call("eth_accounts")).filter((_, i) => i !== ORACLE_ACCOUNT_INDEX);
  const lock = loadDeployment(src, "LockBridge");

  console.log("==========================================");
  console.log(` 跨鏈壓力測試 ${cfg.todMode ? "[TOD Analysis Mode]" : "[Normal Mode]"}`);
  console.log(`  方向      : ${isAtoB ? "A→B" : "B→A"}`);
  console.log(`  Duration  : ${cfg.durationMs / 1000}s`);
  console.log(`  Concurrency: ${cfg.concurrency}`);
  console.log(`  Amount    : ${cfg.amountEth} ETH/筆`);
  if (cfg.todMode) console.log(`  Gas Step  : +${cfg.gasStepGwei} Gwei/筆（批內遞增）`);
  console.log("==========================================\n");

  const ctx = {
    rpc, lock, senders: await users(rpc), targets: await users(dstRpc),
    requestTopic: lock.iface.getEvent("CrossChainRequest").topicHash,
    amountEth: cfg.amountEth, amountWei: cfg.amountWei, direction: cfg.direction,
    concurrency: cfg.concurrency, gasStepGwei: cfg.gasStepGwei,
  };
  const tracker = await createReleaseTracker(dstRpc, loadDeployment(dst, "ReleaseBridge"));

  const results = [];
  let success = 0, todReorderCount = 0;
  const startTime = Date.now();
  const onResult = (r) => {
    results.push(r);
    if (r.status === "success") success++;
    if (r.todReordered === true) todReorderCount++;
  };
  const progress = setInterval(() => {
    const elapsed = (Date.now() - startTime) / 1000;
    console.log(`[Stress] ok=${success} fail=${results.length - success} released=${tracker.count()} ` +
      `elapsed=${elapsed.toFixed(1)}s tps=${(success / elapsed).toFixed(1)}`);
  }, 2000);

  await (cfg.todMode ? runTod : runNormal)(ctx, startTime + cfg.durationMs, onResult);
  const durationMs = Date.now() - startTime;
  const releasedAtSendEnd = tracker.count();
  const drained = await tracker.drain(results, STRESS.DRAIN_IDLE_TIMEOUT_MS);
  clearInterval(progress);

  const e2eMs = Math.max(drained.lastReleasedAt - startTime, 1);
  const summary = {
    totalTx: results.length, success, fail: results.length - success, durationMs,
    tps: +(success / (durationMs / 1000)).toFixed(3),
    released: drained.released, unreleased: drained.unreleased, releasedAtSendEnd,
    e2eTps: drained.released ? +(drained.released / (e2eMs / 1000)).toFixed(3) : 0,
    e2eLatency: latencyStats(results, r => r.releaseLatency),
    concurrency: cfg.concurrency, amountEth: cfg.amountEth, direction: cfg.direction,
    todMode: cfg.todMode, gasStep: cfg.gasStepGwei, todReorderCount, reportDir: cfg.reportDir,
  };

  console.log("\n========== Stress Test Summary ==========");
  console.log(`Mode           : ${cfg.todMode ? "TOD Analysis" : "Normal"}`);
  console.log(`Direction      : ${isAtoB ? "A→B" : "B→A"}`);
  console.log(`Total Sent     : ${summary.totalTx}`);
  console.log(`Lock success   : ${success} (failed ${summary.fail})`);
  if (cfg.todMode) {
    const pct = success ? ((todReorderCount / success) * 100).toFixed(1) : "0.0";
    console.log(`TOD Reordered  : ${todReorderCount} / ${success} (${pct}%)`);
  }
  console.log(`Lock TPS       : ${summary.tps}`);
  console.log(`Released       : ${summary.released} (unreleased ${summary.unreleased}, at send end ${releasedAtSendEnd})`);
  console.log(`End-to-end TPS : ${summary.e2eTps}`);
  console.log(`E2E latency ms : p50=${summary.e2eLatency.p50} p95=${summary.e2eLatency.p95} p99=${summary.e2eLatency.p99}`);
  console.log(`Send duration  : ${(durationMs / 1000).toFixed(2)}s`);
  console.log("=========================================\n");

  await new ReportGenerator().generate(results, summary);
  process.exit(summary.unreleased ? 2 : 0);
}

main().catch(err => {
  console.error("[Stress] Fatal error:", err.message);
  process.exit(1);
});
