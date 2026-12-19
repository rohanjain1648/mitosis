const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { MigrationInProgress } = require("../src/engine");
const { DecisionLog } = require("../src/decisions");
const { Commands } = require("../src/commands");

const manifest = { modules: { fraud: {}, recommend: {}, pricing: {} } };
const E = { mode: "embedded" };
const MONO = { workers: 1, modules: { fraud: E, recommend: E, pricing: E } };
const scenarios = { steady: { kind: "constant", rate: 140 }, "flash-sale": { kind: "ramp", from: "current", to: 900, rampS: 10 }, chaos: { kind: "fault", module: "fraud", fault: "kill-replica" } };

class FakeEngine extends EventEmitter {
  constructor({ delayMs = 0 } = {}) {
    super();
    this.manifest = manifest;
    this._placement = JSON.parse(JSON.stringify(MONO));
    this.delayMs = delayMs;
    this.busy = false;
    this.applied = [];
    this.n = 0;
  }
  get placement() { return JSON.parse(JSON.stringify(this._placement)); }
  get inFlight() { return this.busy; }
  async apply(desired, { actor, reason }) {
    if (this.busy) throw new MigrationInProgress();
    this.busy = true;
    try {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      const rec = { id: `m${++this.n}`, actor, reason, from: this.placement, to: desired, startedAt: 0, endedAt: 1, durationMs: 1, dropped: 0, errors: 0 };
      this._placement = JSON.parse(JSON.stringify(desired));
      this.applied.push(rec);
      return rec;
    } finally { this.busy = false; }
  }
}
class FakeLoad { constructor() { this.rate = 140; this.scenario = "steady"; this.started = []; } setRate(r) { if (!(r >= 0 && r <= 5000)) throw new RangeError("rate"); this.rate = r; this.scenario = "manual"; } startScenario(n, d) { this.started.push(n); this.scenario = n; } }
class FakeSup { constructor() { this.killed = []; this.respawned = []; this.reps = [{ module: "fraud", index: 0, port: 7101, state: "ready" }]; } replicas(m) { return this.reps.filter((r) => r.module === m); } async killReplica(r) { this.killed.push(r); } async respawn(r, o) { this.respawned.push([r, o]); return r; } }

function rig(opts = {}) {
  const engine = new FakeEngine(opts);
  const log = new DecisionLog();
  const loadgen = new FakeLoad();
  const supervisor = new FakeSup();
  let autopilot = "policy";
  let resets = 0;
  const cmds = new Commands({ engine, log, loadgen, scenarios, supervisor, measure: () => ({ p99: 42, tput: 140 }), setAutopilot: (m) => { autopilot = m; }, resetStats: () => { resets++; } });
  return { engine, log, loadgen, supervisor, cmds, get autopilot() { return autopilot; }, get resets() { return resets; } };
}
const ext = { actor: "external", reason: "test" };

test("split by external pins the module", async () => {
  const { cmds, engine } = rig();
  const r = await cmds.split("fraud", 2, ext);
  assert.equal(r.ok, true, r.message);
  assert.ok(r.migrationId);
  assert.deepEqual(engine.placement.modules.fraud, { mode: "extracted", replicas: 2 });
  assert.ok(cmds.pins.has("fraud"));
});

test("split by policy does not pin", async () => {
  const { cmds } = rig();
  assert.equal((await cmds.split("fraud", 2, { actor: "policy", reason: "hot" })).ok, true);
  assert.equal(cmds.pins.has("fraud"), false);
  assert.ok(cmds.lastMigratedAt.fraud > 0);
});

test("llm cannot move a pinned module", async () => {
  const { cmds, engine } = rig();
  await cmds.pin("fraud", ext);
  const r = await cmds.split("fraud", 3, { actor: "llm", reason: "x" });
  assert.deepEqual(r, { ok: false, message: "fraud is pinned" });
  assert.equal(engine.applied.length, 0);
  assert.equal((await cmds.split("fraud", 3, { actor: "policy", reason: "x" })).ok, false);
  assert.equal((await cmds.applyPlan(JSON.stringify({ ...MONO, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 2 } } }), { actor: "llm", reason: "x" })).message, "fraud is pinned");
});

test("second command during a migration", async () => {
  const { cmds } = rig({ delayMs: 30 });
  const p = cmds.split("fraud", 2, ext);
  const second = await cmds.merge("pricing", ext);
  assert.deepEqual(second, { ok: false, message: "migration in progress" });
  assert.equal((await p).ok, true);
});

test("acceptAdvice applies the change and unpins", async () => {
  const { cmds, log, engine } = rig();
  await cmds.split("pricing", 1, ext);
  assert.ok(cmds.pins.has("pricing"));
  const id = log.addAdvice({ kind: "merge", module: "pricing", rule: 4, rationale: "pricing is chatty", expected: "faster" });
  assert.equal(log.addAdvice({ kind: "merge", module: "pricing", rule: 4, rationale: "again", expected: "x" }), id, "advice is deduped");
  const r = await cmds.acceptAdvice(id, ext);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(engine.placement.modules.pricing, E);
  assert.equal(cmds.pins.has("pricing"), false);
  assert.deepEqual(log.advice(), []);
  assert.equal((await cmds.acceptAdvice(id, ext)).ok, false);
});

