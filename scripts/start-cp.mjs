// Starts the control plane hosted by gg (spike R3) and waits until the facade reports a booted system.
// Usage: node scripts/start-cp.mjs        (runs until Ctrl+C)
// Import: startControlPlane() -> { url, mcp, stop }
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { ROOT, DEFAULT_PYTHON_DLL, startGateway } from "./lib/gg.mjs";
import { mcpClient } from "./lib/mcp.mjs";

export const CP_PORT = 7000;
export const CP_HTTP_PORT = 7001;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pidfile = createRequire(import.meta.url)(path.join(ROOT, "apps", "control-plane", "src", "pidfile.js"));

export async function startControlPlane({ bootTimeoutMs = 120000, env = {} } = {}) {
  const gw = await startGateway({
    modulePath: path.join(ROOT, "apps", "control-plane", "package.json"),
    port: CP_PORT,
    httpPort: CP_HTTP_PORT,
    extraArgs: ["--GSMU=0", "--corsAllowedOrigins", "http://localhost:5173"],
    env: {
      MITOSIS_NODE: process.execPath,
      HYPERTUBE_KEY: process.env.HYPERTUBE_KEY || "f7GZ-De6k-Mx4p-t7FN-q5DC",
      HYPERTUBE_PYTHON_RUNTIME_PATH: process.env.HYPERTUBE_PYTHON_RUNTIME_PATH || DEFAULT_PYTHON_DLL,
      JAVA_HOME: process.env.JAVA_HOME || "C:\\Program Files\\Java\\jdk-22",
      ...env,
    },
    timeoutMs: 180000,
    logName: "gg-control-plane",
  });
  // Recorded so the next start's cleanupStale can remove it if this run is interrupted.
  pidfile.recordPid("control-plane", gw.pid);
  const stop = async () => { await gw.stop(); pidfile.forgetPid(gw.pid); };
  const url = `http://127.0.0.1:${CP_PORT}/mcp`;
  try {
    const mcp = await mcpClient(url);
    const deadline = Date.now() + bootTimeoutMs;
    for (;;) {
      const snap = JSON.parse(await mcp.call("getSnapshot"));
      if (snap.v === 1) return { url, mcp, stop, pid: gw.pid };
      if (Date.now() > deadline) throw new Error(`control plane did not boot in ${bootTimeoutMs} ms: ${snap.message} (see run/logs/control-plane.log)`);
      await sleep(500);
    }
  } catch (e) {
    await stop();
    throw e;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const t0 = Date.now();
  const cp = await startControlPlane();
  console.log(`control plane ready in ${((Date.now() - t0) / 1000).toFixed(1)} s: MCP ${cp.url}`);
  const stop = async () => { await cp.stop(); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
