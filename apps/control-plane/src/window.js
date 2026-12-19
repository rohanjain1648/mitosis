"use strict";
// Time-sliced sliding window of latencies (µs in, ms out) and errors.
const { LogHistogram } = require("./histogram");

// Milliseconds of data a window holds at nowMs: its full slices plus the elapsed part of the newest one.
// Dividing by the whole span instead under-reports rates by up to one slice (20% for 5 × 1 s).
function coveredMs(nowMs, spanMs, sliceMs) {
  const n = Math.ceil(spanMs / sliceMs);
  const cur = Math.floor(nowMs / sliceMs);
  return (n - 1) * sliceMs + (nowMs - cur * sliceMs) + 1;
}

class SlidingWindow {
  constructor({ spanMs, sliceMs = 1000 }) {
    if (!(spanMs > 0)) throw new RangeError("spanMs must be > 0");
    this.spanMs = spanMs;
    this.sliceMs = sliceMs;
    this.slices = new Map(); // slice index -> { hist, errors }
  }

  _slice(nowMs) {
    const idx = Math.floor(nowMs / this.sliceMs);
    let s = this.slices.get(idx);
    if (!s) {
      s = { hist: new LogHistogram(), errors: 0 };
      this.slices.set(idx, s);
      const oldest = idx - Math.ceil(this.spanMs / this.sliceMs);
      for (const k of this.slices.keys()) if (k <= oldest) this.slices.delete(k);
    }
    return s;
  }

  record(us, nowMs) {
    this._slice(nowMs).hist.record(us);
  }

  recordError(nowMs) {
    this._slice(nowMs).errors++;
  }

  stats(nowMs) {
    const cur = Math.floor(nowMs / this.sliceMs);
    const oldest = cur - Math.ceil(this.spanMs / this.sliceMs);
    const hist = new LogHistogram();
    let errors = 0;
    for (const [k, s] of this.slices) {
      if (k > oldest && k <= cur) {
        hist.merge(s.hist);
        errors += s.errors;
      }
    }
    const count = hist.count;
    const total = count + errors;
    return {
      count,
      errors,
      ratePerS: count / (coveredMs(nowMs, this.spanMs, this.sliceMs) / 1000),
      errorRate: total === 0 ? 0 : errors / total,
      p50: hist.percentile(50) / 1000,
      p95: hist.percentile(95) / 1000,
      p99: hist.percentile(99) / 1000,
      max: hist.max / 1000,
    };
  }
}

module.exports = { SlidingWindow, coveredMs };
