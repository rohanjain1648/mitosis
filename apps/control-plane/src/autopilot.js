"use strict";
// One autopilot tick: heals, advice, and (by mode) a policy or LLM decision.
const { evaluate, POLICY_DEFAULTS } = require("./policy");

const LLM_FALLBACK = "LLM unavailable, policy acted: ";

function trigger(signals, module) {
  const m = signals.modules[module] || {};
  return {
    p99: signals.e2e.p99, ratePerS: signals.e2e.ratePerS, sloOk: signals.sloOk, workerCpu: signals.workerCpu, loopLagP99Ms: signals.loopLagP99Ms,
    module: { busyShare: m.busyShare, projectedShare: m.projectedShare, replicaUtil: m.replicaUtil, hopOverheadMs: m.hopOverheadMs, serviceMs: m.serviceMs, ratePerS: m.ratePerS, errorRate: m.errorRate },
  };
}

function runAction(action, commands, signals, reasonPrefix = "") {
  const ctx = { actor: "policy", reason: reasonPrefix + action.rationale, expected: action.expected, trigger: trigger(signals, action.module), rule: action.rule };
  switch (action.kind) {
    case "split": return commands.split(action.module, action.replicas, ctx);
    case "scale": return commands.scale(action.module, action.replicas, ctx);
    case "merge": return commands.merge(action.module, ctx);
    case "consolidate": return commands.merge(action.module, { ...ctx, kind: "consolidate" });
    default: return Promise.resolve({ ok: false, message: `unknown action ${action.kind}` });
  }
}

async function autopilotTick({ mode, signals, state, memory, nowMs, commands, engine, architect, cfg = POLICY_DEFAULTS }) {
  const st = state || {
    placement: engine.placement,
    pins: commands.pins,
    lastMigratedAt: commands.lastMigratedAt,
    migrationInFlight: engine.inFlight,
    deadReplicas: engine.unhealed || [],
  };
  const out = evaluate(signals, st, memory, nowMs, cfg);
  await Promise.all(out.heals.map((r) => engine.healReplica(r).catch(() => {})));
  for (const a of out.advice) commands.log.addAdvice(a);
  // A module whose last migration failed is left alone until its backoff ends (heals above still run).
  if (out.action && (commands.backoffUntil?.[out.action.module] ?? 0) > nowMs) return { ...out, result: null };
  if (mode === "off" || st.migrationInFlight) return { ...out, result: null };
  if (mode === "policy" || !architect) {
    const prefix = mode === "llm" ? LLM_FALLBACK : "";
    if (!out.action || (mode === "llm" && signals.sloOk)) return { ...out, result: null };
    return { ...out, result: await runAction(out.action, commands, signals, prefix) };
  }
  // llm mode
  if (architect.shouldStartEpisode(signals, out.action, nowMs)) {
    const res = await architect.episode(out.action);
    if (res && res.outcome === "failed" && !signals.sloOk && out.action) {
      return { ...out, result: await runAction(out.action, commands, signals, LLM_FALLBACK) };
    }
    return { ...out, result: res };
  }
  // The LLM can't be called (429 back-off, budget spent) while the SLO burns: the policy acts. The minimum
  // interval after a call is not "unavailable": the LLM's last decision (even a hold) stands until it is asked again.
  if (!signals.sloOk && out.action && architect.budget && !architect.budget.canAsk(nowMs)) {
    return { ...out, result: await runAction(out.action, commands, signals, LLM_FALLBACK) };
  }
  return { ...out, result: null };
}

module.exports = { autopilotTick, LLM_FALLBACK };
