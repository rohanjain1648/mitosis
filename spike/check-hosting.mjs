// R1/R6: can gg host a receiver from the spaced repo path, publish a Graft, and expose MCP tools?
// Usage: node spike/check-hosting.mjs <module> <modulePath> <port> <httpPort>
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { startGateway, mcpRequest, mcpConnect, OUT, REPO } from "./lib/gg.mjs";

const [name, modulePathArg, port, httpPort] = process.argv.slice(2);
if (!name || !modulePathArg || !port || !httpPort) {
  console.error("usage: node spike/check-hosting.mjs <module> <modulePath> <port> <httpPort>");
  process.exit(2);
}
const modulePath = path.resolve(REPO, modulePathArg);
const env = {};
if (process.env.HYPERTUBE_PYTHON_RUNTIME_PATH) env.HYPERTUBE_PYTHON_RUNTIME_PATH = process.env.HYPERTUBE_PYTHON_RUNTIME_PATH;

let gw;
let failed = false;
const out = { module: name, modulePath, npm: null, libraries: null, mcp: null };
try {
  gw = await startGateway({ modulePath, port: Number(port), httpPort: Number(httpPort), env });
  console.log(`gg up: pid ${gw.pid} args ${JSON.stringify(gw.args)}`);

  for (const [key, route] of [["npm", "/npm"], ["libraries", "/libraries"]]) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(20000) });
      const text = await res.text();
      out[key] = { status: res.status, contentType: res.headers.get("content-type"), body: text.slice(0, 20000) };
      console.log(`${route}: HTTP ${res.status} ${text.slice(0, 300).replace(/\s+/g, " ")}`);
      if (res.status !== 200) failed = true;
    } catch (e) {
      out[key] = { error: String(e) };
      console.error(`${route} failed: ${e}`);
      failed = true;
    }
  }

  try {
    const url = `http://127.0.0.1:${port}/mcp`;
    const conn = await mcpConnect(url);
    const list = await mcpRequest(url, "tools/list", {}, conn.session);
    out.mcp = { contentType: list.contentType, session: Boolean(conn.session), serverInfo: conn.serverInfo, tools: list.result?.tools ?? null };
    console.log(`MCP (${list.contentType}) tools: ${(list.result?.tools ?? []).map((t) => t.name).join(", ")}`);
    if (!list.result?.tools?.length) failed = true;
  } catch (e) {
    out.mcp = { error: String(e) };
    console.error(`MCP failed: ${e}`);
    failed = true;
  }
} catch (e) {
  console.error(String(e.message || e));
  failed = true;
} finally {
  if (gw) await gw.stop();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, `hosting-${name}.json`), JSON.stringify(out, null, 2));
}
process.exit(failed ? 1 : 0);
