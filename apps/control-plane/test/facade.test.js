const test = require("node:test");
const assert = require("node:assert/strict");
const runtime = require("../src/runtime");
const { Mitosis } = require("../src/facade");

const SPEC_METHODS = {
  getSnapshot: [], describeSystem: [], getDecisionLog: ["limit"], splitModule: ["module", "replicas", "reason"], mergeModule: ["module", "reason"],
  scaleModule: ["module", "replicas", "reason"], scaleWorkers: ["count", "reason"], applyPlan: ["planJson", "reason"], setLoad: ["ordersPerSecond"],
  runScenario: ["name"], setAutopilot: ["mode"], pinModule: ["module", "reason"], unpinModule: ["module"], acceptAdvice: ["adviceId"],
  injectFault: ["module", "kind"], askArchitect: ["question"], resetDemo: [],
};
const paramsOf = (fn) => { const m = fn.toString().match(/^[^(]*\(([^)]*)\)/); return m[1].split(",").map((s) => s.trim()).filter(Boolean); };

test("Mitosis has exactly the spec §5.7 static methods with their parameter order", () => {
  const names = Object.getOwnPropertyNames(Mitosis).filter((k) => typeof Mitosis[k] === "function");
  assert.deepEqual(names.sort(), Object.keys(SPEC_METHODS).sort());
  for (const [name, params] of Object.entries(SPEC_METHODS)) assert.deepEqual(paramsOf(Mitosis[name]), params, name);
});

test("facade returns ok:false JSON when the runtime is unset", async () => {
  runtime.set(null);
  assert.throws(() => runtime.get(), /control plane not started/);
  for (const [name, params] of Object.entries(SPEC_METHODS)) {
    const out = await Mitosis[name](...params.map(() => "x"));
    assert.equal(typeof out, "string", name);
    if (name === "describeSystem") { assert.match(out, /not started/); continue; }
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, false, name);
    assert.match(parsed.message, /not started/);
  }
});

test("mutating methods call commands with actor external and coerce arguments", async () => {
  const calls = [];
  const rec = (name) => async (...a) => { calls.push([name, ...a]); return { ok: true, message: name }; };
  runtime.set({ commands: { split: rec("split"), merge: rec("merge"), scale: rec("scale"), scaleWorkers: rec("scaleWorkers"), applyPlan: rec("applyPlan"), pin: rec("pin"), unpin: rec("unpin"), acceptAdvice: rec("acceptAdvice"), setLoad: rec("setLoad"), runScenario: rec("runScenario"), setAutopilot: rec("setAutopilot"), injectFault: rec("injectFault"), reset: rec("reset") } });
  try {
    assert.deepEqual(JSON.parse(await Mitosis.splitModule("fraud", "2", "because")), { ok: true, message: "split" });
    assert.deepEqual(calls[0], ["split", "fraud", 2, { actor: "external", reason: "because" }]);
    await Mitosis.setLoad("300");
    assert.deepEqual(calls[1], ["setLoad", 300]);
    await Mitosis.mergeModule("pricing", undefined);
    assert.deepEqual(calls[2], ["merge", "pricing", { actor: "external", reason: "" }]);
  } finally {
    runtime.set(null);
  }
});

test("a throwing command becomes ok:false JSON", async () => {
  runtime.set({ commands: { split: async () => { throw new Error("boom"); } } });
  try {
    const out = JSON.parse(await Mitosis.splitModule("fraud", 2, ""));
    assert.equal(out.ok, false);
    assert.match(out.message, /boom/);
  } finally {
    runtime.set(null);
  }
});

test("read methods return a string synchronously (a browser Graft cannot await a remote Promise)", () => {
  runtime.set({ snapshot: () => ({ v: 1 }), describe: () => "# desc", decisions: (n) => [{ n }] });
  try {
    const snap = Mitosis.getSnapshot();
    assert.equal(typeof snap, "string");
    assert.equal(JSON.parse(snap).v, 1);
    assert.equal(Mitosis.describeSystem(), "# desc");
    assert.deepEqual(JSON.parse(Mitosis.getDecisionLog(3)), [{ n: 3 }]);
  } finally {
    runtime.set(null);
  }
});

test("mutating methods record their outcome so Graft callers see it in the next snapshot", async () => {
  const noted = [];
  runtime.set({ commands: { split: async () => ({ ok: false, message: "fraud is pinned" }) }, noteResult: (op, r) => noted.push([op, r]) });
  try {
    await Mitosis.splitModule("fraud", 2, "x");
    assert.deepEqual(noted, [["splitModule", { ok: false, message: "fraud is pinned" }]]);
  } finally {
    runtime.set(null);
  }
});
