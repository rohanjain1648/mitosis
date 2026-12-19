"use strict";
// Per-process-tree CPU and memory sampling. Windows: one persistent PowerShell (sampler.ps1).
const { EventEmitter } = require("node:events");
const { spawn, execFile } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

function parseSamplerLine(line) {
  if (!line || line[0] !== "{") return null;
  try {
    const o = JSON.parse(line);
    if (!Number.isInteger(o.pid) || typeof o.cpuSeconds !== "number" || typeof o.workingSet !== "number") return null;
    return { pid: o.pid, cpuSeconds: o.cpuSeconds, workingSet: o.workingSet };
  } catch {
    return null;
  }
}

// `ps -o pid=,time=,rss=`: time is [[dd-]hh:]mm:ss, rss in KiB.
function parsePsLine(line) {
  const m = String(line).trim().match(/^(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s+(\d+)$/);
  if (!m) return null;
  const [, pid, d, h, mi, s, rss] = m;
  return { pid: Number(pid), cpuSeconds: (Number(d || 0) * 24 + Number(h || 0)) * 3600 + Number(mi) * 60 + Number(s), workingSet: Number(rss) * 1024 };
}

function cpuPercent(prev, next, wallMs, cores) {
  if (!(wallMs > 0) || !(cores > 0)) return 0;
  return Math.max(0, ((next.cpuSeconds - prev.cpuSeconds) / (wallMs / 1000) / cores) * 100);
}

class ProcessSampler extends EventEmitter {
  constructor({ intervalMs = 1000, cores = os.cpus().length } = {}) {
    super();
    this.intervalMs = intervalMs;
    this.cores = cores;
    this.pids = [];
    this.prev = new Map(); // pid -> { cpuSeconds, at }
    this.proc = null;
    this.timer = null;
  }

  _onRaw(raw, nowMs = Date.now()) {
    if (!raw) return;
    const prev = this.prev.get(raw.pid);
    this.prev.set(raw.pid, { cpuSeconds: raw.cpuSeconds, at: nowMs });
    const cpuPct = prev ? cpuPercent(prev, raw, nowMs - prev.at, this.cores) : 0;
    this.emit("sample", { pid: raw.pid, cpuPct, rssBytes: raw.workingSet });
  }

  start() {
    if (process.platform === "win32") {
      const ps1 = path.join(__dirname, "sampler.ps1");
      this.proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ps1], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      this.proc.on("error", (e) => this.emit("error-log", `sampler: ${e.message}`));
      this.proc.stdin.on("error", () => {});
      readline.createInterface({ input: this.proc.stdout }).on("line", (line) => this._onRaw(parseSamplerLine(line.trim())));
      this._sendPids();
    } else {
      this.timer = setInterval(() => {
        if (!this.pids.length) return;
        execFile("ps", ["-o", "pid=,time=,rss=", "-p", this.pids.join(",")], (err, out) => {
          if (err && !out) return;
          for (const line of String(out).split("\n")) this._onRaw(parsePsLine(line));
        });
      }, this.intervalMs);
      this.timer.unref();
    }
    return this;
  }

  _sendPids() {
    if (this.proc && this.proc.stdin.writable) this.proc.stdin.write(this.pids.join(",") + "\n");
  }

  setPids(pids) {
    this.pids = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))];
    for (const pid of this.prev.keys()) if (!this.pids.includes(pid)) this.prev.delete(pid);
    this._sendPids();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.proc) {
      try { this.proc.stdin.end(); } catch {}
      const p = this.proc;
      setTimeout(() => { try { p.kill(); } catch {} }, 1500).unref();
      this.proc = null;
    }
  }
}

module.exports = { parseSamplerLine, parsePsLine, cpuPercent, ProcessSampler };
