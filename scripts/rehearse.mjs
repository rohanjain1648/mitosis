// Drives the run-of-show (spec §5.9) over MCP and asserts every beat; exits non-zero on the first failure.
// Usage: npm run rehearse [-- --llm]
// Connects to a running demo on :7000, or starts one (npm run demo) and stops it afterwards.
import { fork } from "node:child_process";
import path from "node:path";
import { ROOT } from "./lib/gg.mjs";
import { mcpClient } from "./lib/mcp.mjs";

const MCP_URL = "http://127.0.0.1:7000/mcp";
const LLM = process.argv.includes("--llm");
const DEMO_READY_GOAL_S = 60;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class BeatFailed extends Error {}
function check(cond, message) {
  if (!cond) throw new BeatFailed(message);
}

async function until(fn, { timeoutMs, everyMs = 1000, what }) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new BeatFailed(`timed out after ${timeoutMs / 1000} s waiting for ${what}`);
    await sleep(everyMs);
  }
}

async function connect() {
  try {
    return await mcpClient(MCP_URL);
  } catch (e) {
    throw new BeatFailed(`connect: no control plane answers at ${MCP_URL} (${e.cause?.code || e.message})`);
  }
}

// Start `npm run demo` as a child and wait for its ready line; the IPC channel lets us stop it cleanly on Windows.
function startDemo() {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(ROOT, "scripts", "demo.mjs"), [], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    let out = "";
    const onData = (b) => {
      out += b;
      process.stdout.write(`  demo │ ${String(b).replace(/\n(?=.)/g, "\n  demo │ ")}`);
      const m = /Mitosis is ready in ([\d.]+) s/.exec(out);
      if (m) resolve({ child, readyS: Number(m[1]) });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => reject(new BeatFailed(`demo exited (code ${code}) before it was ready`)));
    child.once("error", reject);
  });
}

function stopDemo(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode != null) return resolve();
    child.once("exit", resolve);
    child.send({ type: "stop" });
    setTimeout(() => { child.kill(); resolve(); }, 30000);
  });
}

