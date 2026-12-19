"use strict";
// The live state for the UI (buildSnapshot) and the agent-oriented summary (describeSystem).
// Both read a plain "view" assembled by main.js, so they are pure and testable.
const { redact } = require("./env");

const r1 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
const r3 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 1000) / 1000);

function modulesOf(view) {
  const out = {};
  const pins = new Set(view.pins || []);
  for (const [m, def] of Object.entries(view.manifest.modules)) {
    const spec = view.placement.modules[m] || { mode: "embedded" };
    const s = (view.signals.modules || {})[m] || {};
    out[m] = {
      language: def.language || def.runtime,
      runtime: def.runtime,
      classes: def.classes || [],
      mode: spec.mode,
      replicas: spec.mode === "extracted" ? spec.replicas : 0,
      ports: (view.replicas || []).filter((r) => r.module === m && r.state !== "dead").sort((a, b) => a.index - b.index).map((r) => r.port),
      callP99Ms: r3(s.callP99Ms),
      callP50Ms: r3(s.callP50Ms),
      ratePerS: r1(s.ratePerS),
      serviceMs: r3(s.serviceMs),
      busyShare: r3(s.busyShare),
      projectedShare: r3(s.projectedShare),
      replicaUtil: r3(s.replicaUtil),
      hopOverheadMs: r3(s.hopOverheadMs),
      errorRate: r3(s.errorRate),
      pinned: pins.has(m),
      cooldownMs: Math.max(0, Math.round((view.cooldowns || {})[m] || 0)),
    };
  }
  return out;
}

function processesOf(view) {
  const samples = view.signals.processes || {};
  const sample = (pid) => samples[pid] || { cpuPct: null, rssBytes: null };
  const procs = [];
  for (const w of view.workers || []) procs.push({ pid: w.pid, kind: "worker", id: w.id, state: w.state, cpuPct: r1(sample(w.pid).cpuPct), rssBytes: sample(w.pid).rssBytes });
  for (const r of view.replicas || []) {
    if (r.state === "dead") continue;
    procs.push({ pid: r.pid, kind: "replica", module: r.module, index: r.index, port: r.port, httpPort: r.httpPort, state: r.state, cpuPct: r1(sample(r.pid).cpuPct), rssBytes: sample(r.pid).rssBytes });
  }
  return procs;
}

function buildSnapshot(view, nowMs) {
  const sig = view.signals;
  const a = view.architect;
  const snap = {
    v: 1,
    at: nowMs,
    scenario: view.scenario,
    rate: r1(view.rate),
    slo: { p99Ms: view.manifest.slo?.p99Ms ?? 150, ok: Boolean(sig.sloOk) },
    e2e: { p50: r1(sig.e2e.p50), p95: r1(sig.e2e.p95), p99: r1(sig.e2e.p99), ratePerS: r1(sig.e2e.ratePerS), errorRate: r3(sig.e2e.errorRate), shedPerS: r1(sig.shedPerS), shedTotal: view.shedTotal ?? 0, lostTotal: view.lostTotal ?? 0 },
    worker: { cpu: r3(sig.workerCpu), loopLagP99Ms: r1(sig.loopLagP99Ms), rssTotalBytes: sig.rssTotalBytes },
    placement: view.placement,
    inFlight: Boolean(view.inFlight),
    processes: processesOf(view),
    modules: modulesOf(view),
    decisions: view.decisions || [],
    advice: view.advice || [],
    migrations: view.migrations || [],
    pins: [...(view.pins || [])],
    autopilot: view.autopilot,
    architect: a
      ? { enabled: Boolean(a.enabled), provider: a.provider ?? null, model: a.model ?? null, transcript: a.transcript || [], quota: a.quota ?? null }
      : { enabled: false, provider: null, model: null, transcript: [], quota: null },
    parity: view.parity || {},
    results: view.results || [],
    loadScale: view.loadScale ?? 1,
  };
  // Defence in depth: no configured key value may leave the process.
  const json = JSON.stringify(snap);
  const clean = redact(json);
  return clean === json ? snap : JSON.parse(clean);
}

const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const ms = (x) => (x == null ? "–" : `${x < 1 ? x.toFixed(2) : x.toFixed(1)} ms`);

function describeSystem(view) {
  const mods = modulesOf(view);
  const sig = view.signals;
  const slo = view.manifest.slo?.p99Ms ?? 150;
  const lines = [];
  lines.push(`# Mitosis: ${view.manifest.name || "workload"}`);
  lines.push(`Load ${Math.round(view.rate ?? 0)}/s (${view.scenario}); p99 ${ms(sig.e2e.p99)} vs SLO ${slo} ms (${sig.sloOk ? "met" : "VIOLATED"}); worker CPU ${pct(sig.workerCpu)}; ${view.placement.workers} worker(s); autopilot ${view.autopilot}${view.inFlight ? "; migration in flight" : ""}.`);
  lines.push("");
  lines.push("| module | lang | placement | rate/s | service | busy | util | hop |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const [m, x] of Object.entries(mods)) {
    const place = x.mode === "extracted" ? `${x.replicas} replica(s)` : "embedded";
    lines.push(`| ${m} | ${x.language} | ${place}${x.pinned ? " (pinned)" : ""} | ${Math.round(x.ratePerS ?? 0)} | ${ms(x.serviceMs)} | ${pct(x.mode === "extracted" ? x.projectedShare : x.busyShare)} | ${pct(x.replicaUtil)} | ${x.hopOverheadMs == null ? "–" : ms(x.hopOverheadMs)} |`);
  }
  lines.push("");
  const pins = view.pins || [];
  lines.push(`Pins: ${pins.length ? pins.join(", ") : "none"} (autopilots never move a pinned module).`);
  const cooling = Object.entries(view.cooldowns || {}).filter(([, v]) => v > 0).map(([m, v]) => `${m} ${Math.ceil(v / 1000)} s`);
  lines.push(`Cooldowns: ${cooling.length ? cooling.join(", ") : "none"}.`);
  const advice = view.advice || [];
  if (advice.length) {
    lines.push(`Open advice:`);
    for (const a of advice.slice(0, 3)) lines.push(`- ${a.id}: ${a.kind} ${a.module}${a.replicas ? ` to ${a.replicas}` : ""}: ${String(a.rationale).slice(0, 110)}`);
    if (advice.length > 3) lines.push(`- …and ${advice.length - 3} more`);
  } else lines.push("Open advice: none.");
  if (view.architect && view.architect.enabled) lines.push(`LLM: ${view.architect.provider} ${view.architect.model}.`);
  lines.push("");
  lines.push("Actions (each is one zero-drop migration, ~2-10 s; 30 s cooldown per module):");
  lines.push("- splitModule(module, replicas 1-6, reason): extract to gg replicas; +1 process and ~0.3 ms hop per call each.");
  lines.push("- mergeModule(module, reason): back in-process; removes hops and processes, adds the module's CPU to the worker.");
  lines.push("- scaleModule(module, replicas, reason): resize an extracted module.");
  lines.push("- scaleWorkers(count 1-8, reason): more checkout workers (each embeds the in-process modules).");
  lines.push("- pinModule / unpinModule / acceptAdvice(adviceId).");
  return lines.join("\n");
}

module.exports = { buildSnapshot, describeSystem };
