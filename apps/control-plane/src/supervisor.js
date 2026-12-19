"use strict";
// Owns every child process: gg replicas (one per extracted module copy) and checkout workers.
const { EventEmitter } = require("node:events");
const child_process = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { allocatePort, isPortFree } = require("./ports");
const pidfile = require("./pidfile");
const { SECRET_VARS } = require("./env");

const MAX_REPLICAS = 6;
/** Where the python.org installer puts python312.dll for the current user. */
function defaultPythonDll(env = process.env) {
  const local = env.LOCALAPPDATA || path.win32.join(require("node:os").homedir(), "AppData", "Local");
  return path.win32.join(local, "Programs", "Python", "Python312", "python312.dll");
}
const DEFAULT_PYTHON_DLL = defaultPythonDll();
const HYPERTUBE_KEY = "f7GZ-De6k-Mx4p-t7FN-q5DC"; // the Graftcode docs' public tutorial key

function probeStatus(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/status", timeout: 500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Supervisor extends EventEmitter {
  constructor({
    root, ggPath, nodePath, manifest, manifestPath, env = {}, spawnFn = child_process.spawn,
    isFree = isPortFree, probe = probeStatus, killTree = pidfile.killTree,
    logsDir, pidFile = pidfile.DEFAULT_FILE, readyTimeoutMs = 15000, workerReadyTimeoutMs = 90000,
  }) {
    super();
    this.root = root;
    this.ggPath = ggPath;
    this.nodePath = nodePath;
    this.manifest = manifest;
    this.manifestPath = manifestPath || path.join(root, "workloads", "flashcart", "workload.json");
    this.workloadDir = path.dirname(this.manifestPath);
    this.env = env;
    this.spawnFn = spawnFn;
    this.isFree = isFree;
    this.probe = probe;
    this.killTree = killTree;
    this.logsDir = logsDir || path.join(root, "run", "logs");
    this.pidFile = pidFile;
    this.readyTimeoutMs = readyTimeoutMs;
    this.workerReadyTimeoutMs = workerReadyTimeoutMs;
    this._replicas = [];
    this._workers = [];
    this._children = new Map(); // pid -> ChildProcess
    this._allocLock = Promise.resolve();
    this._reserved = new Set(); // ports handed out but not yet recorded on a replica
  }

  // Children never need the LLM keys: keep them out of every gg replica and worker (and their logs, dumps).
  baseEnv() {
    const e = { ...process.env, ...this.env };
    for (const k of SECRET_VARS) delete e[k];
    return e;
  }

  inMemoryEnv() {
    const e = this.baseEnv();
    e.HYPERTUBE_KEY ||= HYPERTUBE_KEY;
    e.HYPERTUBE_PYTHON_RUNTIME_PATH ||= DEFAULT_PYTHON_DLL;
    e.JAVA_HOME ||= "C:\\Program Files\\Java\\jdk-22";
    return e;
  }

  _log(name) {
    fs.mkdirSync(this.logsDir, { recursive: true });
    return fs.createWriteStream(path.join(this.logsDir, name), { flags: "a" });
  }

  _track(kind, child, logName) {
    if (child.stdout || child.stderr) {
      const out = this._log(logName);
      child.stdout && child.stdout.pipe(out, { end: false });
      child.stderr && child.stderr.pipe(out, { end: false });
      child.once("exit", () => setTimeout(() => out.end(), 50));
    }
    this._children.set(child.pid, child);
    try { pidfile.recordPid(kind, child.pid, this.pidFile); } catch {}
    child.once("exit", () => {
      this._children.delete(child.pid);
      try { pidfile.forgetPid(child.pid, this.pidFile); } catch {}
    });
  }

  replicas(module) {
    return this._replicas.filter((r) => r.module === module && r.state !== "dead").sort((a, b) => a.index - b.index);
  }

  workers() {
    return this._workers.filter((w) => w.state !== "dead");
  }

  _allocate(mod) {
    const run = async () => {
      const live = this._replicas.filter((r) => r.state !== "dead");
      const taken = (k) => new Set([...live.map((r) => r[k]), ...this._reserved]);
      const port = await allocatePort(mod.ports.base, MAX_REPLICAS, this.isFree, taken("port"));
      this._reserved.add(port);
      const httpPort = await allocatePort(mod.ports.httpBase, MAX_REPLICAS, this.isFree, taken("httpPort"));
      this._reserved.add(httpPort);
      return { port, httpPort };
    };
    const p = this._allocLock.then(run, run);
    this._allocLock = p.catch(() => {});
    return p;
  }

  async startReplica(module, index, ports, extraEnv = {}) {
    const mod = this.manifest.modules[module];
    if (!mod) throw new Error(`unknown module: ${module}`);
    let port, httpPort;
    if (ports) {
      ({ port, httpPort } = ports);
    } else {
      // Allocation is serialised and reserves its ports until the replica is recorded: the engine starts replicas
      // concurrently, and two probes of the same free port would otherwise both win it.
      ({ port, httpPort } = await this._allocate(mod));
    }
    const receiver = path.join(this.workloadDir, mod.receiver);
    const args = ["--modules", receiver, "--port", String(port), "--httpPort", String(httpPort), "--GMA=0", "--GSMU=0"];
    const env = { ...this.baseEnv(), ...extraEnv };
    if (mod.runtime === "python") env.HYPERTUBE_PYTHON_RUNTIME_PATH ||= DEFAULT_PYTHON_DLL;
    const child = this.spawnFn(this.ggPath, args, { cwd: this.root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const r = { module, index, port, httpPort, pid: child.pid, state: "starting" };
    Object.defineProperty(r, "_child", { value: child, enumerable: false });
    this._replicas.push(r);
    this._reserved.delete(port);
    this._reserved.delete(httpPort);
    this._track("replica", child, `gg-${module}-${index}.log`);
    child.once("exit", () => {
      const wasStopping = r._stopping;
      r.state = "dead";
      if (!wasStopping) this.emit("replica-exit", r);
    });
    const deadline = Date.now() + this.readyTimeoutMs;
    while (r.state === "starting") {
      if (await this.probe(port)) {
        if (r.state === "starting") r.state = "ready";
        break;
      }
      if (Date.now() > deadline) {
        await this.stopReplica(r);
        throw new Error(`replica ${module}-${index} not ready on port ${port} after ${this.readyTimeoutMs} ms`);
      }
      await sleep(Math.min(100, this.readyTimeoutMs / 4));
    }
    if (r.state === "dead") throw new Error(`replica ${module}-${index} exited during start`);
    return r;
  }

  async _kill(child, record) {
    if (!child || record.state === "dead") return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    await this.killTree(child.pid);
    await Promise.race([exited, sleep(5000)]);
    record.state = "dead";
  }

  async stopReplica(r) {
    r._stopping = true;
    await this._kill(r._child, r);
    this._replicas = this._replicas.filter((x) => x !== r);
  }

  async respawn(r, { env = {} } = {}) {
    if (r.state !== "dead") await this.stopReplica(r);
    this._replicas = this._replicas.filter((x) => x !== r);
    return this.startReplica(r.module, r.index, { port: r.port, httpPort: r.httpPort }, env);
  }

  // Crash simulation (chaos): kill the replica's tree without marking it as stopping, so replica-exit fires.
  async killReplica(r) {
    if (r.state === "dead") return;
    const exited = new Promise((resolve) => r._child.once("exit", resolve));
    await this.killTree(r.pid);
    await Promise.race([exited, sleep(5000)]);
  }

  async startWorker(spec, workerId) {
    const workerJs = path.join(this.root, "apps", "worker", "worker.js");
    const child = this.spawnFn(this.nodePath, [workerJs], { cwd: this.root, env: this.inMemoryEnv(), stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true });
    const w = { id: workerId, pid: child.pid, state: "starting", send: (msg) => child.connected && child.send(msg) };
    Object.defineProperty(w, "_child", { value: child, enumerable: false });
    this._workers.push(w);
    this._track("worker", child, `worker-${workerId}.log`);
    const ready = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`worker ${workerId} not ready after ${this.workerReadyTimeoutMs} ms`)), this.workerReadyTimeoutMs);
      child.on("message", (msg) => {
        if (msg && msg.type === "ready" && w.state === "starting") { clearTimeout(t); w.state = "ready"; w.ready = msg; resolve(w); }
        if (msg && msg.type === "fatal") { clearTimeout(t); reject(new Error(`worker ${workerId} failed: ${msg.error}`)); }
        this.emit("worker-message", w, msg);
      });
      child.once("exit", (code) => {
        clearTimeout(t);
        const wasStopping = w._stopping;
        w.state = "dead";
        this._workers = this._workers.filter((x) => x !== w);
        if (!wasStopping) this.emit("worker-exit", w);
        reject(new Error(`worker ${workerId} exited with code ${code} before ready`));
      });
    });
    w.send({ type: "init", workerId, manifestPath: this.manifestPath, grafts: spec.grafts });
    try {
      return await ready;
    } catch (e) {
      if (w.state !== "dead") await this.stopWorker(w, { drainMs: 0 });
      throw e;
    }
  }

  async stopWorker(w, { drainMs = 3000 } = {}) {
    if (w.state === "dead") return;
    w._stopping = true;
    const child = w._child;
    if (drainMs > 0 && child.connected) {
      w.state = "draining";
      const exited = new Promise((resolve) => child.once("exit", resolve));
      w.send({ type: "drain", timeoutMs: drainMs });
      await Promise.race([exited, sleep(drainMs + 2000)]);
    }
    if (w.state !== "dead") await this._kill(child, w);
    w.state = "dead";
    this._workers = this._workers.filter((x) => x !== w);
  }

  async shutdown() {
    for (const r of this._replicas) r._stopping = true;
    for (const w of this._workers) w._stopping = true;
    await Promise.all([...this._children.values()].map((child) => {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      return this.killTree(child.pid).then(() => Promise.race([exited, sleep(5000)]));
    }));
    for (const r of this._replicas) r.state = "dead";
    for (const w of this._workers) w.state = "dead";
    this._replicas = [];
    this._workers = [];
  }
}

module.exports = { Supervisor, probeStatus, MAX_REPLICAS, defaultPythonDll };
