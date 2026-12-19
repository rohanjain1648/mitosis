import { describe, expect, it } from "vitest";
import { layoutCells } from "./layout";
import { diffTopology, Animator } from "./anim";
import { snapWith } from "./fixtures";

describe("diffTopology", () => {
  it("split produces a mitosis transition", () => {
    const before = layoutCells(snapWith({ workers: [101], replicas: {} }));
    const after = layoutCells(snapWith({ workers: [102], replicas: { fraud: [201, 202] } }), before);
    const t = diffTopology(before, after);
    expect(t.filter((x) => x.kind === "mitosis")).toEqual([
      { kind: "mitosis", module: "fraud", from: "101", to: "201" },
      { kind: "mitosis", module: "fraud", from: "101", to: "202" },
    ]);
    expect(t).toContainEqual({ kind: "spawn", to: "102" });
    expect(t).toContainEqual({ kind: "die", from: "101" });
  });

  it("merge produces a fusion transition", () => {
    const before = layoutCells(snapWith({ workers: [102], replicas: { fraud: [201, 202] } }));
    const after = layoutCells(snapWith({ workers: [103], replicas: {} }), before);
    const t = diffTopology(before, after);
    expect(t.filter((x) => x.kind === "fusion")).toEqual([
      { kind: "fusion", module: "fraud", from: "201", to: "103" },
      { kind: "fusion", module: "fraud", from: "202", to: "103" },
    ]);
  });

  it("scaling up spawns a replica without a mitosis", () => {
    const before = layoutCells(snapWith({ workers: [101], replicas: { fraud: [201] } }));
    const after = layoutCells(snapWith({ workers: [101], replicas: { fraud: [201, 202] } }), before);
    expect(diffTopology(before, after)).toEqual([{ kind: "spawn", to: "202" }]);
  });

  it("an unchanged topology has no transitions", () => {
    const cells = layoutCells(snapWith({ workers: [101], replicas: { fraud: [201] } }));
    expect(diffTopology(cells, cells)).toEqual([]);
  });
});

describe("Animator", () => {
  it("eases displayed cells toward their targets and fades dead cells out", () => {
    const a = new Animator();
    const one = layoutCells(snapWith({ workers: [101], replicas: { fraud: [201] } }));
    a.update(one, 0);
    const born = a.frame(0).cells.find((c) => c.id === "201")!;
    expect(born.alpha).toBe(0);
    expect(a.frame(2000).cells.find((c) => c.id === "201")!.alpha).toBeCloseTo(1, 2);
    a.update(layoutCells(snapWith({ workers: [101], replicas: {} }), one), 2000);
    expect(a.frame(2000).cells.some((c) => c.id === "201")).toBe(true);
    expect(a.frame(5000).cells.some((c) => c.id === "201")).toBe(false);
  });

  it("keeps a mitosis transition alive for its duration only", () => {
    const a = new Animator();
    a.update(layoutCells(snapWith({ workers: [101], replicas: {} })), 0);
    a.update(layoutCells(snapWith({ workers: [102], replicas: { fraud: [201] } })), 100);
    expect(a.frame(200).transitions.some((t) => t.kind === "mitosis")).toBe(true);
    expect(a.frame(100 + 5000).transitions).toEqual([]);
  });
});
