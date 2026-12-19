// First-run setup: checks the runtimes, then fetches gg, installs packages and builds the Java module.
// Usage: npm run setup      Prints exactly what is missing and how to get it.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { ROOT, DEFAULT_PYTHON_DLL } from "./lib/gg.mjs";

const problems = [];
const ok = (m) => console.log(`  ok  ${m}`);

const major = Number(process.versions.node.split(".")[0]);
if (major >= 22) ok(`Node ${process.versions.node}`);
else problems.push(`Node ${process.versions.node} is too old: install Node 22 or newer (https://nodejs.org).`);

const pythonDll = process.env.HYPERTUBE_PYTHON_RUNTIME_PATH || DEFAULT_PYTHON_DLL;
if (existsSync(pythonDll)) ok(`Python runtime ${pythonDll}`);
else problems.push(`python312.dll not found at ${pythonDll}: install Python 3.12 (64-bit) or set HYPERTUBE_PYTHON_RUNTIME_PATH to its python312.dll.`);

const javaHome = process.env.JAVA_HOME || "C:\\Program Files\\Java\\jdk-22";
const javac = path.join(javaHome, "bin", process.platform === "win32" ? "javac.exe" : "javac");
if (existsSync(javac)) ok(`JDK ${javaHome}`);
else problems.push(`No JDK at ${javaHome}: install JDK 21+ and set JAVA_HOME to it.`);

if (problems.length) {
  console.error(`\nSetup stopped. Fix these, then run npm run setup again:\n  - ${problems.join("\n  - ")}`);
  process.exit(1);
}

const steps = [
  ["Graftcode Gateway", process.execPath, [path.join(ROOT, "scripts", "setup-gg.mjs")]],
  ["npm install", process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--ignore-scripts"]],
  ["Java pricing module", process.execPath, [path.join(ROOT, "scripts", "build-java.mjs")]],
];
for (const [name, cmd, args] of steps) {
  console.log(`\n▸ ${name}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", env: { ...process.env, JAVA_HOME: javaHome }, shell: cmd.endsWith(".cmd") });
  if (r.status !== 0) {
    console.error(`\nSetup failed at "${name}" (exit ${r.status ?? r.error?.message}). The output above says why.`);
    process.exit(1);
  }
}
console.log(`\nSetup complete. Next: npm run demo${existsSync(path.join(ROOT, ".env")) ? "" : "   (optional: copy .env.example to .env and add a Groq or OpenAI key for the LLM architect)"}`);
