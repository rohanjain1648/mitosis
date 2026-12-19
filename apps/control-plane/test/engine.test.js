const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Router } = require("../src/router");
const { PlacementEngine, MigrationInProgress } = require("../src/engine");

const manifest = {
  modules: {
    fraud: { runtime: "python", receiver: "modules/fraud", classes: ["FraudScorer"], ports: { base: 7101, httpBase: 7301 } },
    recommend: { runtime: "python", receiver: "modules/recommend", classes: ["Recommender"], ports: { base: 7121, httpBase: 7321 } },
    pricing: { runtime: "jvm", receiver: "modules/pricing/x.jar", classes: ["PricingEngine"], ports: { base: 7141, httpBase: 7341 } },
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const E = { mode: "embedded" };
const MONO = { workers: 1, modules: { fraud: E, recommend: E, pricing: E } };

class FakeSupervisor extends EventEmitter {
  constructor({ failResults = () => false } = {}) {
    super();
    this.reps = [];
    this.workersStarted = [];
    this.failResults = failResults;
    this.nextPid = 100;
  }
  async startReplica(module, index, ports) {
    await sleep(15);
    const r = { module, index, port: ports ? ports.port : manifest.modules[module].ports.base + index, httpPort: 0, pid: this.nextPid++, state: "ready" };
    this.reps.push(r);
    return r;
  }
  replicas(module) { return this.reps.filter((r) => r.module === module && r.state !== "dead").sort((a, b) => a.index - b.index); }
  async stopReplica(r) { r.state = "dead"; this.reps = this.reps.filter((x) => x !== r); }
  async respawn(r) { this.reps = this.reps.filter((x) => x !== r); return this.startReplica(r.module, r.index, { port: r.port }); }
  kill(r) { r.state = "dead"; this.emit("replica-exit", r); }
  async startWorker(spec, id) {
    await sleep(25);
    const sup = this;
    const w = {
      id, spec, state: "ready", pending: 0,
      send(m) {
        if (m.type !== "order") return;
        w.pending++;
        setTimeout(() => {
          w.pending--;
          const ok = !sup.failResults();
          sup.emit("worker-message", w, { type: "result", id: m.id, ok, decision: ok ? "approved" : undefined, amount: 1, timings: {}, flowMs: 1, error: ok ? undefined : "replica gone" });
        }, 4);
      },
    };
    this.workersStarted.push(w);
    return w;
  }
  async stopWorker(w, { drainMs = 3000 } = {}) {
    w.state = "draining";
    const deadline = Date.now() + drainMs;
    while (w.pending > 0 && Date.now() < deadline) await sleep(2);
    w.state = "dead";
  }
}

function rig(opts) {
  const supervisor = new FakeSupervisor(opts);
  const router = new Router({});
  const engine = new PlacementEngine({ supervisor, router, manifest, root: "C:\\w" });
  const results = [];
  engine.on("result", (r) => results.push(r));
  return { supervisor, router, engine, results };
}

async function pump(router, untilPromise) {
  let id = 0;
  let done = false;
  untilPromise.finally(() => { done = true; });
  const sent = [];
  while (!done) {
    if (router.dispatch({ id: ++id, lines: [] }, Date.now()) === "sent") sent.push(id);
    await sleep(1);
  }
  return sent;
}

test("boot from zero workers starts the monolith", async () => {
  const { engine, supervisor } = rig();
  assert.equal(engine.placement.workers, 0);
  const rec = await engine.apply(MONO, { actor: "boot", reason: "monolith" });
  assert.equal(supervisor.workersStarted.length, 1);
  assert.equal(engine.placement.workers, 1);
  assert.equal(rec.dropped, 0);
  assert.deepEqual(Object.keys(supervisor.workersStarted[0].spec.grafts).sort(), ["fraud", "pricing", "recommend"]);
});

test("split swaps workers with zero dropped", async () => {
  const { engine, router, supervisor, results } = rig();
  await engine.apply(MONO, { actor: "boot", reason: "monolith" });
  const desired = { workers: 1, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 3 } } };
  const p = engine.apply(desired, { actor: "policy", reason: "fraud hot" });
  const sent = await pump(router, p);
  const rec = await p;
  await sleep(30);
  assert.ok(sent.length >= 3, `pumped ${sent.length}`);
  const got = new Set(results.map((r) => r.id));
  assert.ok(sent.every((id) => got.has(id)), "every dispatched order got a result");
  assert.equal(rec.dropped, 0);
  assert.equal(rec.errors, 0);
  assert.equal(rec.actor, "policy");
  assert.deepEqual(rec.to, desired);
  assert.deepEqual(rec.from, MONO);
  assert.ok(rec.durationMs >= 0 && rec.endedAt >= rec.startedAt && rec.id);
  assert.equal(supervisor.replicas("fraud").length, 3);
  const newWorker = supervisor.workersStarted[1];
  assert.deepEqual(newWorker.spec.grafts.fraud.map((c) => c.config.match(/host=([^;]+)/)[1]), ["ws://127.0.0.1:7101/ws", "ws://127.0.0.1:7102/ws", "ws://127.0.0.1:7103/ws"]);
  assert.equal(supervisor.workersStarted[0].state, "dead");
  assert.deepEqual(engine.placement, desired);
  assert.equal(engine.inFlight, false);
});

