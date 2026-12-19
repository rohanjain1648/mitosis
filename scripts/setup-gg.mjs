// Downloads Graftcode Gateway v1.5.2 (Windows amd64) into tools/gg/ and extracts it.
import { existsSync, mkdirSync, statSync, unlinkSync, createWriteStream } from "node:fs";
import { spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(REPO, "tools", "gg");
const EXE = path.join(DIR, "bin", "gg.exe");
const ZIP = path.join(DIR, "gg_windows_amd64.zip");
const URL = "https://github.com/grft-dev/graftcode-gateway/releases/download/v1.5.2/gg_windows_amd64.zip";
const SIZE = 97689036;

if (existsSync(EXE)) {
  console.log(`gg already present: ${EXE}`);
  process.exit(0);
}
mkdirSync(DIR, { recursive: true });
if (existsSync(ZIP) && statSync(ZIP).size === SIZE) {
  console.log(`reusing downloaded ${ZIP}`);
} else {
  console.log(`downloading ${URL}`);
  const res = await fetch(URL);
  if (!res.ok) {
    console.error(`download failed: HTTP ${res.status}`);
    process.exit(1);
  }
  await pipeline(Readable.fromWeb(res.body), createWriteStream(ZIP));
}
const got = statSync(ZIP).size;
if (got !== SIZE) {
  unlinkSync(ZIP);
  console.error(`size mismatch: expected ${SIZE} bytes, got ${got}`);
  process.exit(1);
}
// Use Windows' bsdtar: GNU tar (Git Bash) treats "D:" in a path as a remote host.
const winTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
const tar = spawnSync(existsSync(winTar) ? winTar : "tar", ["-xf", ZIP, "-C", DIR], { stdio: "inherit" });
if (tar.status !== 0) {
  console.error(`tar -xf failed with ${tar.status}`);
  process.exit(1);
}
unlinkSync(ZIP);
if (!existsSync(EXE)) {
  console.error(`extracted, but ${EXE} is missing; check the archive layout in tools/gg/`);
  process.exit(1);
}
console.log(`gg ready: ${EXE}`);
