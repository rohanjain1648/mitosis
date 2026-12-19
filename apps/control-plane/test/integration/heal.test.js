const test = require("node:test");
const assert = require("node:assert/strict");
const { bootCP, until } = require("./_helpers");

test("heal: a killed replica is back on the same port within 5 s", { timeout: 240000 }, async () => {
  const cp = await bootCP();
  try {
    await cp.mcp.json("setAutopilot", { mode: "off" });
    assert.equal((await cp.mcp.json("splitModule", { module: "fraud", replicas: 1, reason: "heal test" }, 120000)).ok, true);
    const before = (await cp.mcp.json("getSnapshot")).processes.find((p) => p.kind === "replica" && p.module === "fraud");
    const f = await cp.mcp.json("injectFault", { module: "fraud", kind: "kill-replica" });
    assert.equal(f.ok, true, f.message);
    const t0 = Date.now();
    const after = await until(async () => {
      const p = (await cp.mcp.json("getSnapshot")).processes.find((x) => x.kind === "replica" && x.module === "fraud" && x.state === "ready");
      return p && p.pid !== before.pid && p;
    }, { timeoutMs: 5000, everyMs: 200, what: "respawned fraud replica" });
    assert.equal(after.port, before.port);
    assert.ok(Date.now() - t0 <= 5000);
  } finally {
    await cp.stop();
  }
});
