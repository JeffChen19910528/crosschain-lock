/**
 * stress-test/sender.js — 跨鏈壓力測試 + TOD 分析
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
 */

const { Web3 } = require("web3");
const fs   = require("fs");
const path = require("path");
const ReportGenerator = require("./report-generator");

// ── 連線錯誤：不 crash，讓 retry 處理 ───────────────────────────────────────
process.on("uncaughtException", (err) => {
  const msg = err.message || "";
  if (err.code === "ECONNRESET" || msg.includes("socket hang up") ||
      msg.includes("ECONNRESET")  || msg.includes("ECONNREFUSED") ||
      err.type === "system") return;
  console.error("[Stress] Uncaught exception:", msg);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  const msg = reason?.message || String(reason);
  if (msg.includes("ECONNRESET") || msg.includes("socket hang up") ||
      msg.includes("ECONNREFUSED")) return;
  console.error("[Stress] Unhandled rejection:", msg);
});

// ── 參數解析 ─────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { args[argv[i].slice(2)] = argv[i + 1]; i++; }
  }
  return args;
}
const args        = parseArgs(process.argv.slice(2));
const DURATION_MS = (parseInt(args.duration)   || 60)    * 1000;
const CONCURRENCY = parseInt(args.concurrency) || 10;
const AMOUNT_ETH  = args.amount               || "0.001";
const REPORT_DIR  = args["report-dir"]        || "./reports";
const DIRECTION   = args.direction            || "AtoB";
const TOD_MODE    = args["tod-mode"] === "true" || args["tod-mode"] === "1";
const GAS_STEP    = parseInt(args["gas-step"] || "1");   // gwei 遞增量/筆

