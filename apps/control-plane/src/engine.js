"use strict";
// Placement engine: applies a desired placement with rolling worker swaps (start → swap → stop),
// so no order is dropped. Also heals replicas that die.
const { EventEmitter } = require("node:events");
const crypto = require("node:crypto");
const { diffPlans, validatePlan, workerSpecFor } = require("./plan");

class MigrationInProgress extends Error {
  constructor() {
    super("a migration is already in progress");
    this.name = "MigrationInProgress";
  }
}

const clone = (x) => JSON.parse(JSON.stringify(x));

class PlacementEngine extends EventEmitter {
  constructor({ supervisor, router, manifest, root, initial, drainMs = 3000, drainStallMs = 3000, drainMaxMs = 60000, autoHeal = true, refillRetryMs = 2000 }) {
    super();
    this.supervisor = supervisor;
    this.router = router;
    this.manifest = manifest;
    this.root = root;
    this.drainMs = drainMs;
    this.drainStallMs = drainStallMs;
    this.drainMaxMs = drainMaxMs;
    this.refillRetryMs = refillRetryMs;
    this._refilling = new Set(); // worker slots being restarted
    this._placement = initial ? clone(initial) : { workers: 0, modules: Object.fromEntries(Object.keys(manifest.modules).map((m) => [m, { mode: "embedded" }])) };
    this._migration = null;
    this.slots = []; // slot index -> Worker
    this.ports = {}; // module -> { index: port }
    this.nextWorkerId = 0;
    this.lostOrders = 0;
    this.history = [];
    this.unhealed = []; // replicas whose respawn failed; the autopilot retries them

    supervisor.on("worker-message", (w, msg) => this._onWorkerMessage(w, msg));
    supervisor.on("replica-exit", (r) => {
      this.emit("replica-exit", r);
      if (autoHeal) this.healReplica(r).catch((e) => this.emit("error-log", `heal ${r.module}-${r.index} failed: ${e.message}`));
    });
    supervisor.on("worker-exit", (w) => this._onWorkerExit(w));
  }

  get placement() {
    return clone(this._placement);
  }

  get inFlight() {
    return this._migration !== null;
  }

  workers() {
    return this.slots.filter(Boolean);
  }

  _onWorkerMessage(w, msg) {
    if (!msg) return;
    if (msg.type === "result") {
      const res = this.router.onResult(w.id, msg);
      if (!res) return;
      if (!res.ok && this._migration) {
        this._migration.errors++;
        if (this._migration.errorSamples.length < 3) this._migration.errorSamples.push(`${res.errorModule || "?"}: ${res.error || "error"}`);
      }
      this.emit("result", res);
    } else if (msg.type === "stats") {
      this.emit("stats", w, msg);
    }
  }

  _onWorkerExit(w) {
    const slot = this.slots.indexOf(w);
    this.lostOrders += this.router.dropWorker(w.id);
    if (slot < 0) return;
    this.slots[slot] = null;
    this.router.setTargets(this.workers());
    this.emit("worker-exit", w);
    this.refillSlots(); // during a migration this waits: apply() refills when it ends
  }

  // Start a worker for every empty slot of the current placement; a failed start is retried.
  refillSlots() {
    if (this._migration) return;
    for (let slot = 0; slot < this._placement.workers; slot++) {
      if (this.slots[slot] || this._refilling.has(slot)) continue;
      this._refilling.add(slot);
      const placement = this._placement;
      this._startWorker(placement, slot).then(
        (nw) => {
          this._refilling.delete(slot);
          if (!this._migration && !this.slots[slot] && this._placement === placement) {
            this.slots[slot] = nw;
            this.router.setTargets(this.workers());
          } else {
            this.supervisor.stopWorker(nw, { drainMs: 0 });
            this.refillSlots();
          }
        },
        (e) => {
          this._refilling.delete(slot);
          this.emit("error-log", `worker slot ${slot} restart failed: ${e.message}; retrying`);
          const t = setTimeout(() => this.refillSlots(), this.refillRetryMs);
          if (t && typeof t.unref === "function") t.unref();
        },
      );
    }
  }

  _endpoints(placement) {
    const eps = {};
    for (const [m, spec] of Object.entries(placement.modules)) {
      if (spec.mode !== "extracted") continue;
      const ports = this.ports[m] || {};
      eps[m] = [];
      for (let i = 0; i < spec.replicas; i++) if (ports[i] !== undefined) eps[m].push(`127.0.0.1:${ports[i]}`);
    }
    return eps;
  }

  async _startWorker(placement, slot) {
    const spec = workerSpecFor(placement, this._endpoints(placement), this.manifest, this.root, slot);
    const w = await this.supervisor.startWorker(spec, this.nextWorkerId++);
    this.emit("worker-ready", w, clone(placement));
    return w;
  }

  async _startReplica(module, index) {
    const r = await this.supervisor.startReplica(module, index);
    (this.ports[module] ||= {})[index] = r.port;
    return r;
  }

  async _stopReplica(module, index) {
    const r = this.supervisor.replicas(module).find((x) => x.index === index);
    if (r) await this.supervisor.stopReplica(r);
    if (this.ports[module]) delete this.ports[module][index];
  }

