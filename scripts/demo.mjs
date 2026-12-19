// One command for the whole demo: control plane (hosted by gg) + the built UI, ready in under a minute.
// Usage: npm run demo        Ctrl+C stops every child.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { ROOT, GG, killTree } from "./lib/gg.mjs";
import { startControlPlane, CP_PORT } from "./start-cp.mjs";

const require = createRequire(import.meta.url);
const pidfile = require(path.join(ROOT, "apps", "control-plane", "src", "pidfile.js"));
const UI_DIR = path.join(ROOT, "apps", "ui");
const VITE = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
const UI_PORT = 5173;
const t0 = Date.now();
const secs = () => ((Date.now() - t0) / 1000).toFixed(1);
const log = (m) => console.log(`[${secs().padStart(5)} s] ${m}`);

function preflight() {
  const missing = [];
  if (!existsSync(GG)) missing.push("Graftcode Gateway (tools/gg): run npm run setup");
  if (!existsSync(VITE)) missing.push("node_modules: run npm run setup");
  if (missing.length) {
    console.error(`Cannot start the demo:\n  - ${missing.join("\n  - ")}`);
    process.exit(1);
  }
}

function run(args, { name }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [VITE, ...args], { cwd: UI_DIR, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (out += b));
    child.on("exit", (code) => (code === 0 ? resolve(out) : reject(new Error(`${name} failed (exit ${code}):\n${out.slice(-1500)}`))));
  });
}

async function serveUI() {
  const child = spawn(process.execPath, [VITE, "preview", "--port", String(UI_PORT), "--strictPort", "--host", "localhost"], { cwd: UI_DIR, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  pidfile.recordPid("ui", child.pid);
  let out = "";
  child.stdout.on("data", (b) => (out += b));
  child.stderr.on("data", (b) => (out += b));
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`the UI server exited: ${out.trim().slice(-500) || `is port ${UI_PORT} already in use?`}`);
    const ok = await fetch(`http://localhost:${UI_PORT}/`).then((r) => r.ok, () => false);
    if (ok) return child;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`the UI did not answer on :${UI_PORT} within 30 s`);
}

preflight();
let cp = null, ui = null, stopping = false;
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  log("stopping…");
  await Promise.allSettled([ui && killTree(ui.pid), cp && cp.stop()]);
  // The tree kill took the workers and replicas down before the control plane could forget them:
  // sweep anything still alive and clear the file, so no stale pid is left for a later run to act on.
  await pidfile.cleanupStale().catch(() => {});
  process.exit(code);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
// When started by rehearse (fork), a "stop" message or a closed channel stops the demo cleanly on Windows too.
process.on("message", (m) => { if (m && m.type === "stop") shutdown(0); });
process.on("disconnect", () => shutdown(0));

try {
  const killed = await pidfile.cleanupStale();
  if (killed) log(`cleaned up ${killed} process(es) left by an earlier run`);
  log("starting the control plane and building the UI");
  const [started] = await Promise.all([
    startControlPlane().then((c) => { cp = c; log(`control plane booted (gg pid ${c.pid})`); return c; }),
    run(["build", "--logLevel", "warn"], { name: "UI build" }).then(() => log("UI built")),
  ]);
  ui = await serveUI();
  const snap = JSON.parse(await started.mcp.call("getSnapshot"));
  console.log(`
Mitosis is ready in ${secs()} s (scenario ${snap.scenario ?? "–"}, ${snap.rate}/s, autopilot ${snap.autopilot}${snap.architect.enabled ? `, LLM ${snap.architect.provider}/${snap.architect.model}` : ", no LLM key: policy only"})
  UI       http://localhost:${UI_PORT}
  Vision   http://localhost:${CP_PORT}/GV
  MCP      http://localhost:${CP_PORT}/mcp
Ctrl+C stops everything.`);
} catch (e) {
  console.error(`\nThe demo could not start: ${e.message}`);
  await shutdown(1);
}
