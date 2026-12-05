/**
 * stress-test/lib/releaseTracker.js — 追蹤目標鏈的實際釋放，量測端到端效能。
 * 只量來源鏈的鎖定交易看不出 Oracle 瓶頸或遺失，這裡以 requestId 對帳。
 */
const { sleep } = require("../../scripts/lib/rpc");
const { ORACLE } = require("../../config/network");

const POLL_MS = 50;

async function createReleaseTracker(rpc, release) {
  const topics = [[
    release.iface.getEvent("CrossChainReleased").topicHash,
    release.iface.getEvent("ReleaseDeferred").topicHash,
  ]];
  const seen = new Map(); // requestId → 觀察到的時間
  let scanned = await rpc.blockNumber();
  let running = true;
  let lastProgress = Date.now();

  async function poll() {
    const head = await rpc.blockNumber();
    if (head <= scanned) return;
    const logs = await rpc.getLogs({
      address: release.address, topics, fromBlock: scanned + 1, toBlock: head, chunk: ORACLE.LOG_CHUNK_BLOCKS,
    });
    const now = Date.now();
    for (const log of logs) seen.set(log.topics[1], now);
    if (logs.length) lastProgress = now;
    scanned = head;
  }

  const loop = (async () => {
    while (running) {
      await poll().catch(err => console.warn(`[Stress] release poll: ${err.message}`));
      await sleep(POLL_MS);
    }
  })();

  return {
    count: () => seen.size,
    /** 等到所有 requestId 都釋放，或超過 idleMs 毫無進展；回填 releaseLatency */
    async drain(results, idleMs) {
      const waiting = results.filter(r => r.status === "success");
      lastProgress = Date.now();
      let i = 0;
      while (i < waiting.length && Date.now() - lastProgress < idleMs) {
        // 指標只前進，整個等待過程的比對總成本 O(n)
        while (i < waiting.length && seen.has(waiting[i].requestId)) i++;
        if (i < waiting.length) await sleep(POLL_MS);
      }
      running = false;
      await loop;
      let released = 0, lastReleasedAt = 0;
      for (const r of waiting) {
        const at = seen.get(r.requestId);
        if (at === undefined) continue;
        r.releaseLatency = at - r.startedAt;
        released++;
        if (at > lastReleasedAt) lastReleasedAt = at;
      }
      return { released, unreleased: waiting.length - released, lastReleasedAt };
    },
  };
}

module.exports = { createReleaseTracker };
