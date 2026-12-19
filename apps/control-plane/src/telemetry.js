"use strict";
// Turns order results, worker stats and process samples into the Signals the policy reads.
const { SlidingWindow, coveredMs } = require("./window");

// Time-sliced running sums and counts, same slice semantics as SlidingWindow.
class RollingSum {
  constructor({ spanMs, sliceMs = 1000 }) {
    this.spanMs = spanMs;
    this.sliceMs = sliceMs;
    this.slices = new Map(); // idx -> { sum, n }
  }
  add(v, nowMs) {
    const idx = Math.floor(nowMs / this.sliceMs);
    let s = this.slices.get(idx);
    if (!s) {
      s = { sum: 0, n: 0 };
      this.slices.set(idx, s);
      const oldest = idx - Math.ceil(this.spanMs / this.sliceMs);
      for (const k of this.slices.keys()) if (k <= oldest) this.slices.delete(k);
    }
    s.sum += v;
    s.n++;
  }
  totals(nowMs) {
    const cur = Math.floor(nowMs / this.sliceMs);
    const oldest = cur - Math.ceil(this.spanMs / this.sliceMs);
    let sum = 0;
    let n = 0;
    for (const [k, s] of this.slices) if (k > oldest && k <= cur) { sum += s.sum; n += s.n; }
    return { sum, n };
  }
}

const STALE_MS = 3000;

class Telemetry {
  constructor({ shortMs = 5000, longMs = 15000, sloP99Ms = 150 } = {}) {
    this.opts = { shortMs, longMs, sloP99Ms };
    this.shortMs = shortMs;
    this.longMs = longMs;
    this.sloP99Ms = sloP99Ms;
    this.e2e = new SlidingWindow({ spanMs: shortMs });
    this.e2eLong = new SlidingWindow({ spanMs: longMs });
    this.shedSum = new RollingSum({ spanMs: shortMs });
    this.mods = {}; // m -> { calls: SlidingWindow, busy: RollingSum, errors: RollingSum }
    this.workers = new Map(); // id -> { last, cpu, at }
    this.procs = new Map(); // pid -> { cpuPct, rssBytes, at }
    this.calibration = {};
  }

  _mod(m) {
    return (this.mods[m] ||= {
      calls: new SlidingWindow({ spanMs: this.shortMs }),
      busy: new RollingSum({ spanMs: this.shortMs }),
      errors: new RollingSum({ spanMs: this.shortMs }),
    });
  }

  recordResult(r, nowMs) {
    if (r.ok) {
      this.e2e.record(r.latencyMs * 1000, nowMs);
      this.e2eLong.record(r.latencyMs * 1000, nowMs);
    } else {
      this.e2e.recordError(nowMs);
      this.e2eLong.recordError(nowMs);
      if (r.errorModule) this._mod(r.errorModule).errors.add(1, nowMs);
    }
    for (const [m, list] of Object.entries(r.timings || {})) {
      const mod = this._mod(m);
      for (const ms of list) {
        mod.calls.record(ms * 1000, nowMs);
        mod.busy.add(ms, nowMs);
      }
    }
  }

  recordShed(nowMs) {
    this.shedSum.add(1, nowMs);
  }

  recordWorkerStats(workerId, s, nowMs) {
    const prev = this.workers.get(workerId);
    const cpuUs = s.cpuUserUs + s.cpuSystemUs;
    let cpu = prev ? prev.cpu : 0;
    if (prev && nowMs > prev.at) cpu = Math.max(0, (cpuUs - prev.cpuUs) / ((nowMs - prev.at) * 1000));
    this.workers.set(workerId, { cpuUs, cpu, at: nowMs, loopP99Ms: s.loopP99Ms, rssBytes: s.rssBytes });
  }

  forgetWorker(workerId) {
    this.workers.delete(workerId);
  }

  recordProcessSample({ pid, cpuPct, rssBytes }, nowMs = Date.now()) {
    this.procs.set(pid, { cpuPct, rssBytes, at: nowMs });
  }

