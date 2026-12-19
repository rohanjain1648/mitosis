const test = require("node:test");
const assert = require("node:assert/strict");
const { buildSnapshot, describeSystem } = require("../src/snapshot");

const manifest = {
  name: "flashcart",
  slo: { p99Ms: 150 },
  modules: {
    fraud: { language: "python", runtime: "python", classes: ["FraudScorer"] },
    recommend: { language: "python", runtime: "python", classes: ["Recommender"] },
    pricing: { language: "java", runtime: "jvm", classes: ["PricingEngine"] },
  },
};
const modSig = (o) => ({ mode: "embedded", replicas: 0, callP99Ms: 2.9, callP50Ms: 2.6, ratePerS: 140, serviceMs: 2.6, busyShare: 0.36, projectedShare: 0.36, replicaUtil: null, hopOverheadMs: null, errorRate: 0, ...o });

function view(o = {}) {
  return {
    manifest,
    placement: { workers: 1, modules: { fraud: { mode: "extracted", replicas: 6 }, recommend: { mode: "embedded" }, pricing: { mode: "embedded" } } },
    signals: {
      e2e: { p50: 12, p95: 40, p99: 88, ratePerS: 140, errorRate: 0 }, sloOk: true, workerCpu: 0.42, loopLagP99Ms: 6, rssTotalBytes: 900e6, shedPerS: 0,
      processes: { 101: { cpuPct: 4, rssBytes: 120e6 }, 201: { cpuPct: 2, rssBytes: 60e6 } },
      modules: { fraud: modSig({ mode: "extracted", replicas: 6, replicaUtil: 0.12, hopOverheadMs: 0.4, busyShare: 0 }), recommend: modSig({ serviceMs: 0.3, busyShare: 0.04 }), pricing: modSig({ serviceMs: 0.04, busyShare: 0.05 }) },
    },
    scenario: "steady",
    rate: 140,
    workers: [{ id: 3, pid: 101, state: "ready" }],
    replicas: Array.from({ length: 6 }, (_, i) => ({ module: "fraud", index: i, port: 7101 + i, httpPort: 7301 + i, pid: 201 + i, state: "ready" })),
    controlPlanePid: 99,
    decisions: [{ id: "d1", at: 1, actor: "policy", kind: "split", module: "fraud", replicas: 6, reason: "hot" }],
    advice: Array.from({ length: 5 }, (_, i) => ({ id: `a${i}`, kind: "merge", module: "pricing", rule: 4, rationale: "pricing spends 0.31 ms on the network for 0.04 ms of work, so it should come back in-process for good.", expected: "pricing calls drop to 0.04 ms" })),
    migrations: [{ id: "m1", actor: "policy", reason: "hot", from: {}, to: {}, startedAt: 1, endedAt: 2, durationMs: 1, dropped: 0, errors: 0 }],
    pins: ["pricing"],
    cooldowns: { fraud: 12000 },
    autopilot: "policy",
    architect: { enabled: true, provider: "groq", model: "openai/gpt-oss-120b", transcript: [{ id: "t1", role: "assistant", text: "hold" }], quota: { remainingRequests: 10, remainingTokens: 5000, callsLeft: 50 } },
    parity: { fraud: true },
    inFlight: false,
    shedTotal: 0,
    ...o,
  };
}

test("snapshot has v:1 and all keys", () => {
  const s = buildSnapshot(view(), 12345);
  assert.equal(s.v, 1);
  assert.equal(s.at, 12345);
  for (const k of ["scenario", "rate", "slo", "e2e", "placement", "processes", "modules", "decisions", "advice", "migrations", "pins", "autopilot", "architect", "parity"]) assert.ok(k in s, k);
  assert.deepEqual(Object.keys(s.architect).sort(), ["enabled", "model", "provider", "quota", "transcript"]);
  const w = s.processes.find((p) => p.kind === "worker");
  assert.deepEqual(w, { pid: 101, kind: "worker", id: 3, state: "ready", cpuPct: 4, rssBytes: 120e6 });
  const r = s.processes.find((p) => p.kind === "replica" && p.port === 7101);
  assert.equal(r.module, "fraud");
  assert.equal(r.cpuPct, 2);
  assert.equal(s.modules.fraud.language, "python");
  assert.equal(s.modules.fraud.pinned, false);
  assert.equal(s.modules.pricing.pinned, true);
  assert.equal(s.modules.fraud.cooldownMs, 12000);
  assert.deepEqual(s.modules.fraud.ports, [7101, 7102, 7103, 7104, 7105, 7106]);
  assert.equal(s.slo.p99Ms, 150);
  assert.equal(s.slo.ok, true);
});

test("snapshot without an architect still has the architect key", () => {
  const s = buildSnapshot(view({ architect: null }), 1);
  assert.deepEqual(s.architect, { enabled: false, provider: null, model: null, transcript: [], quota: null });
});

test("snapshot excludes key material", () => {
  const saved = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "gsk_test_123";
  try {
    const v = view();
    v.architect.transcript.push({ id: "t2", role: "error", text: "401 bad key gsk_test_123" });
    const json = JSON.stringify(buildSnapshot(v, 1));
    assert.ok(!json.includes("gsk_test_123"));
  } finally {
    if (saved === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = saved;
  }
});

test("describeSystem stays under 2500 chars", () => {
  const md = describeSystem(view());
  assert.ok(md.length < 2500, `length ${md.length}`);
  for (const s of ["fraud", "recommend", "pricing", "python", "java", "SLO", "pricing", "splitModule", "mergeModule"]) assert.ok(md.includes(s), s);
  assert.match(md, /\| *module *\|/i);
  assert.match(md, /pin/i);
  assert.match(md, /cool/i);
  assert.match(md, /advice/i);
});

test("describeSystem names the provider and model but never a key", () => {
  process.env.OPENAI_API_KEY = "sk-test-xyz";
  try {
    const md = describeSystem(view());
    assert.ok(!md.includes("sk-test-xyz"));
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});

test("snapshot carries the most recent command results", () => {
  const results = [{ at: 1, op: "splitModule", ok: true, message: "split fraud" }];
  assert.deepEqual(buildSnapshot(view({ results }), 2).results, results);
  assert.deepEqual(buildSnapshot(view(), 2).results, []);
  assert.equal(buildSnapshot(view({ loadScale: 0.5 }), 2).loadScale, 0.5);
});

test("the snapshot reports orders lost on crashed workers next to the shed ones", () => {
  const s = buildSnapshot(view({ shedTotal: 12, lostTotal: 3 }), 12345);
  assert.equal(s.e2e.shedTotal, 12);
  assert.equal(s.e2e.lostTotal, 3);
});
