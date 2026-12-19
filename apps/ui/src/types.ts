// The v:1 snapshot from Mitosis.getSnapshot() (control plane, Task 20).
export type Mode = "embedded" | "extracted";
export type ModuleView = {
  language: string; runtime: string; classes: string[]; mode: Mode; replicas: number; ports: number[];
  callP99Ms: number | null; callP50Ms: number | null; ratePerS: number | null; serviceMs: number | null;
  busyShare: number | null; projectedShare: number | null; replicaUtil: number | null; hopOverheadMs: number | null;
  errorRate: number | null; pinned: boolean; cooldownMs: number;
};
export type ProcessView = { pid: number; kind: "worker" | "replica"; id?: number; module?: string; index?: number; port?: number; state: string; cpuPct: number | null; rssBytes: number | null };
export type Decision = { id: string; at: number; actor: string; kind: string; module?: string; replicas?: number; reason?: string; expected?: string; dropped?: number; durationMs?: number; error?: string; observed?: { p99Before: number; p99After: number; tputBefore: number; tputAfter: number } };
export type Advice = { id: string; module: string; kind: string; replicas?: number; rationale?: string; expected?: string };
export type Migration = { id: string; actor: string; reason?: string; durationMs: number; dropped: number; errors?: number };
export type TranscriptEntry = { id: string; at: number; kind: string; role: string; text: string; askId?: string; latencyMs?: number; tokens?: { input: number; output: number } };
export type Snapshot = {
  v: 1; at: number; scenario: string | null; rate: number;
  slo: { p99Ms: number; ok: boolean };
  e2e: { p50: number | null; p95: number | null; p99: number | null; ratePerS: number | null; errorRate: number | null; shedPerS: number | null; shedTotal: number; lostTotal?: number };
  worker: { cpu: number | null; loopLagP99Ms: number | null; rssTotalBytes: number | null };
  placement: { workers: number; modules: Record<string, { mode: Mode; replicas?: number }> };
  inFlight: boolean; processes: ProcessView[]; modules: Record<string, ModuleView>;
  decisions: Decision[]; advice: Advice[]; migrations: Migration[]; pins: string[];
  autopilot: string;
  architect: { enabled: boolean; provider: string | null; model: string | null; transcript: TranscriptEntry[]; quota: { remainingRequests: number | null; remainingTokens: number | null; callsLeft: number } | null };
  parity: Record<string, boolean>;
  results: { at: number; op: string; ok: boolean; message: string }[];
  loadScale: number;
};