test("second apply throws MigrationInProgress", async () => {
  const { engine } = rig();
  const p = engine.apply(MONO, { actor: "boot", reason: "x" });
  await assert.rejects(engine.apply({ ...MONO, workers: 2 }, { actor: "user", reason: "y" }), MigrationInProgress);
  assert.equal(engine.inFlight, true);
  await p;
});

test("merge stops replicas after the swap", async () => {
  const { engine, supervisor } = rig();
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  await engine.apply({ ...MONO, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 2 } } }, { actor: "user", reason: "split" });
  assert.equal(supervisor.replicas("fraud").length, 2);
  await engine.apply(MONO, { actor: "user", reason: "merge" });
  assert.equal(supervisor.replicas("fraud").length, 0);
  assert.equal(supervisor.workersStarted.at(-1).spec.grafts.fraud[0].config.includes("host=inMemory"), true);
});

test("replica dies during the swap", async () => {
  let failing = false;
  const { engine, router, supervisor } = rig({ failResults: () => failing });
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  await engine.apply({ ...MONO, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 2 } } }, { actor: "user", reason: "split" });
  const healed = [];
  const realHeal = engine.healReplica.bind(engine);
  engine.healReplica = async (r) => { healed.push(r); await realHeal(r); };
  const p = engine.apply({ ...MONO, workers: 2, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 3 } } }, { actor: "user", reason: "scale" });
  setTimeout(() => { failing = true; supervisor.kill(supervisor.replicas("fraud")[0]); setTimeout(() => { failing = false; }, 15); }, 20);
  await pump(router, p);
  const rec = await p;
  assert.equal(healed.length, 1);
  assert.ok(rec.errors > 0, "ok:false results are counted");
  assert.equal(rec.dropped, 0);
  await sleep(40);
  assert.equal(supervisor.replicas("fraud").length, 3);
});

test("worker count 1 → 2", async () => {
  const { engine, supervisor, router } = rig();
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  const rec = await engine.apply({ ...MONO, workers: 2 }, { actor: "user", reason: "more" });
  assert.equal(rec.dropped, 0);
  const live = supervisor.workersStarted.filter((w) => w.state === "ready");
  assert.equal(live.length, 2);
  for (let i = 0; i < 4; i++) router.dispatch({ id: 1000 + i }, Date.now());
  assert.deepEqual(live.map((w) => router.inflight(w.id)), [2, 2]);
});

test("apply rejects an invalid plan without migrating", async () => {
  const { engine } = rig();
  await assert.rejects(engine.apply({ workers: 1, modules: { fraud: E } }, { actor: "user", reason: "bad" }), /missing module/);
  assert.equal(engine.inFlight, false);
});

