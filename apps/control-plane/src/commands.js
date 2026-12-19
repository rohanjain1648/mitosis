"use strict";
// Every mutating operation goes through here: validation, pins, the decision log, observation.
// Methods never throw; they return { ok, message, migrationId? }.
const { MigrationInProgress } = require("./engine");
const { validatePlan } = require("./plan");
const { planFor } = require("./policy");

const PINNING = new Set(["external", "ask"]);
const AUTOPILOTS = new Set(["policy", "llm"]);
const MODES = new Set(["off", "policy", "llm"]);
const OBSERVE_AFTER_MS = 15000;
const MAX_REPLICAS = 6;
const MAX_WORKERS = 8;
const MAX_RATE = 5000;
const BACKOFF_MS = 30000; // after a failed migration; doubles per consecutive failure, capped
const BACKOFF_MAX_MS = 300000;

const fail = (message) => ({ ok: false, message });
const clone = (x) => JSON.parse(JSON.stringify(x));
const asInt = (x) => {
  const n = typeof x === "string" && x.trim() === "" ? NaN : Number(x);
  return Number.isInteger(n) ? n : NaN;
};
const norm = (ctx = {}) => ({ ...ctx, actor: String(ctx.actor || "external"), reason: String(ctx.reason || "") });

class Commands {
  constructor({ engine, log, loadgen, scenarios = {}, supervisor, getState = () => ({}), measure = () => ({ p99: 0, tput: 0 }), setAutopilot = () => {}, resetStats = () => {} }) {
    this.engine = engine;
    this.log = log;
    this.loadgen = loadgen;
    this.scenarios = scenarios;
    this.supervisor = supervisor;
    this.getState = getState;
    this.measure = measure;
    this._setAutopilot = setAutopilot;
    this.resetStats = resetStats;
    this.pins = new Set();
    this.lastMigratedAt = {};
    this.backoffUntil = {}; // module → ms: the autopilot leaves it alone until then
    this._failures = {};
  }

  get modules() {
    return Object.keys(this.engine.manifest.modules);
  }

  _checkModule(module) {
    return this.modules.includes(String(module)) ? null : `unknown module: ${module} (known: ${this.modules.join(", ")})`;
  }

  // Applies `desired`, honouring pins; logs and schedules the observation.
  async _migrate(desired, ctx, { kind, module, replicas, skipPins = false }) {
    if (this.engine.inFlight) return fail("migration in progress");
    const current = this.engine.placement;
    const changed = Object.keys(desired.modules).filter((m) => JSON.stringify(desired.modules[m]) !== JSON.stringify(current.modules[m]));
    if (!skipPins && AUTOPILOTS.has(ctx.actor)) {
      const pinned = changed.find((m) => this.pins.has(m));
      if (pinned) return fail(`${pinned} is pinned`);
    }
    const invalid = validatePlan(desired, this.engine.manifest);
    if (invalid) return fail(`invalid plan: ${invalid}`);
    if (!changed.length && desired.workers === current.workers) return { ok: true, message: "no change: the placement is already like that" };
    const before = this.measure();
    let rec;
    try {
      rec = await this.engine.apply(desired, { actor: ctx.actor, reason: ctx.reason });
    } catch (e) {
      if (e instanceof MigrationInProgress) return fail("migration in progress");
      // Log it (the decision panel shows why) and back the modules off so the autopilot doesn't retry every tick.
      const now = Date.now();
      for (const m of changed) {
        this._failures[m] = (this._failures[m] || 0) + 1;
        this.backoffUntil[m] = now + Math.min(BACKOFF_MAX_MS, BACKOFF_MS * 2 ** (this._failures[m] - 1));
      }
      this.log.add({ actor: ctx.actor, kind, module, replicas, reason: ctx.reason, trigger: ctx.trigger, llm: ctx.llm, error: e.message });
      return fail(`migration failed: ${e.message}`);
    }
    const now = Date.now();
    for (const m of changed) {
      delete this.backoffUntil[m];
      delete this._failures[m];
      this.lastMigratedAt[m] = now;
      if (PINNING.has(ctx.actor) && !skipPins) this.pins.add(m);
    }
    const id = this.log.add({
      actor: ctx.actor, kind, module, replicas, reason: ctx.reason,
      trigger: ctx.trigger, expected: ctx.expected, llm: ctx.llm,
      migrationId: rec.id, durationMs: rec.durationMs, dropped: rec.dropped, errors: rec.errors,
    });
    const t = setTimeout(() => {
      const after = this.measure();
      this.log.observe(id, { p99Before: before.p99, p99After: after.p99, tputBefore: before.tput, tputAfter: after.tput });
    }, OBSERVE_AFTER_MS);
    if (t && typeof t.unref === "function") t.unref();
    const what = kind === "plan" ? "placement applied" : `${kind} ${module}${replicas ? ` → ${replicas} replica${replicas > 1 ? "s" : ""}` : ""}`;
    return { ok: true, message: `${what} in ${rec.durationMs} ms (${rec.dropped} dropped, ${rec.errors} errors)`, migrationId: rec.id };
  }

