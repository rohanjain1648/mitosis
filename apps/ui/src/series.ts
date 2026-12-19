// A fixed-capacity time series the UI accumulates from 10 Hz snapshots (3 minutes = 1800 points).
export type Point = { t: number; v: Record<string, number> };

export class Series {
  private points: Point[] = [];
  constructor(private capacity = 1800) {}

  get length() {
    return this.points.length;
  }

  push(t: number, values: Record<string, number>) {
    const last = this.points[this.points.length - 1];
    if (last && t < last.t) this.points = []; // the control plane restarted
    if (last && t === last.t) return;
    this.points.push({ t, v: values });
    if (this.points.length > this.capacity) this.points.splice(0, this.points.length - this.capacity);
  }

  window(ms: number): Point[] {
    const last = this.points[this.points.length - 1];
    if (!last || !Number.isFinite(ms)) return this.points.slice();
    const from = last.t - ms;
    let i = 0;
    while (i < this.points.length && this.points[i].t < from) i++;
    return this.points.slice(i);
  }
}
