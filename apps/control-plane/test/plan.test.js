const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { diffPlans, validatePlan, workerSpecFor } = require("../src/plan");

const manifest = {
  modules: {
    fraud: { runtime: "python", receiver: "modules/fraud", classes: ["FraudScorer"] },
    recommend: { runtime: "python", receiver: "modules/recommend", classes: ["Recommender"] },
    pricing: { runtime: "jvm", receiver: "modules/pricing/dist/flashcart-pricing-1.0.0.jar", classes: ["PricingEngine"] },
  },
};
const E = { mode: "embedded" };
const X = (n) => ({ mode: "extracted", replicas: n });
const P = (fraud, workers = 1, rest = {}) => ({ workers, modules: { fraud, recommend: E, pricing: E, ...rest } });

test("diff split", () => {
  assert.deepEqual(diffPlans(P(E), P(X(3))), [
    { type: "startReplica", module: "fraud", index: 0 },
    { type: "startReplica", module: "fraud", index: 1 },
    { type: "startReplica", module: "fraud", index: 2 },
    { type: "swapWorkers", count: 1 },
  ]);
});

test("diff merge", () => {
  assert.deepEqual(diffPlans(P(X(2)), P(E)), [
    { type: "swapWorkers", count: 1 },
    { type: "stopReplica", module: "fraud", index: 0 },
    { type: "stopReplica", module: "fraud", index: 1 },
  ]);
});

test("diff scale", () => {
  assert.deepEqual(diffPlans(P(X(2)), P(X(3))), [
    { type: "startReplica", module: "fraud", index: 2 },
    { type: "swapWorkers", count: 1 },
  ]);
});

test("diff scale down stops the highest indices after the swap", () => {
  assert.deepEqual(diffPlans(P(X(3)), P(X(1))), [
    { type: "swapWorkers", count: 1 },
    { type: "stopReplica", module: "fraud", index: 1 },
    { type: "stopReplica", module: "fraud", index: 2 },
  ]);
});

test("diff worker count change swaps to the new count", () => {
  assert.deepEqual(diffPlans(P(E, 1), P(E, 2)), [{ type: "swapWorkers", count: 2 }]);
});

test("diff no-op", () => {
  assert.deepEqual(diffPlans(P(X(2)), P(X(2))), []);
});

test("validatePlan rejects an unknown module, replicas 0 or 7, and workers 0", () => {
  assert.equal(validatePlan(P(X(2)), manifest), null);
  assert.match(validatePlan(P(E, 1, { nope: E }), manifest), /unknown module/);
  assert.match(validatePlan(P(X(0)), manifest), /replicas/);
  assert.match(validatePlan(P(X(7)), manifest), /replicas/);
  assert.match(validatePlan(P(E, 0), manifest), /workers/);
  assert.match(validatePlan({ workers: 1, modules: { fraud: E } }, manifest), /missing module/);
  assert.match(validatePlan(null, manifest), /plan/);
  assert.match(validatePlan(P({ mode: "sideways" }), manifest), /mode/);
});

test("workerSpecFor: embedded gets one inMemory copy, extracted one remote copy per endpoint", () => {
  const root = "D:\\downloads\\graft hacks\\workloads\\flashcart";
  const spec = workerSpecFor(P(X(2)), { fraud: ["127.0.0.1:7101", "127.0.0.1:7102"] }, manifest, root, 0);
  assert.deepEqual(spec.grafts.fraud, [
    { copyName: "fraud-0", config: "name=fraud-0;host=ws://127.0.0.1:7101/ws;runtime=python;stateless=true" },
    { copyName: "fraud-1", config: "name=fraud-1;host=ws://127.0.0.1:7102/ws;runtime=python;stateless=true" },
  ]);
  assert.deepEqual(spec.grafts.pricing, [
    { copyName: "pricing-0", config: `name=pricing-0;host=inMemory;runtime=jvm;modules=${path.join(root, "modules/pricing/dist/flashcart-pricing-1.0.0.jar")};stateless=true` },
  ]);
  assert.equal(spec.grafts.recommend.length, 1);
});

test("workerSpecFor throws when an extracted module has fewer endpoints than replicas", () => {
  assert.throws(() => workerSpecFor(P(X(2)), { fraud: ["127.0.0.1:7101"] }, manifest, "C:\\w", 0), /endpoints/);
});
