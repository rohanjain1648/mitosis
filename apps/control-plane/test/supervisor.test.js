const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { spawn } = require("node:child_process");
const { Supervisor } = require("../src/supervisor");
const { recordPid, cleanupStale } = require("../src/pidfile");

const SPACED_ROOT = "D:\\downloads\\graft hacks";
const manifest = {
  modules: {
    fraud: { runtime: "python", receiver: "modules/fraud", ports: { base: 7101, httpBase: 7301 } },
    pricing: { runtime: "jvm", receiver: "modules/pricing/dist/flashcart-pricing-1.0.0.jar", ports: { base: 7141, httpBase: 7341 } },
  },
};

let nextPid = 50000;
function fakeSpawn(log) {
  return (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = nextPid++;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.connected = true;
    child.sent = [];
    child.send = (m) => { child.sent.push(m); if (m.type === "init") setImmediate(() => child.emit("message", { type: "ready", workerId: m.workerId, warmupMs: 1, digests: {} })); if (m.type === "drain") setImmediate(() => { child.emit("message", { type: "drained", completed: 0 }); child.emit("exit", 0, null); }); return true; };
    log.push({ cmd, args, opts, child });
    return child;
  };
}
function makeSup(log, extra = {}) {
  const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), "mitosis-sup-"));
  const killed = [];
  const sup = new Supervisor({
    root: SPACED_ROOT,
    ggPath: path.join(SPACED_ROOT, "tools", "gg", "bin", "gg.exe"),
    nodePath: process.execPath,
    manifest,
    manifestPath: path.join(SPACED_ROOT, "workloads", "flashcart", "workload.json"),
    env: {},
    spawnFn: fakeSpawn(log),
    isFree: async () => true,
    probe: async () => true,
    killTree: async (pid) => { killed.push(pid); const e = log.find((x) => x.child.pid === pid); if (e) setImmediate(() => e.child.emit("exit", null, "SIGKILL")); },
    logsDir,
    pidFile: path.join(logsDir, "pids.json"),
    ...extra,
  });
  return { sup, killed };
}

test("spaced receiver path is one argument", async () => {
  const log = [];
  const { sup } = makeSup(log);
  const r = await sup.startReplica("fraud", 0);
  const { cmd, args, opts } = log[0];
  assert.equal(cmd, path.join(SPACED_ROOT, "tools", "gg", "bin", "gg.exe"));
  assert.equal(args[args.indexOf("--modules") + 1], path.join(SPACED_ROOT, "workloads", "flashcart", "modules", "fraud"));
  assert.deepEqual(args.slice(args.indexOf("--port"), args.indexOf("--port") + 4), ["--port", "7101", "--httpPort", "7301"]);
  assert.ok(args.includes("--GMA=0") && args.includes("--GSMU=0"));
  assert.ok(!opts.shell);
  assert.equal(opts.cwd, SPACED_ROOT);
  assert.ok(opts.env.HYPERTUBE_PYTHON_RUNTIME_PATH);
  assert.deepEqual({ module: r.module, index: r.index, port: r.port, httpPort: r.httpPort, state: r.state }, { module: "fraud", index: 0, port: 7101, httpPort: 7301, state: "ready" });
  await sup.shutdown();
});

test("second replica gets the next port", async () => {
  const log = [];
  const { sup } = makeSup(log);
  await sup.startReplica("pricing", 0);
  const r1 = await sup.startReplica("pricing", 1);
  assert.equal(r1.port, 7142);
  assert.equal(log[1].opts.env.HYPERTUBE_PYTHON_RUNTIME_PATH, process.env.HYPERTUBE_PYTHON_RUNTIME_PATH);
  assert.deepEqual(sup.replicas("pricing").map((r) => r.index), [0, 1]);
  await sup.shutdown();
});

test("replicas started concurrently get distinct ports and HTTP ports", async () => {
  const log = [];
  // isFree yields to the event loop like a real socket probe, so concurrent allocations interleave.
  const { sup } = makeSup(log, { isFree: () => new Promise((r) => setImmediate(() => r(true))) });
  const reps = await Promise.all([0, 1, 2].map((i) => sup.startReplica("fraud", i)));
  assert.equal(new Set(reps.map((r) => r.port)).size, 3, JSON.stringify(reps.map((r) => r.port)));
  assert.equal(new Set(reps.map((r) => r.httpPort)).size, 3, JSON.stringify(reps.map((r) => r.httpPort)));
  await sup.shutdown();
});

test("replica that never answers /status times out", async () => {
  const log = [];
  const { sup, killed } = makeSup(log, { probe: async () => false, readyTimeoutMs: 120 });
  await assert.rejects(sup.startReplica("fraud", 0), /not ready/);
  assert.equal(killed.length, 1);
  await sup.shutdown();
});

test("respawn keeps the port", async () => {
  const log = [];
  const { sup } = makeSup(log);
  const r = await sup.startReplica("fraud", 0);
  const exits = [];
  sup.on("replica-exit", (x) => exits.push(x));
  log[0].child.emit("exit", 1, null); // crash
  assert.equal(r.state, "dead");
  assert.equal(exits.length, 1);
  const r2 = await sup.respawn(r);
  assert.equal(r2.port, r.port);
  assert.equal(r2.httpPort, r.httpPort);
  assert.notEqual(r2.pid, r.pid);
  assert.deepEqual(sup.replicas("fraud"), [r2]);
  await sup.shutdown();
});

