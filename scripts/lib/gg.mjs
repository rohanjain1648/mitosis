// Shared helpers for scripts: locate gg, start it, talk raw MCP. (Grown from spike/lib/gg.mjs.)
import { spawn } from "node:child_process";
import net from "node:net";
import { existsSync, mkdirSync, createWriteStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const GG = path.join(ROOT, "tools", "gg", "bin", "gg.exe");
export const LOGS = path.join(ROOT, "run", "logs");
import { homedir } from "node:os";
/** Where the python.org installer puts python312.dll for the current user. */
export const DEFAULT_PYTHON_DLL = path.win32.join(process.env.LOCALAPPDATA || path.win32.join(homedir(), "AppData", "Local"), "Programs", "Python", "Python312", "python312.dll");

/** Environment a gg (or a worker) needs for the given runtime. */
export function runtimeEnv(runtime) {
  const env = {};
  if (runtime === "python") env.HYPERTUBE_PYTHON_RUNTIME_PATH = process.env.HYPERTUBE_PYTHON_RUNTIME_PATH || DEFAULT_PYTHON_DLL;
  return env;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function statusOk(port) {
  try {
    return (await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(1000) })).status === 200;
  } catch {
    return false;
  }
}

/** Kill a process tree (gg starts runtime children). */
export function killTree(pid) {
  return new Promise((resolve) => {
    if (process.platform === "win32") spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }).on("exit", () => resolve());
    else {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
      resolve();
    }
  });
}

/** True if something answers on the port or it cannot be bound (an orphan gg, another app). */
export async function portInUse(port) {
  const answers = await new Promise((resolve) => {
    const sock = net.connect({ port, host: "127.0.0.1" });
    sock.setTimeout(500);
    sock.once("connect", () => { sock.destroy(); resolve(true); });
    sock.once("timeout", () => { sock.destroy(); resolve(false); });
    sock.once("error", () => resolve(false));
  });
  if (answers) return true;
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(true));
    srv.once("listening", () => srv.close(() => resolve(false)));
    srv.listen(port);
  });
}

/** Start gg hosting one module (absolute path). Resolves once GET /status answers 200. */
export async function startGateway({ modulePath, port, httpPort, env = {}, extraArgs = [], timeoutMs = 30000, logName }) {
  // Otherwise /status could answer from whatever already holds the port, and we'd "start" against it.
  for (const p of [port, httpPort]) {
    if (await portInUse(p)) throw new Error(`port ${p} is in use (an earlier Mitosis or gg still running?): stop it, then try again`);
  }
  if (!existsSync(GG)) throw new Error(`gg not found at ${path.relative(ROOT, GG)} (run: node scripts/setup-gg.mjs)`);
  mkdirSync(LOGS, { recursive: true });
  const args = ["--modules", modulePath, "--verbosity", "info", "--port", String(port), "--httpPort", String(httpPort), ...extraArgs];
  const log = createWriteStream(path.join(LOGS, `${logName ?? `gg-${port}`}.log`));
  const child = spawn(GG, args, { cwd: ROOT, env: { ...process.env, ...env }, windowsHide: true });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  let exited = null;
  child.on("exit", (code) => (exited = code));
  const stop = async () => {
    if (exited === null) await killTree(child.pid);
  };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited !== null) throw new Error(`gg exited with code ${exited} (see run/logs/${logName ?? `gg-${port}`}.log)`);
    if (await statusOk(port)) return { child, pid: child.pid, stop, args };
    await sleep(250);
  }
  await stop();
  throw new Error(`gg did not answer /status on ${port} within ${timeoutMs} ms`);
}

export async function getText(port, route, timeoutMs = 20000) {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`GET ${route} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
  return text;
}