  // Swap worker slot `slot` to a fresh worker built for `placement`; drain the old one.
  async _swapSlot(placement, slot, rec) {
    const nw = await this._startWorker(placement, slot);
    const old = this.slots[slot];
    this.slots[slot] = nw;
    this.router.setTargets(this.workers());
    if (old) await this._retire(old, rec);
  }

  // Out of the router already: wait while the worker keeps answering its backlog (a stall of
  // drainStallMs, or drainMaxMs overall, ends the wait), then drain and stop it.
  async _retire(w, rec) {
    const start = Date.now();
    let last = this.router.inflight(w.id);
    let lastProgress = start;
    while (last > 0 && w.state !== "dead") {
      const now = Date.now();
      if (now - lastProgress > this.drainStallMs || now - start > this.drainMaxMs) break;
      await new Promise((r) => setTimeout(r, Math.max(5, Math.min(50, this.drainStallMs / 4))));
      const n = this.router.inflight(w.id);
      if (n < last) { last = n; lastProgress = Date.now(); }
    }
    if (w.state !== "dead") await this.supervisor.stopWorker(w, { drainMs: this.drainMs });
    const lost = this.router.dropWorker(w.id);
    if (rec) rec.dropped += lost;
  }

  async apply(desired, { actor = "user", reason = "" } = {}) {
    if (this._migration) throw new MigrationInProgress();
    const invalid = validatePlan(desired, this.manifest);
    if (invalid) throw new Error(`invalid plan: ${invalid}`);
    const from = this.placement;
    const to = clone(desired);
    const rec = { id: crypto.randomUUID(), actor, reason, from, to, startedAt: Date.now(), endedAt: null, durationMs: null, dropped: 0, errors: 0, errorSamples: [] };
    this._migration = rec;
    this.emit("migration-start", rec);
    const started = [];
    let swapped = 0;
    try {
      const actions = diffPlans(from, to);
      const starts = actions.filter((a) => a.type === "startReplica");
      const stops = actions.filter((a) => a.type === "stopReplica");
      await Promise.all(starts.map(async (a) => {
        await this._startReplica(a.module, a.index);
        started.push(a);
      }));
      if (actions.some((a) => a.type === "swapWorkers")) {
        for (let slot = 0; slot < to.workers; slot++) {
          await this._swapSlot(to, slot, rec);
          swapped = slot + 1;
        }
        const surplus = this.slots.splice(to.workers);
        this.router.setTargets(this.workers());
        for (const w of surplus) if (w) await this._retire(w, rec);
      }
      this._placement = to;
      for (const a of stops) await this._stopReplica(a.module, a.index);
      return rec;
    } catch (e) {
      rec.error = e.message;
      await this._rollback(from, started, swapped, rec);
      e.record = rec;
      throw e;
    } finally {
      rec.endedAt = Date.now();
      rec.durationMs = rec.endedAt - rec.startedAt;
      this._migration = null;
      this.history.push(rec);
      this.emit("migration", rec);
      this.refillSlots(); // a worker that died while the migration owned the slots
    }
  }

  async _rollback(from, started, swapped, rec) {
    for (let slot = 0; slot < swapped; slot++) {
      try { await this._swapSlot(from, slot, rec); } catch (e) { this.emit("error-log", `rollback slot ${slot} failed: ${e.message}`); }
    }
    for (const a of started) {
      try { await this._stopReplica(a.module, a.index); } catch {}
    }
  }

  // One heal per replica slot at a time: the exit handler and every autopilot tick may ask for the same slot
  // while its respawn is still starting, and parallel respawns on one port never become ready.
  healReplica(r) {
    const key = `${r.module}#${r.index}`;
    this._healing ||= new Map();
    if (this._healing.has(key)) return this._healing.get(key);
    const p = this._heal(r).finally(() => this._healing.delete(key));
    this._healing.set(key, p);
    return p;
  }

  async _heal(r) {
    const inUse = (p) => p && p.modules[r.module] && p.modules[r.module].mode === "extracted" && r.index < p.modules[r.module].replicas;
    if (!inUse(this._placement) && !(this._migration && inUse(this._migration.to))) return;
    const sameSlot = (x) => x.module === r.module && x.index === r.index;
    // Something else (a migration, an earlier heal) already runs this slot: nothing to heal.
    if (this.supervisor.replicas(r.module).some((x) => sameSlot(x) && x !== r && x.state !== "dead")) {
      this.unhealed = this.unhealed.filter((x) => !sameSlot(x));
      return;
    }
    let nr;
    try {
      nr = await this.supervisor.respawn(r);
    } catch (e) {
      if (!this.unhealed.includes(r)) this.unhealed.push(r);
      throw e;
    }
    this.unhealed = this.unhealed.filter((x) => x !== r && !(x.module === r.module && x.index === r.index));
    (this.ports[r.module] ||= {})[r.index] = nr.port;
    this.emit("healed", nr);
  }
}

module.exports = { PlacementEngine, MigrationInProgress };
