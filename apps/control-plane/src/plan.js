"use strict";
// Placement plans: validation, per-worker graft specs, and the start → swap → stop diff.
const path = require("node:path");
const { buildGraftConfig } = require("../../worker/src/graft-config");

const MAX_REPLICAS = 6;
const MAX_WORKERS = 8;

function replicasOf(spec) {
  return spec && spec.mode === "extracted" ? spec.replicas : 0;
}

function validatePlan(plan, manifest) {
  if (!plan || typeof plan !== "object") return "plan must be an object";
  if (!Number.isInteger(plan.workers) || plan.workers < 1 || plan.workers > MAX_WORKERS) {
    return `workers must be an integer in 1..${MAX_WORKERS}`;
  }
  const modules = plan.modules;
  if (!modules || typeof modules !== "object") return "plan.modules must be an object";
  for (const m of Object.keys(modules)) {
    if (!manifest.modules[m]) return `unknown module: ${m}`;
  }
  for (const m of Object.keys(manifest.modules)) {
    const spec = modules[m];
    if (!spec) return `missing module: ${m}`;
    if (spec.mode === "embedded") continue;
    if (spec.mode !== "extracted") return `module ${m}: mode must be "embedded" or "extracted"`;
    if (!Number.isInteger(spec.replicas) || spec.replicas < 1 || spec.replicas > MAX_REPLICAS) {
      return `module ${m}: replicas must be an integer in 1..${MAX_REPLICAS}`;
    }
  }
  return null;
}

function workerSpecFor(placement, endpoints, manifest, root, workerIndex) {
  const grafts = {};
  for (const [m, spec] of Object.entries(placement.modules)) {
    const mod = manifest.modules[m];
    if (spec.mode === "embedded") {
      const copyName = `${m}-0`;
      grafts[m] = [{
        copyName,
        config: buildGraftConfig({ graftName: copyName, runtime: mod.runtime, mode: "embedded", modulesPath: path.join(root, mod.receiver) }),
      }];
      continue;
    }
    const eps = (endpoints && endpoints[m]) || [];
    if (eps.length < spec.replicas) {
      throw new Error(`module ${m}: ${spec.replicas} replicas but ${eps.length} endpoints (worker ${workerIndex})`);
    }
    grafts[m] = eps.slice(0, spec.replicas).map((host, i) => {
      const copyName = `${m}-${i}`;
      return { copyName, config: buildGraftConfig({ graftName: copyName, runtime: mod.runtime, mode: "remote", host }) };
    });
  }
  return { grafts };
}

function diffPlans(current, desired) {
  const starts = [];
  const stops = [];
  let changed = current.workers !== desired.workers;
  const names = new Set([...Object.keys(current.modules), ...Object.keys(desired.modules)]);
  for (const m of names) {
    const a = current.modules[m];
    const b = desired.modules[m];
    const ra = replicasOf(a);
    const rb = replicasOf(b);
    if ((a && a.mode) !== (b && b.mode) || ra !== rb) changed = true;
    for (let i = ra; i < rb; i++) starts.push({ type: "startReplica", module: m, index: i });
    for (let i = rb; i < ra; i++) stops.push({ type: "stopReplica", module: m, index: i });
  }
  if (!changed) return [];
  return [...starts, { type: "swapWorkers", count: desired.workers }, ...stops];
}

module.exports = { validatePlan, workerSpecFor, diffPlans, MAX_REPLICAS, MAX_WORKERS };
