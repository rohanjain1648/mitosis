"use strict";
// Call pacing for the LLM architect: minimum interval, 429 back-off, session cap and limit (spec §5.5 Limits).

const num = (v) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const header = (h, name) => (h ? (typeof h.get === "function" ? h.get(name) : h[name]) : undefined);

class Budget {
  constructor({ minIntervalMs = 8000, maxCalls = 60, maxSessionMs = 900000 } = {}) {
    Object.assign(this, { minIntervalMs, maxCalls, maxSessionMs });
    this.calls = 0;
    this.lastCallAt = -Infinity;
    this.blockedUntil = 0;
    this.sessionStartedAt = null;
    this.remainingRequests = null;
    this.remainingTokens = null;
  }

  startSession(nowMs) {
    this.sessionStartedAt = nowMs;
    this.calls = 0;
  }

  canCall(nowMs) {
    return this.calls < this.maxCalls && nowMs >= this.blockedUntil && nowMs - this.lastCallAt >= this.minIntervalMs;
  }

  // Asks bypass the minimum interval (a person is waiting) but not the cap or a 429 back-off.
  canAsk(nowMs) {
    return this.calls < this.maxCalls && nowMs >= this.blockedUntil;
  }

  noteCall(nowMs) {
    this.calls += 1;
    this.lastCallAt = nowMs;
    if (this.sessionStartedAt === null) this.sessionStartedAt = nowMs;
  }

  note429(retryAfterS, nowMs) {
    const s = num(retryAfterS);
    this.blockedUntil = nowMs + (s !== null && s > 0 ? s * 1000 : 30000);
  }

  noteHeaders(h) {
    const r = num(header(h, "x-ratelimit-remaining-requests"));
    const t = num(header(h, "x-ratelimit-remaining-tokens"));
    if (r !== null) this.remainingRequests = r;
    if (t !== null) this.remainingTokens = t;
  }

  expired(nowMs) {
    return this.calls >= this.maxCalls || (this.sessionStartedAt !== null && nowMs - this.sessionStartedAt > this.maxSessionMs);
  }

  get quota() {
    return { remainingRequests: this.remainingRequests, remainingTokens: this.remainingTokens, callsLeft: Math.max(0, this.maxCalls - this.calls) };
  }
}

module.exports = { Budget, header };
