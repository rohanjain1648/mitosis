// Topology changes as biology: a split is mitosis, a merge is fusion; cells ease to their places and fade in or out.
import type { Cell } from "./layout";

export type Transition =
  | { kind: "mitosis" | "fusion"; module: string; from: string; to: string }
  | { kind: "spawn"; to: string }
  | { kind: "die"; from: string };

const hasNucleus = (c: Cell, m: string) => c.kind === "worker" && c.nuclei.some((n) => n.module === m);

export function diffTopology(prev: Cell[], next: Cell[]): Transition[] {
  const prevIds = new Set(prev.map((c) => c.id));
  const nextIds = new Set(next.map((c) => c.id));
  const out: Transition[] = [];
  for (const c of next) {
    if (prevIds.has(c.id)) continue;
    // A new replica whose module was embedded before split off a worker.
    const parent = c.kind === "replica" && c.module ? prev.find((p) => hasNucleus(p, c.module!)) : undefined;
    out.push(parent ? { kind: "mitosis", module: c.module!, from: parent.id, to: c.id } : { kind: "spawn", to: c.id });
  }
  for (const c of prev) {
    if (nextIds.has(c.id)) continue;
    // A replica whose module is embedded afterwards fused into a worker.
    const host = c.kind === "replica" && c.module ? next.find((n) => hasNucleus(n, c.module!)) : undefined;
    out.push(host ? { kind: "fusion", module: c.module!, from: c.id, to: host.id } : { kind: "die", from: c.id });
  }
  return out;
}

export const FADE_MS = 700;
export const DIVIDE_MS = 1400;

export type Shown = Cell & { alpha: number };
export type Live = Transition & { start: number; progress: number; a?: Shown; b?: Shown };

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

// Keeps what is on screen: cells keep easing toward their latest layout, departed cells fade out,
// and each mitosis or fusion plays once.
export class Animator {
  private shown = new Map<string, { cell: Cell; from: Cell; moveAt: number; bornAt: number; diedAt?: number }>();
  private transitions: (Transition & { start: number })[] = [];
  private last: Cell[] = [];

  update(cells: Cell[], now: number) {
    const changes = this.last.length ? diffTopology(this.last, cells) : [];
    for (const t of changes) if (t.kind === "mitosis" || t.kind === "fusion") this.transitions.push({ ...t, start: now });
    const ids = new Set(cells.map((c) => c.id));
    for (const c of cells) {
      const s = this.shown.get(c.id);
      if (!s || s.diedAt != null) {
        // A daughter cell starts on its parent so it visibly moves out.
        const parent = changes.find((t) => t.kind === "mitosis" && t.to === c.id) as { from: string } | undefined;
        const origin = parent && this.shown.get(parent.from)?.cell;
        const from = origin ? { ...c, x: origin.x, y: origin.y } : c;
        this.shown.set(c.id, { cell: c, from, moveAt: now, bornAt: now });
      } else if (s.cell.x !== c.x || s.cell.y !== c.y || s.cell.r !== c.r) {
        this.shown.set(c.id, { ...s, from: this.position(s, now), cell: c, moveAt: now });
      } else {
        s.cell = c;
      }
    }
    for (const [id, s] of this.shown) if (!ids.has(id) && s.diedAt == null) s.diedAt = now;
    this.last = cells;
  }

  private position(s: { cell: Cell; from: Cell; moveAt: number }, now: number): Cell {
    const t = ease(Math.min(1, (now - s.moveAt) / DIVIDE_MS));
    const lerp = (a: number, b: number) => a + (b - a) * t;
    const dx = lerp(s.from.x, s.cell.x) - s.cell.x, dy = lerp(s.from.y, s.cell.y) - s.cell.y;
    return { ...s.cell, x: s.cell.x + dx, y: s.cell.y + dy, r: lerp(s.from.r, s.cell.r), nuclei: s.cell.nuclei.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy })) };
  }

  frame(now: number): { cells: Shown[]; transitions: Live[] } {
    const cells: Shown[] = [];
    for (const [id, s] of this.shown) {
      const fadeIn = Math.min(1, Math.max(0, (now - s.bornAt) / FADE_MS));
      const fadeOut = s.diedAt == null ? 1 : 1 - (now - s.diedAt) / FADE_MS;
      if (fadeOut <= 0) { this.shown.delete(id); continue; }
      cells.push({ ...this.position(s, now), alpha: Math.min(fadeIn, fadeOut) });
    }
    this.transitions = this.transitions.filter((t) => now - t.start < DIVIDE_MS);
    const byId = new Map(cells.map((c) => [c.id, c]));
    const transitions = this.transitions.map((t) => ({ ...t, progress: Math.max(0, (now - t.start) / DIVIDE_MS), a: byId.get((t as any).from), b: byId.get((t as any).to) }));
    return { cells, transitions };
  }
}
