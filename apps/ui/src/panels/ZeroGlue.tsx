import type { Snapshot } from "../types";

// Integration code written for every boundary move: none. Everything else is counted, not claimed.
export function ZeroGlue({ snap }: { snap: Snapshot | null }) {
  const migrations = (snap?.migrations ?? []).filter((m) => m.actor !== "boot");
  const dropped = migrations.reduce((s, m) => s + (m.dropped || 0), 0);
  const parity = snap ? Object.values(snap.parity) : [];
  return (
    <section className="glue" aria-label="Zero glue">
      <div className="glue-zero"><b>0</b><span>integration lines written</span></div>
      <dl>
        <div><dt>boundary moves</dt><dd>{migrations.length}</dd></div>
        <div><dt>orders dropped by migrations</dt><dd className={dropped ? "alarm" : ""}>{dropped}</dd></div>
        <div><dt>results identical in every placement</dt><dd>{parity.length ? (parity.every(Boolean) ? "yes" : "no") : "–"}</dd></div>
      </dl>
      <button className="mcp" onClick={() => navigator.clipboard?.writeText("http://localhost:7000/mcp")} title="Copy the MCP endpoint">MCP endpoint: localhost:7000/mcp</button>
    </section>
  );
}
