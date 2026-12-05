/**
 * stress-test/lib/runners.js — 送單策略
 * runNormal：automine 開著，固定數量的 worker 持續送單（closed-loop），量測吞吐量。
 * runTod   ：暫停 automine，讓一批交易同時進 mempool、以遞增 gasPrice
 *            強制出塊觀察礦工重排，用來驗證序列化在 TOD 下是否正確。
 */
const { sleep, toHex } = require("../../scripts/lib/rpc");
const { CONTRACT, STRESS } = require("../../config/network");

function lockTx(ctx, index) {
  const { lock, senders, targets, amountWei } = ctx;
  const sender = senders[index % senders.length];
  const target = targets[index % targets.length];
  return {
    sender, target,
    tx: {
      from: sender, to: lock.address, value: toHex(amountWei), gas: toHex(CONTRACT.LOCK_GAS_LIMIT),
      data: lock.iface.encodeFunctionData("lockAndBridge", [target]),
    },
  };
}

function newResult(ctx, index, positionInBatch, sender, target) {
  return {
    index, batchId: Math.floor(index / ctx.concurrency), positionInBatch,
    sender, target, amount: ctx.amountEth, direction: ctx.direction,
    gasPriceGwei: null, status: "failed", error: null,
    txHash: null, requestId: null, blockNumber: null, txIndexInBlock: null,
    miningOrder: null, todReordered: null,
    startedAt: Date.now(), latency: 0, releaseLatency: null,
  };
}

function applyReceipt(ctx, result, receipt) {
  const log = receipt.logs.find(l => l.topics[0] === ctx.requestTopic);
  result.status = "success";
  result.requestId = log ? log.topics[1] : null;
  result.blockNumber = Number(receipt.blockNumber);
  result.txIndexInBlock = Number(receipt.transactionIndex);
  result.gasPriceGwei = Number(BigInt(receipt.effectiveGasPrice ?? 0) / 10n ** 6n) / 1000;
}

const fail = (result, err) => { result.error = String(err?.message || err).slice(0, 200); };

async function runNormal(ctx, deadline, onResult) {
  let nextIndex = 0;
  async function worker() {
    while (Date.now() < deadline) {
      const index = nextIndex++;
      const { sender, target, tx } = lockTx(ctx, index);
      const result = newResult(ctx, index, index % ctx.concurrency, sender, target);
      try {
        result.txHash = await ctx.rpc.call("eth_sendTransaction", [tx]);
        applyReceipt(ctx, result, await ctx.rpc.waitReceipt(result.txHash));
      } catch (err) {
        fail(result, err);
        await sleep(100); // 鏈暫時不可用時避免空轉
      }
      result.latency = Date.now() - result.startedAt;
      onResult(result);
    }
  }
  await Promise.all(Array.from({ length: ctx.concurrency }, worker));
}

// ── TOD 批次：暫停 automine → 送入 N 筆不同 gasPrice → 強制出塊 → 分析重排 ──
async function runTodBatch(ctx, batchId) {
  const N = ctx.concurrency;
  const baseGas = BigInt(await ctx.rpc.call("eth_gasPrice"));
  const stepWei = BigInt(ctx.gasStepGwei) * 10n ** 9n;
  const results = new Array(N);

  await ctx.rpc.call("evm_setAutomine", [false]);
  try {
    // tx[0] gasPrice 最低，tx[N-1] 最高 → 上鏈順序會是提交順序的反轉
    await Promise.all(Array.from({ length: N }, async (_, i) => {
      const index = batchId * N + i;
      const { sender, target, tx } = lockTx(ctx, index);
      const result = results[i] = newResult(ctx, index, i, sender, target);
      try {
        result.txHash = await ctx.rpc.call("eth_sendTransaction",
          [{ ...tx, gasPrice: toHex(baseGas + BigInt(i + 1) * stepWei) }]);
      } catch (err) { fail(result, err); }
    }));

    // 一個區塊裝不下時持續出塊，直到 mempool 清空
    for (let rounds = 0; rounds < N; rounds++) {
      await ctx.rpc.call("hardhat_mine", ["0x1"]);
      const block = await ctx.rpc.call("eth_getBlockByNumber", ["pending", false]);
      if (!block?.transactions?.length) break;
    }
  } finally {
    await ctx.rpc.call("evm_setAutomine", [true]); // 任何錯誤都不能讓鏈停在手動出塊
  }

  await Promise.all(results.map(async (result) => {
    if (result.txHash) {
      try { applyReceipt(ctx, result, await ctx.rpc.waitReceipt(result.txHash)); }
      catch (err) { fail(result, err); }
    }
    result.latency = Date.now() - result.startedAt;
  }));

  markReordering(results);
  return results;
}

/** TOD 重排 = 該筆在成功交易中的「上鏈順位」≠「提交順位」 */
function markReordering(results) {
  const bySubmission = results.filter(r => r.status === "success"); // 原陣列即提交順序
  const mined = [...bySubmission]
    .sort((a, b) => a.blockNumber - b.blockNumber || a.txIndexInBlock - b.txIndexInBlock);
  mined.forEach((r, order) => {
    r.miningOrder = order;
    r.todReordered = r !== bySubmission[order];
  });
}

async function runTod(ctx, deadline, onResult) {
  for (let batchId = 0; Date.now() < deadline; batchId++) {
    try {
      for (const r of await runTodBatch(ctx, batchId)) onResult(r);
    } catch (err) {
      console.warn(`[Stress] batch=${batchId} skipped: ${err.message.slice(0, 120)}`);
    }
    await sleep(STRESS.BATCH_INTERVAL_MS);
  }
}

module.exports = { runNormal, runTod, markReordering };
