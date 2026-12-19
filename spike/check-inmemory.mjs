// R2/R8: Python and JVM receivers run in-memory inside one Node process, with results equal to remote.
// Usage: node spike/check-inmemory.mjs [--python-only | --jvm-only] [--jvm-modules=jar|dir]
// Needs (set by this script if absent): HYPERTUBE_KEY, HYPERTUBE_PYTHON_RUNTIME_PATH; JAVA_HOME from the user env.
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { REPO, OUT } from "./lib/gg.mjs";
import { fraudInputs, pricingInputs, stats } from "./lib/inputs.mjs";

const pyOnly = process.argv.includes("--python-only");
const jvmOnly = process.argv.includes("--jvm-only");
const jvmModulesMode = (process.argv.find((a) => a.startsWith("--jvm-modules=")) || "--jvm-modules=jar").split("=")[1];

process.env.HYPERTUBE_KEY ??= "f7GZ-De6k-Mx4p-t7FN-q5DC"; // the Graftcode docs' public tutorial key
process.env.HYPERTUBE_PYTHON_RUNTIME_PATH ??= `${process.env.LOCALAPPDATA}\\Programs\\Python\\Python312\\python312.dll`;

const requireCaller = createRequire(path.join(REPO, "spike", "caller", "package.json"));
const remoteFile = path.join(OUT, "remote-results.json");
if (!existsSync(remoteFile)) {
  console.error("FAIL: run node spike/check-remote.mjs first (needs spike/out/remote-results.json)");
  process.exit(1);
}
const remote = JSON.parse(readFileSync(remoteFile, "utf8")).results;

const fraudDir = path.join(REPO, "spike", "receivers", "fraud_py");
const jar = path.join(REPO, "spike", "receivers", "pricing_java", "dist", "spike-pricing-1.0.0.jar");
const jvmModules = jvmModulesMode === "dir" ? path.dirname(jar) : jar;

const rss = () => Math.round(process.memoryUsage().rss / 1048576);
const report = { pid: process.pid, rssStartMb: rss() };
let ok = true;

async function check(label, cls, method, inputs, expected) {
  const t0 = performance.now();
  const first = await cls[method](...inputs[0]);
  const cold = performance.now() - t0;
  const who = await cls.whoami();
  const times = [];
  const got = [];
  for (const args of inputs) {
    const s = performance.now();
    got.push(await cls[method](...args));
    times.push(performance.now() - s);
  }
  for (let i = 0; i < 200; i++) {
    const s = performance.now();
    await cls[method](...inputs[i % inputs.length]);
    times.push(performance.now() - s);
  }
  const mismatches = got.map((v, i) => [i, v, expected[i]]).filter(([, v, e]) => v !== e);
  const samePid = String(who) === String(process.pid);
  report[label] = { first, coldMs: +cold.toFixed(1), whoami: who, samePid, mismatches: mismatches.length, timing: stats(times) };
  if (mismatches.length) console.error(`${label}: ${mismatches.length} mismatches, e.g. ${JSON.stringify(mismatches.slice(0, 3))}`);
  if (!samePid) console.error(`${label}: whoami ${who} != process.pid ${process.pid}`);
  if (mismatches.length || !samePid) ok = false;
}

try {
  if (!jvmOnly) {
    const fraud = requireCaller("@graft/pypi-spike-fraud");
    fraud.GraftConfig.setConfig(`name=${fraud.GraftConfig.graftName};host=inMemory;runtime=python;modules=${fraudDir};stateless=true`);
    await check("python", fraud.FraudScorer, "score", fraudInputs, remote.fraud);
  }
  if (!pyOnly) {
    const pricing = requireCaller("@graft/maven-spike-pricing");
    pricing.GraftConfig.setConfig(`name=${pricing.GraftConfig.graftName};host=inMemory;runtime=jvm;modules=${jvmModules};stateless=true`);
    await check("jvm", pricing.PricingEngine, "quote", pricingInputs, remote.pricing);
    report.jvmModules = jvmModulesMode;
  }
  report.rssEndMb = rss();
  console.log(JSON.stringify(report, null, 2));
} catch (e) {
  console.error("FAIL:", e?.stack || e);
  ok = false;
}
process.exit(ok ? 0 : 1);
