import { useEffect } from "react";
import type { Act } from "./graft";

// Stream shortcuts: 1 steady, 2 flash sale, 3 night, 4 chaos, R reset. Ignored while typing.
export const KEYMAP: Record<string, string> = { "1": "steady", "2": "flash-sale", "3": "night", "4": "chaos" };

export function useKeys(act: Act, report: (what: string, p: Promise<{ ok: boolean; message: string }>) => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || el.closest("input, textarea, select")) return;
      if (KEYMAP[e.key]) report(KEYMAP[e.key], act.runScenario(KEYMAP[e.key]));
      else if (e.key === "r" || e.key === "R") report("reset", act.reset());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [act, report]);
}