  async _guard(fn) {
    try {
      return await fn();
    } catch (e) {
      return fail(`error: ${e && e.message ? e.message : String(e)}`);
    }
  }

  split(module, replicas, ctx) {
    return this._guard(async () => {
      const c = norm(ctx);
      const bad = this._checkModule(module);
      if (bad) return fail(bad);
      const n = asInt(replicas);
      if (!(n >= 1 && n <= MAX_REPLICAS)) return fail(`replicas must be an integer from 1 to ${MAX_REPLICAS} (got ${replicas})`);
      return this._migrate(planFor({ kind: "split", module: String(module), replicas: n }, this.engine.placement), c, { kind: "split", module: String(module), replicas: n });
    });
  }

  merge(module, ctx) {
    return this._guard(async () => {
      const c = norm(ctx);
      const bad = this._checkModule(module);
      if (bad) return fail(bad);
      return this._migrate(planFor({ kind: "merge", module: String(module) }, this.engine.placement), c, { kind: c.kind || "merge", module: String(module) });
    });
  }

  scale(module, replicas, ctx) {
    return this._guard(async () => {
      const c = norm(ctx);
      const bad = this._checkModule(module);
      if (bad) return fail(bad);
      if (this.engine.placement.modules[module].mode !== "extracted") return fail(`${module} is embedded; split it first`);
      const n = asInt(replicas);
      if (!(n >= 1 && n <= MAX_REPLICAS)) return fail(`replicas must be an integer from 1 to ${MAX_REPLICAS} (got ${replicas})`);
      return this._migrate(planFor({ kind: "scale", module: String(module), replicas: n }, this.engine.placement), c, { kind: "scale", module: String(module), replicas: n });
    });
  }

  scaleWorkers(count, ctx) {
    return this._guard(async () => {
      const c = norm(ctx);
      const n = asInt(count);
      if (!(n >= 1 && n <= MAX_WORKERS)) return fail(`workers must be an integer from 1 to ${MAX_WORKERS} (got ${count})`);
      const desired = { ...this.engine.placement, workers: n };
      return this._migrate(desired, c, { kind: "workers", replicas: n });
    });
  }

  applyPlan(planJson, ctx) {
    return this._guard(async () => {
      const c = norm(ctx);
      let plan;
      try {
        plan = typeof planJson === "string" ? JSON.parse(planJson) : clone(planJson);
      } catch (e) {
        return fail(`plan is not valid JSON: ${e.message}`);
      }
      if (plan && plan.modules && plan.workers !== undefined) plan.workers = asInt(plan.workers);
      for (const spec of Object.values((plan && plan.modules) || {})) if (spec && spec.replicas !== undefined) spec.replicas = asInt(spec.replicas);
      const invalid = validatePlan(plan, this.engine.manifest);
      if (invalid) return fail(`invalid plan: ${invalid}`);
      return this._migrate(plan, c, { kind: "plan" });
    });
  }

  pin(module, ctx) {
    return this._guard(async () => {
      const bad = this._checkModule(module);
      if (bad) return fail(bad);
      this.pins.add(String(module));
      return { ok: true, message: `${module} pinned: autopilots will not move it` };
    });
  }