  reset() {
    const cal = this.calibration;
    Object.assign(this, new Telemetry(this.opts));
    this.calibration = cal;
  }

  setCalibration(cal) {
    this.calibration = { ...this.calibration, ...cal };
  }

  signals(nowMs, placement, { offeredPerS } = {}) {
    const e2e = this.e2e.stats(nowMs);
    const orders = e2e.count + e2e.errors;
    const e2eLong = this.e2eLong.stats(nowMs);
    const workers = Math.max(1, placement.workers || 0);
    const modules = {};
    for (const [m, spec] of Object.entries(placement.modules || {})) {
      const mod = this._mod(m);
      const calls = mod.calls.stats(nowMs);
      const { sum: busyMs, n } = mod.busy.totals(nowMs);
      const meanMs = n ? busyMs / n : 0;
      const errs = mod.errors.totals(nowMs).n;
      const extracted = spec.mode === "extracted";
      const serviceMs = this.calibration[m] ?? (extracted ? 0 : meanMs);
      const ratePerS = calls.ratePerS;
      // Demand: calls per completed order × offered load (a saturated worker under-reports throughput).
      const demandPerS = offeredPerS != null && orders > 0 ? (calls.count / orders) * offeredPerS : ratePerS;
      const rate = Math.max(ratePerS, demandPerS);
      modules[m] = {
        mode: spec.mode,
        replicas: extracted ? spec.replicas : 0,
        callP99Ms: calls.p99,
        callP50Ms: calls.p50,
        ratePerS,
        demandPerS,
        serviceMs,
        // Embedded Graft calls return before the native runtime finishes, so measured JS time under-counts:
        // take the larger of it and the calibrated cost of the demand.
        busyShare: extracted ? 0 : Math.max(busyMs / (coveredMs(nowMs, this.shortMs, 1000) * workers), (rate * serviceMs) / (1000 * workers)),
        projectedShare: (rate * serviceMs) / (1000 * workers),
        replicaUtil: extracted ? (rate * serviceMs) / (1000 * spec.replicas) : null,
        hopOverheadMs: extracted ? (n ? meanMs - serviceMs : 0) : null,
        errorRate: calls.count ? Math.min(1, errs / calls.count) : 0,
      };
    }
    let workerCpu = 0;
    let loopLagP99Ms = 0;
    for (const w of this.workers.values()) {
      if (nowMs - w.at > STALE_MS) continue;
      workerCpu = Math.max(workerCpu, w.cpu);
      loopLagP99Ms = Math.max(loopLagP99Ms, w.loopP99Ms || 0);
    }
    let rssTotalBytes = 0;
    const processes = {};
    for (const [pid, p] of this.procs) {
      if (nowMs - p.at > STALE_MS) { this.procs.delete(pid); continue; }
      rssTotalBytes += p.rssBytes;
      processes[pid] = { cpuPct: p.cpuPct, rssBytes: p.rssBytes };
    }
    const shedPerS = this.shedSum.totals(nowMs).n / (coveredMs(nowMs, this.shortMs, 1000) / 1000);
    const shedShare = shedPerS > 0 ? shedPerS / (shedPerS + (e2e.ratePerS || 0)) : 0;
    return {
      e2e: { p50: e2e.p50, p95: e2e.p95, p99: e2e.p99, ratePerS: e2e.ratePerS, errorRate: e2e.errorRate },
      e2eLong: { p50: e2eLong.p50, p95: e2eLong.p95, p99: e2eLong.p99, ratePerS: e2eLong.ratePerS, errorRate: e2eLong.errorRate },
      // Failing or shed orders breach the SLO too: a dead system has no slow successes to show.
      sloOk: e2e.p99 <= this.sloP99Ms && !((e2e.errorRate || 0) > 0.01) && !(shedShare > 0.01),
      offeredPerS: offeredPerS ?? null,
      workerCpu,
      loopLagP99Ms,
      rssTotalBytes,
      shedPerS,
      processes,
      modules,
    };
  }
}

module.exports = { Telemetry, RollingSum };
