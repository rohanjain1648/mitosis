// Boots the gg-hosted control plane (unless one already answers on :7000) and stops it after the run.
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

export default async function globalSetup() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const already = await fetch("http://127.0.0.1:7000/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "e2e", version: "1" } } }) }).then((r) => r.ok).catch(() => false);
  if (already) return async () => {};
  const { startControlPlane } = await import(pathToFileURL(path.join(root, "scripts", "start-cp.mjs")).href);
  const cp = await startControlPlane();
  return async () => { await cp.stop(); };
}
