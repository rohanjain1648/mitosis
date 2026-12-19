// R4: can one process hold two copies of the same Graft, each pointed at a different replica?
// Usage: node spike/check-copies.mjs <variant>
//   plain   - aliases fraud-a/fraud-b, only GraftConfig.host differs
//   rename  - same, but each copy gets its own GraftConfig.graftName before first use
//   mixed   - copy A in-memory, copy B remote (uses the rename trick)
// Each variant runs in its own process (config is read once per process).
import { createRequire } from "node:module";
import path from "node:path";
import { startGateway, REPO } from "./lib/gg.mjs";

const variant = process.argv[2] || "plain";
process.env.HYPERTUBE_KEY ??= "f7GZ-De6k-Mx4p-t7FN-q5DC";
process.env.HYPERTUBE_PYTHON_RUNTIME_PATH ??= `${process.env.LOCALAPPDATA}\\Programs\\Python\\Python312\\python312.dll`;
const PY = process.env.HYPERTUBE_PYTHON_RUNTIME_PATH;
const fraudDir = path.join(REPO, "spike", "receivers", "fraud_py");
const requireCaller = createRequire(path.join(REPO, "spike", "caller", "package.json"));
const fast = ["--GMA=0", "--GSMU=0"];

const gws = [];
let ok = true;
const result = { variant };
try {
  const a = requireCaller("fraud-a");
  const b = requireCaller("fraud-b");
  result.distinctModuleObjects = a.GraftConfig !== b.GraftConfig;

  gws.push(await startGateway({ modulePath: fraudDir, port: 7901, httpPort: 7902, env: { HYPERTUBE_PYTHON_RUNTIME_PATH: PY }, extraArgs: fast }));
  if (variant !== "mixed") gws.push(await startGateway({ modulePath: fraudDir, port: 7911, httpPort: 7912, env: { HYPERTUBE_PYTHON_RUNTIME_PATH: PY }, extraArgs: fast }));

  if (variant === "rename" || variant === "mixed") {
    a.GraftConfig.graftName = "fraud-a";
    b.GraftConfig.graftName = "fraud-b";
  }
  if (variant === "mixed") {
    a.GraftConfig.setConfig(`name=${a.GraftConfig.graftName};host=inMemory;runtime=python;modules=${fraudDir};stateless=true`);
    b.GraftConfig.host = "ws://127.0.0.1:7901/ws";
  } else {
    a.GraftConfig.host = "ws://127.0.0.1:7901/ws";
    b.GraftConfig.host = "ws://127.0.0.1:7911/ws";
  }
  a.GraftConfig.stateless = true;
  b.GraftConfig.stateless = true;

  const pidsA = new Set();
  const pidsB = new Set();
  for (let i = 0; i < 20; i++) {
    pidsA.add(String(await a.FraudScorer.whoami()));
    pidsB.add(String(await b.FraudScorer.whoami()));
  }
  result.pidsA = [...pidsA];
  result.pidsB = [...pidsB];
  result.gwPids = gws.map((g) => g.pid);
  result.callerPid = process.pid;
  const eachStable = pidsA.size === 1 && pidsB.size === 1;
  const differ = [...pidsA][0] !== [...pidsB][0];
  const expectA = variant === "mixed" ? String(process.pid) : null;
  result.pass = eachStable && differ && (expectA === null || [...pidsA][0] === expectA);
  ok = result.pass;
} catch (e) {
  result.error = String(e?.message || e).slice(0, 500);
  ok = false;
} finally {
  await Promise.all(gws.map((g) => g.stop()));
}
console.log("RESULT " + JSON.stringify(result));
process.exit(ok ? 0 : 1);
