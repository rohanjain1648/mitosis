const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluate, replicasFor, planFor, POLICY_DEFAULTS } = require("../src/policy");

const E = { mode: "embedded" };
const X = (n) => ({ mode: "extracted", replicas: n });
const mod = (o = {}) => ({ mode: "embedded", replicas: 0, callP99Ms: 1, ratePerS: 140, serviceMs: 2.5, busyShare: 0.3, projectedShare: 0.3, replicaUtil: null, hopOverheadMs: null, errorRate: 0, ...o });
function sig({ fraud = {}, recommend = {}, pricing = {}, ...g } = {}) {
  return {
    e2e: { p50: 10, p95: 30, p99: 60, ratePerS: 140, errorRate: 0 }, sloOk: true, workerCpu: 0.4, loopLagP99Ms: 5, rssTotalBytes: 1, shedPerS: 0,
    ...g,
    modules: {
      fraud: mod(fraud),
      recommend: mod({ serviceMs: 0.3, busyShare: 0.04, projectedShare: 0.04, ...recommend }),
      pricing: mod({ serviceMs: 0.04, busyShare: 0.05, projectedShare: 0.05, ...pricing }),
    },
  };
}
const placement = (mods = {}) => ({ workers: 1, modules: { fraud: E, recommend: E, pricing: E, ...mods } });
const st = (o = {}) => ({ placement: placement(), pins: new Set(), lastMigratedAt: {}, migrationInFlight: false, deadReplicas: [], ...o });
const mem = () => ({ since: {} });
const pick = (a) => a && { kind: a.kind, module: a.module, replicas: a.replicas, rule: a.rule };

test("replicasFor clamps ceil(rate × service / 1000 / target) to 1..6", () => {
  assert.equal(replicasFor(900, 2.5, POLICY_DEFAULTS), 4);
  assert.equal(replicasFor(0, 2.5, POLICY_DEFAULTS), 1);
  assert.equal(replicasFor(5000, 2.5, POLICY_DEFAULTS), 6);
});

const rows = [
  {
    name: "split: fraud embedded, busyShare 0.55, p99 380, rate 900, service 2.5 → split 4",
    signals: sig({ sloOk: false, e2e: { p50: 90, p95: 300, p99: 380, ratePerS: 900, errorRate: 0 }, fraud: { busyShare: 0.55, ratePerS: 900, projectedShare: 2.25 } }),
    state: st(),
    expect: { kind: "split", module: "fraud", replicas: 4, rule: 2 },
  },
  {
    name: "split also triggers on worker cpu pressure",
    signals: sig({ workerCpu: 0.9, fraud: { busyShare: 0.45, ratePerS: 300 } }),
    state: st(),
    expect: { kind: "split", module: "fraud", replicas: 2, rule: 2 },
  },
  {
    name: "dead band: busyShare 0.35 → null",
    signals: sig({ sloOk: false, e2e: { p50: 90, p95: 300, p99: 380, ratePerS: 900, errorRate: 0 }, fraud: { busyShare: 0.35 } }),
    state: st(),
    expect: null,
  },
  {
    name: "no pressure: busyShare 0.55 but SLO met and cpu fine → null",
    signals: sig({ fraud: { busyShare: 0.55 } }),
    state: st(),
    expect: null,
  },
  {
    name: "scale up: extracted ×2, replicaUtil 0.8 → scale 3",
    signals: sig({ fraud: { mode: "extracted", replicas: 2, replicaUtil: 0.8, projectedShare: 0.5, hopOverheadMs: 0.3 } }),
    state: st({ placement: placement({ fraud: X(2) }) }),
    expect: { kind: "scale", module: "fraud", replicas: 3, rule: 3 },
  },
  {
    name: "scale up stops at 6",
    signals: sig({ fraud: { mode: "extracted", replicas: 6, replicaUtil: 0.9, projectedShare: 0.9, hopOverheadMs: 0.3 } }),
    state: st({ placement: placement({ fraud: X(6) }) }),
    expect: null,
  },
  {
    name: "merge chatty: pricing extracted, hop 0.31, service 0.04, projected 0.05, cpu 0.4 → merge",
    signals: sig({ pricing: { mode: "extracted", replicas: 1, hopOverheadMs: 0.31, replicaUtil: 0.3, ratePerS: 400 } }),
    state: st({ placement: placement({ pricing: X(1) }) }),
    expect: { kind: "merge", module: "pricing", replicas: undefined, rule: 4 },
  },
  {
    name: "cooldown: fraud migrated 10 s ago → null",
    signals: sig({ sloOk: false, fraud: { busyShare: 0.55, ratePerS: 900 } }),
    state: st({ lastMigratedAt: { fraud: 90_000 } }),
    now: 100_000,
    expect: null,
  },
  {
    name: "in flight: a migration in flight → action null",
    signals: sig({ sloOk: false, fraud: { busyShare: 0.55, ratePerS: 900 } }),
    state: st({ migrationInFlight: true }),
    expect: null,
  },
];

