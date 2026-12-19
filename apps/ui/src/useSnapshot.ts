import { useEffect, useRef, useState } from "react";
import { getSnapshot } from "./graft";
import { Series } from "./series";
import type { Snapshot } from "./types";

// Polls getSnapshot() at most once in flight; reports disconnected after 3 failures in a row.
export function useSnapshot(intervalMs = 100) {
  const series = useRef(new Series(1800)).current;
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  useEffect(() => {
    let busy = false;
    let failures = 0;
    let alive = true;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const s = await getSnapshot();
        if (!alive) return;
        failures = 0;
        series.push(s.at, { served: s.e2e.ratePerS ?? 0, offered: s.rate ?? 0, p99: s.e2e.p99 ?? 0 });
        setSnap(s);
        setConnected(true);
        setLastError(null);
      } catch (e: any) {
        failures += 1;
        setLastError(e?.message || String(e));
        if (failures >= 3) setConnected(false);
      } finally {
        busy = false;
      }
    };
    const id = setInterval(tick, intervalMs);
    tick();
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [intervalMs, series]);
  return { snap, series, connected, lastError };
}
