import { useCallback, useState } from "react";
import { act, type Result } from "./graft";
import { useSnapshot } from "./useSnapshot";
import { useKeys } from "./keys";
import { Header } from "./panels/Header";
import { Controls } from "./panels/Controls";
import { Architect } from "./panels/Architect";
import { ZeroGlue } from "./panels/ZeroGlue";
import { TimeSeries } from "./charts/TimeSeries";
import { Specimen } from "./Specimen";

export function App() {
  const { snap, series, connected, lastError } = useSnapshot(100);
  const [status, setStatus] = useState<{ what: string; ok: boolean; message: string; since: number; pending?: boolean } | null>(null);
  const report = useCallback((what: string, p: Promise<Result>) => {
    const since = Date.now() - 1000;
    setStatus({ what, ok: true, message: "working", since, pending: true });
    p.then((r) => setStatus({ what, ok: r.ok, message: r.message, since, pending: r.pending }));
  }, []);
  // A pending request settles when the control plane reports its outcome in the snapshot.
  const outcome = status?.pending ? snap?.results?.find((r) => r.at >= status.since) : undefined;
  const shown = outcome ? { ...status!, ok: outcome.ok, message: outcome.message } : status;
  useKeys(act, report);
  return (
    <div className="stage">
      <Header snap={snap} connected={connected} lastError={lastError} />
      <Controls snap={snap} act={act} report={report} />
      <main className="field" aria-label="Process topology">
        <Specimen snap={snap} act={act} report={report} />
      </main>
      <Architect snap={snap} act={act} report={report} />
      <TimeSeries series={series} at={snap?.at ?? 0} decisions={snap?.decisions ?? []} sloMs={snap?.slo.p99Ms ?? 150} />
      <ZeroGlue snap={snap} />
      <p className={`status ${shown && !shown.ok ? "alarm" : ""}`} role="status" aria-live="polite">
        {shown ? `${shown.what}: ${shown.message}` : connected ? "Keys: 1 steady, 2 flash sale, 3 night, 4 chaos, R reset" : lastError ? `Waiting for the control plane on :7000 (${lastError})` : "Connecting to the control plane on :7000"}
      </p>
    </div>
  );
}
