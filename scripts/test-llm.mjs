// Live check of the LLM architect against the configured provider (Groq or OpenAI), on a canned system state.
// No key in .env → prints "SKIPPED: no key" and exits 0. Never prints the key.
// Usage: npm run test:llm
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { loadEnv, redact } = require(path.join(ROOT, "apps/control-plane/src/env.js"));
const { resolveProvider } = require(path.join(ROOT, "apps/control-plane/src/architect/provider.js"));
const { Budget } = require(path.join(ROOT, "apps/control-plane/src/architect/budget.js"));
const { Architect } = require(path.join(ROOT, "apps/control-plane/src/architect/loop.js"));
const { AUTOPILOT_TOOLS, ASK_TOOLS, localTools } = require(path.join(ROOT, "apps/control-plane/src/architect/tools.js"));

loadEnv(ROOT);
const p = resolveProvider(process.env);
if (!p) {
  console.log("SKIPPED: no key (put GROQ_API_KEY or OPENAI_API_KEY in .env)");
  process.exit(0);
}

const DESCRIPTION = `# Mitosis (canned state for test-llm)
SLO: p99 ≤ 150 ms. Now: p99 2100 ms, 230/s served of 400/s offered (flash sale). 1 worker, CPU 20%.
| module | lang | placement | demand/s | service ms | busy share |
|---|---|---|---|---|---|
| fraud | python | embedded | 392 | 2.70 | 106% |
| pricing | java | embedded | 1600 | 0.36 | 57% |
| recommend | python | embedded | 200 | 1.10 | 22% |
No pins. No cooldowns. No migration in flight.`;

const calls = [];
const records = [];
const ok = (kind) => async (...a) => { calls.push([kind, ...a]); return { ok: true, message: `${kind} applied (test-llm: not really)` }; };
const commands = {
  pins: new Set(), lastMigratedAt: {},
  split: ok("split"), merge: ok("merge"), scale: ok("scale"), scaleWorkers: ok("scaleWorkers"), pin: ok("pin"), unpin: ok("unpin"), acceptAdvice: ok("acceptAdvice"),
  log: { add: (r) => { records.push(r); return `d${records.length}`; }, list: () => [] },
};
const adapterMod = require(path.join(ROOT, `apps/control-plane/src/architect/adapters/${p.api === "responses" ? "responses" : "chat-completions"}.js`));
const adapter = adapterMod.createAdapter({ apiKey: p.apiKey, baseURL: p.baseURL, model: p.model, timeoutMs: 15000 });
const budget = new Budget({ minIntervalMs: 0, maxCalls: 10 });
const arch = new Architect({
  adapter, commands, budget, provider: { provider: p.provider, model: p.model, apiKey: p.apiKey },
  getState: () => ({ description: DESCRIPTION, pins: [], cooldowns: {}, inFlight: false, sloP99Ms: 150 }),
  mcpTools: async () => localTools([...new Set([...AUTOPILOT_TOOLS, ...ASK_TOOLS])]),
  log: (s) => console.log(s),
});

const failures = [];
const show = (e) => console.log(`  [${e.role}] ${e.text.slice(0, 220)}${e.latencyMs ? `  (${e.latencyMs} ms, ${e.tokens?.input ?? "?"}+${e.tokens?.output ?? "?"} tok)` : ""}`);
console.log(`provider ${p.provider}, model ${p.model}, ${p.api} API`);

console.log("episode:");
const t0 = Date.now();
const res = await arch.episode({ kind: "split", module: "fraud", replicas: 2, rationale: "fraud takes 106% of worker time while p99 is over the SLO" });
arch.transcript(20).forEach(show);
console.log(`  outcome ${res.outcome} in ${Date.now() - t0} ms`);
if (res.outcome === "failed") failures.push("episode failed");
if (res.outcome === "acted" && !(calls[0] && ["split", "merge", "scale", "scaleWorkers"].includes(calls[0][0]))) failures.push("acted without a valid placement call");

console.log("ask:");
const before = arch.transcript(200).length;
const id = await arch.ask("Which module is the bottleneck, and what would you change? Answer briefly; do not make changes.");
await arch.idle();
const asked = arch.transcript(200).slice(before).filter((e) => e.askId === id || e.kind === "ask");
asked.forEach(show);
if (!asked.some((e) => e.role === "answer")) failures.push("ask produced no answer");
// A refused call (429, no credits, timeout, error) means the LLM was never tested: not a pass.
const refused = arch.transcript(200).filter((e) => e.role === "error");
if (refused.length) failures.push(`the provider refused ${refused.length} call(s): ${refused[0].text}`);
console.log(`quota: ${JSON.stringify(budget.quota)}`);

if (failures.length) {
  console.log(redact(`FAIL: ${failures.join("; ")}`));
  process.exit(1);
}
console.log("PASS");
