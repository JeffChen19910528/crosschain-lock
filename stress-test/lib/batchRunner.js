/**
 * stress-test/lib/batchRunner.js — 單一批次的送單策略
 * runNormalBatch：automine 開著，量測吞吐量。
 * runTodBatch：暫停 automine，讓一批交易同時進 mempool、以遞增 gasPrice
 *              強制出塊觀察礦工重排，用來驗證 lock 序列化在 TOD 下是否正確。
 */
const { hardhatRpc, getGasPriceWithRetry } = require("./rpcClient");
const { CONTRACT } = require("../../config/network");

function buildSubmissions(N, baseGas, gasStepGwei, senders, targets) {
  const stepWei = BigInt(gasStepGwei) * 10n ** 9n;
  return Array.from({ length: N }, (_, i) => ({
    positionInBatch: i, // 提交順序（0 = 最先提交）
    gasPrice: (baseGas + BigInt(i + 1) * stepWei).toString(),
    gasPriceGwei: Number(baseGas / 10n ** 9n) + (i + 1) * gasStepGwei,
    sender: senders[i % senders.length],
    target: targets[i % targets.length],
  }));
}

function baseResult(batchId, N, sub, i, batchT0, amountEth, direction) {
  return {
    index: batchId * N + i, batchId,
    positionInBatch: sub.positionInBatch,
    gasPrice: sub.gasPrice, gasPriceGwei: sub.gasPriceGwei,
    sender: sub.sender, target: sub.target,
    amount: amountEth, direction,
    miningOrder: null, todReordered: null,
    latency: Date.now() - batchT0,
    timestamp: new Date(batchT0).toISOString(),
  };
}

// ── TOD 批次：暫停 automine → 送入 N 筆不同 gasPrice → 強制出塊 → 分析重排 ──
async function runTodBatch(batchId, ctx) {
  const { web3Src, srcUrl, lockBridge, senders, targets, amountEth, gasStepGwei, concurrency, direction } = ctx;
  const N = concurrency;
  const amount = web3Src.utils.toWei(amountEth, "ether");
  const baseGas = await getGasPriceWithRetry(web3Src);
  const batchT0 = Date.now();

  // tx[0] gasPrice 最低，tx[N-1] 最高。礦工出塊時依 gasPrice 降序排列，
  // 所以上鏈順序會是提交順序的反轉 → 產生 TOD 重排。
  const subs = buildSubmissions(N, baseGas, gasStepGwei, senders, targets);

  await hardhatRpc(srcUrl, "evm_setAutomine", [false]);

  const promiEvents = subs.map(sub =>
    lockBridge.methods.lockAndBridge(sub.target).send({
      from: sub.sender, value: amount, gas: CONTRACT.LOCK_GAS_LIMIT, gasPrice: sub.gasPrice,
    })
  );

  const hashResults = await Promise.allSettled(
    promiEvents.map((pe) =>
      new Promise((resolve, reject) => {
        pe.on("transactionHash", resolve);
        pe.on("error", reject);
      })
    )
  );

  await hardhatRpc(srcUrl, "hardhat_mine", ["0x1"]);
  await hardhatRpc(srcUrl, "evm_setAutomine", [true]);

  const receiptResults = await Promise.allSettled(promiEvents);

  const results = subs.map((sub, i) => {
    const hashRes = hashResults[i];
    const receiptRes = receiptResults[i];
    const receipt = receiptRes.status === "fulfilled" ? receiptRes.value : null;
    const base = baseResult(batchId, N, sub, i, batchT0, amountEth, direction);

    if (hashRes.status === "rejected") {
      return {
        ...base, status: "failed",
        error: hashRes.reason?.message?.slice(0, 200) || "Submit failed",
        txHash: null, blockNumber: null, txIndexInBlock: null,
      };
    }

    return {
      ...base,
      status: receipt ? "success" : "failed",
      error: receiptRes.status === "rejected" ? receiptRes.reason?.message?.slice(0, 200) : null,
      txHash: hashRes.value,
      blockNumber: receipt ? Number(receipt.blockNumber) : null,
      txIndexInBlock: receipt ? Number(receipt.transactionIndex) : null,
    };
  });

  // 分析 TOD 重排：依 txIndexInBlock 排序得到上鏈順序（miningOrder）。
  // 預期 positionInBatch=N-1（最高 gas）應 miningOrder=0，以此類推；
  // 實際位置與預期不同即代表確實被 TOD 重排。
  const successful = results
    .filter(r => r.txIndexInBlock !== null)
    .sort((a, b) => a.txIndexInBlock - b.txIndexInBlock);

  successful.forEach((r, miningOrder) => {
    r.miningOrder = miningOrder;
    const expectedPos = N - 1 - miningOrder;
    r.todReordered = r.positionInBatch !== expectedPos;
  });

  return results;
}

// ── 一般批次：automine 開著，只記錄各筆 gasPrice 與上鏈位置 ──────────────────
async function runNormalBatch(batchId, ctx) {
  const { web3Src, lockBridge, senders, targets, amountEth, gasStepGwei, concurrency, direction } = ctx;
  const N = concurrency;
  const amount = web3Src.utils.toWei(amountEth, "ether");
  const baseGas = await getGasPriceWithRetry(web3Src);
  const batchT0 = Date.now();

  const subs = buildSubmissions(N, baseGas, gasStepGwei, senders, targets);

  // automine 下，各筆獨立出塊（通常 txIndex 皆為 0），不會觀察到 TOD
  const receiptResults = await Promise.allSettled(
    subs.map(sub =>
      lockBridge.methods.lockAndBridge(sub.target).send({
        from: sub.sender, value: amount, gas: CONTRACT.LOCK_GAS_LIMIT, gasPrice: sub.gasPrice,
      })
    )
  );

  return subs.map((sub, i) => {
    const res = receiptResults[i];
    const receipt = res.status === "fulfilled" ? res.value : null;
    const base = baseResult(batchId, N, sub, i, batchT0, amountEth, direction);
    return {
      ...base,
      status: receipt ? "success" : "failed",
      error: res.status === "rejected" ? res.reason?.message?.slice(0, 200) : null,
      txHash: receipt?.transactionHash ?? null,
      blockNumber: receipt ? Number(receipt.blockNumber) : null,
      txIndexInBlock: receipt ? Number(receipt.transactionIndex) : null,
    };
  });
}

module.exports = { runTodBatch, runNormalBatch };