  unpin(module, ctx) {
    return this._guard(async () => {
      const bad = this._checkModule(module);
      if (bad) return fail(bad);
      this.pins.delete(String(module));
      this.log.clearAdvice(String(module));
      return { ok: true, message: `${module} unpinned` };
    });
  }

  acceptAdvice(adviceId, ctx) {
    return this._guard(async () => {
      const c = norm(ctx);
      if (this.engine.inFlight) return fail("migration in progress");
      const a = this.log.takeAdvice(String(adviceId));
      if (!a) return fail(`no advice with id ${adviceId}`);
      const reason = c.reason || `accepted advice: ${a.rationale}`;
      const r = await this._migrate(planFor(a, this.engine.placement), { ...c, reason, expected: a.expected }, { kind: a.kind, module: a.module, replicas: a.replicas, skipPins: true });
      if (!r.ok) {
        this.log.addAdvice(a);
        return r;
      }
      this.pins.delete(a.module);
      this.log.clearAdvice(a.module);
      return { ...r, message: `${r.message}; ${a.module} unpinned` };
    });
  }

  setLoad(rate) {
    return this._guard(async () => {
      const r = typeof rate === "string" && rate.trim() === "" ? NaN : Number(rate);
      if (!Number.isFinite(r) || r < 0 || r > MAX_RATE) return fail(`rate must be a number from 0 to ${MAX_RATE} orders/s (got ${rate})`);
      this.loadgen.setRate(r);
      return { ok: true, message: `load set to ${r} orders/s` };
    });
  }

  runScenario(name) {
    return this._guard(async () => {
      const def = this.scenarios[String(name)];
      if (!def) return fail(`unknown scenario: ${name} (known: ${Object.keys(this.scenarios).join(", ")})`);
      if (def.kind === "fault") return this.injectFault(def.module, def.fault);
      this.loadgen.startScenario(String(name), def);
      return { ok: true, message: `scenario ${name} started` };
    });
  }

  setAutopilot(mode) {
    return this._guard(async () => {
      const m = String(mode);
      if (!MODES.has(m)) return fail(`autopilot must be one of: ${[...MODES].join(", ")}`);
      const res = await this._setAutopilot(m);
      if (res && res.ok === false) return res;
      return { ok: true, message: (res && res.message) || `autopilot set to ${m}` };
    });
  }

  injectFault(module, kind) {
    return this._guard(async () => {
      const bad = this._checkModule(module);
      if (bad) return fail(bad);
      const k = String(kind);
      if (!["kill-replica", "slow-replica", "clear"].includes(k)) return fail(`unknown fault: ${kind} (kill-replica, slow-replica, clear)`);
      const r0 = this.supervisor.replicas(String(module)).find((r) => r.index === 0);
      if (this.engine.placement.modules[module].mode !== "extracted" || !r0) return fail(`${module} is embedded: there is no replica to ${k === "clear" ? "clear" : "hurt"}`);
      if (k === "kill-replica") {
        await this.supervisor.killReplica(r0);
        return { ok: true, message: `killed ${module} replica 0 (pid ${r0.pid}); healing will respawn it on port ${r0.port}` };
      }
      const env = k === "slow-replica" ? { MITOSIS_SLOW_MS: "20" } : {};
      await this.supervisor.respawn(r0, { env });
      return { ok: true, message: k === "slow-replica" ? `${module} replica 0 now adds 20 ms per call` : `${module} replica 0 restarted normally` };
    });
  }

  reset() {
    return this._guard(async () => {
      if (this.engine.inFlight) return fail("migration in progress");
      const mono = { workers: 1, modules: Object.fromEntries(this.modules.map((m) => [m, { mode: "embedded" }])) };
      const r = await this._migrate(mono, { actor: "external", reason: "reset to the monolith" }, { kind: "reset", skipPins: true });
      if (!r.ok) return r;
      this.pins.clear();
      this.log.clearAdvice();
      if (this.scenarios.steady) this.loadgen.startScenario("steady", this.scenarios.steady);
      this.resetStats();
      return { ...r, message: "reset: monolith, steady load, no pins, stats cleared" };
    });
  }

  state() {
    return { pins: new Set(this.pins), lastMigratedAt: { ...this.lastMigratedAt } };
  }
}

module.exports = { Commands };
