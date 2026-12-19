import type { Snapshot } from "../types";
import { ms, mb, pct } from "../format";

// The slide label: specimen name, then live readings.
export function Header({ snap, connected, lastError }: { snap: Snapshot | null; connected: boolean; lastError: string | null }) {
  const served = snap?.e2e.ratePerS ?? 0;
  const p99 = served > 0 ? snap?.e2e.p99 ?? null : null; // no successful orders: no latency to show
  const ok = snap?.slo.ok ?? true;
  const shed = snap?.e2e.shedPerS ?? 0;
  return (
    <header className="label">
      <h1 className="wordmark">Mitosis</h1>
      <div className="readings">
        <span className="reading">
          <span className="r-key">scenario</span>
          <span className="r-val" data-testid="scenario">{snap?.scenario ?? "–"}</span>
        </span>
        <span className="reading">
          <span className="r-key">orders/s served of offered</span>
          <span className="r-val">
            <b data-testid="header-rate">{snap ? Math.round(snap.e2e.ratePerS ?? 0) : 0}</b>
            <small> / {snap ? Math.round(snap.rate) : 0}</small>
          </span>
        </span>
        <span className={`reading ${ok ? "" : "alarm"}`}>
          <span className="r-key">p99, SLO {snap?.slo.p99Ms ?? 150} ms</span>
          <span className="r-val">{ms(p99)} <small>{ok ? "within" : "over"}</small></span>
        </span>
        <span className="reading">
          <span className="r-key">errors</span>
          <span className="r-val">{pct(snap?.e2e.errorRate ?? 0, 1)}</span>
        </span>
        <span className={`reading ${shed > 0 ? "alarm" : ""}`} title="Orders turned away at the door because every worker was full (overload), and orders lost on a crashed worker. Migrations are counted separately.">
          <span className="r-key">orders/s shed at the door</span>
          <span className="r-val" data-testid="header-shed">{Math.round(shed)} <small>{(snap?.e2e.shedTotal ?? 0) + (snap?.e2e.lostTotal ?? 0)} total</small></span>
        </span>
        <span className="reading">
          <span className="r-key">memory, all processes</span>
          <span className="r-val">{mb(snap?.worker.rssTotalBytes)}</span>
        </span>
      </div>
      <span className={`link ${connected ? "up" : "down"}`} data-testid="snapshot-at" data-at={snap?.at ?? 0} title={lastError ?? "live"}>
        {connected ? "live" : lastError ? "reconnecting" : "connecting"}
      </span>
    </header>
  );
}
