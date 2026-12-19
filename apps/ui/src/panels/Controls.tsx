import { useEffect, useState } from "react";
import type { Act, Result } from "../graft";
import type { Snapshot } from "../types";

type Report = (what: string, p: Promise<Result>) => void;
const SCENARIOS: [string, string, string][] = [["steady", "Steady", "1"], ["flash-sale", "Flash sale", "2"], ["night", "Night", "3"], ["chaos", "Chaos", "4"]];
const FAULTS: [string, string][] = [["kill-replica", "Kill a replica"], ["slow-replica", "Slow replicas by 20 ms"], ["clear", "Clear faults"]];

export function Controls({ snap, act, report }: { snap: Snapshot | null; act: Act; report: Report }) {
  const [load, setLoad] = useState(140);
  const [faultModule, setFaultModule] = useState("fraud");
  const [dragging, setDragging] = useState(false);
  useEffect(() => { if (snap && !dragging) setLoad(Math.round(snap.rate)); }, [snap?.rate, dragging]);
  const modules = snap ? Object.keys(snap.modules) : ["fraud", "pricing", "recommend"];
  return (
    <section className="controls" aria-label="Load and scenarios">
      <label className="load">
        <span>Load <b>{load}</b> orders/s</span>
        <input type="range" min={0} max={1000} step={10} value={load}
          onPointerDown={() => setDragging(true)}
          onChange={(e) => setLoad(Number(e.target.value))}
          onPointerUp={() => { setDragging(false); report(`load ${load}/s`, act.setLoad(load)); }}
          onKeyUp={(e) => { if (e.key.startsWith("Arrow")) report(`load ${load}/s`, act.setLoad(load)); }} />
      </label>
      {snap && Math.abs((snap.loadScale ?? 1) - 1) > 0.05 && (
        <p className="note">Scenario rates are scaled ×{snap.loadScale.toFixed(2)} to this machine's measured speed.</p>
      )}
      <div className="scenarios">
        {SCENARIOS.map(([name, label, key]) => (
          <button key={name} className={snap?.scenario === name ? "on" : ""} onClick={() => report(label, act.runScenario(name))}>
            {label} <kbd>{key}</kbd>
          </button>
        ))}
      </div>
      <details className="faults">
        <summary>Inject a fault</summary>
        <select value={faultModule} onChange={(e) => setFaultModule(e.target.value)} aria-label="Module">
          {modules.map((m) => <option key={m}>{m}</option>)}
        </select>
        {FAULTS.map(([kind, label]) => (
          <button key={kind} onClick={() => report(`${label} (${faultModule})`, act.injectFault(faultModule, kind))}>{label}</button>
        ))}
      </details>
      <button className="reset" onClick={() => report("reset", act.reset())}>Reset the demo <kbd>R</kbd></button>
    </section>
  );
}
