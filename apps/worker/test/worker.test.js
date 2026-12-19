const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { fork } = require("node:child_process");
const { makeRng, makeOrder } = require("../../control-plane/src/orders");

const WORKER = path.join(__dirname, "..", "worker.js");
const MANIFEST = path.join(__dirname, "..", "..", "..", "workloads", "flashcart", "workload.json");
const grafts = {
  fraud: [{ copyName: "fraud-0", config: "fake" }],
  recommend: [{ copyName: "recommend-0", config: "fake" }],
  pricing: [{ copyName: "pricing-0", config: "fake" }, { copyName: "pricing-1", config: "fake" }],
};

const children = [];
test.after(() => { for (const c of children) if (c.exitCode === null) c.kill(); });

function start() {
  const child = fork(WORKER, [], { env: { ...process.env, MITOSIS_FAKE_GRAFTS: "1" }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  children.push(child);
  const msgs = [];
  const waiters = [];
  child.on("message", (m) => { msgs.push(m); for (const w of [...waiters]) w(); });
  const waitFor = (pred, ms = 5000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timed out waiting; got " + JSON.stringify(msgs.map((m) => m.type)))), ms);
    const check = () => { const hit = msgs.find(pred); if (hit) { clearTimeout(t); waiters.splice(waiters.indexOf(check), 1); resolve(hit); } };
    waiters.push(check); check();
  });
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, msgs, waitFor, exited };
}

test("worker replies ready to init", async () => {
  const w = start();
  w.child.send({ type: "init", workerId: 7, manifestPath: MANIFEST, grafts });
  const ready = await w.waitFor((m) => m.type === "ready");
  assert.equal(ready.workerId, 7);
  assert.deepEqual(Object.keys(ready.digests).sort(), ["fraud", "pricing", "recommend"]);
  for (const d of Object.values(ready.digests)) assert.match(d, /^[0-9a-f]{40}$/);
  assert.equal(typeof ready.warmupMs, "number");
  w.child.kill();
  await w.exited;
});

test("drain finishes in-flight orders", async () => {
  const w = start();
  w.child.send({ type: "init", workerId: 1, manifestPath: MANIFEST, grafts });
  await w.waitFor((m) => m.type === "ready");
  const rng = makeRng(42);
  for (let id = 1; id <= 5; id++) w.child.send({ type: "order", id, intendedAt: Date.now(), order: makeOrder(rng, id) });
  w.child.send({ type: "drain", timeoutMs: 2000 });
  const drained = await w.waitFor((m) => m.type === "drained");
  const results = w.msgs.filter((m) => m.type === "result");
  assert.equal(results.length, 5);
  assert.ok(results.every((r) => r.ok && ["approved", "review"].includes(r.decision) && r.amount > 0));
  assert.ok(results.every((r) => Array.isArray(r.timings.pricing) && typeof r.flowMs === "number"));
  assert.ok(w.msgs.indexOf(drained) > w.msgs.indexOf(results[4]));
  assert.equal(drained.completed, 5);
  assert.equal(await w.exited, 0);
});

test("worker emits loop stats", async () => {
  const w = start();
  w.child.send({ type: "init", workerId: 2, manifestPath: MANIFEST, grafts });
  const s = await w.waitFor((m) => m.type === "stats", 3000);
  assert.equal(typeof s.loopP99Ms, "number");
  assert.ok(s.rssBytes > 0 && s.cpuUserUs >= 0 && s.cpuSystemUs >= 0);
  w.child.kill();
  await w.exited;
});

test("worker answers calibrate with per-module service times", async () => {
  const w = start();
  w.child.send({ type: "init", workerId: 4, manifestPath: MANIFEST, grafts });
  await w.waitFor((m) => m.type === "ready");
  w.child.send({ type: "calibrate", n: 20 });
  const c = await w.waitFor((m) => m.type === "calibration");
  assert.deepEqual(Object.keys(c.serviceMs).sort(), ["fraud", "pricing", "recommend"]);
  for (const v of Object.values(c.serviceMs)) assert.ok(typeof v === "number" && v >= 0);
  w.child.kill();
  await w.exited;
});
