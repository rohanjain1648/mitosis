"use strict";
// Records child PIDs so a crashed control plane's orphans can be cleaned up on the next start.
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const DEFAULT_FILE = path.join(ROOT, "run", "pids.json");
const KILLABLE = new Set(["gg.exe", "node.exe", "gg", "node"]);

function read(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function write(file, entries) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(entries, null, 1));
}

function recordPid(kind, pid, file = DEFAULT_FILE) {
  const entries = read(file).filter((e) => e.pid !== pid);
  entries.push({ kind, pid, at: Date.now() });
  write(file, entries);
}

function forgetPid(pid, file = DEFAULT_FILE) {
  const entries = read(file);
  const kept = entries.filter((e) => e.pid !== pid);
  if (kept.length !== entries.length) write(file, kept);
}

function imageName(pid) {
  try {
    if (process.platform === "win32") {
      const out = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
      const m = out.match(/^"([^"]+)","(\d+)"/m);
      return m && Number(m[2]) === pid ? m[1].toLowerCase() : null;
    }
    return path.basename(execFileSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" }).trim()).toLowerCase() || null;
  } catch {
    return null;
  }
}

function killTree(pid) {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("exit", () => resolve()).on("error", () => resolve());
    } else {
      try { process.kill(pid, "SIGKILL"); } catch {}
      resolve();
    }
  });
}

// Kills recorded PIDs that are still gg or node processes, then clears the file. Returns how many it killed.
async function cleanupStale(file = DEFAULT_FILE) {
  let killed = 0;
  for (const { pid } of read(file)) {
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    const name = imageName(pid);
    if (name && KILLABLE.has(name)) {
      await killTree(pid);
      killed++;
    }
  }
  if (fs.existsSync(file)) write(file, []);
  return killed;
}

module.exports = { recordPid, forgetPid, cleanupStale, killTree, DEFAULT_FILE, ROOT };
