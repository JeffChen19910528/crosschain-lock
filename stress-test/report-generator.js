const ExcelJS = require("exceljs");
const dayjs   = require("dayjs");
const path    = require("path");
const fs      = require("fs");
const stats   = require("./lib/stats");
const { STRESS } = require("../config/network");

class ReportGenerator {
  async generate(results, summary) {
    fs.mkdirSync(summary.reportDir, { recursive: true });
    const filename = `crosschain-report-${dayjs().format("YYYYMMDD-HHmmss-SSS")}-${summary.direction}.xlsx`;
    const filepath = path.join(summary.reportDir, filename);
    // 串流寫入：明細列寫完即釋放，記憶體不隨交易筆數成倍成長
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: filepath, useStyles: true });
    workbook.creator = "CrossChain Lab";

    this._addSummarySheet(workbook, results, summary);
    this._addDetailSheet(workbook, results, summary);
    this._addTpsSheet(workbook, results);
    this._addMinuteSheet(workbook, results);
    if (summary.todMode) this._addTodSheet(workbook, results, summary);

    await workbook.commit();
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

    const lock = stats.latencyStats(results);
    const rows = [
      { key: "報表產生時間",          value: dayjs().format("YYYY-MM-DD HH:mm:ss") },
      { key: "測試模式",              value: summary.todMode ? "TOD Analysis（暫停 automine）" : "Normal" },
      { key: "交易方向",              value: summary.direction === "BtoA" ? "B→A" : "A→B" },
      { key: "測試持續時間 (秒)",     value: (summary.durationMs / 1000).toFixed(2) },
      { key: "並發數 (CONCURRENCY)",   value: summary.concurrency },
      { key: "Gas Price 遞增步距 (Gwei)", value: summary.gasStep ?? 1 },
      { key: "每筆交易金額 (ETH)",    value: summary.amountEth },
      { key: "總批次數",              value: Math.ceil(summary.totalTx / summary.concurrency) },
      { key: "總發送交易數",          value: summary.totalTx },
      { key: "成功數",               value: summary.success },
      { key: "失敗數",               value: summary.fail },
      { key: "成功率 (%)",           value: ((summary.success / Math.max(summary.totalTx, 1)) * 100).toFixed(2) },
      { key: "鎖定吞吐量 (TPS)",      value: summary.tps },
      { key: "鎖定平均延遲 (ms)",     value: lock.avg },
      { key: "鎖定最小延遲 (ms)",     value: lock.min },
      { key: "鎖定最大延遲 (ms)",     value: lock.max },
      { key: "鎖定 P50 延遲 (ms)",    value: lock.p50 },
      { key: "鎖定 P95 延遲 (ms)",    value: lock.p95 },
      { key: "鎖定 P99 延遲 (ms)",    value: lock.p99 },
      { key: "── 端到端（鎖定 → 目標鏈釋放） ──", value: "" },
      { key: "已釋放筆數",            value: summary.released },
      { key: "未釋放筆數",            value: summary.unreleased },
      { key: "停止送單時已釋放筆數",  value: summary.releasedAtSendEnd },
      { key: "端到端吞吐量 (TPS)",    value: summary.e2eTps },
      { key: "端到端 P50 延遲 (ms)",  value: summary.e2eLatency.p50 },
      { key: "端到端 P95 延遲 (ms)",  value: summary.e2eLatency.p95 },
      { key: "端到端 P99 延遲 (ms)",  value: summary.e2eLatency.p99 },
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

    this._styleHeader(sheet);
    for (const data of rows) {
      const row = sheet.addRow(data);
      if (data.key.startsWith("──")) { // 分隔行加底色
        row.eachCell(cell => {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF334155" } };
          cell.font = { bold: true, color: { argb: "FFFBBF24" } };
        });
      }
      row.commit();
    }
    sheet.commit();
  }

  // ── Sheet 2：每筆交易明細 ──────────────────────────────────────────────────
  _addDetailSheet(workbook, results, summary) {
    const sheet = workbook.addWorksheet("交易明細 Detail");
    sheet.columns = [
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
      { header: "鎖定延遲 (ms)",  key: "latency",         width: 14 },
      { header: "端到端延遲 (ms)", key: "releaseLatency",  width: 16 },
      { header: "RequestId",      key: "requestId",       width: 68 },
      { header: "TxHash",         key: "txHash",          width: 68 },
      { header: "錯誤訊息",       key: "error",           width: 50 },
    ];

    this._styleHeader(sheet);

    // 單次走訪：寫列、著色、提交
    for (const r of results) {
      const row = sheet.addRow({
        ...r,
        timestamp:    new Date(r.startedAt).toISOString(),
        direction:    r.direction === "BtoA" ? "B→A" : "A→B",
        todReordered: r.todReordered === null ? "N/A" : r.todReordered ? "YES (重排)" : "NO",
      });
      row.getCell("status").fill = {
        type: "pattern", pattern: "solid",
        fgColor: { argb: r.status === "success" ? "FF90EE90" : "FFFF6B6B" },
      };
      if (r.todReordered) {
        const cell = row.getCell("todReordered");
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFBBF24" } };
        cell.font = { bold: true, color: { argb: "FF1E293B" } };
      }
      row.commit();
    }
    sheet.commit();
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
    this._styleHeader(sheet);
    for (const r of stats.calcTpsBySecond(results)) sheet.addRow(r).commit();
    sheet.commit();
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

    const data = stats.calcByMinute(results);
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
      const rateVal = parseFloat(row.getCell("successRate").value);
      if (rateVal < STRESS.SUCCESS_RATE_WARN_THRESHOLD_PCT) {
        row.getCell("successRate").fill = {
          type: "pattern", pattern: "solid", fgColor: { argb: "FFFBBF24" },
        };
      }
    });

    sheet.commit();

    // 註：exceljs（開源版）不提供 Worksheet.addChart API，故不在此嵌入折線圖；
    // 本表資料完整，可於 Excel 內用「插入圖表」直接選取 A:C 或 A:G 繪製。
  }

  // ── Sheet 5：TOD 批次分析（僅 TOD 模式） ───────────────────────────────────
  _addTodSheet(workbook, results, summary) {
    const sheet = workbook.addWorksheet("TOD 批次分析");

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
    // 串流模式下欄寬必須在第一列寫出前設定
    [10, 10, 10, 12, 12, 24].forEach((w, i) => { sheet.getColumn(i + 1).width = w; });
    descRows.forEach(r => sheet.addRow(r));
    sheet.getRow(1).font = { bold: true, size: 13, color: { argb: "FFFBBF24" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };

    const batches = stats.calcBatchSummary(results);

    sheet.addRow(["批次 ID", "總筆數", "成功", "TOD 重排", "同一區塊", "區塊號(s)"]);
    const headerRow = sheet.lastRow;
    headerRow.eachCell(cell => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2C5F8A" } };
      cell.alignment = { horizontal: "center" };
    });

    let reorderBatches = 0, sameBlockBatches = 0;
    for (const [batchId, b] of [...batches].sort(([a], [z]) => a - z)) {
      const sameBlock = b.blockNums.size === 1;  // 全部在同一區塊 = mempool 同時處理
      if (b.reordered > 0) reorderBatches++;
      if (sameBlock) sameBlockBatches++;
      const row = sheet.addRow([
        batchId, b.total, b.success, b.reordered, sameBlock ? "YES" : "NO", [...b.blockNums].join(", "),
      ]);
      if (b.reordered > 0) {
        row.getCell(4).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFBBF24" } };
        row.getCell(4).font = { bold: true, color: { argb: "FF1E293B" } };
      }
      if (sameBlock) {
        row.getCell(5).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF86EFAC" } };
        row.getCell(5).font = { bold: true, color: { argb: "FF14532D" } };
      }
      row.commit();
    }

    sheet.addRow([]);
    const total = sheet.addRow([`總計：${batches.size} 批，${reorderBatches} 批出現 TOD 重排，${sameBlockBatches} 批成功在同一區塊競爭`]);
    total.getCell(1).font = { bold: true, color: { argb: "FF60A5FA" } };
    sheet.commit();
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
