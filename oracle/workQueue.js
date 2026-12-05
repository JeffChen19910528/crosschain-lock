/**
 * WorkQueue：FIFO 工作佇列 + 指數退避重試
 * 以 Map 保存待辦（保留插入順序），入列／去重／出列每筆皆為 O(1)，
 * 取代原本 Array.shift() 在大量積壓時的 O(n²)。
 */
class WorkQueue {
  constructor({ retryBaseMs, retryMaxMs, now = Date.now }) {
    this.ready = new Map();
    this.delayed = []; // { at, items }
    this.retryBaseMs = retryBaseMs;
    this.retryMaxMs = retryMaxMs;
    this.now = now;
  }

  add(item) {
    this.ready.set(item.id, item);
  }

  /** 依 FIFO 取出最多 max 筆 */
  take(max) {
    this._promoteDue();
    const out = [];
    for (const [id, item] of this.ready) {
      if (out.length >= max) break;
      out.push(item);
      this.ready.delete(id);
    }
    return out;
  }

  retry(items) {
    if (!items.length) return;
    let attempts = 0;
    for (const item of items) {
      item.attempts = (item.attempts || 0) + 1;
      attempts = Math.max(attempts, item.attempts);
    }
    const delay = Math.min(this.retryBaseMs * 2 ** Math.min(attempts - 1, 20), this.retryMaxMs);
    this.delayed.push({ at: this.now() + delay, items });
  }

  _promoteDue() {
    if (!this.delayed.length) return;
    const now = this.now();
    this.delayed = this.delayed.filter(({ at, items }) => {
      if (at > now) return true;
      for (const item of items) this.add(item);
      return false;
    });
  }

  get pendingCount() {
    return this.delayed.reduce((n, d) => n + d.items.length, this.ready.size);
  }
}

module.exports = WorkQueue;
