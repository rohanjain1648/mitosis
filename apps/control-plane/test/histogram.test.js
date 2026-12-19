const test = require("node:test");
const assert = require("node:assert/strict");
const { LogHistogram } = require("../src/histogram");

const within = (actual, expected, pct) => Math.abs(actual - expected) <= (expected * pct) / 100;

test("percentile within 2.5%", () => {
  const h = new LogHistogram();
  for (let us = 1; us <= 100000; us++) h.record(us);
  assert.equal(h.count, 100000);
  assert.ok(within(h.percentile(50), 50000, 2.5), `p50 ${h.percentile(50)}`);
  assert.ok(within(h.percentile(99), 99000, 2.5), `p99 ${h.percentile(99)}`);
  assert.equal(h.max, 100000);
});

test("merge equals combined recording", () => {
  const a = new LogHistogram();
  const b = new LogHistogram();
  const all = new LogHistogram();
  for (let i = 1; i <= 5000; i++) {
    const v = (i * 7919) % 20000 + 1;
    (i % 2 ? a : b).record(v);
    all.record(v);
  }
  a.merge(b);
  assert.equal(a.count, all.count);
  assert.equal(a.max, all.max);
  for (const p of [50, 90, 95, 99, 99.9]) assert.equal(a.percentile(p), all.percentile(p), `p${p}`);
});

test("values outside the range clamp to the edge buckets", () => {
  const h = new LogHistogram({ minUs: 1, maxUs: 1000 });
  h.record(0);
  h.record(-5);
  h.record(5_000_000);
  assert.equal(h.count, 3);
  assert.ok(h.percentile(1) <= 1.1, `low edge ${h.percentile(1)}`);
  assert.ok(h.percentile(100) >= 900 && h.percentile(100) <= 1000, `high edge ${h.percentile(100)}`);
});

test("empty histogram returns 0 and reset clears", () => {
  const h = new LogHistogram();
  assert.equal(h.percentile(99), 0);
  h.record(10);
  h.reset();
  assert.equal(h.count, 0);
  assert.equal(h.max, 0);
});
