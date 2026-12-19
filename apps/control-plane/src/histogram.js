"use strict";
// Log-bucketed latency histogram in microseconds, with linear interpolation inside a bucket.

class LogHistogram {
  constructor({ minUs = 1, maxUs = 60_000_000, perDecade = 40 } = {}) {
    this.minUs = minUs;
    this.maxUs = maxUs;
    this.perDecade = perDecade;
    this.buckets = new Float64Array(Math.ceil(Math.log10(maxUs / minUs) * perDecade) + 1);
    this._count = 0;
    this._max = 0;
  }

  _index(us) {
    const v = Math.min(Math.max(us, this.minUs), this.maxUs);
    return Math.min(this.buckets.length - 1, Math.floor(Math.log10(v / this.minUs) * this.perDecade));
  }

  _lower(i) {
    return this.minUs * 10 ** (i / this.perDecade);
  }

  record(us) {
    const v = Number.isFinite(us) ? us : this.maxUs;
    this.buckets[this._index(v)]++;
    this._count++;
    if (v > this._max) this._max = v;
  }

  merge(other) {
    for (let i = 0; i < this.buckets.length; i++) this.buckets[i] += other.buckets[i];
    this._count += other._count;
    if (other._max > this._max) this._max = other._max;
  }

  /** p in [0, 100]; returns microseconds (0 when empty). */
  percentile(p) {
    if (this._count === 0) return 0;
    const rank = Math.max(1, Math.ceil((Math.min(Math.max(p, 0), 100) / 100) * this._count));
    let seen = 0;
    for (let i = 0; i < this.buckets.length; i++) {
      const c = this.buckets[i];
      if (c === 0) continue;
      if (seen + c >= rank) {
        const lo = this._lower(i);
        const hi = this._lower(i + 1);
        const v = lo + (hi - lo) * ((rank - seen) / c);
        return Math.min(v, this.maxUs, this._max);
      }
      seen += c;
    }
    return Math.min(this._max, this.maxUs);
  }

  get count() {
    return this._count;
  }

  get max() {
    return this._max;
  }

  reset() {
    this.buckets.fill(0);
    this._count = 0;
    this._max = 0;
  }
}

module.exports = { LogHistogram };
