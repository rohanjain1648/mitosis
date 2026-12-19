const test = require("node:test");
const assert = require("node:assert/strict");
const { bootCP, until } = require("./_helpers");

test("flash-sale split then night consolidation, every migration with 0 dropped", { timeout: 420000 }, async () => {
  const cp = await bootCP();
  try {
    const snap = () => cp.mcp.json("getSnapshot");
    assert.equal((await cp.mcp.json("runScenario", { name: "flash-sale" })).ok, true);
    const t0 = Date.now();
    await until(async () => (await snap()).modules.fraud.mode === "extracted", { timeoutMs: 60000, everyMs: 1000, what: "fraud split" });
    const splitAfterS = (Date.now() - t0) / 1000;
    const recovered = await until(async () => { const s = await snap(); return !s.inFlight && s.e2e.p99 <= 150 && s; }, { timeoutMs: 60000, everyMs: 1000, what: "p99 ≤ 150 ms after the split" });
    assert.ok(recovered.e2e.p99 <= 150);
    assert.equal((await cp.mcp.json("runScenario", { name: "night" })).ok, true);
    const night = await until(async () => { const s = await snap(); return s.modules.fraud.mode === "embedded" && !s.inFlight && s; }, { timeoutMs: 120000, everyMs: 1000, what: "fraud consolidated" });
    const migrations = night.migrations;
    assert.ok(migrations.length >= 2);
    for (const m of migrations) assert.equal(m.dropped, 0, `migration ${m.id} (${m.reason}) dropped ${m.dropped}`);
    // Night folds fraud back in: rule 5 (idle) or, where a fast machine makes the hop dominate, rule 4 (chatty).
    const foldedBack = (d) => d.module === "fraud" && (d.kind === "consolidate" || (d.kind === "merge" && /on the network/.test(d.reason || "")));
    assert.ok(night.decisions.some(foldedBack), JSON.stringify(night.decisions.map((d) => [d.kind, d.module, d.rule, String(d.reason || "").slice(0, 160)])));
    console.log(`fraud split after ${splitAfterS.toFixed(1)} s; migrations: ${migrations.map((m) => `${m.actor}:${m.durationMs}ms`).join(", ")}`);
  } finally {
    await cp.stop();
  }
});
