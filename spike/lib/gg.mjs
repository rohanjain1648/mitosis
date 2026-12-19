// Spike helpers: start a Graftcode Gateway (gg) and talk raw MCP JSON-RPC over HTTP.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, createWriteStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const GG = path.join(REPO, "tools", "gg", "bin", "gg.exe");
export const OUT = path.join(REPO, "spike", "out");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function statusOk(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(1000) });
    return res.status === 200;
  } catch {
    return false;
  }
}

/**
 * Start gg hosting one module. Waits for GET /status 200 on the main or http port (30 s).
 * gg output goes to spike/out/gg-<port>.log.
 */
export async function startGateway({ modulePath, port, httpPort, env = {}, extraArgs = [], cwd = REPO, timeoutMs = Number(process.env.SPIKE_GG_TIMEOUT_MS || 30000) }) {
  if (!existsSync(GG)) throw new Error(`gg not found at tools/gg/bin/gg.exe`);
  mkdirSync(OUT, { recursive: true });
  const args = ["--modules", modulePath, "--verbosity", "info", "--port", String(port), "--httpPort", String(httpPort), ...extraArgs];
  const log = createWriteStream(path.join(OUT, `gg-${port}.log`));
  const child = spawn(GG, args, { cwd, env: { ...process.env, ...env }, windowsHide: true });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  let exited = null;
  child.on("exit", (code) => (exited = code));
  const stop = async () => {
    if (exited !== null) return;
    // gg spawns runtime children; kill the whole tree on Windows.
    await new Promise((r) => spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }).on("exit", r));
  };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited !== null) throw new Error(`gg exited with code ${exited} (see spike/out/gg-${port}.log)`);
    if ((await statusOk(port)) || (await statusOk(httpPort))) return { child, pid: child.pid, stop, args };
    await sleep(300);
  }
  await stop();
  throw new Error(`gg did not answer /status within ${timeoutMs} ms (see spike/out/gg-${port}.log)`);
}

/** Read an MCP response body that may be JSON or a text/event-stream. */
async function readMcpBody(res) {
  const contentType = res.headers.get("content-type") || "";
  const text = await res.text();
  if (!text) return { body: null, contentType };
  if (contentType.includes("text/event-stream")) {
    const datas = text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
    const last = datas.filter(Boolean).pop();
    return { body: last ? JSON.parse(last) : null, contentType };
  }
  return { body: JSON.parse(text), contentType };
}

let nextId = 1;
/** Raw JSON-RPC over HTTP. Pass method without params for notifications (id omitted when method starts with "notifications/"). */
export async function mcpRequest(url, method, params, session) {
  const isNote = method.startsWith("notifications/");
  const payload = { jsonrpc: "2.0", method, ...(params ? { params } : {}), ...(isNote ? {} : { id: nextId++ }) };
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (session) headers["mcp-session-id"] = session;
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
  const newSession = res.headers.get("mcp-session-id") || session;
  if (!res.ok && !(isNote && res.status === 202)) {
    throw new Error(`MCP ${method} -> HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const { body, contentType } = await readMcpBody(res);
  if (body && body.error) throw new Error(`MCP ${method} error: ${JSON.stringify(body.error)}`);
  return { result: body ? body.result : null, session: newSession, contentType, status: res.status };
}

/** initialize + notifications/initialized; returns the session id (may be undefined). */
export async function mcpConnect(url) {
  const init = await mcpRequest(url, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mitosis-spike", version: "0.0.1" },
  });
  await mcpRequest(url, "notifications/initialized", undefined, init.session);
  return { session: init.session, serverInfo: init.result, contentType: init.contentType };
}
