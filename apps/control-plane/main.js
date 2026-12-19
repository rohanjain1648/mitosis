"use strict";
// Control-plane boot. Runs inside gg's embedded Node (process.execPath is gg.exe), so workers are
// spawned on the system node (MITOSIS_NODE). Boot order per the plan (Task 20).
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { loadEnv, redact } = require("./src/env");
const { loadScale, scaleScenarios } = require("./src/scenarios");
const { cleanupStale } = require("./src/pidfile");
const { Supervisor } = require("./src/supervisor");
const { Router } = require("./src/router");
const { PlacementEngine } = require("./src/engine");
const { Telemetry } = require("./src/telemetry");
const { LoadGen } = require("./src/loadgen");
const { makeRng } = require("./src/orders");
const { DecisionLog } = require("./src/decisions");
const { Commands } = require("./src/commands");
const { autopilotTick } = require("./src/autopilot");
const { ProcessSampler } = require("./src/sampler");
const { buildSnapshot, describeSystem } = require("./src/snapshot");
const { POLICY_DEFAULTS } = require("./src/policy");
const runtime = require("./src/runtime");

const ROOT = path.resolve(__dirname, "..", "..");
const LOG_FILE = path.join(ROOT, "run", "logs", "control-plane.log");

function log(...parts) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${redact(parts.join(" "))}\n`);
  } catch {}
}

function systemNode() {
  if (process.env.MITOSIS_NODE) return process.env.MITOSIS_NODE;
  if (/node(\.exe)?$/i.test(process.execPath)) return process.execPath;
  try {
    const out = execFileSync(process.platform === "win32" ? "where" : "which", ["node"], { encoding: "utf8", windowsHide: true });
    return out.split(/\r?\n/).find(Boolean).trim();
  } catch {
    return "node";
  }
}

function waitForMessage(supervisor, worker, type, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { supervisor.off("worker-message", on); reject(new Error(`no ${type} from worker ${worker.id} in ${timeoutMs} ms`)); }, timeoutMs);
    function on(w, msg) {
      if (w === worker && msg && msg.type === type) { clearTimeout(t); supervisor.off("worker-message", on); resolve(msg); }
    }
    supervisor.on("worker-message", on);
  });
}

let system = null;

async function boot() {
  if (system) return system;
  const t0 = Date.now();
  log("boot: start, pid", process.pid, "exec", process.execPath);
  // 1. env, 2. manifest, 3. stale processes
  loadEnv(ROOT);
  const manifestPath = process.env.MITOSIS_WORKLOAD ? path.resolve(process.env.MITOSIS_WORKLOAD) : path.join(ROOT, "workloads", "flashcart", "workload.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const killed = await cleanupStale();
  if (killed) log(`boot: killed ${killed} stale processes`);

  // 4. supervisor, router, telemetry, engine
  const supervisor = new Supervisor({ root: ROOT, ggPath: path.join(ROOT, "tools", "gg", "bin", "gg.exe"), nodePath: systemNode(), manifest, manifestPath, workerReadyTimeoutMs: 20000 });
  // Cap in-flight orders so overload is shed and counted instead of queued past the call timeout.
  const router = new Router({ maxInflight: Number(process.env.MITOSIS_MAX_INFLIGHT) || 600 });
  const telemetry = new Telemetry({ sloP99Ms: manifest.slo?.p99Ms ?? 150 });
  const engine = new PlacementEngine({ supervisor, router, manifest, root: path.dirname(manifestPath) });
  engine.on("result", (r) => telemetry.recordResult(r, Date.now()));
  engine.on("stats", (w, s) => telemetry.recordWorkerStats(w.id, s, Date.now()));
  engine.on("worker-exit", (w) => { telemetry.forgetWorker(w.id); log(`worker ${w.id} exited unexpectedly`); });
  engine.on("error-log", (m) => log("engine:", m));
  engine.on("healed", (r) => log(`healed ${r.module}-${r.index} on port ${r.port}`));
  engine.on("migration", (rec) => log(`migration ${rec.id} by ${rec.actor} (${rec.reason.slice(0, 140)}): ${rec.durationMs} ms, dropped ${rec.dropped}, errors ${rec.errors}${rec.errorSamples.length ? ` e.g. ${rec.errorSamples.join(" | ")}` : ""}${rec.error ? `, error ${rec.error}` : ""}; to ${JSON.stringify(rec.to)}`));

  // Parity: an extracted module's digest must equal its embedded digest.
  const baseline = {};
  const parity = {};
  engine.on("worker-ready", (w, placement) => {
    const digests = (w.ready && w.ready.digests) || {};
    for (const [m, d] of Object.entries(digests)) {
      if (placement.modules[m].mode === "embedded") baseline[m] ||= d;
      else if (baseline[m]) parity[m] = d === baseline[m];
    }
  });

  // 6. monolith (5. calibration runs in its worker before any load)
  const modules = Object.keys(manifest.modules);
  const MONO = { workers: 1, modules: Object.fromEntries(modules.map((m) => [m, { mode: "embedded" }])) };
  await engine.apply(MONO, { actor: "boot", reason: "start as a monolith" });
  const w0 = engine.workers()[0];
  const calMsg = waitForMessage(supervisor, w0, "calibration", 30000);
  w0.send({ type: "calibrate", n: 200 });
  const cal = await calMsg;
  if (cal.serviceMs) telemetry.setCalibration(cal.serviceMs);
  log("boot: calibration", JSON.stringify(cal.serviceMs));

  // 7. load
  const loadgen = new LoadGen({ dispatch: (order, at) => { if (router.dispatch(order, at) === "shed") telemetry.recordShed(Date.now()); }, rng: makeRng(7) });
  const loadScaleK = loadScale(cal.serviceMs, manifest.calibrationRef);
  const scenarios = scaleScenarios(manifest.scenarios || {}, loadScaleK);
  log(`boot: load normalised ×${loadScaleK.toFixed(2)} to this machine (steady ${scenarios.steady ? scenarios.steady.rate : "?"}/s)`);
  if (scenarios.steady) loadgen.startScenario("steady", scenarios.steady);
  loadgen.start();

  // 8. commands and the autopilot loop
  const decisionLog = new DecisionLog();
  let mode = "policy";
  let architect = null;
  const measure = () => {
    const s = telemetry.signals(Date.now(), engine.placement, { offeredPerS: loadgen.rate });
    return { p99: Math.round(s.e2e.p99 * 10) / 10, tput: Math.round(s.e2e.ratePerS * 10) / 10 };
  };
  const commands = new Commands({
    engine, log: decisionLog, loadgen, scenarios, supervisor, measure,
    setAutopilot: (m) => {
      if (m === "llm" && !architect) return { ok: false, message: "llm mode needs GROQ_API_KEY or OPENAI_API_KEY in .env" };
      mode = m;
      if (architect && architect.setMode) architect.setMode(m);
      return { ok: true, message: `autopilot set to ${m}` };
    },
    resetStats: () => telemetry.reset(),
  });
  const memory = { since: {} };
  let ticking = false;
  const tick = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      const now = Date.now();
      if (architect && mode === "llm" && architect.expired && architect.expired(now)) { mode = "policy"; log("llm mode ended (session limit); back to policy"); }
      await autopilotTick({ mode, signals: telemetry.signals(now, engine.placement, { offeredPerS: loadgen.rate }), memory, nowMs: now, commands, engine, architect });
    } catch (e) {
      log("autopilot:", e.stack || e.message);
    } finally {
      ticking = false;
    }
  }, POLICY_DEFAULTS.tickMs);
  tick.unref?.();

  // 9. sampler
  const allReplicas = () => modules.flatMap((m) => supervisor.replicas(m));
  const sampler = new ProcessSampler().start();
  sampler.on("sample", (s) => telemetry.recordProcessSample(s));
  sampler.on("error-log", (m) => log(m));
  const pidTimer = setInterval(() => sampler.setPids([...engine.workers().map((w) => w.pid), ...allReplicas().map((r) => r.pid)]), 2000);
  pidTimer.unref?.();

  // 10. the LLM architect, when a key is configured (Task 21)
  try {
    const arch = require("./src/architect");
    architect = await arch.startArchitect({ root: ROOT, commands, engine, telemetry, describe: () => describeSystem(view()), getView: () => view(), log });
  } catch (e) {
    if (e.code !== "MODULE_NOT_FOUND") log("architect: not started:", e.message);
  }

  const results = []; // the last 10 mutating-call outcomes, newest first (Graft callers read them here)
  const noteResult = (op, r) => {
    results.unshift({ at: Date.now(), op, ok: Boolean(r && r.ok), message: redact(String((r && r.message) || "")) });
    results.length = Math.min(results.length, 10);
  };

  function view() {
    const now = Date.now();
    const placement = engine.placement;
    const cooldowns = {};
    for (const m of modules) cooldowns[m] = Math.max(0, POLICY_DEFAULTS.cooldownMs - (now - (commands.lastMigratedAt[m] ?? -Infinity)));
    return {
      manifest, placement, signals: telemetry.signals(now, placement, { offeredPerS: loadgen.rate }), scenario: loadgen.scenario, rate: loadgen.rate,
      workers: engine.workers().map((w) => ({ id: w.id, pid: w.pid, state: w.state })),
      replicas: allReplicas().map((r) => ({ module: r.module, index: r.index, port: r.port, httpPort: r.httpPort, pid: r.pid, state: r.state })),
      decisions: decisionLog.list(20), advice: decisionLog.advice(),
      migrations: engine.history.slice(-10).reverse().map(({ id, actor, reason, from, to, startedAt, endedAt, durationMs, dropped, errors, errorSamples, error }) => ({ id, actor, reason, from, to, startedAt, endedAt, durationMs, dropped, errors, errorSamples, error })),
      pins: [...commands.pins], cooldowns, autopilot: mode,
      architect: architect && architect.publicState ? architect.publicState() : null,
      parity: { ...parity }, results: results.slice(), loadScale: loadScaleK, inFlight: engine.inFlight, shedTotal: router.shed, lostTotal: engine.lostOrders, controlPlanePid: process.pid,
    };
  }

  const shutdown = async () => {
    clearInterval(tick);
    clearInterval(pidTimer);
    loadgen.stop();
    sampler.stop();
    await supervisor.shutdown();
  };
  process.once("exit", () => { try { sampler.stop(); } catch {} });

  // 11. publish
  system = { manifest, supervisor, router, telemetry, engine, loadgen, commands, decisionLog, view, shutdown, get architect() { return architect; } };
  runtime.set({
    commands,
    snapshot: () => buildSnapshot(view(), Date.now()),
    describe: () => describeSystem(view()),
    decisions: (n) => decisionLog.list(n),
    noteResult,
    get architect() { return architect; },
  });
  log(`boot: ready in ${Date.now() - t0} ms`);
  return system;
}

module.exports = { boot, systemNode };
