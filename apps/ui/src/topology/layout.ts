// Where each OS process sits in the field: workers left of centre, replicas grouped by module on the right.
import type { Snapshot } from "../types";

export type Nucleus = { module: string; language: string; x: number; y: number; heat: number };
export type Cell = { id: string; kind: "worker" | "replica"; module?: string; port?: number; x: number; y: number; r: number; nuclei: Nucleus[] };

// Logical field coordinates; the renderer scales them to the canvas.
export const VIEW = { w: 1000, h: 690 };
const WORKER_X = 320;
const REPLICA_X0 = 625;
const REPLICA_STEP = 50;
const REPLICA_R = 22;
const CHECKOUT = { module: "checkout", language: "node" };

const clamp01 = (v: number | null | undefined) => Math.max(0, Math.min(1, v ?? 0));

type Proc = { id: string; kind: "worker" | "replica"; order: number; module?: string; port?: number };

function processesOf(snap: Snapshot): Proc[] {
  const live = snap.processes.filter((p) => p.state !== "dead");
  if (live.some((p) => p.kind === "worker")) {
    return live.map((p) => ({ id: String(p.pid), kind: p.kind, order: p.kind === "worker" ? p.id ?? p.pid : p.index ?? 0, module: p.module, port: p.port }));
  }
  // The sampler has not reported yet: draw the placement instead.
  const out: Proc[] = Array.from({ length: Math.max(1, snap.placement.workers) }, (_, i) => ({ id: `worker-${i}`, kind: "worker" as const, order: i }));
  for (const [m, pl] of Object.entries(snap.placement.modules)) {
    if (pl.mode !== "extracted") continue;
    for (let i = 0; i < (pl.replicas ?? 1); i++) out.push({ id: `${m}-${i}`, kind: "replica", order: i, module: m, port: snap.modules[m]?.ports[i] });
  }
  return out;
}

function workerSlots(n: number) {
  const r = Math.min(165, (VIEW.h / n) * 0.44);
  return Array.from({ length: n }, (_, i) => ({ x: WORKER_X, y: (VIEW.h * (i + 1)) / (n + 1), r }));
}

// Assign slots so retained cells keep the slot nearest where they were; newcomers take what is left.
function assign<T extends { id: string }>(items: T[], slots: { x: number; y: number }[], prev: Map<string, Cell>) {
  const free = slots.map((_, i) => i);
  const out = new Map<string, number>();
  for (const it of items) {
    const p = prev.get(it.id);
    if (!p) continue;
    let best = -1, bestD = Infinity;
    for (const i of free) { const d = (slots[i].x - p.x) ** 2 + (slots[i].y - p.y) ** 2; if (d < bestD) { bestD = d; best = i; } }
    if (best >= 0) { out.set(it.id, best); free.splice(free.indexOf(best), 1); }
  }
  for (const it of items) if (!out.has(it.id)) out.set(it.id, free.shift()!);
  return out;
}

export function layoutCells(snap: Snapshot, prev: Cell[] = []): Cell[] {
  const procs = processesOf(snap);
  const before = new Map(prev.map((c) => [c.id, c]));
  const cells: Cell[] = [];

  const workers = procs.filter((p) => p.kind === "worker").sort((a, b) => a.order - b.order);
  const slots = workerSlots(workers.length);
  const at = assign(workers, slots, before);
  const embedded = Object.keys(snap.modules).sort().filter((m) => snap.modules[m].mode === "embedded");
  for (const w of workers) {
    const s = slots[at.get(w.id)!];
    const members = [CHECKOUT, ...embedded.map((m) => ({ module: m, language: snap.modules[m].language }))];
    const nuclei = members.map((n, i) => {
      // Checkout sits at the centre; embedded modules orbit it.
      const k = members.length - 1;
      const a = -Math.PI / 2 + (2 * Math.PI * (i - 1)) / Math.max(1, k);
      const d = i === 0 ? 0 : s.r * 0.52;
      const heat = n.module === "checkout" ? clamp01(snap.worker.cpu) : clamp01(snap.modules[n.module].busyShare);
      return { module: n.module, language: n.language, x: s.x + d * Math.cos(a), y: s.y + d * Math.sin(a), heat };
    });
    cells.push({ id: w.id, kind: "worker", x: s.x, y: s.y, r: s.r, nuclei });
  }

  const groups = [...new Set(procs.filter((p) => p.kind === "replica").map((p) => p.module!))].sort();
  groups.forEach((m, g) => {
    const y = (VIEW.h * (g + 1)) / (groups.length + 1);
    const reps = procs.filter((p) => p.kind === "replica" && p.module === m).sort((a, b) => a.order - b.order);
    // Replica slots follow the replica index, which survives respawns; spare slots absorb a migration's overlap.
    const slotsHere = Array.from({ length: Math.max(6, reps.length) }, (_, j) => ({ x: REPLICA_X0 + REPLICA_STEP * j, y }));
    const placed = assign(reps, slotsHere, before);
    for (const r of reps) {
      const s = slotsHere[placed.get(r.id)!];
      const heat = clamp01(snap.modules[m]?.replicaUtil);
      cells.push({ id: r.id, kind: "replica", module: m, port: r.port, x: s.x, y: s.y, r: REPLICA_R, nuclei: [{ module: m, language: snap.modules[m]?.language ?? "node", x: s.x, y: s.y, heat }] });
    }
  });
  return cells;
}

// The cell whose membrane contains the point, if any (workers first: they are larger).
export function cellAt(cells: Cell[], x: number, y: number): Cell | undefined {
  return cells.find((c) => (c.x - x) ** 2 + (c.y - y) ** 2 <= c.r ** 2);
}

export function nucleusAt(cells: Cell[], x: number, y: number, radius = 18): { cell: Cell; nucleus: Nucleus } | undefined {
  for (const cell of cells) for (const nucleus of cell.nuclei) if ((nucleus.x - x) ** 2 + (nucleus.y - y) ** 2 <= radius ** 2) return { cell, nucleus };
  return undefined;
}
