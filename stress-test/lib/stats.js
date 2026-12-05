/**
 * stress-test/lib/stats.js — 純統計計算，不涉及 Excel/展示邏輯
 * 複雜度：彙總與分桶 O(n)，延遲百分位僅排序一次 O(n log n)。
 * 不使用 Math.min(...array)（大量資料會超出呼叫堆疊上限）。
 */

/** 回傳 { avg, min, max, p50, p95, p99 }；pick 取不到值（null）的列略過 */
function latencyStats(results, pick = r => (r.status === "success" ? r.latency : null)) {
  const values = new Float64Array(results.length);
  let n = 0, sum = 0;
  for (const r of results) {
    const v = pick(r);
    if (v === null || v === undefined) continue;
    values[n++] = v;
    sum += v;
  }
  if (!n) return { avg: 0, min: 0, max: 0, p50: 0, p95: 0, p99: 0 };
  const sorted = values.subarray(0, n).sort();
  const at = p => sorted[Math.max(0, Math.ceil((p / 100) * n) - 1)];
  return { avg: Math.round(sum / n), min: sorted[0], max: sorted[n - 1], p50: at(50), p95: at(95), p99: at(99) };
}

/** 依時間分桶，回傳從第 0 桶起連續（含空桶）的陣列 */
function bucketBy(results, sizeMs) {
  let t0 = Infinity;
  for (const r of results) if (r.startedAt < t0) t0 = r.startedAt;
  const buckets = [];
  for (const r of results) {
    const i = Math.floor((r.startedAt - t0) / sizeMs);
    while (buckets.length <= i) buckets.push({ success: 0, failed: 0, latencySum: 0 });
    const b = buckets[i];
    if (r.status === "success") { b.success++; b.latencySum += r.latency; }
    else b.failed++;
  }
  return buckets;
}

function calcTpsBySecond(results) {
  return bucketBy(results, 1000).map((b, second) => ({
    second, tps: b.success, total: b.success + b.failed, failed: b.failed,
  }));
}

function calcByMinute(results) {
  return bucketBy(results, 60000).map((b, i) => ({
    minute: i + 1, success: b.success, failed: b.failed, total: b.success + b.failed,
    avgLatency: b.success ? Math.round(b.latencySum / b.success) : 0,
  }));
}

function calcBatchSummary(results) {
  const batches = new Map();
  for (const r of results) {
    let b = batches.get(r.batchId);
    if (!b) batches.set(r.batchId, b = { total: 0, success: 0, reordered: 0, blockNums: new Set() });
    b.total++;
    if (r.status === "success") b.success++;
    if (r.todReordered === true) b.reordered++;
    if (r.blockNumber !== null) b.blockNums.add(r.blockNumber);
  }
  return batches;
}

module.exports = { latencyStats, calcTpsBySecond, calcByMinute, calcBatchSummary };
