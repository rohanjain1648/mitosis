const test = require("node:test");
const assert = require("node:assert/strict");
const { bootCP, until } = require("./_helpers");

test("pins: an outside split pins pricing, advice appears, acceptAdvice merges it back and unpins", { timeout: 300000 }, async () => {
  const cp = await bootCP();
  try {
    const r = await cp.mcp.json("splitModule", { module: "pricing", replicas: 1, reason: "test" }, 120000);
    assert.equal(r.ok, true, r.message);
    let s = await cp.mcp.json("getSnapshot");
    assert.deepEqual(s.pins, ["pricing"]);
    assert.equal(s.modules.pricing.pinned, true);
    // The policy would merge chatty pricing, but it is pinned: advice instead (after the 30 s cooldown).
    const advice = await until(async () => (await cp.mcp.json("getSnapshot")).advice.find((a) => a.module === "pricing" && a.kind === "merge"), { timeoutMs: 90000, everyMs: 1000, what: "merge advice for pricing" });
    s = await cp.mcp.json("getSnapshot");
    assert.equal(s.modules.pricing.mode, "extracted", "the autopilot left pinned pricing alone");
    const acc = await cp.mcp.json("acceptAdvice", { adviceId: advice.id }, 120000);
    assert.equal(acc.ok, true, acc.message);
    s = await cp.mcp.json("getSnapshot");
    assert.equal(s.modules.pricing.mode, "embedded");
    assert.deepEqual(s.pins, []);
  } finally {
    await cp.stop();
  }
});
