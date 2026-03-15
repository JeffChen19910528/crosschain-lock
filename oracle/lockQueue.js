/**
 * LockQueue：使用 async 佇列確保跨鏈請求依序處理
 * 即使 Chain A 同時發出多個 CrossChainRequest，
 * Oracle 仍以 FIFO 序列化處理，避免 Chain B 重複釋放競爭
 */
class LockQueue {
  constructor() {
    this.queue = [];
    this.processing = false;
  }

  enqueue(task) {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this._processNext();
    });
  }

  async _processNext() {
    if (this.processing || this.queue.length === 0) return;
    this.processing = true;
    const { task, resolve, reject } = this.queue.shift();
    try {
      const result = await task();
      resolve(result);
    } catch (err) {
      reject(err);
    } finally {
      this.processing = false;
      this._processNext();
    }
  }

  get pendingCount() {
    return this.queue.length;
  }
}

module.exports = LockQueue;