async function main() {
  let demo = null, mcp;
  try {
    mcp = await connect();
    console.log("using the demo already running on :7000");
  } catch {
    if (process.argv.includes("--no-start")) throw await connect().catch((e) => e);
    console.log("no demo running: starting npm run demo");
    demo = await startDemo();
    check(demo.readyS <= DEMO_READY_GOAL_S, `demo took ${demo.readyS} s to be ready (goal ≤ ${DEMO_READY_GOAL_S} s)`);
    mcp = await connect();
  }
  const snap = () => mcp.json("getSnapshot");
  const beats = [];
  const beat = async (name, fn) => {
    const t0 = Date.now();
    process.stdout.write(`▸ ${name} … `);
    const note = await fn();
    const s = ((Date.now() - t0) / 1000).toFixed(1);
    beats.push([name, s]);
    console.log(`ok (${s} s)${note ? ` — ${note}` : ""}`);
  };

  try {
    await beat("reset to the monolith", async () => {
      await mcp.json("setAutopilot", { mode: "policy" });
      const r = await mcp.json("resetDemo", {}, 120000);
      check(r.ok || /no change/i.test(r.message), `resetDemo: ${r.message}`);
      await until(async () => !(await snap()).inFlight, { timeoutMs: 60000, what: "reset to finish" });
    });

    await beat("1 monolith: one worker PID hosts every module", async () => {
      const s = await snap();
      const workers = s.processes.filter((p) => p.kind === "worker" && p.state !== "dead");
      check(workers.length === 1, `expected 1 worker process, saw ${workers.length}`);
      check(!s.processes.some((p) => p.kind === "replica" && p.state !== "dead"), "a replica is still running");
      const extracted = Object.entries(s.modules).filter(([, m]) => m.mode !== "embedded").map(([n]) => n);
      check(extracted.length === 0, `not embedded: ${extracted.join(", ")}`);
      return `worker pid ${workers[0].pid} hosts ${Object.keys(s.modules).join(", ")}`;
    });

    let splitAt = 0;
    await beat("2 flash sale: fraud splits within 60 s and p99 returns to ≤ 150 ms", async () => {
      check((await mcp.json("runScenario", { name: "flash-sale" })).ok, "runScenario flash-sale failed");
      const t0 = Date.now();
      await until(async () => (await snap()).modules.fraud.mode === "extracted", { timeoutMs: 60000, what: "fraud to split" });
      splitAt = Date.now();
      const s = await until(async () => { const x = await snap(); return !x.inFlight && x.e2e.p99 != null && x.e2e.p99 <= 150 && x; }, { timeoutMs: 60000, what: "p99 ≤ 150 ms after the split" });
      return `split after ${((splitAt - t0) / 1000).toFixed(1)} s; p99 ${s.e2e.p99.toFixed(0)} ms with ${s.modules.fraud.replicas} replica(s)`;
    });

    await beat("3 chaos: a killed replica is healed", async () => {
      await until(async () => !(await snap()).inFlight, { timeoutMs: 60000, what: "migrations to settle" });
      const before = (await snap()).processes.find((p) => p.kind === "replica" && p.module === "fraud" && p.state === "ready");
      check(before, "no ready fraud replica to kill");
      const f = await mcp.json("injectFault", { module: "fraud", kind: "kill-replica" });
      check(f.ok, `injectFault: ${f.message}`);
      const after = await until(async () => (await snap()).processes.find((p) => p.kind === "replica" && p.module === "fraud" && p.state === "ready" && p.port === before.port && p.pid !== before.pid),
        { timeoutMs: 10000, everyMs: 250, what: `a fresh fraud replica on :${before.port}` }).catch(async (e) => {
        const s = await snap();
        const reps = s.processes.filter((p) => p.kind === "replica").map((p) => `${p.module}#${p.index} :${p.port} pid ${p.pid} ${p.state}`).join("; ");
        throw new BeatFailed(`${e.message} (killed pid ${before.pid}: ${f.message}; replicas now: ${reps || "none"}; in flight: ${s.inFlight}; last decision: ${s.decisions[0]?.kind} ${s.decisions[0]?.module})`);
      });
      return `pid ${before.pid} → ${after.pid} on :${after.port}`;
    });

    await beat("4 pricing split from outside, advice appears, acceptAdvice merges it back", async () => {
      check((await mcp.json("runScenario", { name: "steady" })).ok, "runScenario steady failed");
      await until(async () => !(await snap()).inFlight, { timeoutMs: 60000, what: "migrations to settle" });
      const r = await mcp.json("splitModule", { module: "pricing", replicas: 1, reason: "rehearsal: microservices zeal" }, 120000);
      check(r.ok, `splitModule pricing: ${r.message}`);
      check((await snap()).pins.includes("pricing"), "pricing was not pinned by the outside split");
      const advice = await until(async () => (await snap()).advice.find((a) => a.module === "pricing" && a.kind === "merge"), { timeoutMs: 90000, what: "merge advice for pricing" });
      const acc = await mcp.json("acceptAdvice", { adviceId: advice.id }, 120000);
      check(acc.ok, `acceptAdvice: ${acc.message}`);
      const s = await snap();
      check(s.modules.pricing.mode === "embedded" && !s.pins.includes("pricing"), "pricing is not back in-process and unpinned");
      return String(advice.rationale || "").slice(0, 110);
    });

    await beat(`5 night${LLM ? " (LLM drives)" : ""}: fraud folds back into the worker`, async () => {
      if (LLM) {
        const m = await mcp.json("setAutopilot", { mode: "llm" });
        check(m.ok, `setAutopilot llm: ${m.message}`);
        check((await snap()).architect.enabled, "--llm needs a provider key in .env (the architect is disabled)");
      }
      check((await mcp.json("runScenario", { name: "night" })).ok, "runScenario night failed");
      const live = (x) => x.processes.filter((p) => p.state !== "dead").length;
      const s = await until(async () => { const x = await snap(); return x.modules.fraud.mode === "embedded" && !x.inFlight && live(x) === 1 && x; }, { timeoutMs: 120000, what: "fraud to consolidate into one process" });
      // Rule 5 (idle) normally; on a fast machine rule 4 (the hop outweighs the work) can come first. Both fold it back.
      const d = s.decisions.find((x) => x.module === "fraud" && x.at >= splitAt && (x.kind === "consolidate" || x.kind === "merge"));
      check(d, "no decision folded fraud back");
      if (LLM) check(d.actor === "llm", `expected the LLM to decide, but ${d.actor} did`);
      return `${d.actor}: ${String(d.reason || "").slice(0, 110)}`;
    });

    await beat("6 every migration dropped 0 orders", async () => {
      const s = await snap();
      check(s.migrations.length >= 3, `expected at least 3 migrations, saw ${s.migrations.length}`);
      const bad = s.migrations.filter((m) => m.dropped !== 0);
      check(!bad.length, `dropped orders: ${bad.map((m) => `${m.id} (${m.reason}) ${m.dropped}`).join("; ")}`);
      return `${s.migrations.length} migrations`;
    });

    console.log(`\nrehearsal passed: ${beats.length} beats${demo ? `; demo ready in ${demo.readyS} s` : ""}`);
  } finally {
    if (demo) await stopDemo(demo.child);
  }
}

main().then(() => process.exit(0), (e) => {
  console.log(`\nFAILED: ${e instanceof BeatFailed ? e.message : e.stack || e}`);
  process.exit(1);
});
