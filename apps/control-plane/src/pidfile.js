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

// pid → { name, startedAt (ms) } for the pids still running, in one call.
function processInfo(pids) {
  const info = new Map();
  if (!pids.length) return info;
  try {
    if (process.platform === "win32") {
      const ps = `Get-Process -Id ${pids.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.ProcessName) $([DateTimeOffset]::new($_.StartTime).ToUnixTimeMilliseconds())" }`;
      const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", windowsHide: true });
      for (const line of out.split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+) (\S+) (\d+)$/);
        if (m) info.set(Number(m[1]), { name: m[2].toLowerCase(), startedAt: Number(m[3]) });
      }
    } else {
      const out = execFileSync("ps", ["-o", "pid=,etimes=,comm=", "-p", pids.join(",")], { encoding: "utf8" });
      const now = Date.now();
      for (const line of out.split("\n")) {
        const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
        if (m) info.set(Number(m[1]), { name: path.basename(m[3]).toLowerCase(), startedAt: now - Number(m[2]) * 1000 });
      }
    }
  } catch {}
  return info;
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

// Kills recorded PIDs that are still the gg or node processes we started, then clears the file. A pid
// whose process started after it was recorded is a reused pid (someone else's node.exe): left alone.
// Returns how many it killed.
async function cleanupStale(file = DEFAULT_FILE) {
  const entries = read(file).filter((e) => Number.isInteger(e.pid) && e.pid !== process.pid);
  const info = processInfo(entries.map((e) => e.pid));
  let killed = 0;
  for (const { pid, at } of entries) {
    const p = info.get(pid);
    if (!p || !KILLABLE.has(p.name)) continue;
    if (Number.isFinite(at) && p.startedAt > at + 1000) continue;
    await killTree(pid);
    killed++;
  }
  if (fs.existsSync(file)) write(file, []);
  return killed;
}

module.exports = { recordPid, forgetPid, cleanupStale, killTree, DEFAULT_FILE, ROOT };
