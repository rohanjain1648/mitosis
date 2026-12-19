const test = require("node:test");
const assert = require("node:assert/strict");
const { bootCP, until } = require("./_helpers");

test("parity: every module returns identical results embedded and remote for 50 fixed inputs", { timeout: 240000 }, async () => {
  const cp = await bootCP();
  try {
    assert.equal((await cp.mcp.json("setAutopilot", { mode: "off" })).ok, true);
    const plan = { workers: 1, modules: { fraud: { mode: "extracted", replicas: 1 }, recommend: { mode: "extracted", replicas: 1 }, pricing: { mode: "extracted", replicas: 1 } } };
    const r = await cp.mcp.json("applyPlan", { planJson: JSON.stringify(plan), reason: "parity check" }, 120000);
    assert.equal(r.ok, true, r.message);
    const snap = await until(async () => { const s = await cp.mcp.json("getSnapshot"); return Object.keys(s.parity).length === 3 && s; }, { timeoutMs: 10000, what: "parity for 3 modules" });
    assert.deepEqual(snap.parity, { fraud: true, recommend: true, pricing: true });
    assert.equal(snap.migrations[0].dropped, 0);
  } finally {
    await cp.stop();
  }
});
