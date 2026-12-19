// R3/R7: is a Node module hosted by gg a live control plane (event loop, child_process), and what is its MCP surface?
// Usage: node spike/check-cp.mjs [--runApp] [--mcpBaseClass]
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { startGateway, mcpConnect, mcpRequest, OUT, REPO } from "./lib/gg.mjs";

const runApp = process.argv.includes("--runApp");
const baseClass = process.argv.includes("--mcpBaseClass");
const extraArgs = [...(runApp ? ["--runApp=1"] : []), ...(baseClass ? ["--mcpBaseClass", "SpikeCP"] : [])];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { runApp, baseClass, extraArgs };
let gw;
let ok = true;

const text = (r) => r?.structuredContent?.value ?? r?.content?.[0]?.text;

try {
  gw = await startGateway({ modulePath: path.join(REPO, "spike", "cp", "package.json"), port: 7920, httpPort: 7921, extraArgs, env: { SPIKE_NODE: process.execPath }, timeoutMs: 180000 });
  const url = "http://127.0.0.1:7920/mcp";
  const c = await mcpConnect(url);
  const list = await mcpRequest(url, "tools/list", {}, c.session);
  out.tools = (list.result?.tools ?? []).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
  console.log("tools:", out.tools.map((t) => t.name).join(", "));
  const call = async (name, args = {}) => {
    const t0 = performance.now();
    const r = await mcpRequest(url, "tools/call", { name, arguments: args }, c.session);
    return { value: text(r.result), ms: +(performance.now() - t0).toFixed(1), isError: r.result?.isError ?? false, raw: r.result };
  };
  const nameOf = (bare) => out.tools.find((t) => t.name === bare || t.name.endsWith("." + bare))?.name ?? bare;

  out.ping = await call(nameOf("ping"));
  const t1 = await call(nameOf("ticks"));
  await sleep(1000);
  const t2 = await call(nameOf("ticks"));
  out.ticks = [t1.value, t2.value];
  out.liveLoop = Number(t2.value) - Number(t1.value) >= 5;
  try {
    out.childEcho = await call(nameOf("childEcho"), { text: "hi" });
  } catch (e) {
    out.childEcho = { error: String(e).slice(0, 400) };
  }
  out.childWorks = out.childEcho?.value === "hi";
  out.execPath = (await call(nameOf("execPath"))).value;

  const npm = await fetch("http://127.0.0.1:7920/npm");
  out.npm = (await npm.text()).trim();

  console.log(JSON.stringify({ ...out, tools: undefined }, null, 2));
  ok = out.liveLoop && out.childWorks;
} catch (e) {
  console.error("FAIL:", e?.stack || e);
  out.error = String(e);
  ok = false;
} finally {
  await gw?.stop();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, `cp${runApp ? "-runapp" : ""}${baseClass ? "-base" : ""}.json`), JSON.stringify(out, null, 2));
}
process.exit(ok ? 0 : 1);
