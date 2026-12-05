/**
 * Relayer：單一方向（來源鏈 → 目標鏈）的中繼管線
 *
 *   scan    ：輪詢來源鏈 CrossChainRequest（可回補任意歷史區塊）
 *   release ：依 FIFO 批次呼叫目標鏈 releaseBatch（同方向同時僅一筆在途 → 序列化）
 *   confirm ：獨立批次呼叫來源鏈 confirmReleaseBatch，不阻塞下一批釋放
 *
 * 積壓越多批次越大（自適應批次），閒置時單筆立即送出。
 * 兩個合約方法皆冪等，因此任何失敗都能安全重試。
 */
const path = require("path");
const WorkQueue = require("./workQueue");
const Checkpoint = require("./checkpoint");
const { sleep, toHex } = require("../scripts/lib/rpc");
const { CONTRACT, ORACLE } = require("../config/network");

class Relayer {
  constructor({ name, source, target, stateDir = ORACLE.STATE_DIR, log = console }) {
    this.name = name;
    this.source = source; // { rpc, lock, oracle }
    this.target = target; // { rpc, release, oracle }
    this.stateDir = stateDir;
    this.log = log;
    const retry = { retryBaseMs: ORACLE.RETRY_BASE_MS, retryMaxMs: ORACLE.RETRY_MAX_MS };
    this.releases = new WorkQueue(retry);
    this.confirms = new WorkQueue(retry);
    this.requestTopic = source.lock.iface.getEvent("CrossChainRequest").topicHash;
    this.fundsTopic = target.release.iface.getEvent("InsufficientFunds").topicHash;
    this.running = false;
  }

  async start() {
    const { rpc, lock } = this.source;
    const deployBlock = await rpc.call("eth_getBlockByNumber", [toHex(lock.deployBlock), false]);
    if (!deployBlock) throw new Error(`${this.name}: deployment block not found — redeploy contracts`);
    this.checkpoint = new Checkpoint(
      path.join(this.stateDir, `${this.name}.json`),
      `${lock.address}:${deployBlock.hash}`,
      lock.deployBlock
    );
    this.log.log(`[Oracle ${this.name}] resuming after block ${this.checkpoint.cursor}`);
    this.running = true;
    this.loops = [() => this._scan(), () => this._release(), () => this._confirm()]
      .map(step => this._loop(step));
  }

  async stop() {
    this.running = false;
    await Promise.all(this.loops || []);
    this.checkpoint?.flush();
  }

  /** step 回傳 true 表示還有工作可立即做，否則休息一個輪詢週期 */
  async _loop(step) {
    let failures = 0;
    while (this.running) {
      try {
        const busy = await step();
        failures = 0;
        if (!busy) await sleep(ORACLE.POLL_INTERVAL_MS);
      } catch (err) {
        failures++;
        this.log.error(`[Oracle ${this.name}] ${err.message}`);
        await sleep(Math.min(ORACLE.RETRY_BASE_MS * failures, ORACLE.RETRY_MAX_MS));
      }
    }
  }

  async _scan() {
    const { rpc, lock } = this.source;
    const head = (await rpc.blockNumber()) - ORACLE.CONFIRMATIONS;
    const from = this.checkpoint.scanned + 1;
    if (head < from) return false;
    const to = Math.min(head, from + ORACLE.LOG_CHUNK_BLOCKS - 1);
    const logs = await rpc.getLogs({
      address: lock.address, topics: [this.requestTopic], fromBlock: from, toBlock: to, chunk: ORACLE.LOG_CHUNK_BLOCKS,
    });
    for (const log of logs) {
      const { requestId, amount, nonce, targetAddress } = lock.iface.parseLog(log).args;
      const block = Number(log.blockNumber);
      this.checkpoint.track(block);
      this.releases.add({ id: requestId, recipient: targetAddress, amount, nonce, block });
    }
    this.checkpoint.scanned = to;
    this.checkpoint.flush();
    if (logs.length) this.log.log(`[Oracle ${this.name}] queued ${logs.length} request(s) from blocks ${from}-${to}`);
    return to < head;
  }

  async _release() {
    const batch = this.releases.take(ORACLE.MAX_BATCH);
    if (!batch.length) return false;
    const { rpc, release, oracle } = this.target;
    let receipt;
    try {
      receipt = await this._send(rpc, oracle, release, "releaseBatch",
        [batch.map(i => [i.id, i.recipient, i.amount, i.nonce])],
        batch.length, CONTRACT.RELEASE_GAS_PER_ITEM);
    } catch (err) {
      this.releases.retry(batch);
      throw err;
    }
    const unfunded = new Set(
      receipt.logs.filter(l => l.topics[0] === this.fundsTopic).map(l => l.topics[1].toLowerCase())
    );
    const waiting = [];
    for (const item of batch) {
      if (unfunded.has(item.id.toLowerCase())) waiting.push(item);
      else this.confirms.add({ ...item, attempts: 0 });
    }
    this.releases.retry(waiting);
    if (waiting.length) this.log.error(`[Oracle ${this.name}] ${waiting.length} request(s) waiting for bridge liquidity`);
    if (waiting.length < batch.length) {
      this.log.log(`[Oracle ${this.name}] released ${batch.length - waiting.length} | tx=${receipt.transactionHash}`);
    }
    return true;
  }

  async _confirm() {
    const batch = this.confirms.take(ORACLE.MAX_BATCH);
    if (!batch.length) return false;
    const { rpc, lock, oracle } = this.source;
    try {
      await this._send(rpc, oracle, lock, "confirmReleaseBatch",
        [batch.map(i => i.id)], batch.length, CONTRACT.CONFIRM_GAS_PER_ITEM);
    } catch (err) {
      this.confirms.retry(batch);
      throw err;
    }
    for (const item of batch) this.checkpoint.done(item.block);
    this.checkpoint.flush();
    return true;
  }

  async _send(rpc, from, contract, method, args, count, gasPerItem) {
    const hash = await rpc.call("eth_sendTransaction", [{
      from,
      to: contract.address,
      data: contract.iface.encodeFunctionData(method, args),
      gas: toHex(CONTRACT.BATCH_BASE_GAS + count * gasPerItem),
    }]);
    return rpc.waitReceipt(hash);
  }
}

module.exports = Relayer;
