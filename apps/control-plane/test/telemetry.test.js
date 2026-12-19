const test = require("node:test");
const assert = require("node:assert/strict");
const { coveredMs } = require("../src/window");
const { Telemetry } = require("../src/telemetry");

const E = { mode: "embedded" };
const X = (n) => ({ mode: "extracted", replicas: n });
const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);

// 100 orders/s for 5 s, each with one fraud call of `fraudMs` ms.
function feed(t, { fraudMs = 2.5, latencyMs = 20, ok = true, module = "fraud", from = 0, seconds = 5, rate = 100 } = {}) {
  for (let i = 0; i < seconds * rate; i++) {
    const now = from + Math.floor((i * 1000) / rate);
    t.recordResult({ latencyMs, ok, timings: { [module]: [fraudMs] }, workerId: 0, errorModule: ok ? undefined : module }, now);
  }
  return from + seconds * 1000;
}

test("busyShare: 100 orders/s with 2.5 ms embedded fraud calls on 1 worker ≈ 0.25", () => {
  const t = new Telemetry({});
  const now = feed(t);
  const s = t.signals(now - 1, { workers: 1, modules: { fraud: E } });
  near(s.modules.fraud.busyShare, 0.25, 0.02);
  near(s.modules.fraud.ratePerS, 100, 3);
  assert.equal(s.modules.fraud.mode, "embedded");
  near(s.modules.fraud.callP99Ms, 2.5, 0.2);
});

test("projectedShare uses the calibration for an extracted module", () => {
  const t = new Telemetry({});
  t.setCalibration({ fraud: 2.5 });
  const now = feed(t, { fraudMs: 4 }); // remote calls are slower than the service time
  const s = t.signals(now - 1, { workers: 2, modules: { fraud: X(3) } });
  near(s.modules.fraud.serviceMs, 2.5, 1e-9);
  near(s.modules.fraud.projectedShare, (100 * 2.5) / (1000 * 2), 0.01);
  near(s.modules.fraud.replicaUtil, (100 * 2.5) / (1000 * 3), 0.01);
  assert.equal(s.modules.fraud.busyShare, 0, "remote calls do not occupy the worker");
});

test("hopOverheadMs: mean remote 0.35 and service 0.04 ≈ 0.31", () => {
  const t = new Telemetry({});
  t.setCalibration({ pricing: 0.04 });
  const now = feed(t, { module: "pricing", fraudMs: 0.35 });
  const s = t.signals(now - 1, { workers: 1, modules: { pricing: X(1) } });
  near(s.modules.pricing.hopOverheadMs, 0.31, 1e-6);
});

test("sloOk false when p99 > 150", () => {
  const t = new Telemetry({});
  let now = feed(t, { latencyMs: 20 });
  assert.equal(t.signals(now - 1, { workers: 1, modules: { fraud: E } }).sloOk, true);
  now = feed(t, { latencyMs: 400, from: now });
  const s = t.signals(now - 1, { workers: 1, modules: { fraud: E } });
  assert.ok(s.e2e.p99 > 150);
  assert.equal(s.sloOk, false);
});

test("per-module errorRate counts errors attributed to the module", () => {
  const t = new Telemetry({});
  let now = feed(t, { seconds: 4 });
  now = feed(t, { seconds: 1, ok: false, from: now });
  const s = t.signals(now - 1, { workers: 1, modules: { fraud: E } });
  near(s.modules.fraud.errorRate, 0.2, 0.03);
  near(s.e2e.errorRate, 0.2, 0.03);
});

test("worker cpu, loop lag, shed rate and rss totals", () => {
  const t = new Telemetry({});
  t.recordWorkerStats(0, { loopP99Ms: 12, cpuUserUs: 1_000_000, cpuSystemUs: 0, rssBytes: 1 }, 1000);
  t.recordWorkerStats(0, { loopP99Ms: 30, cpuUserUs: 1_400_000, cpuSystemUs: 100_000, rssBytes: 1 }, 2000);
  t.recordWorkerStats(1, { loopP99Ms: 8, cpuUserUs: 0, cpuSystemUs: 0, rssBytes: 1 }, 1500);
  t.recordWorkerStats(1, { loopP99Ms: 9, cpuUserUs: 200_000, cpuSystemUs: 0, rssBytes: 1 }, 2000);
  for (let i = 0; i < 50; i++) t.recordShed(1000 + i * 10);
  t.recordProcessSample({ pid: 11, cpuPct: 3, rssBytes: 100 }, 1900);
  t.recordProcessSample({ pid: 12, cpuPct: 4, rssBytes: 250 }, 1900);
  const s = t.signals(2000, { workers: 2, modules: {} });
  near(s.workerCpu, 0.5, 1e-9);
  assert.equal(s.loopLagP99Ms, 30);
  near(s.shedPerS, 50 / (coveredMs(2000, 5000, 1000) / 1000), 1e-9); // 50 sheds over the 4.001 s the window holds
  assert.equal(s.rssTotalBytes, 350);
  assert.equal(s.processes[12].cpuPct, 4);
});

