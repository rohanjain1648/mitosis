"use strict";
// Deterministic placement policy (spec §5.3 rules). Pure except for memory.since dwell timers.

const POLICY_DEFAULTS = Object.freeze({
  tickMs: 2000, cooldownMs: 30000, targetUtil: 0.6, maxReplicas: 6,
  splitShare: 0.40, consolidateShare: 0.25, chattyShare: 0.30, chattyHopFactor: 2,
  cpuSplit: 0.85, cpuMergeMax: 0.60, loopLagSplitMs: 50,
  scaleUpUtil: 0.75, scaleDownUtil: 0.25, dwellMs: 20000,
  healErrorRate: 0.05, healErrorMs: 10000,
  sloP99Ms: 150,
  overloadCallMs: 1000, // median call this slow means calls queue into the 2 s timeout: overload
  hopEstimateMs: 0.5, // one gg hop on localhost, measured ≈0.3–0.5 ms (spike R2)
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const pct = (x) => `${Math.round(x * 100)}%`;
const demand = (s) => Math.max(s.ratePerS || 0, s.demandPerS || 0);
const ms = (x) => `${Number(x).toFixed(x < 1 ? 2 : 1)} ms`;

function replicasFor(ratePerS, serviceMs, cfg = POLICY_DEFAULTS) {
  return clamp(Math.ceil((ratePerS * serviceMs) / 1000 / cfg.targetUtil), 1, cfg.maxReplicas);
}

// Tracks how long a condition has held. Returns ms held (0 on the first true tick), or -1 if false.
function dwell(memory, key, cond, nowMs) {
  memory.since ||= {};
  if (!cond) {
    delete memory.since[key];
    return -1;
  }
  if (memory.since[key] === undefined) memory.since[key] = nowMs;
  return nowMs - memory.since[key];
}

function pressureOf(signals, cfg) {
  const why = [];
  if (!signals.sloOk) why.push(`p99 ${Math.round(signals.e2e.p99)} ms is over the ${cfg.sloP99Ms} ms SLO`);
  if (signals.workerCpu > cfg.cpuSplit) why.push(`worker CPU is at ${pct(signals.workerCpu)}`);
  if (signals.loopLagP99Ms > cfg.loopLagSplitMs) why.push(`event-loop lag p99 is ${Math.round(signals.loopLagP99Ms)} ms`);
  return why;
}

// Every rule, for every module, in priority order. Updates dwell timers for all of them.
function candidates(signals, state, memory, nowMs, cfg) {
  const out = [];
  const pressure = pressureOf(signals, cfg);
  const mods = Object.keys(state.placement.modules).sort();
  const sig = (m) => signals.modules[m] || {};
  const extracted = (m) => state.placement.modules[m].mode === "extracted";
  const replicas = (m) => (extracted(m) ? state.placement.modules[m].replicas : 0);
  // Replicas can be slower than the embedded calibration says; calls queueing into the timeout show it directly.
  const timingOut = (s) => s.callP50Ms >= cfg.overloadCallMs;
  const overloaded = (m, s) => extracted(m) && replicas(m) < cfg.maxReplicas && (s.replicaUtil > cfg.scaleUpUtil || timingOut(s));

  // Rule 1 (heal-merge): error rate > 5% for 10 s on an extracted module.
  for (const m of mods) {
    const s = sig(m);
    // Overload errors (replicas past the scale-up threshold) are scale-up's job, not a reason to merge.
    const held = dwell(memory, `heal:${m}`, extracted(m) && s.errorRate > cfg.healErrorRate && !overloaded(m, s), nowMs);
    if (held >= cfg.healErrorMs) {
      out.push({ kind: "merge", module: m, rule: 1,
        rationale: `${m} has failed ${pct(s.errorRate)} of its calls for ${Math.round(held / 1000)} s despite respawns, so it goes back in-process where there is no hop to fail.`,
        expected: `${m} errors drop to about 0 once it runs embedded.` });
    }
  }
  // Rule 2 (split): embedded, under pressure, busy share > 40%. Heaviest real cost first; sized from demand.
  for (const m of mods.slice().sort((a, b) => (sig(b).projectedShare || 0) - (sig(a).projectedShare || 0))) {
    const s = sig(m);
    if (extracted(m) || !pressure.length || !(s.busyShare > cfg.splitShare)) continue;
    // Not worth a hop: rule 4 would merge it straight back (chatty), and a replica serialises hops it can't absorb.
    if (!(s.serviceMs >= cfg.chattyHopFactor * cfg.hopEstimateMs)) continue;
    const n = replicasFor(demand(s), s.serviceMs, cfg);
    out.push({ kind: "split", module: m, replicas: n, rule: 2,
      rationale: `${m} takes ${pct(s.busyShare)} of worker time while ${pressure.join(" and ")}; at ${Math.round(demand(s))}/s × ${ms(s.serviceMs)} it needs ${n} replica${n > 1 ? "s" : ""} at ${pct(cfg.targetUtil)} utilisation.`,
      expected: `p99 back under ${cfg.sloP99Ms} ms and about ${pct(s.busyShare)} of worker time freed.` });
  }
  // Rule 3 (scale up): replica utilisation > 0.75.
  for (const m of mods) {
    const s = sig(m);
    if (!overloaded(m, s)) continue;
    const n = replicas(m) + 1;
    out.push({ kind: "scale", module: m, replicas: n, rule: 3,
      rationale: timingOut(s) && !(s.replicaUtil > cfg.scaleUpUtil)
        ? `${m} calls take ${ms(s.callP50Ms)} at the median, so its ${replicas(m)} replica${replicas(m) > 1 ? "s are" : " is"} queueing into the timeout; adding one.`
        : `${m} replicas run at ${pct(s.replicaUtil)} utilisation (${Math.round(demand(s))}/s × ${ms(s.serviceMs)} over ${replicas(m)}), above ${pct(cfg.scaleUpUtil)}; adding one.`,
      expected: `utilisation falls to about ${pct((s.replicaUtil * replicas(m)) / n)} across ${n} replicas.` });
  }
  // Rule 4 (merge chatty): hop > 2 × service, projected share < 30%, worker CPU < 60%.
  for (const m of mods) {
    const s = sig(m);
    if (!extracted(m) || !(s.ratePerS > 0) || !(s.hopOverheadMs > cfg.chattyHopFactor * s.serviceMs)) continue;
    if (!(s.projectedShare < cfg.chattyShare) || !(signals.workerCpu < cfg.cpuMergeMax)) continue;
    out.push({ kind: "merge", module: m, rule: 4,
      rationale: `each ${m} call spends ${ms(s.hopOverheadMs)} on the network for ${ms(s.serviceMs)} of work, and embedded it would use only ${pct(s.projectedShare)} of a worker (CPU ${pct(signals.workerCpu)}).`,
      expected: `${m} calls drop to about ${ms(s.serviceMs)} and ${replicas(m)} process${replicas(m) > 1 ? "es" : ""} go away.` });
  }
  // Rule 5 (consolidate idle): projected share < 25% for 20 s and worker CPU < 60%.
  for (const m of mods) {
    const s = sig(m);
    const held = dwell(memory, `consolidate:${m}`, extracted(m) && s.projectedShare < cfg.consolidateShare && signals.workerCpu < cfg.cpuMergeMax, nowMs);
    if (held >= cfg.dwellMs) {
      out.push({ kind: "consolidate", module: m, rule: 5,
        rationale: `at ${Math.round(s.ratePerS)}/s ${m} would use only ${pct(s.projectedShare)} of a worker, so ${replicas(m)} replica${replicas(m) > 1 ? "s cost" : " costs"} more in memory and hops than ${replicas(m) > 1 ? "they save" : "it saves"}.`,
        expected: `${m} folds back into the worker in one migration; p99 stays under ${cfg.sloP99Ms} ms.` });
    }
  }
  // Rule 6 (scale down): utilisation < 0.25 for 20 s → replicasFor in one step.
  for (const m of mods) {
    const s = sig(m);
    const n = extracted(m) ? replicasFor(demand(s), s.serviceMs, cfg) : 0;
    const held = dwell(memory, `scaledown:${m}`, extracted(m) && s.replicaUtil < cfg.scaleDownUtil && n < replicas(m), nowMs);
    if (held >= cfg.dwellMs) {
      out.push({ kind: "scale", module: m, replicas: n, rule: 6,
        rationale: `${m} replicas have run at ${pct(s.replicaUtil)} utilisation for ${Math.round(held / 1000)} s; ${Math.round(demand(s))}/s × ${ms(s.serviceMs)} needs only ${n}.`,
        expected: `${replicas(m) - n} fewer process${replicas(m) - n > 1 ? "es" : ""}, utilisation near ${pct(cfg.targetUtil)}.` });
    }
  }
  return out;
}

function evaluate(signals, state, memory, nowMs, cfg = POLICY_DEFAULTS) {
  const heals = (state.deadReplicas || []).slice();
  const found = candidates(signals, state, memory, nowMs, cfg);
  if (state.migrationInFlight) return { heals, action: null, advice: [] };
  const pins = state.pins || new Set();
  const cooling = (m) => nowMs - (state.lastMigratedAt?.[m] ?? -Infinity) < cfg.cooldownMs;
  let action = null;
  const advice = [];
  const advised = new Set();
  for (const c of found) {
    // Safety does not wait out the cooldown: healing, and adding replicas to a module whose calls are failing.
    const urgent = c.rule === 1 || (c.rule === 3 && (signals.modules[c.module] || {}).errorRate > cfg.healErrorRate);
    if (!urgent && cooling(c.module)) continue;
    if (pins.has(c.module)) {
      if (!advised.has(c.module)) { advice.push(c); advised.add(c.module); }
      continue;
    }
    if (!action) action = c;
  }
  return { heals, action, advice };
}

function planFor(action, placement) {
  const p = JSON.parse(JSON.stringify(placement));
  if (action.kind === "split" || action.kind === "scale") p.modules[action.module] = { mode: "extracted", replicas: action.replicas };
  else if (action.kind === "merge" || action.kind === "consolidate") p.modules[action.module] = { mode: "embedded" };
  else throw new Error(`unknown action kind: ${action.kind}`);
  return p;
}

module.exports = { POLICY_DEFAULTS, replicasFor, evaluate, planFor };
