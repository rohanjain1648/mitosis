"use strict";
// Routes orders round-robin to ready workers, tracks in-flight orders, sheds beyond a cap.

class Router {
  constructor({ maxInflight = 2000, now = () => Date.now() } = {}) {
    this.maxInflight = maxInflight;
    this.now = now;
    this.targets = [];
    this.next = 0;
    this.pending = new Map(); // order id -> { workerId, intendedAt }
    this.perWorker = new Map(); // workerId -> count
    this._shed = 0;
  }

  setTargets(workers) {
    this.targets = workers.slice();
  }

  dispatch(order, intendedAt) {
    if (this.pending.size >= this.maxInflight) return this._shedOne();
    const n = this.targets.length;
    for (let k = 0; k < n; k++) {
      const w = this.targets[this.next++ % n];
      if (w.state !== "ready") continue;
      this.pending.set(order.id, { workerId: w.id, intendedAt });
      this.perWorker.set(w.id, (this.perWorker.get(w.id) || 0) + 1);
      w.send({ type: "order", id: order.id, intendedAt, order });
      return "sent";
    }
    return this._shedOne();
  }

  _shedOne() {
    this._shed++;
    return "shed";
  }

  _forget(id, workerId) {
    this.pending.delete(id);
    const c = (this.perWorker.get(workerId) || 1) - 1;
    if (c > 0) this.perWorker.set(workerId, c);
    else this.perWorker.delete(workerId);
  }

  onResult(workerId, msg) {
    const p = this.pending.get(msg.id);
    if (!p || p.workerId !== workerId) return null;
    this._forget(msg.id, workerId);
    return { latencyMs: this.now() - p.intendedAt, workerId, ...msg };
  }

  // Forgets every unanswered order of a worker; returns how many there were.
  dropWorker(workerId) {
    let n = 0;
    for (const [id, p] of this.pending) {
      if (p.workerId === workerId) {
        this.pending.delete(id);
        n++;
      }
    }
    this.perWorker.delete(workerId);
    this.targets = this.targets.filter((w) => w.id !== workerId);
    return n;
  }

  inflight(workerId) {
    return workerId === undefined ? this.pending.size : this.perWorker.get(workerId) || 0;
  }

  get shed() {
    return this._shed;
  }
}

module.exports = { Router };
