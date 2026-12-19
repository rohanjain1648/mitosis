// Generates and vendors the Flashcart Grafts (and, with --facade, the Mitosis facade Graft).
// For each module: start gg with default flags (analysis + upload), read /npm and /libraries,
// `npm pack` the Graft into vendor/grafts/, write <module>.surface.json, stop gg.
// Then point workload.json and the worker's aliased dependencies at the tarballs and npm install.
// Usage: node scripts/grafts.mjs [--facade]
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { ROOT, startGateway, getText, runtimeEnv } from "./lib/gg.mjs";
import { vendorGraft } from "./vendor-graft.mjs";
import { parseSurface } from "./lib/surface.mjs";

const VENDOR = path.join(ROOT, "vendor", "grafts");
const MANIFEST = path.join(ROOT, "workloads", "flashcart", "workload.json");
const COPIES = 6;
const PORTS = { fraud: 7950, recommend: 7952, pricing: 7954, facade: 7956 };
const rel = (p) => path.relative(ROOT, p).split(path.sep).join("/");

function npmInstall(cwd) {
  const win = process.platform === "win32";
  const r = spawnSync("npm", ["install", "--no-fund", "--no-audit"], { cwd, stdio: "inherit", shell: win });
  if (r.status !== 0) throw new Error(`npm install failed in ${rel(cwd)}`);
}

async function generate({ name, modulePath, runtime, port, env = {} }) {
  console.log(`[grafts] ${name}: starting gg on ${port} (analysis on)`);
  const gw = await startGateway({ modulePath, port, httpPort: port + 1, env: { ...runtimeEnv(runtime), ...env }, timeoutMs: 240000, logName: `grafts-${name}` });
  try {
    const install = (await getText(port, "/npm")).trim();
    const surface = parseSurface(await getText(port, "/libraries"));
    const tgz = await vendorGraft(install, VENDOR);
    const stable = path.join(VENDOR, `${name}.tgz`);
    if (existsSync(stable)) rmSync(stable);
    renameSync(tgz, stable);
    const graft = install.split(/\s+/).pop().replace(/@[^@]+$/, "");
    writeFileSync(path.join(VENDOR, `${name}.surface.json`), JSON.stringify({ module: name, graft, ...surface }, null, 2) + "\n");
    console.log(`[grafts] ${name}: ${graft} -> ${rel(stable)} (${Object.keys(surface.classes).join(", ")})`);
    return { graft, tarball: rel(stable) };
  } finally {
    await gw.stop();
  }
}

/** Point `pkgJson` at `count` aliased copies of a tarball. */
function setAliases(pkgJsonPath, prefix, tarballAbs, count) {
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  pkg.dependencies ??= {};
  const relTgz = path.relative(path.dirname(pkgJsonPath), tarballAbs).split(path.sep).join("/");
  for (let i = 0; i < count; i++) pkg.dependencies[`${prefix}-${i}`] = `file:${relTgz}`;
  pkg.dependencies = Object.fromEntries(Object.entries(pkg.dependencies).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(pkgJsonPath, JSON.stringify(pkg, null, 2) + "\n");
}

async function modules() {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const base = path.dirname(MANIFEST);
  for (const [m, def] of Object.entries(manifest.modules)) {
    const modulePath = path.join(base, def.receiver);
    if (!existsSync(modulePath)) throw new Error(`${m}: receiver missing at ${rel(modulePath)}${def.runtime === "jvm" ? " (run: node scripts/build-java.mjs)" : ""}`);
    const out = await generate({ name: m, modulePath, runtime: def.runtime, port: PORTS[m] });
    def.graft = out.graft;
    def.tarball = out.tarball;
    setAliases(path.join(ROOT, "apps", "worker", "package.json"), `@mitosis-graft/${m}`, path.join(ROOT, out.tarball), COPIES);
  }
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  npmInstall(ROOT);
}

async function facade() {
  const cpPkg = path.join(ROOT, "apps", "control-plane", "package.json");
  const out = await generate({ name: "facade", modulePath: cpPkg, runtime: "nodejs", port: PORTS.facade, env: { MITOSIS_BOOT: "0" } });
  const uiPkg = path.join(ROOT, "apps", "ui", "package.json");
  if (!existsSync(uiPkg)) throw new Error("apps/ui/package.json missing (Task 22 creates it)");
  setAliases(uiPkg, "@mitosis-graft/facade", path.join(ROOT, out.tarball), 1);
  npmInstall(ROOT);
}

mkdirSync(VENDOR, { recursive: true });
try {
  if (process.argv.includes("--facade")) await facade();
  else await modules();
  console.log("[grafts] done");
} catch (e) {
  console.error(`[grafts] FAILED: ${e.message}`);
  process.exit(1);
}