for (const row of rows) {
  test(row.name, () => {
    const out = evaluate(row.signals, row.state, mem(), row.now ?? 1_000_000);
    assert.deepEqual(pick(out.action), row.expect);
    if (out.action) {
      assert.ok(out.action.rationale.length > 20 && /\d/.test(out.action.rationale), out.action.rationale);
      assert.ok(out.action.expected.length > 5);
    }
  });
}

test("heal: a dead replica → heals [r] even when pinned and in flight", () => {
  const r = { module: "fraud", index: 1, port: 7102, state: "dead" };
  const out = evaluate(sig(), st({ deadReplicas: [r], pins: new Set(["fraud"]), migrationInFlight: true, placement: placement({ fraud: X(2) }) }), mem(), 0);
  assert.deepEqual(out.heals, [r]);
  assert.equal(out.action, null);
});

test("heal-merge: fraud errorRate 0.06 at t=0 and again at t=10000 → merge", () => {
  const m = mem();
  const s = st({ placement: placement({ fraud: X(2) }) });
  const signals = sig({ fraud: { mode: "extracted", replicas: 2, errorRate: 0.06, replicaUtil: 0.5, projectedShare: 0.5, hopOverheadMs: 0.3 } });
  assert.equal(evaluate(signals, s, m, 0).action, null);
  assert.deepEqual(pick(evaluate(signals, s, m, 10_000).action), { kind: "merge", module: "fraud", replicas: undefined, rule: 1 });
});

test("heal-merge dwell resets when errors stop", () => {
  const m = mem();
  const s = st({ placement: placement({ fraud: X(2) }) });
  const bad = sig({ fraud: { mode: "extracted", replicas: 2, errorRate: 0.06, replicaUtil: 0.5, projectedShare: 0.5, hopOverheadMs: 0.3 } });
  const good = sig({ fraud: { mode: "extracted", replicas: 2, errorRate: 0, replicaUtil: 0.5, projectedShare: 0.5, hopOverheadMs: 0.3 } });
  evaluate(bad, s, m, 0);
  evaluate(good, s, m, 5000);
  assert.equal(evaluate(bad, s, m, 10_000).action, null);
});

test("consolidate: fraud ×3, projected 0.07, cpu 0.3 → null at t=0, consolidate at t=20000", () => {
  const m = mem();
  const s = st({ placement: placement({ fraud: X(3) }) });
  const signals = sig({ workerCpu: 0.3, fraud: { mode: "extracted", replicas: 3, projectedShare: 0.07, replicaUtil: 0.05, hopOverheadMs: 0.3, ratePerS: 40 } });
  assert.equal(evaluate(signals, s, m, 0).action, null);
  assert.deepEqual(pick(evaluate(signals, s, m, 20_000).action), { kind: "consolidate", module: "fraud", replicas: undefined, rule: 5 });
});