test("intentional stop does not emit replica-exit", async () => {
  const log = [];
  const { sup } = makeSup(log);
  const r = await sup.startReplica("fraud", 0);
  const exits = [];
  sup.on("replica-exit", (x) => exits.push(x));
  await sup.stopReplica(r);
  assert.equal(r.state, "dead");
  assert.equal(exits.length, 0);
  assert.deepEqual(sup.replicas("fraud"), []);
});

test("startWorker sends init and resolves on ready", async () => {
  const log = [];
  const { sup } = makeSup(log);
  const spec = { grafts: { fraud: [{ copyName: "fraud-0", config: "x" }] } };
  const msgs = [];
  sup.on("worker-message", (w, m) => msgs.push(m.type));
  const w = await sup.startWorker(spec, 3);
  const { cmd, args, opts, child } = log[0];
  assert.equal(cmd, process.execPath);
  assert.match(args[0], /apps[\\/]worker[\\/]worker\.js$/);
  assert.deepEqual(opts.stdio, ["ignore", "pipe", "pipe", "ipc"]);
  assert.equal(opts.env.HYPERTUBE_KEY, "f7GZ-De6k-Mx4p-t7FN-q5DC");
  assert.ok(opts.env.JAVA_HOME);
  assert.deepEqual(child.sent[0], { type: "init", workerId: 3, manifestPath: path.join(SPACED_ROOT, "workloads", "flashcart", "workload.json"), grafts: spec.grafts });
  assert.equal(w.state, "ready");
  assert.deepEqual(msgs, ["ready"]);
  await sup.stopWorker(w, { drainMs: 200 });
  assert.equal(w.state, "dead");
  assert.equal(child.sent[1].type, "drain");
});

test("shutdown kills every child", async () => {
  const log = [];
  const { sup, killed } = makeSup(log);
  await sup.startReplica("fraud", 0);
  await sup.startReplica("pricing", 0);
  await sup.startWorker({ grafts: {} }, 0);
  await sup.shutdown();
  assert.deepEqual(killed.sort(), log.map((x) => x.child.pid).sort());
  assert.deepEqual(sup.replicas("fraud"), []);
});

test("cleanupStale kills recorded pids", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mitosis-pid-")), "pids.json");
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1e6)"], { stdio: "ignore" });
  const exited = new Promise((r) => child.on("exit", r));
  recordPid("worker", child.pid, file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).map((e) => e.pid), [child.pid]);
  const n = await cleanupStale(file);
  assert.equal(n, 1);
  await exited;
  assert.throws(() => process.kill(child.pid, 0));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), []);
});

test("cleanupStale tolerates a missing file", async () => {
  assert.equal(await cleanupStale(path.join(os.tmpdir(), "mitosis-none-" + Date.now() + ".json")), 0);
});

test("killReplica simulates a crash: replica-exit fires", async () => {
  const log = [];
  const { sup, killed } = makeSup(log);
  const r = await sup.startReplica("fraud", 0);
  const exits = [];
  sup.on("replica-exit", (x) => exits.push(x));
  await sup.killReplica(r);
  assert.deepEqual(killed, [r.pid]);
  assert.equal(exits.length, 1);
  assert.equal(r.state, "dead");
  await sup.shutdown();
});

test("respawn can add env for the new replica", async () => {
  const log = [];
  const { sup } = makeSup(log);
  const r = await sup.startReplica("fraud", 0);
  await sup.respawn(r, { env: { MITOSIS_SLOW_MS: "20" } });
  assert.equal(log[1].opts.env.MITOSIS_SLOW_MS, "20");
  assert.equal(log[0].opts.env.MITOSIS_SLOW_MS, undefined);
  await sup.shutdown();
});

test("the default python312.dll follows LOCALAPPDATA, not one machine's user folder", () => {
  const { defaultPythonDll } = require("../src/supervisor");
  assert.equal(defaultPythonDll({ LOCALAPPDATA: "E:\\Users\\sam\\AppData\\Local" }),
    path.win32.join("E:\\Users\\sam\\AppData\\Local", "Programs", "Python", "Python312", "python312.dll"));
});

test("cleanupStale leaves a recorded pid alone when that pid now belongs to a process started later (pid reuse)", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mitosis-pid-")), "pids.json");
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1e6)"], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 300));
    // Pretend the entry was written well before this node.exe started: Windows has since reused the pid.
    fs.writeFileSync(file, JSON.stringify([{ kind: "worker", pid: child.pid, at: Date.now() - 3600_000 }]));
    assert.equal(await cleanupStale(file), 0);
    assert.doesNotThrow(() => process.kill(child.pid, 0), "the unrelated process is still alive");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), []);
  } finally {
    child.kill();
  }
});

test("LLM API keys are not passed to gg replicas or workers", async () => {
  const saved = { g: process.env.GROQ_API_KEY, o: process.env.OPENAI_API_KEY };
  process.env.GROQ_API_KEY = "gsk_test_secret";
  process.env.OPENAI_API_KEY = "sk-test-secret";
  try {
    const log = [];
    const { sup } = makeSup(log);
    await sup.startReplica("fraud", 0);
    await sup.startWorker({ grafts: {} }, 1);
    assert.ok(log.length >= 2);
    for (const { opts } of log) {
      assert.equal(opts.env.GROQ_API_KEY, undefined);
      assert.equal(opts.env.OPENAI_API_KEY, undefined);
    }
  } finally {
    if (saved.g === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = saved.g;
    if (saved.o === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved.o;
  }
});
