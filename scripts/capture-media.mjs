// Captures the README media from a live demo: a still per beat, a GIF of the split and the full run as MP4.
// Usage: npm run demo   (in another terminal), then: npm run media
// Needs ffmpeg on PATH for the GIF and MP4; the stills need only Playwright.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { ROOT } from "./lib/gg.mjs";
import { mcpClient } from "./lib/mcp.mjs";

const OUT = path.join(ROOT, "docs", "media");
const TMP = path.join(ROOT, "run", "media");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cached = path.join(process.env.LOCALAPPDATA || "", "ms-playwright", "chromium_headless_shell-1255", "chrome-headless-shell-win64", "chrome-headless-shell.exe");
const executablePath = process.env.PW_CHROMIUM || (existsSync(cached) ? cached : undefined);

async function until(fn, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

const mcp = await mcpClient("http://127.0.0.1:7000/mcp").catch(() => {
  console.error("No demo on :7000. Start one with npm run demo, then run this again.");
  process.exit(1);
});
const snap = () => mcp.json("getSnapshot");
const settled = async () => until(async () => !(await snap()).inFlight, 90000, "migrations to settle");

mkdirSync(OUT, { recursive: true });
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
await mcp.json("setAutopilot", { mode: "policy" });
await mcp.json("resetDemo", {}, 120000);
await settled();

const browser = await chromium.launch({ executablePath });
const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: TMP, size: { width: 1280, height: 720 } } });
const page = await context.newPage();
const t0 = Date.now();
const at = () => (Date.now() - t0) / 1000;
const marks = {};
const still = async (name) => { await page.screenshot({ path: path.join(OUT, `${name}.png`) }); console.log(`  ${name}.png at ${at().toFixed(1)} s`); };

try {
  await page.goto("http://localhost:5173/");
  await page.getByTestId("topology").waitFor();
  await sleep(6000);
  await still("monolith");

  marks.flashStart = at();
  await mcp.json("runScenario", { name: "flash-sale" });
  await until(async () => (await snap()).modules.fraud.mode === "extracted", 90000, "fraud to split");
  await until(async () => { const s = await snap(); return !s.inFlight && s.e2e.p99 <= 150; }, 90000, "p99 back under the SLO");
  await sleep(2500);
  marks.flashEnd = at();
  await still("split");

  const before = (await snap()).processes.find((p) => p.kind === "replica" && p.module === "fraud" && p.state === "ready");
  await mcp.json("injectFault", { module: "fraud", kind: "kill-replica" });
  await until(async () => (await snap()).processes.some((p) => p.kind === "replica" && p.port === before.port && p.pid !== before.pid && p.state === "ready"), 15000, "the heal");
  await sleep(1200);
  await still("heal");

  await mcp.json("runScenario", { name: "steady" });
  await settled();
  await mcp.json("splitModule", { module: "pricing", replicas: 1, reason: "a person asked: pricing should be its own service" }, 120000);
  await sleep(3000);
  await still("pricing-split");
  const advice = await until(async () => (await snap()).advice.find((a) => a.module === "pricing" && a.kind === "merge"), 120000, "merge advice");
  await sleep(1500);
  await still("advice");
  await mcp.json("acceptAdvice", { adviceId: advice.id }, 120000);
  await sleep(500);
  await still("fusion");

  await mcp.json("runScenario", { name: "night" });
  await until(async () => { const s = await snap(); return s.modules.fraud.mode === "embedded" && !s.inFlight && s.processes.filter((p) => p.state !== "dead").length === 1; }, 150000, "night consolidation");
  await sleep(3000);
  await still("night");
} finally {
  await context.close();
  await browser.close();
}

const webm = readdirSync(TMP).find((f) => f.endsWith(".webm"));
const ffmpeg = (args) => spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args], { stdio: "inherit" }).status === 0;
if (!webm) {
  console.log("no video was recorded");
} else if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
  renameSync(path.join(TMP, webm), path.join(TMP, "run.webm"));
  console.log(`ffmpeg not found: the raw video is in ${path.join(TMP, "run.webm")}`);
} else {
  const src = path.join(TMP, webm);
  // The split, from the flash sale to recovery, at 2× speed.
  const ss = Math.max(0, marks.flashStart - 1), dur = marks.flashEnd - ss;
  const gif = path.join(OUT, "mitosis.gif");
  const filter = "setpts=0.5*PTS,fps=12,scale=900:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4";
  if (ffmpeg(["-ss", String(ss), "-t", String(dur), "-i", src, "-vf", filter, gif])) console.log(`  mitosis.gif (${(statSync(gif).size / 1e6).toFixed(1)} MB)`);
  // The whole run, linked from the README and kept as the backup video.
  const mp4 = path.join(OUT, "mitosis-run.mp4");
  if (ffmpeg(["-i", src, "-c:v", "libx264", "-preset", "slow", "-crf", "28", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4])) console.log(`  backup video: ${mp4} (${(statSync(mp4).size / 1e6).toFixed(1)} MB)`);
  rmSync(src, { force: true });
}
console.log("done");
process.exit(0);
