import { test, expect } from "vitest";
import { Series } from "./series";

test("Series keeps the last 1800 points", () => {
  const s = new Series();
  for (let i = 0; i < 2000; i++) s.push(i * 100, { rate: i });
  expect(s.length).toBe(1800);
  const all = s.window(Infinity);
  expect(all.length).toBe(1800);
  expect(all[0].t).toBe(200 * 100);
  expect(all[all.length - 1].v.rate).toBe(1999);
});

test("Series.window(60000) returns only the points from the last minute", () => {
  const s = new Series(5000);
  for (let t = 0; t <= 180000; t += 100) s.push(t, { p99: t / 1000 });
  const w = s.window(60000);
  expect(w[0].t).toBe(120000);
  expect(w[w.length - 1].t).toBe(180000);
  expect(w.every((p) => p.t >= 120000)).toBe(true);
});

test("Series ignores points that go back in time (a restarted control plane resets it)", () => {
  const s = new Series(10);
  s.push(1000, { a: 1 });
  s.push(2000, { a: 2 });
  s.push(500, { a: 3 });
  expect(s.window(Infinity).map((p) => p.t)).toEqual([500]);
});
