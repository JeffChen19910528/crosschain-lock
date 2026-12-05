/**
 * scripts/lib/rpc.js — 精簡 JSON-RPC client（oracle / deploy / stress / monitor / ui 共用）
 * 讀取類呼叫遇連線錯誤會重試；送交易類呼叫絕不自動重試（避免重複送單）。
 */
const NON_IDEMPOTENT = new Set(["eth_sendTransaction", "eth_sendRawTransaction", "hardhat_mine"]);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const toHex = (n) => "0x" + BigInt(n).toString(16);

function createRpc(url, { timeoutMs = 20000, retries = 4 } = {}) {
  let nextId = 1;

  async function post(payload, retriable) {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
        return await res.json();
      } catch (err) {
        if (!retriable || attempt >= retries) {
          throw new Error(`RPC ${url} unreachable: ${err.cause?.code || err.message}`);
        }
        await sleep(100 * 2 ** attempt);
      }
    }
  }

  function unwrap(method, reply) {
    if (!reply) throw new Error(`${method}: empty RPC reply`);
    if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
    return reply.result;
  }

  async function call(method, params = []) {
    const reply = await post({ jsonrpc: "2.0", id: nextId++, method, params }, !NON_IDEMPOTENT.has(method));
    return unwrap(method, reply);
  }

  /** 唯讀呼叫合併為單一 HTTP round-trip。calls: [[method, params], ...] */
  async function batch(calls) {
    if (!calls.length) return [];
    const payload = calls.map(([method, params = []], i) => ({ jsonrpc: "2.0", id: i, method, params }));
    const replies = await post(payload, true);
    const byId = new Map([].concat(replies).map(r => [r.id, r]));
    return calls.map(([method], i) => unwrap(method, byId.get(i)));
  }

  /** 等待收據；automine 下第一次查詢即命中，否則以指數退避輪詢 */
  async function waitReceipt(hash, maxWaitMs = 30000) {
    const deadline = Date.now() + maxWaitMs;
    for (let delay = 2; ; delay = Math.min(delay * 2, 50)) {
      const receipt = await call("eth_getTransactionReceipt", [hash]);
      if (receipt) {
        if (receipt.status !== "0x1") throw new Error(`Transaction reverted: ${hash}`);
        return receipt;
      }
      if (Date.now() > deadline) throw new Error(`Timeout waiting for receipt: ${hash}`);
      await sleep(delay);
    }
  }

  const blockNumber = async () => Number(await call("eth_blockNumber"));

  /** 分段查詢 [fromBlock, toBlock] 的事件，避免單次回應過大 */
  async function getLogs({ address, topics, fromBlock, toBlock, chunk = 2000 }) {
    const logs = [];
    for (let from = fromBlock; from <= toBlock; from += chunk) {
      const part = await call("eth_getLogs", [{
        address, topics, fromBlock: toHex(from), toBlock: toHex(Math.min(from + chunk - 1, toBlock)),
      }]);
      for (const log of part) logs.push(log);
    }
    return logs;
  }

  return { url, call, batch, waitReceipt, blockNumber, getLogs };
}

module.exports = { createRpc, sleep, toHex };
