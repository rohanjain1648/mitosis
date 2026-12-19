"use strict";
// Open-loop load generator: every order has its own intended send time, independent of responses.
const { makeOrder } = require("./orders");
const { rateAt } = require("./scenarios");

const MAX_PER_TICK = 2000;
const MAX_RATE = 5000;

class LoadGen {
  constructor({ dispatch, now = () => Date.now(), rng }) {
    this.dispatch = dispatch;
    this.now = now;
    this.rng = rng;
    this._rate = 0;
    this._scenario = "manual";
    this._def = null;
    this._scenarioStart = 0;
    this._startRate = 0;
    this._nextAt = null;
    this._id = 0;
    this._timer = null;
  }

  start() {
    if (!this._timer) this._timer = setInterval(() => this.tick(), 5);
  }

  stop() {
    clearInterval(this._timer);
    this._timer = null;
  }

  setRate(r) {
    if (typeof r !== "number" || !Number.isFinite(r) || r < 0 || r > MAX_RATE) throw new RangeError(`rate must be a number in [0, ${MAX_RATE}]`);
    this._def = null;
    this._scenario = "manual";
    this._applyRate(r);
  }

  startScenario(name, def) {
    this._scenario = name;
    this._def = def;
    this._scenarioStart = this.now();
    this._startRate = this._rate;
    this._applyRate(rateAt(def, 0, this._startRate));
  }

  _applyRate(r) {
    const wasZero = this._rate === 0;
    this._rate = Math.min(Math.max(r, 0), MAX_RATE);
    if (wasZero && this._rate > 0) this._nextAt = null;
  }

  /** Dispatches every order due at or before now (at most 2000); returns how many. */
  tick() {
    const now = this.now();
    if (this._def) this._applyRate(rateAt(this._def, (now - this._scenarioStart) / 1000, this._startRate));
    if (this._rate <= 0) {
      this._nextAt = null;
      return 0;
    }
    const interval = 1000 / this._rate;
    if (this._nextAt === null) {
      this._nextAt = now + interval;
      return 0;
    }
    let n = 0;
    while (this._nextAt <= now && n < MAX_PER_TICK) {
      this.dispatch(makeOrder(this.rng, this._id++), this._nextAt);
      this._nextAt += interval;
      n++;
    }
    return n;
  }

  get rate() {
    return this._rate;
  }

  get scenario() {
    return this._scenario;
  }
}

module.exports = { LoadGen, MAX_RATE };
