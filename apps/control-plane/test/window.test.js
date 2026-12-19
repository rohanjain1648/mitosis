const test = require("node:test");
const assert = require("node:assert/strict");
const { SlidingWindow, coveredMs } = require("../src/window");

test("window forgets old slices", () => {
  const w = new SlidingWindow({ spanMs: 5000 });
  w.record(1000, 0);
  assert.equal(w.stats(1000).count, 1);
  assert.equal(w.stats(6000).count, 0);
});

test("ratePerS: 500 records over 5 s gives 100", () => {
  const w = new SlidingWindow({ spanMs: 5000 });
  for (let i = 0; i < 500; i++) w.record(2000, 10_000 + i * 10);
  const s = w.stats(14_999);
  assert.equal(s.count, 500);
  assert.equal(s.ratePerS, 100);
});

test("errorRate: 90 records and 10 errors give 0.1", () => {
  const w = new SlidingWindow({ spanMs: 5000 });
  for (let i = 0; i < 90; i++) w.record(1000, 100);
  for (let i = 0; i < 10; i++) w.recordError(100);
  const s = w.stats(200);
  assert.equal(s.errors, 10);
  assert.ok(Math.abs(s.errorRate - 0.1) < 1e-9);
});

test("latency stats are reported in ms", () => {
  const w = new SlidingWindow({ spanMs: 5000 });
  for (let i = 1; i <= 100; i++) w.record(i * 1000, 50); // 1..100 ms
  const s = w.stats(60);
  assert.ok(Math.abs(s.p50 - 50) <= 1.5, `p50 ${s.p50}`);
  assert.ok(Math.abs(s.p99 - 99) <= 2.5, `p99 ${s.p99}`);
  assert.equal(s.max, 100);
});

test("empty window gives zeros", () => {
  const s = new SlidingWindow({ spanMs: 5000 }).stats(0);
  assert.deepEqual(s, { count: 0, errors: 0, ratePerS: 0, errorRate: 0, p50: 0, p95: 0, p99: 0, max: 0 });
});

test("ratePerS is not under-reported just after a slice boundary", () => {
  for (const now of [15_050, 15_500, 15_990]) {
    const w = new SlidingWindow({ spanMs: 5000 });
    for (let t = 0; t <= now; t += 10) w.record(1000, t); // a steady 100/s up to now
    assert.ok(Math.abs(w.stats(now).ratePerS - 100) < 1.5, `ratePerS ${w.stats(now).ratePerS} at ${now}`);
  }
});

test("coveredMs: the span minus the unelapsed part of the newest slice", () => {
  assert.equal(coveredMs(15_050, 5000, 1000), 4051);
  assert.equal(coveredMs(14_999, 5000, 1000), 5000);
});
