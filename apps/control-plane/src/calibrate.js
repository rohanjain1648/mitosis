"use strict";
// Service-time calibration: the median of n sequential embedded calls per module.
// Runs inside a worker (the monolith worker, before load starts) on its loaded Graft copies.
const { performance } = require("node:perf_hooks");

const COUNTRIES = ["DE", "US", "IN", "BR", "NG", "FR", "JP", "GB"];
const sku = (i) => `SKU-${String((i * 131) % 1000).padStart(4, "0")}`;
// The call the checkout flow makes most, per class.
const CALLS = {
  FraudScorer: (c, i) => c.score(40 + (i % 50) * 9.5, 1 + (i % 5), COUNTRIES[i % COUNTRIES.length], (i * 17) % 900, i % 10),
  Recommender: (c, i) => c.suggest(sku(i), 4),
  PricingEngine: (c, i) => c.quote(sku(i), 1 + (i % 3), ["basic", "silver", "gold"][i % 3]),
};

function median(xs) {
  const s = xs.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

async function calibrate(loaded, n = 200) {
  const out = {};
  for (const [m, { classes, copies }] of Object.entries(loaded)) {
    const cls = classes.find((c) => CALLS[c]) || classes[0];
    const target = copies[0][cls];
    const call = CALLS[cls] || ((c) => c.whoami());
    await call(target, 0); // warm
    const times = [];
    for (let i = 0; i < n; i++) {
      const t0 = performance.now();
      await call(target, i);
      times.push(performance.now() - t0);
    }
    out[m] = Math.round(median(times) * 1000) / 1000;
  }
  return out;
}

module.exports = { calibrate, median };
