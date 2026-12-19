import { describe, expect, it } from "vitest";
import { outcomeFor } from "./status";

const r = (at: number, op: string, message: string) => ({ at, op, ok: true, message });

describe("outcomeFor", () => {
  it("settles a pending request only with a result of the same operation", () => {
    const results = [r(1500, "runScenario", "scenario steady started")];
    expect(outcomeFor({ op: "splitModule", since: 1000 }, results)).toBeUndefined();
    const later = [r(1800, "splitModule", "fraud split into 2"), ...results];
    expect(outcomeFor({ op: "splitModule", since: 1000 }, later)?.message).toBe("fraud split into 2");
  });

  it("ignores results from before the request", () => {
    expect(outcomeFor({ op: "splitModule", since: 2000 }, [r(1500, "splitModule", "old")])).toBeUndefined();
  });

  it("picks the oldest matching result after the request (the one it caused), not a later repeat", () => {
    const results = [r(3000, "mergeModule", "second"), r(2500, "mergeModule", "first")];
    expect(outcomeFor({ op: "mergeModule", since: 2000 }, results)?.message).toBe("first");
  });
});
