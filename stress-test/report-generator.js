const ExcelJS = require("exceljs");
const dayjs   = require("dayjs");
const path    = require("path");
const fs      = require("fs");

class ReportGenerator {
  async generate(results, summary) {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "CrossChain Lab";
    workbook.created = new Date();

    this._addSummarySheet(workbook, results, summary);
    this._addDetailSheet(workbook, results, summary);
    this._addTpsSheet(workbook, results);
    this._addMinuteSheet(workbook, results);
    if (summary.todMode) this._addTodSheet(workbook, results, summary);

    fs.mkdirSync(summary.reportDir, { recursive: true });
    const filename = `crosschain-report-${dayjs().format("YYYYMMDD-HHmmss")}.xlsx`;
    const filepath = path.join(summary.reportDir, filename);
    await workbook.xlsx.writeFile(filepath);
    console.log(`[Report] Excel saved: ${filepath}`);
    return filepath;
  }

  // ── Sheet 1：摘要 ──────────────────────────────────────────────────────────
  _addSummarySheet(workbook, results, summary) {
    const sheet = workbook.addWorksheet("摘要 Summary");
    sheet.columns = [
      { header: "項目",   key: "key",   width: 36 },
      { header: "數值",   key: "value", width: 32 },
    ];

    const rows = [
      { key: "測試開始時間",          value: dayjs().format("YYYY-MM-DD HH:mm:ss") },
      { key: "測試模式",              value: summary.todMode ? "TOD Analysis（暫停 automine）" : "Normal" },
      { key: "交易方向",              value: summary.direction === "BtoA" ? "B→A" : "A→B" },
      { key: "測試持續時間 (秒)",     value: (summary.durationMs / 1000).toFixed(2) },
      { key: "批次並發數 (CONCURRENCY)", value: summary.concurrency },
      { key: "Gas Price 遞增步距 (Gwei)", value: summary.gasStep ?? 1 },
      { key: "每筆交易金額 (ETH)",    value: summary.amountEth },
      { key: "總批次數",              value: Math.ceil(summary.totalTx / summary.concurrency) },
      { key: "總發送交易數",          value: summary.totalTx },
      { key: "成功數",               value: summary.success },
      { key: "失敗數",               value: summary.fail },
      { key: "成功率 (%)",           value: ((summary.success / Math.max(summary.totalTx, 1)) * 100).toFixed(2) },
      { key: "平均吞吐量 (TPS)",      value: summary.tps },
      { key: "平均延遲 (ms)",         value: this._avgLatency(results) },
      { key: "最小延遲 (ms)",         value: this._minLatency(results) },
      { key: "最大延遲 (ms)",         value: this._maxLatency(results) },
      { key: "P50 延遲 (ms)",        value: this._percentile(results, 50) },
      { key: "P95 延遲 (ms)",        value: this._percentile(results, 95) },
      { key: "P99 延遲 (ms)",        value: this._percentile(results, 99) },
    ];

    if (summary.todMode) {
      const pct = summary.success
        ? ((summary.todReorderCount / summary.success) * 100).toFixed(1)
        : "0.0";
      rows.push(
        { key: "── TOD 分析 ──", value: "" },
        { key: "TOD 重排筆數",           value: summary.todReorderCount },
        { key: "TOD 重排率 (%)",         value: pct },
        { key: "說明：TOD 重排 = 上鏈順序 ≠ 提交順序（因 gasPrice 不同）", value: "" },
        { key: "說明：lock 序列化正確 = 所有重排筆皆成功釋放，無遺漏", value: "" },
      );
    }

    sheet.addRows(rows);
    this._styleHeader(sheet);

    // 分隔行加底色
    sheet.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      const key = row.getCell("key").value || "";
      if (String(key).startsWith("──")) {
        row.eachCell(cell => {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF334155" } };
          cell.font = { bold: true, color: { argb: "FFFBBF24" } };
        });
      }
    });
  }

  // ── Sheet 2：每筆交易明細 ──────────────────────────────────────────────────
  _addDetailSheet(workbook, results, summary) {
    const sheet = workbook.addWorksheet("交易明細 Detail");
    const cols = [
      { header: "#",              key: "index",           width: 8  },
      { header: "批次 ID",        key: "batchId",         width: 10 },
      { header: "批次內提交序",   key: "positionInBatch", width: 14 },
      { header: "方向",           key: "direction",       width: 8  },
      { header: "時間戳",         key: "timestamp",       width: 24 },
      { header: "狀態",           key: "status",          width: 10 },
      { header: "Gas Price (Gwei)", key: "gasPriceGwei",  width: 18 },
      { header: "區塊號",         key: "blockNumber",     width: 12 },
      { header: "區塊內 txIndex", key: "txIndexInBlock",  width: 14 },
      { header: "上鏈順序 (批次內)", key: "miningOrder",  width: 16 },
      { header: "TOD 重排",       key: "todReordered",    width: 12 },
      { header: "發送地址",       key: "sender",          width: 44 },
      { header: "目標地址",       key: "target",          width: 44 },
      { header: "金額 (ETH)",     key: "amount",          width: 12 },
      { header: "延遲 (ms)",      key: "latency",         width: 12 },
      { header: "TxHash",         key: "txHash",          width: 68 },
      { header: "錯誤訊息",       key: "error",           width: 50 },
    ];
    sheet.columns = cols;

    results.forEach(r => {
      sheet.addRow({
        ...r,
        direction:   r.direction === "BtoA" ? "B→A" : "A→B",
        todReordered: r.todReordered === null ? "N/A"
                    : r.todReordered ? "YES (重排)" : "NO",
      });
    });

    this._styleHeader(sheet);

    // 成功/失敗/重排著色
    sheet.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      const status     = row.getCell("status").value;
      const todCell    = row.getCell("todReordered");
      row.getCell("status").fill = {
        type: "pattern", pattern: "solid",
        fgColor: { argb: status === "success" ? "FF90EE90" : "FFFF6B6B" },
      };
      if (String(todCell.value).includes("YES")) {
        todCell.fill = {
          type: "pattern", pattern: "solid", fgColor: { argb: "FFFBBF24" },
        };
        todCell.font = { bold: true, color: { argb: "FF1E293B" } };
      }
    });
  }

  // ── Sheet 3：每秒 TPS 統計 ─────────────────────────────────────────────────
  _addTpsSheet(workbook, results) {
    const sheet = workbook.addWorksheet("TPS 統計");
    sheet.columns = [
      { header: "秒數 (Elapsed)", key: "second", width: 16 },
      { header: "成功 TPS",       key: "tps",    width: 14 },
      { header: "該秒總交易",     key: "total",  width: 14 },
      { header: "該秒失敗",       key: "failed", width: 12 },
    ];
    this._calcTpsBySecond(results).forEach(r => sheet.addRow(r));
    this._styleHeader(sheet);
  }

  // ── Sheet 4：每分鐘交易量（折線圖用） ────────────────────────────────────────
  _addMinuteSheet(workbook, results) {
    const sheet = workbook.addWorksheet("每分鐘交易量");
    sheet.columns = [
      { header: "分鐘 (Elapsed min)", key: "minute",      width: 20 },
      { header: "成功筆數",           key: "success",     width: 14 },
      { header: "失敗筆數",           key: "failed",      width: 14 },
      { header: "總筆數",             key: "total",       width: 12 },
      { header: "成功率 (%)",         key: "successRate", width: 14 },
      { header: "平均延遲 (ms)",       key: "avgLatency",  width: 16 },
      { header: "累計成功",           key: "cumSuccess",  width: 14 },
      { header: "累計總計",           key: "cumTotal",    width: 14 },
    ];
    this._styleHeader(sheet);

    const data = this._calcByMinute(results);
    let cumSuccess = 0, cumTotal = 0;
    data.forEach(r => {
      cumSuccess += r.success;
      cumTotal   += r.total;
      const row = sheet.addRow({
        minute:      r.minute,
        success:     r.success,
        failed:      r.failed,
        total:       r.total,
        successRate: r.total ? ((r.success / r.total) * 100).toFixed(1) : "0.0",
        avgLatency:  r.avgLatency,
        cumSuccess,
        cumTotal,
      });
      // 成功率低於 80% 標橘色警示
      const rateVal = parseFloat(row.getCell("successRate").value);
      if (rateVal < 80) {
        row.getCell("successRate").fill = {
          type: "pattern", pattern: "solid", fgColor: { argb: "FFFBBF24" },
        };
      }
    });

    // ── 嵌入折線圖 ──
    const lastRow = data.length + 1;  // +1 for header

    // 成功/失敗筆數折線圖
    sheet.addChart("line", {
      title: { name: "每分鐘交易量" },
      series: [
        {
          name:   { sheetName: "每分鐘交易量", address: "B1" },
          xValues: { sheetName: "每分鐘交易量", address: `A2:A${lastRow}` },
          yValues: { sheetName: "每分鐘交易量", address: `B2:B${lastRow}` },
        },
        {
          name:   { sheetName: "每分鐘交易量", address: "C1" },
          xValues: { sheetName: "每分鐘交易量", address: `A2:A${lastRow}` },
          yValues: { sheetName: "每分鐘交易量", address: `C2:C${lastRow}` },
        },
      ],
      plotArea: { catAxis: { title: "分鐘" }, valAxis: { title: "筆數" } },
      tl: { col: 9, row: 1 },
      br: { col: 18, row: 20 },
    });

    // 累計成功折線圖
    sheet.addChart("line", {
      title: { name: "累計成功交易量" },
      series: [
        {
          name:   { sheetName: "每分鐘交易量", address: "G1" },
          xValues: { sheetName: "每分鐘交易量", address: `A2:A${lastRow}` },
          yValues: { sheetName: "每分鐘交易量", address: `G2:G${lastRow}` },
        },
      ],
      plotArea: { catAxis: { title: "分鐘" }, valAxis: { title: "累計筆數" } },
      tl: { col: 9, row: 22 },
      br: { col: 18, row: 41 },
    });
  }

  _calcByMinute(results) {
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
      const avgLatency = b.latencies.length
        ? Math.round(b.latencies.reduce((s, v) => s + v, 0) / b.latencies.length)
        : 0;
      return { minute: min + 1, success: b.success, failed: b.failed, total, avgLatency };
    });
  }

  // ── Sheet 5：TOD 批次分析（僅 TOD 模式） ───────────────────────────────────
  _addTodSheet(workbook, results, summary) {
    const sheet = workbook.addWorksheet("TOD 批次分析");

    // ─ 說明區 ─
    const descRows = [
      ["TOD（Transaction Order Dependence）批次分析"],
      [""],
      ["測試原理："],
      ["  每批 " + summary.concurrency + " 筆交易同時送入 mempool，各筆 gasPrice 依序遞增 " + summary.gasStep + " Gwei"],
      ["  礦工出塊時依 gasPrice 降序排列 → 最高 gasPrice 先上鏈（txIndex=0）"],
      ["  因此「提交順序（positionInBatch 小→先送）」與「上鏈順序（miningOrder 小→先上鏈）」反轉"],
      ["  若所有重排筆皆成功完成跨鏈釋放 → 表示 lock 序列化正確，不因 TOD 產生重放或遺漏"],
      [""],
    ];
    descRows.forEach(r => sheet.addRow(r));
    sheet.getRow(1).font = { bold: true, size: 13, color: { argb: "FFFBBF24" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };

    // ─ 批次摘要表 ─
    const batchMap = {};
    results.forEach(r => {
      if (!batchMap[r.batchId]) {
        batchMap[r.batchId] = { total: 0, success: 0, reordered: 0, sameBlock: true, blockNums: new Set() };
      }
      const b = batchMap[r.batchId];
      b.total++;
      if (r.status === "success") b.success++;
      if (r.todReordered === true) b.reordered++;
      if (r.blockNumber !== null) b.blockNums.add(r.blockNumber);
    });

    sheet.addRow(["批次 ID", "總筆數", "成功", "TOD 重排", "同一區塊", "區塊號(s)"]);
    const headerRow = sheet.lastRow;
    headerRow.eachCell(cell => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2C5F8A" } };
      cell.alignment = { horizontal: "center" };
    });

    Object.entries(batchMap)
      .sort(([a], [b]) => parseInt(a) - parseInt(b))
      .forEach(([batchId, b]) => {
        const sameBlock = b.blockNums.size === 1;  // 全部在同一區塊 = mempool 同時處理
        const row = sheet.addRow([
          parseInt(batchId),
          b.total,
          b.success,
          b.reordered,
          sameBlock ? "YES" : "NO",
          [...b.blockNums].join(", "),
        ]);
        // TOD 重排列著色
        if (b.reordered > 0) {
          row.getCell(4).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFBBF24" } };
          row.getCell(4).font = { bold: true, color: { argb: "FF1E293B" } };
        }
        // 同一區塊著色（代表真正 mempool 競爭）
        if (sameBlock) {
          row.getCell(5).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF86EFAC" } };
          row.getCell(5).font = { bold: true, color: { argb: "FF14532D" } };
        }
      });

    sheet.getColumn(1).width = 10;
    sheet.getColumn(2).width = 10;
    sheet.getColumn(3).width = 10;
    sheet.getColumn(4).width = 12;
    sheet.getColumn(5).width = 12;
    sheet.getColumn(6).width = 24;

    // ─ 總計摘要 ─
    sheet.addRow([]);
    const totalBatches  = Object.keys(batchMap).length;
    const reorderBatches = Object.values(batchMap).filter(b => b.reordered > 0).length;
    const sameBlockBatches = Object.values(batchMap).filter(b => b.blockNums.size === 1).length;
    sheet.addRow([`總計：${totalBatches} 批，${reorderBatches} 批出現 TOD 重排，${sameBlockBatches} 批成功在同一區塊競爭`]);
    sheet.lastRow.getCell(1).font = { bold: true, color: { argb: "FF60A5FA" } };
  }

  // ── 輔助計算 ───────────────────────────────────────────────────────────────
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
    const sorted = results.filter(r => r.status === "success")
      .map(r => r.latency).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
  }
  _calcTpsBySecond(results) {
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