test("signals with no traffic are well-formed", () => {
  const t = new Telemetry({});
  const s = t.signals(10_000, { workers: 1, modules: { fraud: E, pricing: X(2) } });
  assert.equal(s.sloOk, true);
  assert.equal(s.e2e.ratePerS, 0);
  assert.equal(s.modules.pricing.replicaUtil, 0);
  assert.equal(s.modules.fraud.replicaUtil, null);
  assert.equal(s.modules.fraud.busyShare, 0);
  assert.ok(JSON.stringify(s).length > 0);
});

test("reset clears windows but keeps the calibration", () => {
  const t = new Telemetry({});
  t.setCalibration({ fraud: 2.5 });
  const now = feed(t);
  t.recordShed(now - 10);
  t.reset();
  const s = t.signals(now - 1, { workers: 1, modules: { fraud: X(1) } });
  assert.equal(s.e2e.ratePerS, 0);
  assert.equal(s.shedPerS, 0);
  assert.equal(s.modules.fraud.serviceMs, 2.5);
});

test("demandPerS scales calls per order by the offered load", () => {
  const t = new Telemetry({});
  t.setCalibration({ fraud: 2.5 });
  const now = feed(t); // 100 completed orders/s, one fraud call each
  const s = t.signals(now - 1, { workers: 1, modules: { fraud: X(2) } }, { offeredPerS: 600 });
  near(s.modules.fraud.demandPerS, 600, 20);
  assert.equal(s.offeredPerS, 600);
  near(s.modules.fraud.replicaUtil, (600 * 2.5) / (1000 * 2), 0.03);
  near(s.modules.fraud.projectedShare, (600 * 2.5) / 1000, 0.05);
  near(s.modules.fraud.ratePerS, 100, 3);
});

test("busyShare of an embedded module counts its calibrated cost when calls return before the native work is done", () => {
  const t = new Telemetry({});
  t.setCalibration({ fraud: 2.7 });
  const now = feed(t, { fraudMs: 0.1, rate: 200 }); // async native calls: ~0.1 ms of measured JS time each
  const s = t.signals(now - 1, { workers: 1, modules: { fraud: E } }, { offeredPerS: 400 });
  near(s.modules.fraud.busyShare, (400 * 2.7) / 1000, 0.05);
  const two = t.signals(now - 1, { workers: 2, modules: { fraud: E } }, { offeredPerS: 400 });
  near(two.modules.fraud.busyShare, (400 * 2.7) / 2000, 0.03);
});

test("sloOk is false when orders fail (errors above 1%) even though no successful order is slow", () => {
  const t = new Telemetry({});
  const now = feed(t, { ok: false, latencyMs: 0 });
  const s = t.signals(now - 1, { workers: 1, modules: { fraud: E } });
  assert.equal(s.sloOk, false);
  const t2 = new Telemetry({});
  const now2 = feed(t2, { latencyMs: 20 });
  assert.equal(t2.signals(now2 - 1, { workers: 1, modules: { fraud: E } }).sloOk, true);
});

test("sloOk is false when orders are shed (above 1% of what arrived), even with no worker serving at all", () => {
  const t = new Telemetry({});
  for (let i = 0; i < 500; i++) t.recordShed(Math.floor(i * 10)); // 100/s shed for 5 s, nothing served
  assert.equal(t.signals(4999, { workers: 1, modules: { fraud: E } }).sloOk, false);
  const t2 = new Telemetry({});
  const now = feed(t2, { latencyMs: 20 });
  t2.recordShed(now - 10); // 1 of 501: well under 1%
  assert.equal(t2.signals(now - 1, { workers: 1, modules: { fraud: E } }).sloOk, true);
});
