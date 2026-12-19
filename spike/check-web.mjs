// R5: a browser Graft (Vite page) polls the gg-hosted control plane at 10 Hz.
// Usage: node spike/check-web.mjs
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { existsSync } from "node:fs";
import { startGateway, REPO } from "./lib/gg.mjs";

const WEB = path.join(REPO, "spike", "web");
const requireWeb = createRequire(path.join(WEB, "package.json"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let gw, server, browser;
let ok = false;
const out = {};
try {
  const { createServer } = await import(pathToFileURL(requireWeb.resolve("vite")).href);
  const { chromium } = requireWeb("playwright");

  gw = await startGateway({ modulePath: path.join(REPO, "spike", "cp", "package.json"), port: 7920, httpPort: 7921, extraArgs: ["--GSMU=0"], env: { SPIKE_NODE: process.execPath }, timeoutMs: 180000 });
  server = await createServer({ root: WEB, configFile: path.join(WEB, "vite.config.js") });
  await server.listen();
  const url = "http://127.0.0.1:5199/";

  // Reuse an already-cached Chromium when the pinned build is absent (set PW_CHROMIUM to override).
  const cached = path.join(process.env.LOCALAPPDATA || "", "ms-playwright", "chromium_headless_shell-1255", "chrome-headless-shell-win64", "chrome-headless-shell.exe");
  const executablePath = process.env.PW_CHROMIUM || (existsSync(chromium.executablePath()) ? undefined : existsSync(cached) ? cached : undefined);
  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage();
  const consoleLines = [];
  page.on("console", (m) => consoleLines.push(`${m.type()}: ${m.text()}`.slice(0, 300)));
  page.on("pageerror", (e) => consoleLines.push(`pageerror: ${String(e).slice(0, 300)}`));
  await page.goto(url);

  // Wait for the first value, then count changes over 2 s.
  await page.waitForFunction(() => /^\d+$/.test(document.getElementById("ticks").textContent), null, { timeout: 30000 }).catch(() => {});
  const seen = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 2000) {
    seen.push(await page.textContent("#ticks"));
    await sleep(20);
  }
  const values = seen.filter((v) => /^\d+$/.test(v));
  let changes = 0;
  for (let i = 1; i < values.length; i++) if (values[i] !== values[i - 1]) changes++;
  out.status = await page.textContent("#status");
  out.first = values[0];
  out.last = values[values.length - 1];
  out.changesIn2s = changes;
  out.console = consoleLines.filter((l) => !/Adding config|Added configuration|Retriev|GraftConfig/.test(l)).slice(0, 15);
  ok = changes >= 10;
} catch (e) {
  out.error = String(e?.stack || e).slice(0, 2000);
} finally {
  await browser?.close();
  await server?.close();
  await gw?.stop();
}
console.log(JSON.stringify(out, null, 2));
process.exit(ok ? 0 : 1);
