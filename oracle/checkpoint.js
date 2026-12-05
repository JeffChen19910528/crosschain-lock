/**
 * Checkpoint：記錄「此區塊（含）之前的請求都已完成」的游標並落盤。
 * Oracle 重啟後從游標之後回補事件，停機期間的鎖定不會遺失。
 * 以部署區塊雜湊辨識鏈的世代：測試鏈重啟後舊游標自動作廢。
 */
const fs = require("fs");
const path = require("path");

class Checkpoint {
  constructor(file, generation, startBlock) {
    this.file = file;
    this.generation = generation;
    this.cursor = startBlock - 1;
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      if (saved.generation === generation && Number.isInteger(saved.cursor)) this.cursor = saved.cursor;
    } catch (_) { /* 尚無游標或檔案毀損：從部署區塊重放（合約端冪等） */ }
    this.scanned = this.cursor;
    this.outstanding = new Map(); // block → 未完成筆數（依區塊遞增插入）
  }

  track(block) {
    this.outstanding.set(block, (this.outstanding.get(block) || 0) + 1);
  }

  done(block) {
    this.outstanding.set(block, this.outstanding.get(block) - 1);
  }

  /** 推進游標並在有變動時寫檔（先寫暫存檔再 rename，避免寫到一半毀損） */
  flush() {
    let next = this.scanned;
    for (const [block, remaining] of this.outstanding) {
      if (remaining > 0) { next = block - 1; break; }
      this.outstanding.delete(block);
    }
    if (next <= this.cursor) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ generation: this.generation, cursor: next }));
    fs.renameSync(tmp, this.file);
    this.cursor = next;
  }
}

module.exports = Checkpoint;
