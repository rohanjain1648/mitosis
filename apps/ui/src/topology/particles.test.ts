import { describe, expect, it } from "vitest";
import { particleColor, emit, PARTICLES_PER_ORDER } from "./particles";

describe("particles", () => {
  it("colour follows call p99: green under 5 ms, amber under 50 ms, red from 50 ms", () => {
    expect(particleColor(4.9)).toBe("green");
    expect(particleColor(5)).toBe("amber");
    expect(particleColor(49.9)).toBe("amber");
    expect(particleColor(50)).toBe("red");
    expect(particleColor(null)).toBe("green");
  });

  it("emission is proportional to the module's rate, carrying fractions between frames", () => {
    let carry = 0, total = 0;
    for (let i = 0; i < 60; i++) { const r = emit(300, 1000 / 60, carry); total += r.n; carry = r.carry; }
    expect(total).toBe(Math.round(300 * PARTICLES_PER_ORDER));
    let c2 = 0, t2 = 0;
    for (let i = 0; i < 60; i++) { const r = emit(600, 1000 / 60, c2); t2 += r.n; c2 = r.carry; }
    expect(t2).toBe(2 * total);
  });

  it("emits nothing for an idle module", () => {
    expect(emit(0, 16, 0)).toEqual({ n: 0, carry: 0 });
    expect(emit(null, 16, 0.5)).toEqual({ n: 0, carry: 0 });
  });
});
