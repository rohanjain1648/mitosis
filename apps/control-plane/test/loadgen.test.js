const test = require("node:test");
const assert = require("node:assert/strict");
const { makeRng, makeOrder, COUNTRIES } = require("../src/orders");
const { rateAt } = require("../src/scenarios");
const { LoadGen } = require("../src/loadgen");

test("same seed gives the same 100 orders", () => {
  const a = makeRng(99);
  const b = makeRng(99);
  const oa = Array.from({ length: 100 }, (_, i) => makeOrder(a, i));
  const ob = Array.from({ length: 100 }, (_, i) => makeOrder(b, i));
  assert.deepEqual(oa, ob);
});

test("orders are well-formed", () => {
  const rng = makeRng(1);
  assert.equal(COUNTRIES.length, 20);
  let risky = 0;
  for (let i = 0; i < 2000; i++) {
    const o = makeOrder(rng, i);
    assert.equal(o.id, i);
    assert.ok(o.lines.length >= 1 && o.lines.length <= 5);
    for (const l of o.lines) {
      assert.match(l.sku, /^SKU-\d{4}$/);
      assert.ok(Number.isInteger(l.qty) && l.qty >= 1);
    }
    assert.ok(["basic", "silver", "gold"].includes(o.tier));
    assert.ok(COUNTRIES.includes(o.country));
    assert.ok(["A", "B", "C"].includes(o.zone));
    assert.ok(Number.isInteger(o.grams) && o.grams > 0);
    assert.ok(Number.isInteger(o.accountAgeDays) && o.accountAgeDays >= 0);
    assert.ok(Number.isInteger(o.velocity) && o.velocity >= 0);
    if (o.accountAgeDays < 7 && o.velocity > 8) risky++;
  }
  assert.ok(risky / 2000 > 0.05 && risky / 2000 < 0.11, `risky share ${risky / 2000}`);
});

test("rateAt ramp", () => {
  const def = { kind: "ramp", from: 140, to: 900, rampS: 10 };
  assert.equal(rateAt(def, 5, 0), 520);
  assert.equal(rateAt(def, 20, 0), 900);
});

test("rateAt ramp from current", () => {
  assert.equal(rateAt({ kind: "ramp", from: "current", to: 40, rampS: 5 }, 5, 900), 40);
  assert.equal(rateAt({ kind: "ramp", from: "current", to: 40, rampS: 5 }, 0, 900), 900);
});

test("rateAt constant", () => {
  assert.equal(rateAt({ kind: "constant", rate: 140 }, 99, 7), 140);
});

test("open loop: rate 100/s dispatches 100 orders 10 ms apart after 1 s", () => {
  let now = 1000;
  const sent = [];
  const lg = new LoadGen({ dispatch: (o, at) => sent.push([o, at]), now: () => now, rng: makeRng(5) });
  lg.setRate(100);
  lg.tick(); // anchors the schedule at t=1000
  now = 2000;
  const n = lg.tick();
  const total = sent.length;
  assert.equal(total, 100);
  assert.ok(n <= 100);
  for (let i = 1; i < sent.length; i++) assert.equal(sent[i][1] - sent[i - 1][1], 10);
  assert.ok(sent.every(([, at]) => at <= 2000));
});

test("a tick dispatches at most 2000 orders", () => {
  let now = 0;
  let count = 0;
  const lg = new LoadGen({ dispatch: () => count++, now: () => now, rng: makeRng(5) });
  lg.setRate(5000);
  lg.tick();
  now = 10_000;
  assert.equal(lg.tick(), 2000);
});

test("setRate rejects bad values", () => {
  const lg = new LoadGen({ dispatch: () => {}, now: () => 0, rng: makeRng(1) });
  for (const bad of [NaN, -1, "abc", 6000, Infinity]) assert.throws(() => lg.setRate(bad), RangeError, String(bad));
  lg.setRate(0);
  lg.setRate(5000);
  assert.equal(lg.rate, 5000);
});

test("startScenario ramps the rate and reports its name", () => {
  let now = 0;
  const lg = new LoadGen({ dispatch: () => {}, now: () => now, rng: makeRng(1) });
  lg.setRate(140);
  lg.startScenario("flash-sale", { kind: "ramp", from: "current", to: 900, rampS: 10 });
  assert.equal(lg.scenario, "flash-sale");
  now = 5000;
  lg.tick();
  assert.equal(lg.rate, 520);
  now = 20_000;
  lg.tick();
  assert.equal(lg.rate, 900);
  lg.setRate(300);
  assert.equal(lg.scenario, "manual");
});

const { loadScale, scaleScenarios } = require("../src/scenarios");

test("loadScale: reference cost over calibrated cost, clamped to 0.25..1 (only a slower machine scales load down); missing reference → 1", () => {
  const ref = { fraud: 2.7, recommend: 1.1, pricing: 0.4 };
  assert.equal(loadScale({ fraud: 2.7, recommend: 1.1, pricing: 0.4 }, ref), 1);
  const slow = loadScale({ fraud: 6.42, recommend: 2.1, pricing: 0.43 }, ref);
  assert.ok(Math.abs(slow - 4.2 / 8.95) < 0.01, String(slow));
  assert.equal(loadScale({ fraud: 100, recommend: 100, pricing: 100 }, ref), 0.25);
  assert.equal(loadScale({ fraud: 0.1, recommend: 0.1, pricing: 0.1 }, ref), 1);
  assert.equal(loadScale({ fraud: 3 }, null), 1);
});

test("scaleScenarios multiplies constant rates and ramp targets (rounded to 10), leaving faults and 'current' alone", () => {
  const s = scaleScenarios({ steady: { kind: "constant", rate: 140 }, "flash-sale": { kind: "ramp", from: "current", to: 400, rampS: 10 }, chaos: { kind: "fault", module: "fraud", fault: "kill-replica" } }, 0.47);
  assert.deepEqual(s.steady, { kind: "constant", rate: 70 });
  assert.deepEqual(s["flash-sale"], { kind: "ramp", from: "current", to: 190, rampS: 10 });
  assert.deepEqual(s.chaos, { kind: "fault", module: "fraud", fault: "kill-replica" });
});
