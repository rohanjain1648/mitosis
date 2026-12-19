// R1 (remote): a Node caller reaches the Python and Java receivers over ws:// through vendored Grafts.
// Writes spike/out/remote-results.json (50 fixed inputs per module) for the in-memory parity check.
// Usage: node spike/check-remote.mjs [--fast]   (--fast starts the gateways with --GMA=0 --GSMU=0)
import { createRequire } from "node:module";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { startGateway, OUT, REPO } from "./lib/gg.mjs";
import { fraudInputs, pricingInputs, stats } from "./lib/inputs.mjs";

const fast = process.argv.includes("--fast");
const PY_DLL = `${process.env.LOCALAPPDATA}\\Programs\\Python\\Python312\\python312.dll`;
const extraArgs = fast ? ["--GMA=0", "--GSMU=0"] : [];
const requireCaller = createRequire(path.join(REPO, "spike", "caller", "package.json"));

let fraudGw, pricingGw;
let ok = true;
try {
  const fraud = requireCaller("@graft/pypi-spike-fraud");
  const pricing = requireCaller("@graft/maven-spike-pricing");

  [fraudGw, pricingGw] = await Promise.all([
    startGateway({ modulePath: path.join(REPO, "spike/receivers/fraud_py"), port: 7901, httpPort: 7902, env: { HYPERTUBE_PYTHON_RUNTIME_PATH: PY_DLL }, extraArgs, timeoutMs: 180000 }),
    startGateway({ modulePath: path.join(REPO, "spike/receivers/pricing_java/dist/spike-pricing-1.0.0.jar"), port: 7903, httpPort: 7904, extraArgs, timeoutMs: 180000 }),
  ]);

  // Smallest config first: host + stateless on the generated GraftConfig.
  fraud.GraftConfig.host = "ws://127.0.0.1:7901/ws";
  fraud.GraftConfig.stateless = true;
  pricing.GraftConfig.host = "ws://127.0.0.1:7903/ws";
  pricing.GraftConfig.stateless = true;

  const t0 = performance.now();
  const firstScore = await fraud.FraudScorer.score(250.5, 3, "IN", 12, 4);
  const coldFraud = performance.now() - t0;
  const t1 = performance.now();
  const firstQuote = await pricing.PricingEngine.quote("SKU-0042", 2, "gold");
  const coldPricing = performance.now() - t1;
  console.log(`first calls: score=${firstScore} (${coldFraud.toFixed(1)} ms), quote=${firstQuote} (${coldPricing.toFixed(1)} ms)`);

  const timings = { fraud: [], pricing: [] };
  for (let i = 0; i < 200; i++) {
    let s = performance.now();
    const v = await fraud.FraudScorer.score(250.5, 3, "IN", 12, 4);
    timings.fraud.push(performance.now() - s);
    if (!Number.isFinite(v)) throw new Error(`score returned ${v}`);
    s = performance.now();
    const q = await pricing.PricingEngine.quote("SKU-0042", 2, "gold");
    timings.pricing.push(performance.now() - s);
    if (!Number.isFinite(q)) throw new Error(`quote returned ${q}`);
  }

  const [fraudPid, pricingPid] = [await fraud.FraudScorer.whoami(), await pricing.PricingEngine.whoami()];
  console.log(`caller pid ${process.pid}; fraud whoami ${fraudPid}; pricing whoami ${pricingPid}`);
  if (String(fraudPid) === String(process.pid) || String(pricingPid) === String(process.pid)) throw new Error("remote call ran in the caller process");

  // Concurrency: 64 calls in flight at once on one connection.
  const sc = performance.now();
  const burst = await Promise.all(Array.from({ length: 64 }, (_, i) => fraud.FraudScorer.score(100 + i, 1, "US", 30, 1)));
  const burstMs = performance.now() - sc;
  if (!burst.every(Number.isFinite)) throw new Error("burst returned non-numbers");

  const results = { fraud: [], pricing: [] };
  for (const args of fraudInputs) results.fraud.push(await fraud.FraudScorer.score(...args));
  for (const args of pricingInputs) results.pricing.push(await pricing.PricingEngine.quote(...args));

  const summary = {
    mode: fast ? "fast replicas (--GMA=0 --GSMU=0)" : "default gateways",
    config: 'GraftConfig.host = "ws://127.0.0.1:<port>/ws"; GraftConfig.stateless = true',
    cold: { fraudMs: coldFraud, pricingMs: coldPricing },
    fraud: stats(timings.fraud),
    pricing: stats(timings.pricing),
    burst64FraudMs: burstMs,
    pids: { caller: process.pid, fraud: fraudPid, pricing: pricingPid },
  };
  console.log(JSON.stringify(summary, null, 2));
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, fast ? "remote-results-fast.json" : "remote-results.json"), JSON.stringify({ summary, results }, null, 2));
} catch (e) {
  console.error("FAIL:", e?.stack || e);
  ok = false;
} finally {
  await Promise.all([fraudGw?.stop(), pricingGw?.stop()]);
}
process.exit(ok ? 0 : 1);
