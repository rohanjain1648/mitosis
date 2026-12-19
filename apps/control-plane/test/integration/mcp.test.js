const test = require("node:test");
const assert = require("node:assert/strict");
const { bootCP } = require("./_helpers");

test("mcp: an MCP client lists the Mitosis tools, and describeSystem and splitModule succeed", { timeout: 240000 }, async () => {
  const cp = await bootCP();
  try {
    const names = (await cp.mcp.listTools()).map((t) => t.name.split(".").pop());
    for (const n of ["getSnapshot", "describeSystem", "getDecisionLog", "splitModule", "mergeModule", "scaleModule", "scaleWorkers", "applyPlan", "setLoad", "runScenario", "setAutopilot", "pinModule", "unpinModule", "acceptAdvice", "injectFault", "askArchitect", "resetDemo"]) assert.ok(names.includes(n), n);
    const md = await cp.mcp.call("describeSystem");
    assert.match(md, /fraud/);
    assert.ok(md.length < 2500);
    const r = await cp.mcp.json("splitModule", { module: "recommend", replicas: 2, reason: "mcp test" });
    assert.equal(r.ok, true, r.message);
    assert.ok(r.migrationId);
    const bad = await cp.mcp.json("splitModule", { module: "nope", replicas: 2, reason: "" });
    assert.equal(bad.ok, false);
    const log = await cp.mcp.json("getDecisionLog", { limit: 5 });
    assert.equal(log[0].actor, "external");
    assert.equal(log[0].reason, "mcp test");
  } finally {
    await cp.stop();
  }
});
