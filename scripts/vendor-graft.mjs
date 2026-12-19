// Vendors a generated Graft package as a local tarball, so installs don't depend on the
// registry GUID (which changes on every gg start).
// CLI: node scripts/vendor-graft.mjs "<npm install command>" <outDir>
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** "npm install --registry <url> <@scope/pkg>@<version>" -> { registry, pkg, version } */
export function parseInstallCommand(cmd) {
  const m = /^\s*npm\s+install\s+--registry\s+(\S+)\s+((?:@[^\s/@]+\/)?[^\s@]+)@(\S+)\s*$/.exec(cmd);
  if (!m) throw new Error(`not an npm install command: ${cmd}`);
  return { registry: m[1], pkg: m[2], version: m[3] };
}

/** Runs npm pack against the Graft registry; returns the absolute tarball path. */
export async function vendorGraft(installCommand, outDir) {
  const { registry, pkg, version } = parseInstallCommand(installCommand);
  mkdirSync(outDir, { recursive: true });
  // npm is npm.cmd on Windows, which needs a shell; the shell joins args unquoted, so quote them
  // (the repo path contains a space).
  const win = process.platform === "win32";
  const args = ["pack", `${pkg}@${version}`, "--registry", registry, "--pack-destination", outDir, "--json"];
  const r = spawnSync("npm", win ? args.map((a) => `"${a}"`) : args, { encoding: "utf8", shell: win });
  if (r.status !== 0) throw new Error(`npm pack failed (${r.status}): ${(r.stderr || r.stdout || "").slice(0, 2000)}`);
  const info = JSON.parse(r.stdout.slice(r.stdout.indexOf("[")));
  return path.resolve(outDir, info[0].filename);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, outDir] = process.argv.slice(2);
  if (!cmd || !outDir) {
    console.error('usage: node scripts/vendor-graft.mjs "<npm install command>" <outDir>');
    process.exit(2);
  }
  console.log(await vendorGraft(cmd, outDir));
}
