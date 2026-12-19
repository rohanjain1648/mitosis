"use strict";
// Decision log (what happened and why) and the advice queue (what the policy would do to pinned modules).
const MAX_RECORDS = 200;

class DecisionLog {
  constructor() {
    this.records = []; // oldest first
    this._advice = [];
    this.seq = 0;
    this.adviceSeq = 0;
  }

  add(rec) {
    const id = `d${++this.seq}`;
    this.records.push({ ...rec, id, at: rec.at ?? Date.now() });
    if (this.records.length > MAX_RECORDS) this.records.splice(0, this.records.length - MAX_RECORDS);
    return id;
  }

  get(id) {
    return this.records.find((r) => r.id === id) || null;
  }

  observe(id, observed) {
    const r = this.get(id);
    if (r) r.observed = { ...observed };
    return Boolean(r);
  }

  list(limit = 20) {
    return this.records.slice(-Math.max(0, limit)).reverse();
  }

  addAdvice(proposed) {
    const hit = this._advice.find((a) => a.module === proposed.module && a.kind === proposed.kind);
    if (hit) {
      Object.assign(hit, proposed, { id: hit.id, at: Date.now() });
      return hit.id;
    }
    const id = `a${++this.adviceSeq}`;
    this._advice.push({ ...proposed, id, at: Date.now() });
    return id;
  }

  advice() {
    return this._advice.map((a) => ({ ...a }));
  }

  takeAdvice(id) {
    const i = this._advice.findIndex((a) => a.id === id);
    return i < 0 ? null : this._advice.splice(i, 1)[0];
  }

  clearAdvice(module) {
    this._advice = module ? this._advice.filter((a) => a.module !== module) : [];
  }
}

module.exports = { DecisionLog, MAX_RECORDS };
