const ExcelJS = require("exceljs");
const dayjs   = require("dayjs");
const path    = require("path");
const fs      = require("fs");

class ReportGenerator {
  async generate(results, summary) {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "CrossChain Lab";
    workbook.created = new Date();

    // ---- Sheet 1: 摘要 ----
    const summarySheet = workbook.addWorksheet("摘要 Summary");
    summarySheet.columns = [
      { header: "項目",   key: "key",   width: 32 },
      { header: "數值",   key: "value", width: 32 },
    ];
    summarySheet.addRows([
      { key: "測試開始時間",          value: dayjs().format("YYYY-MM-DD HH:mm:ss") },
      { key: "測試持續時間 (秒)",     value: (summary.durationMs / 1000).toFixed(2) },
      { key: "最大併發數",            value: summary.concurrency },
      { key: "每筆交易金額 (ETH)",    value: summary.amountEth },
      { key: "總發送交易數",          value: summary.totalTx },
      { key: "成功數",               value: summary.success },
      { key: "失敗數",               value: summary.fail },
      { key: "成功率 (%)",           value: ((summary.success / summary.totalTx) * 100).toFixed(2) },
      { key: "平均吞吐量 (TPS)",      value: summary.tps },
      { key: "平均延遲 (ms)",         value: this._avgLatency(results) },
      { key: "最小延遲 (ms)",         value: this._minLatency(results) },
      { key: "最大延遲 (ms)",         value: this._maxLatency(results) },
      { key: "P50 延遲 (ms)",        value: this._percentile(results, 50) },
      { key: "P95 延遲 (ms)",        value: this._percentile(results, 95) },
      { key: "P99 延遲 (ms)",        value: this._percentile(results, 99) },
    ]);
    this._styleHeader(summarySheet);

    // ---- Sheet 2: 每筆交易明細 ----
    const detailSheet = workbook.addWorksheet("交易明細 Detail");
    detailSheet.columns = [
      { header: "#",         key: "index",     width: 8  },
      { header: "時間戳",     key: "timestamp", width: 26 },
      { header: "狀態",       key: "status",    width: 10 },
      { header: "發送地址",   key: "sender",    width: 44 },
      { header: "目標地址",   key: "target",    width: 44 },
      { header: "金額 (ETH)", key: "amount",    width: 14 },
      { header: "延遲 (ms)",  key: "latency",   width: 14 },
      { header: "TxHash",     key: "txHash",    width: 68 },
      { header: "錯誤訊息",   key: "error",     width: 60 },
    ];
    results.forEach(r => detailSheet.addRow(r));
    this._styleHeader(detailSheet);

    // 成功/失敗著色
    detailSheet.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      const status = row.getCell("status").value;
      row.getCell("status").fill = {
        type: "pattern", pattern: "solid",
        fgColor: { argb: status === "success" ? "FF90EE90" : "FFFF6B6B" },
      };
    });

    // ---- Sheet 3: 每秒 TPS 統計 ----
    const tpsSheet = workbook.addWorksheet("TPS 統計");
    tpsSheet.columns = [
      { header: "秒數 (Elapsed)", key: "second", width: 18 },
      { header: "該秒成功 TPS",  key: "tps",    width: 18 },
      { header: "該秒總交易",    key: "total",  width: 16 },
      { header: "該秒失敗",      key: "failed", width: 14 },
    ];
    const tpsData = this._calcTpsBySecond(results);
    tpsData.forEach(r => tpsSheet.addRow(r));
    this._styleHeader(tpsSheet);

    // ---- 儲存 ----
    fs.mkdirSync(summary.reportDir, { recursive: true });
    const filename = `crosschain-report-${dayjs().format("YYYYMMDD-HHmmss")}.xlsx`;
    const filepath = path.join(summary.reportDir, filename);
    await workbook.xlsx.writeFile(filepath);
    console.log(`[Report] Excel saved: ${filepath}`);
    return filepath;
  }

  _avgLatency(results) {
    const ok = results.filter(r => r.status === "success");
    if (!ok.length) return 0;
    return Math.round(ok.reduce((s, r) => s + r.latency, 0) / ok.length);
  }
  _minLatency(results) {
    const ok = results.filter(r => r.status === "success");
    return ok.length ? Math.min(...ok.map(r => r.latency)) : 0;
  }
  _maxLatency(results) {
    const ok = results.filter(r => r.status === "success");
    return ok.length ? Math.max(...ok.map(r => r.latency)) : 0;
  }
  _percentile(results, p) {
    const ok = results.filter(r => r.status === "success").map(r => r.latency).sort((a, b) => a - b);
    if (!ok.length) return 0;
    const idx = Math.ceil((p / 100) * ok.length) - 1;
    return ok[Math.max(0, idx)];
  }
  _calcTpsBySecond(results) {
    const buckets = {};
    const t0 = results.length ? new Date(results[0].timestamp).getTime() : 0;
    results.forEach(r => {
      const sec = Math.floor((new Date(r.timestamp).getTime() - t0) / 1000);
      if (!buckets[sec]) buckets[sec] = { total: 0, success: 0, failed: 0 };
      buckets[sec].total++;
      if (r.status === "success") buckets[sec].success++;
      else buckets[sec].failed++;
    });
    return Object.entries(buckets)
      .sort(([a], [b]) => parseInt(a) - parseInt(b))
      .map(([sec, v]) => ({
        second: parseInt(sec),
        tps:    v.success,
        total:  v.total,
        failed: v.failed,
      }));
  }
  _styleHeader(sheet) {
    sheet.getRow(1).eachCell(cell => {
      cell.font      = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill      = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2C5F8A" } };
      cell.alignment = { horizontal: "center" };
    });
    sheet.getRow(1).height = 20;
  }
}

module.exports = ReportGenerator;