test("scale down: utilisation 0.1 for 20 s, projected 0.3 → scale to replicasFor in one step", () => {
  const m = mem();
  const s = st({ placement: placement({ fraud: X(5) }) });
  const signals = sig({ fraud: { mode: "extracted", replicas: 5, projectedShare: 0.3, replicaUtil: 0.1, hopOverheadMs: 0.3, ratePerS: 300, serviceMs: 2.5 } });
  assert.equal(evaluate(signals, s, m, 0).action, null);
  assert.deepEqual(pick(evaluate(signals, s, m, 20_000).action), { kind: "scale", module: "fraud", replicas: replicasFor(300, 2.5, POLICY_DEFAULTS), rule: 6 });
});

test("pinned: pricing pinned and chatty → advice [merge pricing], action null", () => {
  const out = evaluate(sig({ pricing: { mode: "extracted", replicas: 1, hopOverheadMs: 0.31, replicaUtil: 0.3, ratePerS: 400 } }), st({ placement: placement({ pricing: X(1) }), pins: new Set(["pricing"]) }), mem(), 0);
  assert.equal(out.action, null);
  assert.deepEqual(out.advice.map(pick), [{ kind: "merge", module: "pricing", replicas: undefined, rule: 4 }]);
});

test("a pinned match does not block an unpinned action", () => {
  const signals = sig({ sloOk: false, fraud: { busyShare: 0.55, ratePerS: 900 }, pricing: { mode: "extracted", replicas: 1, hopOverheadMs: 0.31, replicaUtil: 0.3, ratePerS: 400 } });
  const out = evaluate(signals, st({ placement: placement({ pricing: X(1) }), pins: new Set(["pricing"]) }), mem(), 0);
  assert.equal(out.action.module, "fraud");
  assert.equal(out.advice[0].module, "pricing");
});

test("planFor turns an action into a placement", () => {
  const p = placement({ pricing: X(2) });
  assert.deepEqual(planFor({ kind: "split", module: "fraud", replicas: 3 }, p).modules.fraud, X(3));
  assert.deepEqual(planFor({ kind: "scale", module: "pricing", replicas: 1 }, p).modules.pricing, X(1));
  assert.deepEqual(planFor({ kind: "merge", module: "pricing" }, p).modules.pricing, E);
  assert.deepEqual(planFor({ kind: "consolidate", module: "pricing" }, p).modules.pricing, E);
  assert.deepEqual(p.modules.pricing, X(2), "input is not mutated");
});

test("split sizes replicas from demand, not from saturated throughput", () => {
  const signals = sig({ sloOk: false, fraud: { busyShare: 0.6, ratePerS: 115, demandPerS: 630, serviceMs: 4.4, projectedShare: 2.77 } });
  const out = evaluate(signals, st(), mem(), 1_000_000);
  assert.deepEqual(pick(out.action), { kind: "split", module: "fraud", replicas: 5, rule: 2 });
});

test("split picks the module with the largest projected share first", () => {
  const signals = sig({ sloOk: false, fraud: { busyShare: 0.1 }, recommend: { busyShare: 0.5, projectedShare: 2.7, ratePerS: 600, serviceMs: 4.5 }, pricing: { busyShare: 0.8, projectedShare: 0.6, ratePerS: 1100 } });
  assert.equal(evaluate(signals, st(), mem(), 1_000_000).action.module, "recommend");
});

test("heal-merge leaves an overloaded module to scale-up", () => {
  const m = mem();
  const s = st({ placement: placement({ fraud: X(1) }) });
  const signals = sig({ fraud: { mode: "extracted", replicas: 1, errorRate: 0.9, replicaUtil: 2.7, projectedShare: 2.7, hopOverheadMs: 0.3, ratePerS: 600 } });
  evaluate(signals, s, m, 0);
  const out = evaluate(signals, s, m, 10_000);
  assert.deepEqual(pick(out.action), { kind: "scale", module: "fraud", replicas: 2, rule: 3 });
});