// ── Hardhat JSON-RPC 直呼（需 Node.js 18+ 內建 fetch）────────────────────────
async function hardhatRpc(url, method, params = []) {
  const res = await fetch(url, {
    method:  "POST",
    headers: { "Content-Type": "application/json" },
    body:    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(`hardhatRpc(${method}): ${json.error.message}`);
  return json.result;
}

// ── 連線錯誤判斷 ──────────────────────────────────────────────────────────────
function isConnErr(err) {
  const msg = err?.message || "";
  return err?.code === "ECONNRESET" || err?.type === "system" ||
    msg.includes("ECONNRESET") || msg.includes("socket hang up") ||
    msg.includes("ECONNREFUSED");
}

// ── getGasPrice with retry（連線抖動時重試，不讓整個 batch 崩掉）─────────────
async function getGasPriceWithRetry(web3Src, maxRetry = 5) {
  for (let i = 0; i < maxRetry; i++) {
    try {
      return BigInt(await web3Src.eth.getGasPrice());
    } catch (err) {
      if (isConnErr(err) && i < maxRetry - 1) {
        await new Promise(r => setTimeout(r, 200 * (i + 1)));
        continue;
      }
      throw err;
    }
  }
}

// ── 主程式 ────────────────────────────────────────────────────────────────────
async function main() {
  const web3A = new Web3("http://127.0.0.1:8545");
  const web3B = new Web3("http://127.0.0.1:8546");
  const accountsA = await web3A.eth.getAccounts();
  const accountsB = await web3B.eth.getAccounts();

  const isAtoB  = DIRECTION !== "BtoA";
  const srcUrl  = isAtoB ? "http://127.0.0.1:8545" : "http://127.0.0.1:8546";
  const web3Src = isAtoB ? web3A : web3B;
  const senders = isAtoB ? accountsA : accountsB;
  const targets = isAtoB ? accountsB : accountsA;

  const lockPath = isAtoB
    ? path.join(__dirname, "../build/chainA/LockBridge.json")
    : path.join(__dirname, "../build/chainB/LockBridge.json");
  const artifact   = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const netIds     = Object.keys(artifact.networks);
  const lockAddr   = artifact.networks[netIds[netIds.length - 1]].address;
  const lockBridge = new web3Src.eth.Contract(artifact.abi, lockAddr);

  console.log("==========================================");
  console.log(` 跨鏈壓力測試 ${TOD_MODE ? "[TOD Analysis Mode]" : "[Normal Mode]"}`);
  console.log(`  方向      : ${isAtoB ? "A→B" : "B→A"}`);
  console.log(`  Duration  : ${DURATION_MS / 1000}s`);
  console.log(`  Concurrency: ${CONCURRENCY} 筆/批`);
  console.log(`  Amount    : ${AMOUNT_ETH} ETH/筆`);
  if (TOD_MODE) {
    console.log(`  Gas Step  : +${GAS_STEP} Gwei/筆（批內遞增）`);
    console.log(`  TOD 原理  : 暫停 automine → 各筆不同 gasPrice 送入 mempool`);
    console.log(`              → hardhat_mine 強制出塊，礦工依 gasPrice 降序排列`);
    console.log(`              → 分析提交順序 vs 上鏈順序是否被重排`);
  }
  console.log(`  LockBridge: ${lockAddr}`);
  console.log("==========================================");
  console.log("");

  const allResults  = [];
  const startTime   = Date.now();
  let batchId       = 0;
  let totalSuccess  = 0;
  let totalFail     = 0;
  let todReorderCount = 0;

  while (Date.now() - startTime < DURATION_MS) {
    let batchResults;
    try {
      batchResults = TOD_MODE
        ? await runTodBatch(batchId, web3Src, srcUrl, lockBridge, senders, targets)
        : await runNormalBatch(batchId, web3Src, lockBridge, senders, targets);
    } catch (err) {
      if (isConnErr(err)) {
        // 連線短暫中斷：跳過這批，稍等後繼續
        console.warn(`[Stress] batch=${batchId} connection error, skipping: ${err.message.slice(0, 80)}`);
        batchId++;
        await new Promise(r => setTimeout(r, 500));
        continue;
      }
      throw err; // 非連線錯誤才往上拋
    }

    const ok       = batchResults.filter(r => r.status === "success").length;
    const fail     = batchResults.length - ok;
    const reorder  = batchResults.filter(r => r.todReordered === true).length;
    totalSuccess  += ok;
    totalFail     += fail;
    todReorderCount += reorder;
    allResults.push(...batchResults);

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    const tps     = (totalSuccess / parseFloat(elapsed)).toFixed(2);
    const line    = TOD_MODE
      ? `batch=${String(batchId).padStart(3)} ok=${String(totalSuccess).padStart(4)} ` +
        `fail=${String(totalFail).padStart(3)} reorder=${String(todReorderCount).padStart(4)} ` +
        `elapsed=${elapsed}s tps=${tps}`
      : `batch=${String(batchId).padStart(3)} ok=${String(totalSuccess).padStart(4)} ` +
        `fail=${String(totalFail).padStart(3)} elapsed=${elapsed}s tps=${tps}`;
    console.log(`[Stress] ${line}`);

    batchId++;
    await new Promise(r => setTimeout(r, 50));
  }

  const totalMs = Date.now() - startTime;
  const totalTx = allResults.length;
  const tps     = (totalSuccess / (totalMs / 1000)).toFixed(3);

  console.log("\n========== Stress Test Summary ==========");
  console.log(`Mode         : ${TOD_MODE ? "TOD Analysis" : "Normal"}`);
  console.log(`Direction    : ${isAtoB ? "A→B" : "B→A"}`);
  console.log(`Total Sent   : ${totalTx} (${batchId} batches × ${CONCURRENCY})`);
  console.log(`Success      : ${totalSuccess}`);
  console.log(`Failed       : ${totalFail}`);
  if (TOD_MODE) {
    const pct = totalSuccess ? ((todReorderCount / totalSuccess) * 100).toFixed(1) : "0.0";
    console.log(`TOD Reordered: ${todReorderCount} / ${totalSuccess} 筆 (${pct}%)`);
    console.log(`               → 代表礦工確實依 gasPrice 重排，lock 序列化需正確應對`);
  }
  console.log(`Success Rate : ${((totalSuccess / Math.max(totalTx, 1)) * 100).toFixed(2)}%`);
  console.log(`Duration     : ${(totalMs / 1000).toFixed(2)}s`);
  console.log(`Throughput   : ${tps} TPS`);
  console.log("=========================================\n");

  const generator = new ReportGenerator();
  await generator.generate(allResults, {
    totalTx,
    success:        totalSuccess,
    fail:           totalFail,
    durationMs:     totalMs,
    tps:            parseFloat(tps),
    concurrency:    CONCURRENCY,
    amountEth:      AMOUNT_ETH,
    direction:      DIRECTION,
    todMode:        TOD_MODE,
    gasStep:        GAS_STEP,
    todReorderCount,
    reportDir:      REPORT_DIR,
  });

  process.exit(0);
}

// ── TOD 批次：暫停 automine → 送入 N 筆不同 gasPrice → 強制出塊 → 分析重排 ──
async function runTodBatch(batchId, web3Src, srcUrl, lockBridge, senders, targets) {
  const N      = CONCURRENCY;
  const amount = web3Src.utils.toWei(AMOUNT_ETH, "ether");

  // 取當前 base gasPrice（確保高於網路最低值，內建 retry）
  const baseGas  = await getGasPriceWithRetry(web3Src);
  const stepWei  = BigInt(GAS_STEP) * 10n ** 9n;   // GAS_STEP Gwei → Wei
  const batchT0  = Date.now();

  // ── 建立批次：tx[0] gasPrice 最低，tx[N-1] 最高
  //   礦工出塊時依 gasPrice 降序排列：
  //     tx[N-1] → txIndex=0（最先上鏈）
  //     tx[N-2] → txIndex=1
  //     ...
  //     tx[0]   → txIndex=N-1（最後上鏈）
  //   ∴ 上鏈順序 = 提交順序的反轉 → 產生 TOD 重排
  const subs = Array.from({ length: N }, (_, i) => ({
    positionInBatch: i,             // 提交順序（0 = 最先提交）
    gasPrice:  (baseGas + BigInt(i + 1) * stepWei).toString(),
    gasPriceGwei: Number(baseGas / 10n ** 9n) + (i + 1) * GAS_STEP,
    sender: senders[i % senders.length],
    target: targets[i % targets.length],
  }));

  // 1. 暫停 automine → 所有 tx 進入 mempool 而不立即出塊
  await hardhatRpc(srcUrl, "hardhat_setAutomine", [false]);

  // 2. 同時送出 N 筆 tx，拿到 transactionHash（送入 mempool 即觸發，不等出塊）
  const promiEvents = subs.map(sub =>
    lockBridge.methods.lockAndBridge(sub.target).send({
      from: sub.sender, value: amount, gas: 200000, gasPrice: sub.gasPrice,
    })
  );

  const hashResults = await Promise.allSettled(
    promiEvents.map((pe) =>
      new Promise((resolve, reject) => {
        pe.on("transactionHash", resolve);
        pe.on("error",          reject);
      })
    )
  );

  // 3. 強制出 1 個區塊：Hardhat 從 mempool 按 gasPrice 降序挑選 tx
  //    → tx[N-1]（最高 gasPrice）txIndex=0，tx[0]（最低 gasPrice）txIndex=N-1
  await hardhatRpc(srcUrl, "hardhat_mine", ["0x1"]);

  // 4. 恢復 automine
  await hardhatRpc(srcUrl, "hardhat_setAutomine", [true]);

  // 5. 等待所有 PromiEvent 解析（已出塊，立即 resolve）
  const receiptResults = await Promise.allSettled(promiEvents);

  // 6. 組裝結果
  const results = subs.map((sub, i) => {
    const hashRes    = hashResults[i];
    const receiptRes = receiptResults[i];
    const receipt    = receiptRes.status === "fulfilled" ? receiptRes.value : null;

    if (hashRes.status === "rejected") {
      return {
        index: batchId * N + i, batchId,
        positionInBatch: sub.positionInBatch,
        gasPrice: sub.gasPrice, gasPriceGwei: sub.gasPriceGwei,
        status: "failed",
        error:  hashRes.reason?.message?.slice(0, 200) || "Submit failed",
        sender: sub.sender, target: sub.target,
        amount: AMOUNT_ETH, direction: DIRECTION,
        txHash: null, blockNumber: null,
        txIndexInBlock: null, miningOrder: null, todReordered: null,
        latency: Date.now() - batchT0,
        timestamp: new Date(batchT0).toISOString(),
      };
    }

    return {
      index: batchId * N + i, batchId,
      positionInBatch: sub.positionInBatch,
      gasPrice: sub.gasPrice, gasPriceGwei: sub.gasPriceGwei,
      status: receipt ? "success" : "failed",
      error:  receiptRes.status === "rejected"
                ? receiptRes.reason?.message?.slice(0, 200) : null,
      sender: sub.sender, target: sub.target,
      amount: AMOUNT_ETH, direction: DIRECTION,
      txHash:        hashRes.value,
      blockNumber:   receipt ? Number(receipt.blockNumber) : null,
      txIndexInBlock: receipt ? Number(receipt.transactionIndex) : null,
      miningOrder:   null,    // 下方賦值
      todReordered:  null,
      latency: Date.now() - batchT0,
      timestamp: new Date(batchT0).toISOString(),
    };
  });

  // 7. 分析 TOD 重排
  //    依 txIndexInBlock 排序 → 得到上鏈順序（miningOrder）
  //    預期：positionInBatch=N-1（最高 gas）應 miningOrder=0
  //          positionInBatch=0（最低 gas）應 miningOrder=N-1
  //    todReordered=true → 該筆實際上鏈位置 ≠ 預期位置（表示確實被 TOD 重排）
  const successful = results
    .filter(r => r.txIndexInBlock !== null)
    .sort((a, b) => a.txIndexInBlock - b.txIndexInBlock);

  successful.forEach((r, miningOrder) => {
    r.miningOrder  = miningOrder;
    const expectedPos = N - 1 - miningOrder;   // 預期 positionInBatch（依氣費降序）
    r.todReordered = r.positionInBatch !== expectedPos;
  });

  return results;
}

// ── 一般批次：automine 開著，只記錄各筆 gasPrice 與上鏈位置 ──────────────────
async function runNormalBatch(batchId, web3Src, lockBridge, senders, targets) {
  const N      = CONCURRENCY;
  const amount = web3Src.utils.toWei(AMOUNT_ETH, "ether");
  const baseGas = await getGasPriceWithRetry(web3Src);
  const stepWei = BigInt(GAS_STEP) * 10n ** 9n;
  const batchT0 = Date.now();

  const subs = Array.from({ length: N }, (_, i) => ({
    positionInBatch: i,
    gasPrice:     (baseGas + BigInt(i + 1) * stepWei).toString(),
    gasPriceGwei: Number(baseGas / 10n ** 9n) + (i + 1) * GAS_STEP,
    sender: senders[i % senders.length],
    target: targets[i % targets.length],
  }));

  // automine 下，各筆獨立出塊（通常 txIndex 皆為 0），不會觀察到 TOD
  const receiptResults = await Promise.allSettled(
    subs.map(sub =>
      lockBridge.methods.lockAndBridge(sub.target).send({
        from: sub.sender, value: amount, gas: 200000, gasPrice: sub.gasPrice,
      })
    )
  );

  return subs.map((sub, i) => {
    const res     = receiptResults[i];
    const receipt = res.status === "fulfilled" ? res.value : null;
    return {
      index: batchId * N + i, batchId,
      positionInBatch: sub.positionInBatch,
      gasPrice: sub.gasPrice, gasPriceGwei: sub.gasPriceGwei,
      status: receipt ? "success" : "failed",
      error:  res.status === "rejected" ? res.reason?.message?.slice(0, 200) : null,
      sender: sub.sender, target: sub.target,
      amount: AMOUNT_ETH, direction: DIRECTION,
      txHash:        receipt?.transactionHash ?? null,
      blockNumber:   receipt ? Number(receipt.blockNumber) : null,
      txIndexInBlock: receipt ? Number(receipt.transactionIndex) : null,
      miningOrder:   null,
      todReordered:  null,   // automine 模式不分析 TOD（每筆各自出塊）
      latency: Date.now() - batchT0,
      timestamp: new Date(batchT0).toISOString(),
    };
  });
}

main().catch(err => {
  if (isConnErr(err)) {
    console.error("[Stress] Fatal connection error (chain may have stopped):", err.message);
  } else {
    console.error("[Stress] Fatal error:", err.message);
  }
  process.exit(1);
});
