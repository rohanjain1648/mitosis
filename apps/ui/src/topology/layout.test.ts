import { describe, expect, it } from "vitest";
import { layoutCells } from "./layout";
import { snapWith } from "./fixtures";

describe("layoutCells", () => {
  it("layout is stable for the same pids", () => {
    const snap = snapWith({ workers: [101], replicas: { fraud: [201, 202] } });
    const a = layoutCells(snap);
    const b = layoutCells(snapWith({ workers: [101], replicas: { fraud: [201, 202] } }), a);
    expect(b.map((c) => [c.id, c.x, c.y, c.r])).toEqual(a.map((c) => [c.id, c.x, c.y, c.r]));
  });

  it("puts workers left of replicas and groups replicas by module", () => {
    const cells = layoutCells(snapWith({ workers: [101], replicas: { fraud: [201, 202], recommend: [301] } }));
    const worker = cells.find((c) => c.kind === "worker")!;
    const reps = cells.filter((c) => c.kind === "replica");
    expect(reps.every((r) => r.x > worker.x)).toBe(true);
    const fraudY = reps.filter((r) => r.module === "fraud").map((r) => r.y);
    expect(new Set(fraudY).size).toBe(1);
    expect(reps.find((r) => r.module === "recommend")!.y).not.toBe(fraudY[0]);
  });

  it("gives a worker one nucleus per embedded module plus the checkout flow", () => {
    const cells = layoutCells(snapWith({ workers: [101], replicas: { fraud: [201] } }));
    const worker = cells.find((c) => c.kind === "worker")!;
    expect(worker.nuclei.map((n) => n.module).sort()).toEqual(["checkout", "pricing", "recommend"]);
    expect(cells.find((c) => c.id === "201")!.nuclei.map((n) => n.module)).toEqual(["fraud"]);
  });

  it("a retained cell keeps its place when a neighbour arrives", () => {
    const before = layoutCells(snapWith({ workers: [101], replicas: { fraud: [201] } }));
    const after = layoutCells(snapWith({ workers: [101], replicas: { fraud: [201, 202] } }), before);
    const pick = (cs: typeof before, id: string) => cs.find((c) => c.id === id)!;
    expect([pick(after, "201").x, pick(after, "201").y]).toEqual([pick(before, "201").x, pick(before, "201").y]);
    expect([pick(after, "101").x, pick(after, "101").y]).toEqual([pick(before, "101").x, pick(before, "101").y]);
  });

  it("falls back to the placement when the sampler has no processes yet", () => {
    const snap = snapWith({ workers: [], replicas: {} });
    snap.placement = { workers: 2, modules: { fraud: { mode: "extracted", replicas: 2 }, recommend: { mode: "embedded" }, pricing: { mode: "embedded" } } };
    snap.modules.fraud.mode = "extracted";
    const cells = layoutCells(snap);
    expect(cells.filter((c) => c.kind === "worker")).toHaveLength(2);
    expect(cells.filter((c) => c.kind === "replica" && c.module === "fraud")).toHaveLength(2);
  });

  it("nucleus heat is the module's busy share in a worker and its utilisation in a replica, clamped to 0..1", () => {
    const snap = snapWith({ workers: [101], replicas: { fraud: [201] } });
    snap.modules.recommend.busyShare = 0.3;
    snap.modules.fraud.replicaUtil = 1.7;
    const cells = layoutCells(snap);
    expect(cells.find((c) => c.id === "101")!.nuclei.find((n) => n.module === "recommend")!.heat).toBeCloseTo(0.3);
    expect(cells.find((c) => c.id === "201")!.nuclei[0].heat).toBe(1);
  });
});