test("worker start failure rolls back to the old placement", async () => {
  const { engine, supervisor } = rig();
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  const realStart = supervisor.startWorker.bind(supervisor);
  supervisor.startWorker = async (spec, id) => {
    if (spec.grafts.fraud[0].config.includes("ws://")) throw new Error("worker 9 not ready after 20000 ms");
    return realStart(spec, id);
  };
  await assert.rejects(engine.apply({ ...MONO, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 2 } } }, { actor: "user", reason: "split" }), /not ready/);
  assert.deepEqual(engine.placement, MONO);
  assert.equal(supervisor.replicas("fraud").length, 0, "replicas started for the failed split are stopped");
  assert.equal(engine.workers().length, 1);
  assert.equal(engine.inFlight, false);
  assert.ok(engine.history.at(-1).error);
});

test("crashed worker slot is replaced", async () => {
  const { engine, supervisor, router } = rig();
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  const w0 = engine.workers()[0];
  router.dispatch({ id: 1 }, Date.now());
  w0.state = "dead";
  supervisor.emit("worker-exit", w0);
  assert.equal(engine.lostOrders, 1);
  await sleep(60);
  assert.equal(engine.workers().length, 1);
  assert.notEqual(engine.workers()[0], w0);
});

test("a failed heal is remembered in unhealed until a later heal works", async () => {
  const { engine, supervisor } = rig();
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  await engine.apply({ ...MONO, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 1 } } }, { actor: "user", reason: "split" });
  const realRespawn = supervisor.respawn.bind(supervisor);
  supervisor.respawn = async () => { throw new Error("port busy"); };
  const r = supervisor.replicas("fraud")[0];
  supervisor.kill(r);
  await sleep(30);
  assert.deepEqual(engine.unhealed, [r]);
  supervisor.respawn = realRespawn;
  await engine.healReplica(r);
  assert.deepEqual(engine.unhealed, []);
});

test("engine emits worker-ready with the worker and its placement", async () => {
  const { engine } = rig();
  const seen = [];
  engine.on("worker-ready", (w, p) => seen.push([w.id, p.workers]));
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  assert.deepEqual(seen, [[0, 1]]);
});

test("retiring a slow but progressing worker drops nothing", async () => {
  const supervisor = new FakeSupervisor();
  // Serial worker: one order every 15 ms, so 30 queued orders need ~450 ms, far beyond the 60 ms stall limit.
  const realStart = supervisor.startWorker.bind(supervisor);
  supervisor.startWorker = async (spec, id) => {
    const w = await realStart(spec, id);
    const queue = [];
    let busy = false;
    const pump = () => {
      if (busy || !queue.length) return;
      busy = true;
      const m = queue.shift();
      setTimeout(() => { busy = false; w.pending--; supervisor.emit("worker-message", w, { type: "result", id: m.id, ok: true, decision: "approved", amount: 1, timings: {}, flowMs: 1 }); pump(); }, 15);
    };
    w.send = (m) => { if (m.type === "order") { w.pending++; queue.push(m); pump(); } };
    return w;
  };
  supervisor.stopWorker = async (w) => { w.state = "dead"; };
  const router = new Router({});
  const engine = new PlacementEngine({ supervisor, router, manifest, root: "C:\\w", drainStallMs: 60 });
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  for (let i = 0; i < 30; i++) router.dispatch({ id: i }, Date.now());
  const rec = await engine.apply({ ...MONO, workers: 1, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 1 } } }, { actor: "user", reason: "split" });
  assert.equal(rec.dropped, 0);
});

