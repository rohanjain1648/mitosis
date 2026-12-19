import { useEffect, useRef } from "react";
import type { Series } from "../series";
import type { Decision } from "../types";

const WINDOW_MS = 180000;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Throughput (served vs offered) and p99 over 3 minutes, with decision markers. Plain canvas, redrawn per snapshot.
export function TimeSeries({ series, at, decisions, sloMs }: { series: Series; at: number; decisions: Decision[]; sloMs: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const pts = series.window(WINDOW_MS);
    if (pts.length < 2) return;
    const t1 = pts[pts.length - 1].t, t0 = t1 - WINDOW_MS;
    const pad = { l: 8, r: 44, t: 14, b: 16 };
    const X = (t: number) => pad.l + ((t - t0) / WINDOW_MS) * (w - pad.l - pad.r);
    const maxRate = Math.max(100, ...pts.map((p) => Math.max(p.v.offered, p.v.served))) * 1.1;
    const maxP99 = Math.max(sloMs * 2, Math.min(3000, Math.max(...pts.map((p) => p.v.p99)))) * 1.1;
    const Yr = (v: number) => h - pad.b - (v / maxRate) * (h - pad.t - pad.b);
    const Yp = (v: number) => h - pad.b - (Math.min(v, maxP99) / maxP99) * (h - pad.t - pad.b);
    const light = css("--light"), dim = css("--light-dim"), warn = css("--warn"), node = css("--stain-node");
    g.font = `11px ${css("--face")}`;
    // offered: a faint ceiling line
    g.strokeStyle = dim; g.setLineDash([3, 4]); g.lineWidth = 1; g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(X(p.t), Yr(p.v.offered)) : g.moveTo(X(p.t), Yr(p.v.offered)))); g.stroke(); g.setLineDash([]);
    // served: glowing area
    const grad = g.createLinearGradient(0, pad.t, 0, h - pad.b);
    grad.addColorStop(0, node + "55"); grad.addColorStop(1, node + "00");
    g.beginPath(); g.moveTo(X(pts[0].t), h - pad.b);
    pts.forEach((p) => g.lineTo(X(p.t), Yr(p.v.served))); g.lineTo(X(t1), h - pad.b); g.closePath(); g.fillStyle = grad; g.fill();
    g.strokeStyle = node; g.lineWidth = 1.5; g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(X(p.t), Yr(p.v.served)) : g.moveTo(X(p.t), Yr(p.v.served)))); g.stroke();
    // SLO and p99
    g.strokeStyle = warn + "66"; g.setLineDash([2, 6]); g.beginPath(); g.moveTo(pad.l, Yp(sloMs)); g.lineTo(w - pad.r, Yp(sloMs)); g.stroke(); g.setLineDash([]);
    g.fillStyle = warn; g.fillText(`SLO ${sloMs} ms`, w - pad.r + 4, Yp(sloMs) + 4);
    g.strokeStyle = warn; g.lineWidth = 1.25; g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(X(p.t), Yp(p.v.p99)) : g.moveTo(X(p.t), Yp(p.v.p99)))); g.stroke();
    // decision markers (snapshot time and decision time share the control plane's clock)
    // labels step down a row when they would collide with the previous one
    g.fillStyle = light;
    let lastEnd = -Infinity, row = 0;
    for (const d of decisions.slice().sort((a, b) => a.at - b.at)) {
      if (d.at < t0 || d.at > t1 || d.kind === "hold") continue;
      const x = X(d.at);
      const text = `${d.kind} ${d.module ?? ""}${d.replicas ? ` ×${d.replicas}` : ""}`;
      row = x + 4 < lastEnd ? (row + 1) % 3 : 0;
      g.strokeStyle = light + "88"; g.beginPath(); g.moveTo(x, pad.t); g.lineTo(x, h - pad.b); g.stroke();
      g.fillText(text, x + 4, pad.t + 9 + row * 13);
      lastEnd = Math.max(lastEnd, x + 4 + g.measureText(text).width + 6);
    }
    g.fillStyle = dim;
    g.fillText(`${Math.round(pts[pts.length - 1].v.served)}/s`, w - pad.r + 4, Yr(pts[pts.length - 1].v.served) + 4);
    g.fillText("3 min", pad.l, h - 3);
  }, [series, at, decisions, sloMs]);
  return (
    <figure className="chart">
      <canvas ref={ref} role="img" aria-label="Orders per second served and p99 latency over the last 3 minutes" />
      <figcaption><i className="k served" /> served <i className="k offered" /> offered <i className="k p99" /> p99</figcaption>
    </figure>
  );
}
