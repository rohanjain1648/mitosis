// Call particles: one dot per few orders, travelling from the checkout nucleus to the module that served the call.

export type Tint = "green" | "amber" | "red";
export const PARTICLES_PER_ORDER = 0.1;
export const PARTICLE_LIFE_MS = 650;
export const TINT: Record<Tint, string> = { green: "#b9f26b", amber: "#ffb547", red: "#ff5a5a" };

export function particleColor(p99: number | null): Tint {
  if (p99 == null || p99 < 5) return "green";
  return p99 < 50 ? "amber" : "red";
}

// Particles to emit this frame for a module serving `ratePerS`, with the fractional remainder carried over.
export function emit(ratePerS: number | null, dtMs: number, carry: number): { n: number; carry: number } {
  if (!ratePerS || ratePerS <= 0) return { n: 0, carry: 0 };
  const exact = (ratePerS * PARTICLES_PER_ORDER * dtMs) / 1000 + carry;
  // Round away float noise so 60 frames of 1/60 s emit exactly one second's worth.
  const n = Math.floor(exact + 1e-9);
  return { n, carry: exact - n };
}

export type Particle = { x0: number; y0: number; x1: number; y1: number; born: number; tint: Tint; bend: number };

export class ParticleField {
  private items: Particle[] = [];
  private carry = new Map<string, number>();

  // Emit for one module this frame, alternating across its targets (the replicas, or the in-worker nucleus).
  spawn(module: string, ratePerS: number | null, p99: number | null, dtMs: number, from: { x: number; y: number }[], to: { x: number; y: number }[], now: number) {
    if (!from.length || !to.length) return;
    const r = emit(ratePerS, dtMs, this.carry.get(module) ?? 0);
    this.carry.set(module, r.carry);
    const tint = particleColor(p99);
    for (let i = 0; i < r.n && this.items.length < 900; i++) {
      const a = from[(Math.random() * from.length) | 0];
      const b = to[(Math.random() * to.length) | 0];
      this.items.push({ x0: a.x, y0: a.y, x1: b.x, y1: b.y, born: now - Math.random() * (dtMs || 0), tint, bend: (Math.random() - 0.5) * 0.6 });
    }
  }

  live(now: number): Particle[] {
    this.items = this.items.filter((p) => now - p.born < PARTICLE_LIFE_MS);
    return this.items;
  }
}

// Position along a gently bent path (quadratic curve through an offset midpoint).
export function along(p: Particle, t: number): { x: number; y: number } {
  const mx = (p.x0 + p.x1) / 2 - (p.y1 - p.y0) * p.bend;
  const my = (p.y0 + p.y1) / 2 + (p.x1 - p.x0) * p.bend;
  const u = 1 - t;
  return { x: u * u * p.x0 + 2 * u * t * mx + t * t * p.x1, y: u * u * p.y0 + 2 * u * t * my + t * t * p.y1 };
}
