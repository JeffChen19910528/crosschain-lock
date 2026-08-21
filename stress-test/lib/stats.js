/**
 * stress-test/lib/stats.js — 純統計計算，不涉及 Excel/展示邏輯
 * 由 report-generator.js 使用，讓「算什麼」與「怎麼畫」分開維護。
 */
function avgLatency(results) {
  const ok = results.filter(r => r.status === "success");
  if (!ok.length) return 0;
  return Math.round(ok.reduce((s, r) => s + r.latency, 0) / ok.length);
}

function minLatency(results) {
  const ok = results.filter(r => r.status === "success");
  return ok.length ? Math.min(...ok.map(r => r.latency)) : 0;
}

function maxLatency(results) {
  const ok = results.filter(r => r.status === "success");
  return ok.length ? Math.max(...ok.map(r => r.latency)) : 0;
}

function percentile(results, p) {
  const sorted = results.filter(r => r.status === "success")
    .map(r => r.latency).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

function calcTpsBySecond(results) {
  const buckets = {};
  const sorted = [...results].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  const t0 = sorted.length ? new Date(sorted[0].timestamp).getTime() : 0;
  sorted.forEach(r => {
    const sec = Math.floor((new Date(r.timestamp).getTime() - t0) / 1000);
    if (!buckets[sec]) buckets[sec] = { total: 0, success: 0, failed: 0 };
    buckets[sec].total++;
    if (r.status === "success") buckets[sec].success++;
    else buckets[sec].failed++;
  });
  return Object.entries(buckets)
    .sort(([a], [b]) => parseInt(a) - parseInt(b))
    .map(([sec, v]) => ({ second: parseInt(sec), tps: v.success, total: v.total, failed: v.failed }));
}

function calcByMinute(results) {
  if (!results.length) return [];
  const sorted = [...results].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  const t0 = new Date(sorted[0].timestamp).getTime();
  const buckets = {};

  sorted.forEach(r => {
    const min = Math.floor((new Date(r.timestamp).getTime() - t0) / 60000);
    if (!buckets[min]) buckets[min] = { success: 0, failed: 0, latencies: [] };
    if (r.status === "success") {
      buckets[min].success++;
      buckets[min].latencies.push(r.latency);
    } else {
      buckets[min].failed++;
    }
  });

  // 補齊中間空缺的分鐘（確保折線圖連續）
  const maxMin = Math.max(...Object.keys(buckets).map(Number));
  return Array.from({ length: maxMin + 1 }, (_, min) => {
    const b = buckets[min] || { success: 0, failed: 0, latencies: [] };
    const total = b.success + b.failed;
    const avg = b.latencies.length
      ? Math.round(b.latencies.reduce((s, v) => s + v, 0) / b.latencies.length)
      : 0;
    return { minute: min + 1, success: b.success, failed: b.failed, total, avgLatency: avg };
  });
}

function calcBatchSummary(results) {
  const batchMap = {};
  results.forEach(r => {
    if (!batchMap[r.batchId]) {
      batchMap[r.batchId] = { total: 0, success: 0, reordered: 0, blockNums: new Set() };
    }
    const b = batchMap[r.batchId];
    b.total++;
    if (r.status === "success") b.success++;
    if (r.todReordered === true) b.reordered++;
    if (r.blockNumber !== null) b.blockNums.add(r.blockNumber);
  });
  return batchMap;
}

module.exports = {
  avgLatency, minLatency, maxLatency, percentile,
  calcTpsBySecond, calcByMinute, calcBatchSummary,
};
