import type { Act, Result } from "./graft";
import type { Snapshot } from "./types";
import { stainOf, pct } from "./format";

// Interim specimen view (DOM): one membrane per OS process, nuclei inside. Task 23 replaces it with the canvas topology.
export function Specimen({ snap }: { snap: Snapshot | null; act: Act; report: (w: string, p: Promise<Result>) => void }) {
  if (!snap) return <div className="eyepiece"><p className="empty">Focusing…</p></div>;
  const embedded = Object.entries(snap.modules).filter(([, m]) => m.mode === "embedded");
  return (
    <div className="eyepiece">
      <div className="cells">
        {snap.processes.filter((p) => p.kind === "worker").map((w) => (
          <div className="cell worker" key={w.pid}>
            <span className="cell-label">worker {w.pid}</span>
            <span className="nucleus" style={{ ["--stain" as any]: stainOf("node") }}>checkout</span>
            {embedded.map(([name, m]) => <span key={name} className="nucleus" style={{ ["--stain" as any]: stainOf(m.language) }}>{name} {pct(m.busyShare)}</span>)}
          </div>
        ))}
        {snap.processes.filter((p) => p.kind === "replica").map((r) => (
          <div className="cell replica" key={r.pid}>
            <span className="cell-label">:{r.port}</span>
            <span className="nucleus" style={{ ["--stain" as any]: stainOf(snap.modules[r.module!]?.language) }}>{r.module}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
