const test = require("node:test");
const assert = require("node:assert/strict");
const { autopilotTick } = require("../src/autopilot");

const E = { mode: "embedded" };
const mod = (o = {}) => ({ mode: "embedded", replicas: 0, callP99Ms: 1, ratePerS: 900, serviceMs: 2.5, busyShare: 0.55, projectedShare: 1, replicaUtil: null, hopOverheadMs: null, errorRate: 0, ...o });
const hot = { e2e: { p50: 90, p95: 300, p99: 380, ratePerS: 900, errorRate: 0 }, sloOk: false, workerCpu: 0.9, loopLagP99Ms: 70, rssTotalBytes: 1, shedPerS: 0, modules: { fraud: mod(), recommend: mod({ busyShare: 0.02, serviceMs: 0.3 }), pricing: mod({ busyShare: 0.03, serviceMs: 0.04 }) } };
const chattyPinned = { ...hot, sloOk: true, workerCpu: 0.3, loopLagP99Ms: 2, modules: { ...hot.modules, fraud: mod({ busyShare: 0.2 }), pricing: mod({ mode: "extracted", replicas: 1, serviceMs: 0.04, hopOverheadMs: 0.31, projectedShare: 0.05, replicaUtil: 0.3, ratePerS: 400 }) } };

function fakes({ placement = { workers: 1, modules: { fraud: E, recommend: E, pricing: E } }, pins = [], unhealed = [] } = {}) {
  const calls = [];
  const advice = [];
  const healed = [];
  const commands = {
    pins: new Set(pins), lastMigratedAt: {},
    split: async (...a) => { calls.push(["split", ...a]); return { ok: true, message: "ok" }; },
    scale: async (...a) => { calls.push(["scale", ...a]); return { ok: true, message: "ok" }; },
    merge: async (...a) => { calls.push(["merge", ...a]); return { ok: true, message: "ok" }; },
    log: { addAdvice: (a) => { advice.push(a); return "a1"; } },
  };
  const engine = { placement, inFlight: false, unhealed, healReplica: async (r) => { healed.push(r); } };
  return { calls, advice, healed, commands, engine };
}

test("autopilot policy mode applies the action as policy", async () => {
  const f = fakes();
  await autopilotTick({ mode: "policy", signals: hot, memory: { since: {} }, nowMs: 1_000_000, commands: f.commands, engine: f.engine, architect: null });
  assert.equal(f.calls.length, 1);
  const [kind, module, replicas, ctx] = f.calls[0];
  assert.deepEqual([kind, module, replicas], ["split", "fraud", 4]);
  assert.equal(ctx.actor, "policy");
  assert.match(ctx.reason, /fraud/);
  assert.ok(ctx.expected);
  assert.equal(ctx.trigger.p99, 380);
});

test("autopilot off mode only heals", async () => {
  const dead = { module: "fraud", index: 0, port: 7101, state: "dead" };
  const f = fakes({ unhealed: [dead] });
  await autopilotTick({ mode: "off", signals: hot, memory: { since: {} }, nowMs: 1_000_000, commands: f.commands, engine: f.engine, architect: null });
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.healed, [dead]);
});

test("autopilot posts advice for pinned modules in every mode", async () => {
  for (const mode of ["policy", "off"]) {
    const f = fakes({ placement: { workers: 1, modules: { fraud: E, recommend: E, pricing: { mode: "extracted", replicas: 1 } } }, pins: ["pricing"] });
    await autopilotTick({ mode, signals: chattyPinned, memory: { since: {} }, nowMs: 1_000_000, commands: f.commands, engine: f.engine, architect: null });
    assert.equal(f.calls.length, 0, mode);
    assert.deepEqual(f.advice.map((a) => [a.kind, a.module]), [["merge", "pricing"]], mode);
  }
});

test("consolidate is applied through merge with kind consolidate", async () => {
  const f = fakes({ placement: { workers: 1, modules: { fraud: { mode: "extracted", replicas: 3 }, recommend: E, pricing: E } } });
  const night = { ...hot, sloOk: true, workerCpu: 0.2, loopLagP99Ms: 1, modules: { ...hot.modules, fraud: mod({ mode: "extracted", replicas: 3, ratePerS: 40, projectedShare: 0.1, replicaUtil: 0.05, hopOverheadMs: 0.3 }) } };
  const memory = { since: {} };
  await autopilotTick({ mode: "policy", signals: night, memory, nowMs: 0, commands: f.commands, engine: f.engine, architect: null });
  await autopilotTick({ mode: "policy", signals: night, memory, nowMs: 20_000, commands: f.commands, engine: f.engine, architect: null });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][0], "merge");
  assert.equal(f.calls[0][2].kind, "consolidate");
});

test("llm mode: a failed episode under SLO violation lets the policy act", async () => {
  const f = fakes();
  const architect = { shouldStartEpisode: () => true, episode: async () => ({ outcome: "failed", record: null }), budget: { canCall: () => true } };
  await autopilotTick({ mode: "llm", signals: hot, memory: { since: {} }, nowMs: 1_000_000, commands: f.commands, engine: f.engine, architect });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][3].actor, "policy");
  assert.match(f.calls[0][3].reason, /^LLM unavailable, policy acted: /);
});

test("llm mode: an acting episode leaves the policy out", async () => {
  const f = fakes();
  const hints = [];
  const architect = { shouldStartEpisode: () => true, episode: async (h) => { hints.push(h); return { outcome: "acted" }; }, budget: { canCall: () => true } };
  await autopilotTick({ mode: "llm", signals: hot, memory: { since: {} }, nowMs: 1_000_000, commands: f.commands, engine: f.engine, architect });
  assert.equal(f.calls.length, 0);
  assert.equal(hints[0].kind, "split");
});

test("the autopilot does not retry a module that is backing off after a failed migration", async () => {
  const { autopilotTick } = require("../src/autopilot");
  const calls = [];
  const E2 = { mode: "embedded" };
  const m = (o = {}) => ({ mode: "embedded", replicas: 0, callP99Ms: 1, ratePerS: 400, demandPerS: 400, serviceMs: 2.7, busyShare: 1.08, projectedShare: 1.08, replicaUtil: null, hopOverheadMs: null, errorRate: 0, ...o });
  const hot = { e2e: { p50: 900, p95: 1500, p99: 2000, ratePerS: 230, errorRate: 0 }, offeredPerS: 400, sloOk: false, workerCpu: 0.2, loopLagP99Ms: 15, rssTotalBytes: 1, shedPerS: 0, modules: { fraud: m(), recommend: m({ busyShare: 0.1, serviceMs: 1.1 }), pricing: m({ busyShare: 0.2, serviceMs: 0.36 }) } };
  const commands = {
    pins: new Set(), lastMigratedAt: {}, backoffUntil: { fraud: 1_060_000 },
    split: async (...a) => { calls.push(a); return { ok: true }; }, scale: async (...a) => { calls.push(a); return { ok: true }; }, merge: async (...a) => { calls.push(a); return { ok: true }; },
    log: { addAdvice: () => "a1" },
  };
  const engine = { placement: { workers: 1, modules: { fraud: E2, recommend: E2, pricing: E2 } }, inFlight: false, unhealed: [], healReplica: async () => {} };
  const out = await autopilotTick({ mode: "policy", signals: hot, memory: { since: {} }, nowMs: 1_000_000, commands, engine });
  assert.equal(out.action?.module, "fraud", "the policy still wants to split fraud");
  assert.deepEqual(calls, []);
});