test("split skips a module too cheap to be worth a network hop (service < 2 × hop estimate)", () => {
  const s = sig({ sloOk: false, e2e: { p50: 300, p95: 700, p99: 741, ratePerS: 200, errorRate: 0 }, pricing: { serviceMs: 0.4, busyShare: 0.6, projectedShare: 0.6, ratePerS: 1090 }, fraud: { busyShare: 0.2 } });
  const out = evaluate(s, st(), mem(), 1_000_000);
  assert.equal(out.action, null, JSON.stringify(pick(out.action)));
  const s2 = sig({ sloOk: false, e2e: { p50: 300, p95: 700, p99: 741, ratePerS: 200, errorRate: 0 }, pricing: { serviceMs: 0.4, busyShare: 0.6, projectedShare: 0.6 }, fraud: { serviceMs: 2.7, busyShare: 0.5, projectedShare: 0.5 } });
  assert.deepEqual(pick(evaluate(s2, st(), mem(), 1_000_000).action).module, "fraud");
});

test("heal-merge is not held back by the migration cooldown (a failing split is safety, not tuning)", () => {
  const memory = mem();
  const failing = sig({ pricing: { mode: "extracted", replicas: 1, errorRate: 0.9, replicaUtil: 0.44, serviceMs: 0.4 } });
  const s0 = st({ placement: placement({ pricing: X(1) }), lastMigratedAt: { pricing: 1_000_000 } });
  evaluate(failing, s0, memory, 1_000_000);
  const out = evaluate(failing, s0, memory, 1_011_000);
  assert.deepEqual(pick(out.action), { kind: "merge", module: "pricing", replicas: undefined, rule: 1 });
});

test("scale-up skips the cooldown while the module's calls are failing (overload is an outage, not tuning)", () => {
  const s = st({ placement: placement({ fraud: X(2) }), lastMigratedAt: { fraud: 1_000_000 } });
  const failing = sig({ fraud: { mode: "extracted", replicas: 2, errorRate: 1, replicaUtil: 1.28, hopOverheadMs: 0.3, ratePerS: 400 } });
  assert.deepEqual(pick(evaluate(failing, s, mem(), 1_005_000).action), { kind: "scale", module: "fraud", replicas: 3, rule: 3 });
  const healthy = sig({ fraud: { mode: "extracted", replicas: 2, errorRate: 0, replicaUtil: 0.9, hopOverheadMs: 0.3, ratePerS: 400 } });
  assert.equal(evaluate(healthy, s, mem(), 1_005_000).action, null, "a healthy scale-up still waits");
});

test("timing-out replicas count as overloaded: scale up instead of heal-merge, until replicas are at the max", () => {
  const memory = mem();
  const s = st({ placement: placement({ fraud: X(2) }) });
  const failing = sig({ fraud: { mode: "extracted", replicas: 2, errorRate: 1, replicaUtil: 0.65, callP50Ms: 2000, callP99Ms: 2010, hopOverheadMs: 0, ratePerS: 230 } });
  evaluate(failing, s, memory, 1_000_000);
  assert.deepEqual(pick(evaluate(failing, s, memory, 1_011_000).action), { kind: "scale", module: "fraud", replicas: 3, rule: 3 });
  const atMax = st({ placement: placement({ fraud: X(6) }) });
  const m2 = mem();
  const failingMax = sig({ fraud: { mode: "extracted", replicas: 6, errorRate: 1, replicaUtil: 0.2, callP50Ms: 2000, hopOverheadMs: 0, ratePerS: 230 } });
  evaluate(failingMax, atMax, m2, 1_000_000);
  assert.equal(pick(evaluate(failingMax, atMax, m2, 1_011_000).action).kind, "merge");
});

test("consolidate rationale agrees in number with the replica count", () => {
  const signals = (n) => sig({ workerCpu: 0.3, fraud: { mode: "extracted", replicas: n, projectedShare: 0.07, replicaUtil: 0.05, hopOverheadMs: 0.3, ratePerS: 40 } });
  const run = (n) => { const m = mem(); const s = st({ placement: placement({ fraud: X(n) }) }); evaluate(signals(n), s, m, 0); return evaluate(signals(n), s, m, 20_000).action.rationale; };
  assert.match(run(1), /1 replica costs more in memory and hops than it saves\./);
  assert.match(run(3), /3 replicas cost more in memory and hops than they save\./);
});