test("retiring a stalled worker counts its orders as dropped after the stall limit", async () => {
  const supervisor = new FakeSupervisor();
  const realStart = supervisor.startWorker.bind(supervisor);
  let first = true;
  supervisor.startWorker = async (spec, id) => {
    const w = await realStart(spec, id);
    if (first) { first = false; w.send = () => {}; } // never answers
    return w;
  };
  supervisor.stopWorker = async (w) => { w.state = "dead"; };
  const router = new Router({});
  const engine = new PlacementEngine({ supervisor, router, manifest, root: "C:\\w", drainStallMs: 60 });
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  for (let i = 0; i < 5; i++) router.dispatch({ id: i }, Date.now());
  const t0 = Date.now();
  const rec = await engine.apply({ ...MONO, workers: 1, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 1 } } }, { actor: "user", reason: "split" });
  assert.equal(rec.dropped, 5);
  assert.ok(Date.now() - t0 < 2000);
});

test("migration records keep a few error samples", async () => {
  let failing = false;
  const { engine, router } = rig({ failResults: () => failing });
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  failing = true;
  const p = engine.apply({ ...MONO, workers: 2 }, { actor: "user", reason: "more" });
  await pump(router, p);
  const rec = await p;
  assert.ok(rec.errors > 0);
  assert.ok(rec.errorSamples.length >= 1 && rec.errorSamples.length <= 3);
  assert.match(rec.errorSamples[0], /replica gone/);
});

test("concurrent heals of one replica slot respawn it once", async () => {
  const { engine, supervisor } = rig();
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  await engine.apply({ ...MONO, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 1 } } }, { actor: "user", reason: "split" });
  const r = supervisor.replicas("fraud")[0];
  let respawns = 0;
  const realRespawn = supervisor.respawn.bind(supervisor);
  supervisor.respawn = async (x) => { respawns++; await sleep(50); return realRespawn(x); };
  r.state = "dead";
  // The exit handler and several autopilot ticks all ask for the same slot while the first respawn is still starting.
  await Promise.all([engine.healReplica(r), engine.healReplica(r), engine.healReplica(r), engine.healReplica({ ...r })]);
  assert.equal(respawns, 1);
  assert.equal(supervisor.replicas("fraud").length, 1);
});

test("a heal is skipped when a live replica already holds the slot", async () => {
  const { engine, supervisor } = rig();
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  await engine.apply({ ...MONO, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 1 } } }, { actor: "user", reason: "split" });
  const stale = { ...supervisor.replicas("fraud")[0], pid: 1, state: "dead" };
  engine.unhealed.push(stale);
  let respawns = 0;
  supervisor.respawn = async () => { respawns++; throw new Error("port busy"); };
  await engine.healReplica(stale);
  assert.equal(respawns, 0);
  assert.deepEqual(engine.unhealed, []);
});

test("a worker that dies while a migration owns the slots is replaced once the migration ends", async () => {
  const { engine, supervisor } = rig();
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  const stop = supervisor.stopWorker.bind(supervisor);
  let killed = false;
  supervisor.stopWorker = async (w, o) => {
    // While the old worker drains, the freshly swapped-in worker crashes.
    if (!killed) { killed = true; const nw = engine.slots[0]; nw.state = "dead"; supervisor.emit("worker-exit", nw); }
    return stop(w, o);
  };
  await engine.apply({ workers: 1, modules: { ...MONO.modules, fraud: { mode: "extracted", replicas: 1 } } }, { actor: "policy", reason: "split" });
  assert.ok(killed);
  await sleep(80);
  assert.equal(engine.workers().length, 1, "slot 0 is refilled");
  assert.equal(engine.workers()[0].spec.grafts.fraud.length >= 1, true);
});

test("a failed worker restart is retried until the slot is filled", async () => {
  const supervisor = new FakeSupervisor();
  const engine = new PlacementEngine({ supervisor, router: new Router({}), manifest, root: "C:\\w", refillRetryMs: 20 });
  await engine.apply(MONO, { actor: "boot", reason: "x" });
  const start = supervisor.startWorker.bind(supervisor);
  let failures = 0;
  supervisor.startWorker = async (spec, id) => { if (failures++ < 2) throw new Error("worker init failed"); return start(spec, id); };
  const w0 = engine.workers()[0];
  w0.state = "dead";
  supervisor.emit("worker-exit", w0);
  await sleep(200);
  assert.equal(engine.workers().length, 1);
  assert.ok(failures >= 3);
});
