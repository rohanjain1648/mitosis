// The browser talks to the control plane only through its generated Graft (no REST client, no DTOs).
import { GraftConfig, Mitosis } from "@mitosis-graft/facade-0";
import type { Snapshot } from "./types";

export type Result = { ok: boolean; message: string; pending?: boolean; op?: string; [k: string]: unknown };

export function configureGraft(host = (import.meta as any).env?.VITE_MITOSIS_WS || "ws://localhost:7000/ws") {
  GraftConfig.host = host;
  GraftConfig.stateless = true;
}

const parse = (s: unknown): any => (typeof s === "string" ? JSON.parse(s) : s);

export async function getSnapshot(): Promise<Snapshot> {
  const snap = parse(await Mitosis.getSnapshot());
  if (!snap || snap.v !== 1) throw new Error(snap?.message || "the control plane is still booting");
  return snap as Snapshot;
}

const UI = "dragged in the UI";
// Async facade methods come back over the Graft as a reference to the remote Promise, not its value:
// the call was accepted, and its outcome appears in the next snapshot's `results`.
const call = async (op: string, p: Promise<unknown>): Promise<Result> => {
  try {
    const r = await p;
    if (typeof r !== "string") return { ok: true, message: "requested", pending: true, op };
    return parse(r) as Result;
  } catch (e: any) {
    return { ok: false, message: e?.message || String(e) };
  }
};

export const act = {
  split: (module: string, replicas: number, reason = UI) => call("splitModule", Mitosis.splitModule(module, replicas, reason)),
  merge: (module: string, reason = UI) => call("mergeModule", Mitosis.mergeModule(module, reason)),
  scale: (module: string, replicas: number, reason = "changed in the UI") => call("scaleModule", Mitosis.scaleModule(module, replicas, reason)),
  setLoad: (ordersPerSecond: number) => call("setLoad", Mitosis.setLoad(ordersPerSecond)),
  runScenario: (name: string) => call("runScenario", Mitosis.runScenario(name)),
  setAutopilot: (mode: string) => call("setAutopilot", Mitosis.setAutopilot(mode)),
  injectFault: (module: string, kind: string) => call("injectFault", Mitosis.injectFault(module, kind)),
  acceptAdvice: (id: string) => call("acceptAdvice", Mitosis.acceptAdvice(id)),
  pin: (module: string, reason = "pinned in the UI") => call("pinModule", Mitosis.pinModule(module, reason)),
  unpin: (module: string) => call("unpinModule", Mitosis.unpinModule(module)),
  ask: (question: string) => call("askArchitect", Mitosis.askArchitect(question)),
  reset: () => call("resetDemo", Mitosis.resetDemo()),
};
export type Act = typeof act;
