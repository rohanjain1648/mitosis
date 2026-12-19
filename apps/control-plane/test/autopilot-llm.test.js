const test = require("node:test");
const assert = require("node:assert/strict");
const { autopilotTick, LLM_FALLBACK } = require("../src/autopilot");
const { Architect } = require("../src/architect/loop");
const { Budget } = require("../src/architect/budget");

const E = { mode: "embedded" };
const mod = (o = {}) => ({ mode: "embedded", replicas: 0, callP99Ms: 1, ratePerS: 400, demandPerS: 400, serviceMs: 2.7, busyShare: 1.08, projectedShare: 1.08, replicaUtil: null, hopOverheadMs: null, errorRate: 0, ...o });
const hot = { e2e: { p50: 900, p95: 1500, p99: 2000, ratePerS: 230, errorRate: 0 }, offeredPerS: 400, sloOk: false, workerCpu: 0.2, loopLagP99Ms: 15, rssTotalBytes: 1, shedPerS: 0, modules: { fraud: mod(), recommend: mod({ busyShare: 0.1, serviceMs: 1.1 }), pricing: mod({ busyShare: 0.2, serviceMs: 0.36 }) } };

test("timeout → failed; autopilotTick lets the policy act when the SLO is violated", async () => {
  const calls = [];
  const records = [];
  const commands = {
    pins: new Set(), lastMigratedAt: {},
    split: async (...a) => { calls.push(["split", ...a]); return { ok: true, message: "ok" }; },
    merge: async (...a) => { calls.push(["merge", ...a]); return { ok: true, message: "ok" }; },
    scale: async (...a) => { calls.push(["scale", ...a]); return { ok: true, message: "ok" }; },
    log: { add: (r) => { records.push(r); return "d1"; }, addAdvice: () => "a1", list: () => [] },
  };
  const engine = { placement: { workers: 1, modules: { fraud: E, recommend: E, pricing: E } }, inFlight: false, unhealed: [], healReplica: async () => {} };
  const timeout = Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" });
  const adapter = { userTurn: (t) => ({ role: "user", content: t }), toolResult: () => ({}), step: async () => { throw timeout; } };
  const architect = new Architect({
    adapter, commands, budget: new Budget({ minIntervalMs: 0 }), now: () => 1_000_000, provider: { provider: "groq", model: "m", apiKey: "k" },
    getState: () => ({ description: "d", pins: [], cooldowns: {}, inFlight: false, sloP99Ms: 150 }), mcpTools: async () => [], modules: ["fraud", "pricing", "recommend"],
  });
  const res = await autopilotTick({ mode: "llm", signals: hot, memory: { since: {} }, nowMs: 1_000_000, commands, engine, architect });
  assert.equal(calls.length, 1, JSON.stringify(res));
  const [kind, module, , ctx] = calls[0];
  assert.deepEqual([kind, module, ctx.actor], ["split", "fraud", "policy"]);
  assert.ok(ctx.reason.startsWith(LLM_FALLBACK), ctx.reason);
  assert.ok(architect.transcript(10).some((e) => e.role === "error" && /timed out/i.test(e.text)));
});

function fakeLlmRig(budget) {
  const calls = [];
  const commands = {
    pins: new Set(), lastMigratedAt: {},
    split: async (...a) => { calls.push(["split", ...a]); return { ok: true, message: "ok" }; },
    merge: async (...a) => { calls.push(["merge", ...a]); return { ok: true, message: "ok" }; },
    scale: async (...a) => { calls.push(["scale", ...a]); return { ok: true, message: "ok" }; },
    log: { add: () => "d1", addAdvice: () => "a1", list: () => [] },
  };
  const engine = { placement: { workers: 1, modules: { fraud: E, recommend: E, pricing: E } }, inFlight: false, unhealed: [], healReplica: async () => {} };
  const architect = { budget, shouldStartEpisode: () => false, episode: async () => ({ outcome: "hold" }) };
  return { calls, commands, engine, architect };
}

test("in LLM mode the policy does not override the LLM just because its last call was recent", async () => {
  const budget = new Budget({ minIntervalMs: 8000 });
  budget.noteCall(999_000); // the LLM decided (e.g. held) 1 s ago
  const { calls, commands, engine, architect } = fakeLlmRig(budget);
  await autopilotTick({ mode: "llm", signals: hot, memory: { since: {} }, nowMs: 1_000_000, commands, engine, architect });
  assert.deepEqual(calls, []);
});

test("in LLM mode the policy acts while the LLM is rate-limited and the SLO is violated", async () => {
  const budget = new Budget({ minIntervalMs: 8000 });
  budget.note429(30, 999_000);
  const { calls, commands, engine, architect } = fakeLlmRig(budget);
  await autopilotTick({ mode: "llm", signals: hot, memory: { since: {} }, nowMs: 1_000_000, commands, engine, architect });
  assert.equal(calls.length, 1);
  assert.ok(calls[0][3].reason.startsWith(LLM_FALLBACK));
});