test("invalid inputs return ok:false", async () => {
  const { cmds } = rig();
  for (const r of [
    await cmds.split("nope", 2, ext),
    await cmds.split("fraud", 9, ext),
    await cmds.split("fraud", "abc", ext),
    await cmds.scale("fraud", 2, ext),
    await cmds.scaleWorkers(0, ext),
    await cmds.setLoad(-1),
    await cmds.setLoad("abc"),
    await cmds.applyPlan("{bad", ext),
    await cmds.applyPlan(JSON.stringify({ workers: 1, modules: { fraud: E } }), ext),
    await cmds.runScenario("nope"),
    await cmds.setAutopilot("turbo"),
    await cmds.injectFault("fraud", "kill-replica"),
    await cmds.injectFault("fraud", "meteor"),
    await cmds.pin("nope", ext),
  ]) {
    assert.equal(r.ok, false);
    assert.equal(typeof r.message, "string");
    assert.ok(r.message.length > 0);
  }
});

test("string arguments are coerced", async () => {
  const { cmds, loadgen } = rig();
  assert.equal((await cmds.split("fraud", "2", ext)).ok, true);
  assert.equal((await cmds.setLoad("300")).ok, true);
  assert.equal(loadgen.rate, 300);
});

test("reason and actor are stored in the decision log", async () => {
  const { cmds, log } = rig();
  await cmds.split("fraud", 2, { actor: "policy", reason: "fraud uses 55% of worker time", trigger: { busyShare: 0.55 }, expected: "p99 < 150 ms" });
  const [rec] = log.list();
  assert.equal(rec.actor, "policy");
  assert.equal(rec.kind, "split");
  assert.equal(rec.module, "fraud");
  assert.equal(rec.replicas, 2);
  assert.equal(rec.reason, "fraud uses 55% of worker time");
  assert.deepEqual(rec.trigger, { busyShare: 0.55 });
  assert.equal(rec.expected, "p99 < 150 ms");
  assert.equal(rec.migrationId, "m1");
  assert.ok(rec.id && rec.at);
});

test("observed effect recorded 15 s after a migration", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { cmds, log } = rig();
  await cmds.split("fraud", 2, ext);
  const [rec] = log.list();
  assert.equal(rec.observed, undefined);
  t.mock.timers.tick(14_999);
  assert.equal(log.list()[0].observed, undefined);
  t.mock.timers.tick(1);
  assert.deepEqual(log.list()[0].observed, { p99Before: 42, p99After: 42, tputBefore: 140, tputAfter: 140 });
});

test("faults: kill-replica, slow-replica, clear", async () => {
  const { cmds, supervisor } = rig();
  await cmds.split("fraud", 1, ext);
  assert.equal((await cmds.injectFault("fraud", "kill-replica")).ok, true);
  assert.equal(supervisor.killed.length, 1);
  assert.equal((await cmds.injectFault("fraud", "slow-replica")).ok, true);
  assert.deepEqual(supervisor.respawned[0][1], { env: { MITOSIS_SLOW_MS: "20" } });
  assert.equal((await cmds.injectFault("fraud", "clear")).ok, true);
  assert.deepEqual(supervisor.respawned[1][1], { env: {} });
});

test("runScenario starts load scenarios and runs fault scenarios", async () => {
  const { cmds, loadgen, supervisor } = rig();
  assert.equal((await cmds.runScenario("flash-sale")).ok, true);
  assert.deepEqual(loadgen.started, ["flash-sale"]);
  assert.equal((await cmds.runScenario("chaos")).ok, false, "fraud is embedded, nothing to kill");
  await cmds.split("fraud", 1, ext);
  assert.equal((await cmds.runScenario("chaos")).ok, true);
  assert.equal(supervisor.killed.length, 1);
});

test("setAutopilot validates and forwards the mode", async () => {
  const h = rig();
  assert.equal((await h.cmds.setAutopilot("off")).ok, true);
  assert.equal(h.autopilot, "off");
});

test("reset returns to the monolith with steady load, no pins and cleared stats", async () => {
  const h = rig();
  await h.cmds.split("fraud", 2, ext);
  await h.cmds.setLoad(700);
  const r = await h.cmds.reset();
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(h.engine.placement, MONO);
  assert.equal(h.cmds.pins.size, 0);
  assert.deepEqual(h.loadgen.started.at(-1), "steady");
  assert.equal(h.resets, 1);
});

test("decision log keeps at most 200 records, newest first", () => {
  const log = new DecisionLog();
  for (let i = 0; i < 250; i++) log.add({ actor: "policy", kind: "split", reason: `r${i}` });
  assert.equal(log.list(1000).length, 200);
  assert.equal(log.list(1)[0].reason, "r249");
  assert.equal(log.list().length, 20);
});

test("a failed migration is logged with its error and backs the module off, doubling", async () => {
  const { cmds, engine, log } = rig();
  engine.apply = async () => { throw new Error("fraud replica 0 not ready after 15000 ms"); };
  const t0 = Date.now();
  const r = await cmds.split("fraud", 2, { actor: "policy", reason: "hot" });
  assert.equal(r.ok, false);
  const d = log.list(5).find((x) => x.kind === "split" && x.module === "fraud");
  assert.ok(d, "the failure is in the decision log");
  assert.match(d.error, /not ready/);
  const first = cmds.backoffUntil.fraud - t0;
  assert.ok(first >= 30000 && first < 31000, `first backoff ${first}`);
  await cmds.split("fraud", 2, { actor: "policy", reason: "hot" });
  assert.ok(cmds.backoffUntil.fraud - Date.now() >= 59000, "the second failure doubles the backoff");
});

test("a successful migration clears the module's backoff", async () => {
  const { cmds, engine } = rig();
  const real = engine.apply.bind(engine);
  engine.apply = async () => { throw new Error("boom"); };
  await cmds.split("fraud", 2, { actor: "policy", reason: "hot" });
  engine.apply = real;
  assert.equal((await cmds.split("fraud", 2, ext)).ok, true);
  assert.equal(cmds.backoffUntil.fraud, undefined);
});
