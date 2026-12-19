import type { ModuleView, ProcessView, Snapshot } from "../types";

const LANG: Record<string, [string, string]> = { fraud: ["python", "python"], recommend: ["node", "nodejs"], pricing: ["java", "jvm"] };

function mod(name: string, extracted: number[]): ModuleView {
  const [language, runtime] = LANG[name];
  return {
    language, runtime, classes: [name], mode: extracted.length ? "extracted" : "embedded", replicas: extracted.length, ports: extracted.map((_, i) => 7101 + i),
    callP99Ms: 3, callP50Ms: 2, ratePerS: 100, serviceMs: 2, busyShare: 0.2, projectedShare: 0.2, replicaUtil: extracted.length ? 0.5 : null,
    hopOverheadMs: null, errorRate: 0, pinned: false, cooldownMs: 0,
  };
}

// A test snapshot with the given worker pids and replica pids per module (fraud, recommend, pricing).
export function snapWith({ workers, replicas }: { workers: number[]; replicas: Record<string, number[]> }): Snapshot {
  const names = ["fraud", "recommend", "pricing"];
  const processes: ProcessView[] = [
    ...workers.map((pid, i) => ({ pid, kind: "worker" as const, id: i, state: "ready", cpuPct: 20, rssBytes: 80e6 })),
    ...Object.entries(replicas).flatMap(([m, pids]) => pids.map((pid, index) => ({ pid, kind: "replica" as const, module: m, index, port: 7101 + index, state: "ready", cpuPct: 10, rssBytes: 30e6 }))),
  ];
  const modules = Object.fromEntries(names.map((n) => [n, mod(n, replicas[n] || [])]));
  return {
    v: 1, at: 1000, scenario: null, rate: 100, slo: { p99Ms: 150, ok: true },
    e2e: { p50: 5, p95: 8, p99: 10, ratePerS: 100, errorRate: 0, shedPerS: 0, shedTotal: 0 },
    worker: { cpu: 0.2, loopLagP99Ms: 2, rssTotalBytes: 80e6 },
    placement: { workers: Math.max(1, workers.length), modules: Object.fromEntries(names.map((n) => [n, modules[n].mode === "extracted" ? { mode: "extracted" as const, replicas: modules[n].replicas } : { mode: "embedded" as const }])) },
    inFlight: false, processes, modules, decisions: [], advice: [], migrations: [], pins: [], autopilot: "policy",
    architect: { enabled: false, provider: null, model: null, transcript: [], quota: null }, parity: {}, results: [], loadScale: 1,
  };
}
